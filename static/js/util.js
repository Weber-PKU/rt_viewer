// Shared helpers: DOM, formatting, palettes, colour maps, array decoding.

export const CLASSES = ['los', 'specular', 'diffraction', 'diffuse'];
export const CLASS_NAME = { los: 'Line of sight', specular: 'Specular', diffraction: 'Diffraction', diffuse: 'Diffuse' };
export const CLASS_SHORT = { los: 'LOS', specular: 'Specular', diffraction: 'Diffraction', diffuse: 'Diffuse' };
// one palette for the four mechanisms, used in the 3D view, the charts and the toggles (validated for CVD, all pairs)
export const CLASS_COLOR = { los: '#d62728', specular: '#1f5fd1', diffraction: '#d97706', diffuse: '#0f9d77' };   // >= 3:1 on white, CVD-checked (2026-12-20)
export const ACCENT = '#6a4ce2';
export const TYPE_NAME = { 1: 'specular', 2: 'diffuse', 4: 'refraction', 8: 'diffraction' };

// building materials: light, muted, so that the rays stay readable
export const MATERIAL_COLOR = {
  brick_wall: '#ede2d9', concrete_wall: '#d8d8d4', window_glass: '#c6dbe8', coated_glass: '#aec4d3',
  architectural_metal: '#c3c8cd', street_clutter_metal: '#98a0a8', tree_wood: '#d9c6ad',
  asphalt_road: '#e9e9e7', concrete_ground: '#f0f0ee', lawn_ground: '#e2ebda',
};
export const GROUND = new Set(['asphalt_road', 'concrete_ground', 'lawn_ground']);
export const matColor = m => MATERIAL_COLOR[m] || '#dcdcdc';
export const matName = m => (m || '').replace(/_/g, ' ');

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) el.append(c.nodeType ? c : document.createTextNode(c));
  return el;
}
export const $ = id => document.getElementById(id);
// A folded part of a card: details for those who ask. It stays open or closed when the card is drawn again.
const OPEN = new Set();
export function more(key, title, ...kids) {
  const d = h('details', { class: 'more' }, h('summary', {}, title), ...kids);
  d.open = OPEN.has(key);
  d.addEventListener('toggle', () => { if (d.open) OPEN.add(key); else OPEN.delete(key); });
  return d;
}
// Text for innerHTML: project data (names of stations, roads, materials) may hold markup characters.
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function fmt(v, d = 1, unit = '') {
  if (v === null || v === undefined || !isFinite(v)) return '—';
  const s = Math.abs(v) >= 1e5 ? v.toExponential(2) : v.toFixed(d);
  return (s.startsWith('-') ? '−' + s.slice(1) : s) + unit;
}
export const fmtInt = v => (v === null || v === undefined) ? '—' : Math.round(v).toLocaleString('en-US');
export const pct = (v, d = 1) => (v === null || v === undefined || !isFinite(v)) ? '—' : (v * 100 < 0.05 && v > 0 ? '<0.1' : (v * 100).toFixed(d)) + '%';
export const db10 = x => 10 * Math.log10(Math.max(x, 1e-300));
export const deg = r => r * 180 / Math.PI;

export const hz = v => { const a = Math.abs(v), t = (x, u) => `${+x.toFixed(3)} ${u}`.replace('-', '−'); return a >= 1e9 ? t(v / 1e9, 'GHz') : a >= 1e6 ? t(v / 1e6, 'MHz') : t(v / 1e3, 'kHz'); };
export const POL_TEXT = { V: 'V', H: 'H', VH: 'V + H', cross: '±45°' }, PATTERN_TEXT = { tr38901: '38.901 element', iso: 'isotropic', dipole: 'dipole', hw_dipole: 'λ/2 dipole' };
export const slants = p => p === 'VH' || p === 'cross' ? 2 : 1;
// "4 × 8, ±45°, 64 ports, 38.901 element" of an array {num_rows, num_cols, polarization, pattern}
export function antennaText(a) {
  const n = a.num_rows * a.num_cols * slants(a.polarization);
  return `${a.num_rows * a.num_cols > 1 ? `${a.num_rows} × ${a.num_cols}, ` : ''}${POL_TEXT[a.polarization] || a.polarization}, ${n} port${n > 1 ? 's' : ''}, ${PATTERN_TEXT[a.pattern] || a.pattern}`;
}

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function decode(o) {
  if (!o) return null;
  const bin = atob(o.b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  const arr = new Float32Array(u8.buffer);
  arr.shape = o.shape;
  return arr;
}

export function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function ramp(stops) {
  const rgb = stops.map(hexToRgb);
  return x => {
    x = Math.min(1, Math.max(0, isFinite(x) ? x : 0)) * (rgb.length - 1);
    const i = Math.min(rgb.length - 2, Math.floor(x)), f = x - i;
    return rgb[i].map((c, k) => Math.round(c + (rgb[i + 1][k] - c) * f));
  };
}
// sequential (one hue, light -> dark) for magnitudes and power; cyclic for phase
export const SEQ_STOPS = ['#f6f5fa', '#d9d5ec', '#ada3d8', '#7d6dc0', '#53419b', '#2f2468', '#140f33'];
export const seq = ramp(SEQ_STOPS);
export const CYC_STOPS = ['#e6dde6', '#a6b4d6', '#5a73b5', '#2f2c5e', '#6b2b4f', '#b4574c', '#ddb4a2', '#e6dde6'];
export const cyc = ramp(CYC_STOPS);
export const rgbStr = c => `rgb(${c[0]},${c[1]},${c[2]})`;
export const cssGradient = (stops) => `linear-gradient(90deg, ${stops.join(', ')})`;

// The clipboard needs https or localhost; on a plain http address of another machine the old command still works.
export async function copyText(text) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const t = h('textarea', { style: { position: 'fixed', opacity: 0 } }); t.value = text;
  document.body.append(t); t.select(); const ok = document.execCommand('copy'); t.remove();
  if (!ok) throw new Error('copy refused');
}

export function download(name, blobOrUrl) {
  const a = document.createElement('a');
  a.download = name;
  a.href = typeof blobOrUrl === 'string' ? blobOrUrl : URL.createObjectURL(blobOrUrl);
  document.body.append(a); a.click(); a.remove();
}

// The weakest relative power (dB) among the drawn rays and points of a response, at most -1 dB: the scale of the ray
// opacity and of the power colours, so that the weakest drawn item gets the lower end.
export function drawnRelMin(resp) {
  let m = -1;
  if (!resp) return m;
  for (const r of resp.paths.rays) if (r.rel_db !== null && r.rel_db < m) m = r.rel_db;
  const rel = resp._scatter && resp._scatter.rel;
  if (rel) for (const v of rel) if (isFinite(v) && v < m) m = v;
  return m;
}

export function niceTicks(lo, hi, n = 5) {
  if (!(hi > lo)) return [lo];
  const span = hi - lo, step0 = span / n, mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => span / s <= n) || 10 * mag;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9 * span; v += step) out.push(+v.toFixed(10));
  return out;
}
