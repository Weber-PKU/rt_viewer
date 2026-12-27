// Controls for the fields of a job, made from the engine's field table (jobfields.js): what a field is called and means, its
// limits, the recommended range and where it becomes risky all come from there. Nothing about them is written here.
import { fmt, h } from './util.js';
import { numInput, pillsEl, selectEl, toggle } from './controls.js';
import { rate } from './jobfields.js';

// Large numbers are shown in millions, a carrier in GHz: {k: factor, text: unit}.
export function unitOf(f) {
  const usual = typeof f.default === 'number' ? f.default : (f.choices || [])[0] || f.max || 0;
  if (f.unit === 'Hz') return usual >= 1e9 ? { k: 1e9, text: 'GHz' } : { k: 1e3, text: 'kHz' };
  if (usual >= 1e6) return { k: 1e6, text: `million${f.unit ? ' ' + f.unit : ''}` };
  return { k: 1, text: f.unit || '' };
}
const short = v => +v.toPrecision(4);
const range = f => { const u = unitOf(f), [a, b] = f.good.map(v => short(v / u.k)); return `${a === b ? a : `${a}–${b}`}${u.text ? ' ' + u.text : ''}`; };

// What stands below a control: what the field means with the recommendation, or the risk of the value that is chosen; or what the page says to it.
function remark(f, v, says) {
  if (typeof says === 'function') return says(v);
  if (says) return h('div', { class: 'fd-say' }, says);
  const r = rate(f, v), advice = f.good ? `Recommended: ${range(f)}.` : '';
  return r === 'risky' ? h('div', { class: 'fd-say risky' }, h('b', {}, 'Risky: '), [f.risk, advice].filter(Boolean).join(' '))
    : h('div', { class: 'fd-say' }, f.what, advice ? h('span', { class: r }, ` ${advice}`) : null);
}

// One field: its name, its control and a sentence. set(v, picked) is called with the new value in the job's unit; picked: with the slider. `words`: other names
// for the values of a choice than the table's; `stops`: gives the values that the slider may take now; `between`: text and control in the
// place of the plain control, and `says` a sentence in the place of the table's, or a function that makes from the value what stands there. The engine's messages about the field are put into the last line (bench.js).
export function fieldRow(f, value, set, { label = f.label, words = {}, stops = null, between = null, says = '' } = {}) {
  const say = h('div', {}, remark(f, value, says)), change = (v, picked) => { say.replaceChildren(remark(f, v, says)); set(v, picked); };
  return h('div', { class: 'fd-row', 'data-path': f.path }, h('span', { class: 'fd-l' }, label), h('div', { class: 'fd-c' }, ...(between ? between(change) : [control(f, value, change, words, stops)])), say, h('div', { class: 'fd-wrong' }));
}

function control(f, value, set, words, stops) {
  const u = unitOf(f);
  if (f.kind === 'bool') return toggle(!!value, set);
  if (f.kind === 'choice') {
    const name = (c, i) => words[c] || (f.words || [])[i] || (typeof c === 'number' ? `${short(c / u.k)}${u.text ? ' ' + u.text : ''}` : String(c).replace(/_/g, ' '));
    const options = f.choices.map((c, i) => [String(c), name(c, i)]), back = s => set(f.choices.find(c => String(c) === String(s)));
    return f.choices.length <= 4 ? pillsEl(options, String(value), back) : selectEl(options, String(value), back);
  }
  if (f.kind === 'list' && f.choices) return several(f, value || [], set);
  if (f.kind === 'integer' || f.kind === 'number') {
    const limit = v => v === null ? undefined : v / u.k, own = v => f.kind === 'integer' ? Math.round(v * u.k) : v * u.k;
    const input = numInput(value === null ? '' : short(value / u.k), { min: limit(f.min), max: limit(f.max), step: 'any', onChange: v => { slide && slide.put(own(v)); set(own(v)); } });
    const slide = f.good ? band(f, value, v => { input.value = short(v / u.k); set(v, true); }, stops) : null;
    return h('span', { class: 'fd-num' }, input, u.text ? h('span', { class: 'mini' }, u.text) : null, slide && slide.el);
  }
  return textControl(f, value, set);
}

// Several of the choices, each on or off.
function several(f, value, set) {
  const chosen = new Set(value);
  return h('div', { class: 'chips-b' }, ...f.choices.map((c, i) => {
    const b = h('button', { class: 'chip-b' + (chosen.has(c) ? ' on' : '') }, f.words ? f.words[i] : c);
    b.onclick = () => { if (!chosen.delete(c)) chosen.add(c); b.classList.toggle('on', chosen.has(c)); set(f.choices.filter(x => chosen.has(x))); };
    return b;
  }));
}

// Lists, objects and free text are typed as they stand in the job file.
function textControl(f, value, set) {
  const i = h('input', { class: 'input sm fd-text', value: value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value), placeholder: 'not set' });
  i.onchange = () => {
    i.classList.remove('bad');
    if (!i.value.trim()) return set(undefined);
    if (f.kind === 'text') return set(i.value);
    try { set(JSON.parse(i.value)); } catch { i.classList.add('bad'); }
  };
  return i;
}

// A slider over the usual values, with the recommended range in green. It is red beyond a risky limit, and only while the value
// is there. The scale is logarithmic when the limits are far apart. {el, put(value)}
export function band(f, value, set, stops) {
  const lo = Math.max(f.min || 0, f.good[0] / 12), hi = Math.min(f.max ?? Infinity, Math.max(f.good[1], f.risky_above || 0) * 4), log = lo > 0 && hi / lo > 20;
  const to = v => Math.max(0, Math.min(1, log ? Math.log(v / lo) / Math.log(hi / lo) : (v - lo) / (hi - lo))), from = x => log ? lo * (hi / lo) ** x : lo + x * (hi - lo);
  const nearest = (x, values) => values.reduce((a, b) => Math.abs(to(b) - x) < Math.abs(to(a) - x) ? b : a);
  const round = (v, x) => stops ? nearest(x, stops()) : f.kind === 'integer' ? Math.round(+v.toPrecision(2)) || Math.max(f.min || 0, 0) : +v.toPrecision(2);
  const pc = x => `${fmt(x * 100, 2)}%`, [a, b] = f.good.map(to);
  const knob = h('i', { class: 'fd-knob' }), red = h('i', { class: 'fd-risky', hidden: true });
  const el = h('div', { class: 'fd-band', title: `recommended ${range(f)}` }, h('i', { class: 'fd-good', style: { left: pc(Math.min(a, 0.97)), width: pc(Math.max(0.03, b - a)) } }), red, knob);
  const put = v => {
    knob.style.left = pc(to(v ?? lo));
    red.hidden = rate(f, v) !== 'risky';
    const low = f.risky_below !== null && v < f.risky_below;
    if (!red.hidden) Object.assign(red.style, low ? { left: 0, width: pc(to(f.risky_below)) } : { left: pc(to(f.risky_above)), width: pc(1 - to(f.risky_above)) });
  };
  put(value);
  const drag = e => { const r = el.getBoundingClientRect(), x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), v = round(from(x), x); put(v); set(v); };
  el.onpointerdown = e => { el.setPointerCapture(e.pointerId); drag(e); el.onpointermove = drag; };
  el.onpointerup = el.onpointercancel = () => { el.onpointermove = null; };
  return { el, put };
}
