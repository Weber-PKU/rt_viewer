// What the steps of Simulation are built from: rows of controls for fields of the job, and the folded "Advanced settings" of a
// step with the fields that jobfields.js lists for it.
import { h, more } from './util.js';
import { fieldRow } from './fields.js';
import { ADVANCED, setAt } from './jobfields.js';
import { B, changed, fresh, redraw } from './bench.js';

export const row = (label, ...els) => h('div', { class: 'fd-row' }, h('span', { class: 'fd-l' }, label), h('div', { class: 'fd-c' }, ...els));
export const mini = t => h('span', { class: 'mini' }, t);
export const note = (...t) => h('div', { class: 'note' }, ...t);

// Whether a field matters in this draft: its pass is made, there are tree crowns, and the mechanism it is about is on.
function matters(d, path) {
  const whole = path.split('.')[0];
  if (/^(pass[23]|foliage|buildings)$/.test(whole) && !d.settings[whole]) return false;
  return /edge_diffraction|lit_region|diffraction_sampling/.test(path) ? d.has('diffraction') : /suffixes/.test(path) ? d.settings[whole].specular_reflection : true;
}
// Rows for these fields, as far as they are of this kind of simulation and matter. how: {path: options of
// fieldRow, and fit(), which makes the rest fit a value that was picked with the slider}
export function fieldRows(paths, how = {}) {
  const d = B.draft, known = new Set(d.fields.of(d.kind).map(f => f.path));
  return paths.filter(p => known.has(p) && matters(d, p)).map(p => {
    const el = fieldRow(d.fields.get(p), d.value(p), (v, picked) => { setAt(d.settings, p, v); if (picked && how[p]?.fit) how[p].fit(); changed(); if (/^(scene|pass2\.specular_reflection)/.test(p)) redraw(); }, how[p]);
    el.classList.add('wide');
    return el;
  });
}
// The fields that few need, folded away, in groups by what they concern.
export function advancedSettings(step) {
  const d = B.draft, base = fresh(), groups = Object.entries(ADVANCED[step] || {}).map(([name, paths]) => [name, fieldRows(paths)]).filter(([, rows]) => rows.length);
  const paths = groups.flatMap(([, rows]) => rows.map(r => r.dataset.path)), own = paths.filter(p => d.shared(p, base) && JSON.stringify(d.value(p)) !== JSON.stringify(base.value(p))).length;
  return paths.length ? [more(`bench-${step}`, `Advanced settings (${paths.length})${own ? `, ${own} changed` : ''}`, ...groups.flatMap(([name, rows]) => [name ? h('div', { class: 'label fd-group' }, name) : null, ...rows]).filter(Boolean))] : [];
}
