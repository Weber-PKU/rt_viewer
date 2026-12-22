// Small form controls: pills, sliders, number fields, switches.
import { h } from './util.js';

export function pills(el, options, value, onChange) {
  el.innerHTML = '';
  for (const [v, label, title] of options) {
    const b = h('button', { class: String(v) === String(value) ? 'on' : '', title: title || '' }, label);
    b.onclick = () => { for (const x of el.children) x.classList.remove('on'); b.classList.add('on'); onChange(v); };
    el.append(b);
  }
  return el;
}

export const pillsEl = (options, value, onChange, cls = 'pills sm') => pills(h('div', { class: cls }), options, value, onChange);
export function selectEl(options, value, onChange) {
  const s = h('select', { class: 'select sm' }, ...options.map(([v, l]) => h('option', { value: v }, l)));
  s.value = value; s.onchange = () => onChange(s.value);
  return s;
}

// A slider; `snap` values (e.g. the traced downtilt) are taken exactly when the thumb comes within half a step.
export function slider({ min, max, step, value, fmt: f = v => v, onInput, onChange, log, snap = [] }) {
  const toPos = v => log ? Math.log(v / min) / Math.log(max / min) * 1000 : v;
  const fromPos = p => {
    let v = log ? Math.round(min * Math.pow(max / min, p / 1000)) : +p;
    for (const s of snap) if (Math.abs(v - s) <= (step || 1) / 2) v = s;
    return v;
  };
  const inp = h('input', { type: 'range', min: log ? 0 : min, max: log ? 1000 : max, step: log ? 1 : 'any', value: toPos(value) });
  if (!log) inp.step = step;
  inp.value = toPos(value);
  const val = h('span', { class: 'val' }, f(value));
  const paint = () => inp.style.setProperty('--p', ((inp.value - inp.min) / (inp.max - inp.min) * 100) + '%');
  paint();
  inp.oninput = () => { paint(); const v = fromPos(inp.value); val.textContent = f(v); onInput && onInput(v); };
  inp.onchange = () => { onChange && onChange(fromPos(inp.value)); };
  return [inp, val];
}

export function check(on, onChange, title) {
  const c = h('input', { type: 'checkbox', class: 'ck', title: title || '' });
  c.checked = on; c.onchange = () => onChange(c.checked);
  return c;
}

export function prow(label, ...ctl) { return h('div', { class: 'prow' }, h('span', {}, label), h('div', { class: 'ctl' }, ...ctl)); }
export function toggle(on, onChange) {
  const t = h('button', { class: 'toggle' + (on ? ' on' : '') });
  t.onclick = () => { t.classList.toggle('on'); onChange(t.classList.contains('on')); };
  return t;
}

export function numInput(value, { min, max, step = 1, onChange }) {
  const i = h('input', { class: 'input sm num', type: 'number', value, min, max, step });
  i.onchange = () => { let v = +i.value; if (!isFinite(v)) v = value; if (min !== undefined) v = Math.max(min, v); if (max !== undefined) v = Math.min(max, v); i.value = v; onChange(v); };
  return i;
}
