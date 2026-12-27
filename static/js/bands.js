// The carrier in Simulation: the bands that the engine offers, or any other frequency, with its wavelength; and what the mesh detail means at that
// wavelength. The bands and the warnings are the engine's. The materials of the bands are in materials.js.
import { fmt, h } from './util.js';
import { numInput } from './controls.js';
import { B } from './bench.js';
import { openMaterials } from './materials.js';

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
  says: v => h('div', { class: 'cr-say' }, h('div', { class: 'fd-say cr-what' }, whatOf(v)), h('div', { class: 'cr-told' }), (B.options.materials || []).length ? h('button', { class: 'quiet', onclick: () => openMaterials() }, 'Material data by band') : null),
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
