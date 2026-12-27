// The carrier in Simulation: the bands that the engine offers, or any other frequency, with its wavelength; what the materials are known for; and what
// the mesh detail means at that wavelength. The bands, the values of the materials and the warnings are the engine's.
import { fmt, h, hz } from './util.js';
import { numInput, pillsEl } from './controls.js';
import { B } from './bench.js';

const C0 = 299792458, GHZ = 1e9;
export const wavelength = carrier => C0 / carrier;
// "8.6 cm", "1.07 cm", "4.3 mm"
export const lengthText = m => { const [v, unit] = m >= 1 ? [m, 'm'] : m >= 0.01 ? [m * 100, 'cm'] : [m * 1000, 'mm']; return `${v >= 10 ? fmt(v, 0) : +v.toPrecision(v < 2 ? 3 : 2)} ${unit}`; };
const same = (a, b) => Math.abs(a - b) < 1e-6 * b;

// ------------------------------------------------------------------------------------------- the carrier
// What the engine says of the band at a carrier, such as how far to trust it.
const whatOf = carrier => ((B.options.bands || []).find(b => same(b.carrier_hz, carrier)) || {}).what || '';
// How its row is made (fieldRow in fields.js): a button for each band, the number itself, and the wavelength.
export const carrierField = () => ({
  between: change => {
    const d = B.draft, f = d.fields.get('system.carrier_hz'), bands = B.options.bands || [], now = () => d.value('system.carrier_hz'), show = () => {
      for (const b of chips) b.classList.toggle('on', same(+b.dataset.hz, now()));
      input.value = +(now() / GHZ).toPrecision(6); wave.textContent = `λ ${lengthText(wavelength(now()))}`; const w = document.querySelector('.cr-what'); if (w) w.textContent = whatOf(now());
    };
    const set = v => { change(v); show(); };
    const chips = bands.map(b => h('button', { class: 'chip-b', title: b.what || null, 'data-hz': b.carrier_hz, onclick: () => set(b.carrier_hz) }, b.label));
    const input = numInput(now() / GHZ, { min: f.min / GHZ, max: f.max / GHZ, step: 'any', onChange: v => set(Math.round(v * GHZ)) }), wave = h('span', { class: 'mini cr-wave', title: 'Wavelength' }); show();
    return [bands.length ? h('div', { class: 'chips-b cr-bands' }, ...chips) : null, input, h('span', { class: 'mini' }, 'GHz'), wave].filter(Boolean);
  },
  says: v => h('div', { class: 'cr-say' }, h('div', { class: 'fd-say cr-what' }, whatOf(v)), h('div', { class: 'cr-told' }), (B.options.materials || []).length ? h('button', { class: 'quiet', onclick: openMaterials }, 'Material data by band') : null),
});
// Told by the engine about the carrier, beside it as in "What it takes": in one line, the whole of it when the pointer rests there. While the engine counts, the
// lines of the choice before stay there pale.
export function carrierTold({ told, current }) {
  const at = document.querySelector('.cr-told'); if (!at) return;
  const now = !!current(); at.classList.toggle('old', !now); if (!now && at.childNodes.length) return;
  at.replaceChildren(...((told && told.advice) || []).filter(a => a.fields.includes('system.carrier_hz')).map(a => h('div', { class: 'fd-say risky', title: a.text }, h('b', {}, 'Risky: '), a.text.replace(/^Carrier: /, '').replace(/ \([^()]*\)/g, ''))));
}

// ------------------------------------------------------------------------------------------- the mesh
// Full adds what is about as large as a wave, for which rays are not made. The delay spread is that of our own test.
const REVEAL_M = 0.12;
export const detailSays = () => {
  const l = wavelength(B.draft.value('system.carrier_hz')), n = REVEAL_M / l;
  return h('div', { class: 'fd-say dt-say' }, `λ is ${lengthText(l)}. Full adds window reveals ${lengthText(REVEAL_M)} or ${fmt(n, n < 10 ? 1 : 0)} λ deep, but rays need faces much larger than λ. In our test at 3.5 GHz it doubled the delay spread in line of sight, 33 to 66 ns.`);
};

// ------------------------------------------------------------------------------------------- the materials of the bands
let win = null, shows = 'values';
const close = () => { if (win) win.remove(); win = null; };
document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
const num = v => v === null || v === undefined ? '—' : v >= 1e4 ? v.toExponential(0).replace('e+', 'e') : String(+v.toPrecision(3)).replace('-', '−');
// Of a material in a band: its permittivity and conductivity, or the share S of the field that it scatters, each with its kind and source.
const VIEWS = { values: ['Permittivity, conductivity', v => v, v => `${num(v.eps_r)}, ${num(v.sigma)} S/m`], scattering: ['Scattering', v => v.scattering, s => `S ${num(s.S)}`] };
function openMaterials() {
  close(); const { bands = [], materials, material_sources: about = {} } = B.options, now = B.draft.value('system.carrier_hz'), [, part, text] = VIEWS[shows], on = b => same(b.carrier_hz, now) ? ' on' : '';
  const of = (m, b) => (m.bands[b.id] && part(m.bands[b.id])) || null, sources = [...new Set(materials.flatMap(m => bands.map(b => (of(m, b) || {}).source)).filter(Boolean))];
  const cell = (m, b) => { const v = of(m, b); return h('td', { class: 'mt-v' + on(b), title: (m.bands[b.id] || {}).note || null }, ...(v ? [h('div', { class: 'mono' }, text(v)), h('div', { class: `mt-kind ${v.kind}` }, v.kind, v.source ? h('sup', {}, String(sources.indexOf(v.source) + 1)) : '')] : ['—'])); };
  const source = id => { const s = about[id]; return h('li', {}, ...(s ? [s.url ? h('a', { href: s.url, target: '_blank', rel: 'noopener' }, s.title) : s.title, `, ${[s.year, s.where].filter(Boolean).join(', ')}${s.read === 'abstract only' ? '. Only the abstract was read' : ''}`] : [id])); };
  win = h('div', { class: 'window', onclick: e => { if (e.target === win) close(); } }, h('div', { class: 'card window-card mt-card' },
    h('div', { class: 'card-head' }, h('span', { class: 'label' }, 'Materials'), pillsEl(Object.entries(VIEWS).map(([k, [label]]) => [k, label]), shows, k => { shows = k; openMaterials(); }), h('span', { class: 'spacer' }), h('button', { class: 'btn-round sm', title: 'Close (Esc)', onclick: close, html: '<svg viewBox="0 0 16 16"><path d="m4 4 8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.3"/></svg>' })),
    h('div', { class: 'card-body mt-body' }, h('table', { class: 'mt' }, h('thead', {}, h('tr', {}, h('th'), ...bands.map(b => h('th', { class: on(b).trim() }, b.label || hz(b.carrier_hz))))), h('tbody', {}, ...materials.map(m => h('tr', {}, h('th', {}, m.label), ...bands.map(b => cell(m, b)))))),
      h('ol', { class: 'mt-src' }, ...sources.map(source)))));
  document.body.append(win);
}
