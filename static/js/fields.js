// Controls for the fields of a job, made from the engine's field table (sim/cli.py options, `fields`): what a field means,
// its limits, the recommended range and where it becomes risky all come from there. Nothing about them is written here.
import { fmt, h } from './util.js';
import { numInput, pillsEl, selectEl, toggle } from './controls.js';

// A value inside a nested object by its dotted path, e.g. 'pass1.max_depth'.
export const getAt = (o, path) => path.split('.').reduce((x, k) => (x === undefined || x === null ? undefined : x[k]), o);
export function setAt(o, path, v) {
  const keys = path.split('.'), last = keys.pop();
  let x = o;
  for (const k of keys) x = x[k] ??= {};
  if (v === undefined) delete x[last]; else x[last] = v;
}

export class Fields {
  constructor(table) { this.table = table; this.by = new Map(table.map(f => [f.path, f])); }
  get(path) { return this.by.get(path); }
  value(job, path) { return getAt(job, path) ?? this.get(path)?.default ?? null; }
  of(kind) { return this.table.filter(f => f.for === 'both' || f.for === kind); }
}

// 'good' inside the recommended range, 'risky' beyond a limit, else ''.
export function rate(f, v) {
  if (v === null || v === undefined || typeof v !== 'number') return '';
  if ((f.risky_above !== null && v > f.risky_above) || (f.risky_below !== null && v < f.risky_below)) return 'risky';
  return f.good && v >= f.good[0] && v <= f.good[1] ? 'good' : '';
}

// Large numbers are shown in millions, a carrier in GHz: {k: factor, text: unit}.
export function unitOf(f) {
  const usual = typeof f.default === 'number' ? f.default : (f.choices || [])[0] || f.max || 0;
  if (f.unit === 'Hz') return usual >= 1e9 ? { k: 1e9, text: 'GHz' } : { k: 1e3, text: 'kHz' };
  if (usual >= 1e6) return { k: 1e6, text: `million${f.unit ? ' ' + f.unit : ''}` };
  return { k: 1, text: f.unit || '' };
}
const short = v => +v.toPrecision(4);
const range = f => { const u = unitOf(f), [a, b] = f.good.map(v => short(v / u.k)); return `${a === b ? a : `${a}–${b}`}${u.text ? ' ' + u.text : ''}`; };

// What to say about the value next to its control: the recommendation, or the risk.
export function remark(f, v) {
  const r = rate(f, v);
  if (r === 'risky') return h('span', { class: 'fd-say risky' }, `Risky: ${f.risk || 'outside the usual range'}${f.good ? ` Recommended ${range(f)}.` : ''}`);
  return f.good ? h('span', { class: 'fd-say' + (r ? ' good' : '') }, `${r ? '✓ ' : ''}recommended ${range(f)}`) : null;
}

// One field as a row: name, control, remark. set(v) is called with the new value in the job's unit; words: other names for
// the values of a choice.
export function fieldRow(f, value, set, label = f.path, words = {}) {
  const say = h('span', { class: 'fd-slot' }), tell = v => say.replaceChildren(...[remark(f, v)].filter(Boolean));
  const change = v => { tell(v); set(v); };
  tell(value);
  return h('div', { class: 'fd-row', title: f.what + (f.risk ? ` ${f.risk}` : '') }, h('span', { class: 'fd-l' }, label), h('div', { class: 'fd-c' }, control(f, value, change, words)), say);
}

function control(f, value, set, words) {
  const u = unitOf(f);
  if (f.kind === 'bool') return toggle(!!value, set);
  if (f.kind === 'choice' && f.choices) {
    const name = c => words[c] || (c === null ? 'none' : typeof c === 'number' ? `${short(c / u.k)}${u.text ? ' ' + u.text : ''}` : String(c).replace(/_/g, ' '));
    const back = s => f.choices.find(c => String(c) === String(s));
    return f.choices.length <= 4 ? pillsEl(f.choices.map(c => [String(c), name(c)]), String(value), s => set(back(s))) : selectEl(f.choices.map(c => [String(c), name(c)]), String(value), s => set(back(s)));
  }
  if (f.kind === 'integer' || f.kind === 'number') {
    const input = numInput(value === null ? '' : short(value / u.k), { min: f.min === null ? undefined : f.min / u.k, max: f.max === null ? undefined : f.max / u.k, step: 'any', onChange: v => set(f.kind === 'integer' ? Math.round(v * u.k) : v * u.k) });
    return h('span', { class: 'fd-num' }, input, u.text ? h('span', { class: 'mini' }, u.text) : null, f.good ? band(f, value, v => { input.value = short(v / u.k); set(v); }) : null);
  }
  return textControl(f, value, set);
}

// Lists and free text are typed as they stand in the job file.
function textControl(f, value, set) {
  const i = h('input', { class: 'input sm fd-text', value: value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value), placeholder: 'not set' });
  i.onchange = () => {
    if (!i.value.trim()) return set(undefined);
    if (f.kind === 'text' && typeof value !== 'object') return set(i.value);
    try { i.classList.remove('bad'); set(JSON.parse(i.value)); } catch { i.classList.add('bad'); }
  };
  return i;
}

// The recommended range as a band with a marker that can be dragged; the scale is logarithmic when the limits are far apart.
export function band(f, value, set) {
  const lo = Math.max(f.min || 0, f.good[0] / 12), hi = Math.min(f.max ?? Infinity, Math.max(f.good[1], f.risky_above || 0) * 4), log = lo > 0 && hi / lo > 20;
  const to = v => Math.max(0, Math.min(1, log ? Math.log(v / lo) / Math.log(hi / lo) : (v - lo) / (hi - lo))), from = x => log ? lo * (hi / lo) ** x : lo + x * (hi - lo);
  const round = v => f.kind === 'integer' ? Math.round(+v.toPrecision(2)) || 1 : +v.toPrecision(2), pc = x => `${fmt(x * 100, 2)}%`;
  const knob = h('i', { class: 'fd-knob', style: { left: pc(to(value ?? lo)) } });
  const box = h('div', { class: 'fd-band', title: `recommended ${range(f)}` }, h('i', { class: 'fd-good', style: { left: pc(to(f.good[0])), width: pc(Math.max(0.03, to(f.good[1]) - to(f.good[0]))) } }),
    f.risky_above !== null ? h('i', { class: 'fd-risky', style: { left: pc(to(f.risky_above)), right: 0 } }) : null, f.risky_below !== null ? h('i', { class: 'fd-risky', style: { left: 0, width: pc(to(f.risky_below)) } }) : null, knob);
  const drag = e => { const r = box.getBoundingClientRect(), v = round(from(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)))); knob.style.left = pc(to(v)); set(v); };
  box.onpointerdown = e => { box.setPointerCapture(e.pointerId); drag(e); box.onpointermove = drag; };
  box.onpointerup = box.onpointercancel = () => { box.onpointermove = null; };
  return box;
}
