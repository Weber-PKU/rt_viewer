// Light and dark. The colours are defined once, as custom properties in app.css; what draws on a canvas or in WebGL reads
// them here. The page follows the computer's setting until one is chosen with the button in the header.
import { GROUND } from './util.js';

const NAMES = ['page', 'surface', 'line', 'ink', 'ink-2', 'ink-3', 'grid', 'axis', 'accent', 'track', 'track-off', 'c-los', 'c-spec', 'c-diffr', 'c-diffuse', 'c-transm', 'sky', 'edge', 'body', 'body-2', 'body-3', 'glass-blue', 'user', 'user-off', 'board', 'port-1', 'port-2', 'wall-low', 'wall-high', 'room', 'good', 'bad', 'warn'];
export const color = {};                                 // name -> colour now, e.g. color.ink, color['ink-2']
const listeners = [];
const system = matchMedia('(prefers-color-scheme: dark)');
const chosen = () => localStorage.getItem('rtv.theme');
export const isDark = () => document.documentElement.dataset.theme === 'dark';
export const onTheme = fn => { listeners.push(fn); };

function apply() {
  document.documentElement.dataset.theme = chosen() || (system.matches ? 'dark' : 'light');
  const css = getComputedStyle(document.documentElement);
  for (const n of NAMES) color[n] = css.getPropertyValue('--' + n).trim();
  for (const fn of listeners) fn();
}
// The other theme; choosing what the computer has anyway means following it again.
export function toggleTheme() {
  const next = isDark() ? 'light' : 'dark';
  if (next === (system.matches ? 'dark' : 'light')) localStorage.removeItem('rtv.theme'); else localStorage.setItem('rtv.theme', next);
  apply();
}

// ------------------------------------------------------------------------------------------- palettes
// The four mechanisms, one colour each in the 3D view, the charts and the switches.
export const CLASS_COLOR = {
  get los() { return color['c-los']; }, get specular() { return color['c-spec']; }, get diffraction() { return color['c-diffr']; },
  get diffuse() { return color['c-diffuse']; }, get transmission() { return color['c-transm']; },
};
// Building materials: light and muted, so that the rays stay readable; in the dark theme the same hues, darkened.
const MATERIAL_COLOR = {
  brick_wall: '#ede2d9', concrete_wall: '#d8d8d4', window_glass: '#c6dbe8', coated_glass: '#aec4d3',
  architectural_metal: '#c3c8cd', street_clutter_metal: '#98a0a8', tree_wood: '#d9c6ad',
  asphalt_road: '#e9e9e7', concrete_ground: '#f0f0ee', lawn_ground: '#e2ebda',
};
export function matColor(material) {
  const c = hexToRgb(MATERIAL_COLOR[material] || '#dcdcdc');
  return isDark() ? rgbStr(c.map(v => Math.round((GROUND.has(material) ? 0.24 : 0.46) * v))) : rgbStr(c);
}
// A colour given as a name above or as a colour itself.
export const paint = c => color[c] || c;

// ------------------------------------------------------------------------------------------- colour maps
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
// The strongest value stands out most: darkest on white, lightest in the dark theme.
const SEQ_LIGHT = ['#f6f5fa', '#d9d5ec', '#ada3d8', '#7d6dc0', '#53419b', '#2f2468', '#140f33'], SEQ_DARK = ['#1c1b26', '#2f2a52', '#4b3f8c', '#6f5fc4', '#9d8bf7', '#c9bffb', '#f4f1ff'];
const seqLight = ramp(SEQ_LIGHT), seqDark = ramp(SEQ_DARK);
export const seqStops = () => isDark() ? SEQ_DARK : SEQ_LIGHT;
export const seq = x => (isDark() ? seqDark : seqLight)(x);
export const CYC_STOPS = ['#e6dde6', '#a6b4d6', '#5a73b5', '#2f2c5e', '#6b2b4f', '#b4574c', '#ddb4a2', '#e6dde6'];
export const cyc = ramp(CYC_STOPS);
export const rgbStr = c => `rgb(${c[0]},${c[1]},${c[2]})`;
export const cssGradient = (stops) => `linear-gradient(90deg, ${stops.join(', ')})`;

system.addEventListener('change', apply);
apply();
