// Step "Mechanisms": how waves may get from a station to a user, and what stands in their way. A switch decides for the whole
// run (Draft.turn): what is off is in none of its passes. The texts say what each adds and costs; they are the engine's.
import { h } from './util.js';
import { POL_TEXT } from './antenna.js';
import { pillsEl, toggle } from './controls.js';
import { setAt } from './jobfields.js';
import { waysInWords } from './draft.js';
import { advancedSettings, fieldRows, note } from './benchrows.js';
import { changed, redraw } from './bench.js';

// Each with the field that explains it, and what is chosen with it while it is on.
const WAYS = [['los', 'pass1.los', []], ['specular_reflection', 'pass1.specular_reflection', []], ['diffraction', 'pass1.diffraction', []],
  ['diffuse_reflection', 'pass2.diffuse_reflection', ['system.panel.polarization']], ['refraction', 'pass3.refraction', ['pass3.transmit_entries']]];

export const ways = {
  id: 'ways', title: '4  Mechanisms',
  sum: ({ draft: d }) => waysInWords(d),
  body: ({ draft: d }) => [h('div', { 'data-path': 'pass1' }, note('How waves may get from a station to a user. What is off is nowhere in the run.'), h('div', { class: 'fd-wrong' })),
    ...WAYS.map(([way, path, more]) => wayRow(d, way, d.fields.get(path), more)), h('div', { class: 'label fd-group' }, 'In the way'), crownsRow(d), ...fieldRows(['blockage']),
    ...(d.kind === 'static' ? [note('A still scene has no people or cars.')] : []), ...advancedSettings('ways')],
};

function wayRow(d, way, f, more) {
  const on = d.has(way), set = v => { d.turn(way, v); changed(); redraw(); };
  return h('div', { class: 'wy', 'data-path': f.path.split('.')[0] }, toggle(on, set), h('div', {}, h('b', { onclick: () => set(!on) }, f.label),
    h('div', { class: 'fd-say' }, f.what), !on && f.risk ? h('div', { class: 'fd-say risky' }, f.risk) : null, h('div', { class: 'fd-wrong' }), ...(on ? fieldRows(more, { 'system.panel.polarization': { words: POL_TEXT } }) : [])));
}

// Tree crowns are one choice for the user: not counted, in leaf, or bare branches.
function crownsRow(d) {
  const model = d.fields.get('foliage.model'), season = d.fields.get('foliage.season'), now = d.settings.foliage ? d.value('foliage.season') : 'none';
  const set = v => { if (v === 'none') delete d.settings.foliage; else { setAt(d.settings, 'foliage.model', model.choices[0]); setAt(d.settings, 'foliage.season', v); } changed(); redraw(); };
  return h('div', { class: 'fd-row wide', 'data-path': 'foliage' }, h('span', { class: 'fd-l' }, model.label), h('div', { class: 'fd-c' }, pillsEl([['none', 'not counted'], ...season.choices.map((c, i) => [c, season.words[i]])], now, set)),
    h('div', {}, h('div', { class: 'fd-say' }, [model.what, now === 'none' ? model.risk : now === 'bare' ? season.risk : ''].filter(Boolean).join(' '))), h('div', { class: 'fd-wrong' }));
}
