// The materials in Simulation: what the library says of each in every band, with its source, and the values that this simulation takes in their place.
// A changed material stands in the draft as in the job file (material_overrides), and a set of them can be kept under a name for every project. Whether
// the values can be used is the engine's to say. No request here but for the kept sets.
import { h, hz } from './util.js';
import { numInput, pillsEl } from './controls.js';
import { S, get, postJson } from './state.js';
import { B, changed, redraw } from './bench.js';

const same = (a, b) => Math.abs(a - b) < 1e-6 * Math.abs(b), clone = o => JSON.parse(JSON.stringify(o));
const num = v => v === null || v === undefined ? '—' : v >= 1e4 ? v.toExponential(v / 10 ** Math.floor(Math.log10(v)) % 1 ? 1 : 0).replace('e+', 'e') : String(+v.toPrecision(3)).replace('-', '−');

// ------------------------------------------------------------------------------------------- what this simulation takes
const carrier = () => B.draft.value('system.carrier_hz');
export const changes = () => B.draft.settings.material_overrides || {};
const nameOf = id => ((B.options.materials || []).find(m => m.id === id) || { label: id.replace(/_/g, ' ') }).label;
// "library values", "brick wall and lawn ground changed", "5 materials changed"
export function changesText() {
  const n = Object.keys(changes()).map(nameOf);
  return !n.length ? 'as in the library' : n.length < 3 ? `${n.join(' and ')} changed` : `${n.length} changed`;
}
// The library's values of a material at the carrier: those of the nearest band.
export function libraryAt(m, carrierHz, bands) {
  const near = bands.filter(b => m.bands[b.id]).reduce((a, b) => !a || Math.abs(Math.log(b.carrier_hz / carrierHz)) < Math.abs(Math.log(a.carrier_hz / carrierHz)) ? b : a, null), v = m.bands[near.id];
  return { eps_r: v.eps_r, sigma: v.sigma, thickness_m: v.thickness_m, S: v.scattering.S, whole: v.scattering.whole };
}
// What a job with this entry of material_overrides takes at the carrier; null where it is written in a way that only the engine works out.
export function valuesOf(own, lib, carrierHz) {
  const law = own && own.model && own.model.law, f = carrierHz / 1e9, model = !(own && own.model);
  return { eps_r: law ? law[0] * f ** law[1] : model ? lib.eps_r : null, sigma: law ? law[2] * f ** law[3] : model ? lib.sigma : null,
    thickness_m: (own && (own.rt_thickness_m ?? own.thickness_m)) ?? lib.thickness_m, S: own && own.scattering ? own.scattering.S ?? 0 : lib.S };
}
// The entry with one value changed. A property replaces the whole of the library's, so what goes with it is written as well: scattering keeps its pattern,
// and permittivity, conductivity and thickness come together, because the sheet that stands for a glazing has all three.
export function withValue(own, lib, carrierHz, key, value) {
  const out = own ? clone(own) : {};
  if (key === 'S') return { ...out, scattering: { ...(out.scattering || lib.whole), S: value } };
  const v = { ...valuesOf(own, lib, carrierHz), [key]: value };
  return { ...out, model: { law: [v.eps_r ?? lib.eps_r, 0, v.sigma ?? lib.sigma, 0] }, thickness_m: v.thickness_m, rt_thickness_m: v.thickness_m };
}
function put(all) {
  const s = B.draft.settings; if (Object.keys(all).length) s.material_overrides = all; else delete s.material_overrides;
  changed(); redraw();
}

// ------------------------------------------------------------------------------------------- the kept sets
let sets = [], seen = 0, wrong = '';
const take = r => { if (r.at > seen) { seen = r.at; sets = r.own; } };
const text = o => JSON.stringify(o, (_, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1)) : v);
const isNow = x => !x.problem && text(x.materials) === text(changes());
async function ask(what, body) { wrong = ''; try { take(await (what ? postJson(`/api/materials/${what}`, body) : get('/api/materials'))); } catch (e) { wrong = e.message; } if (win) draw(); }

// ------------------------------------------------------------------------------------------- the window
const VIEWS = { values: ['Permittivity, conductivity', v => v, v => `${num(v.eps_r)}, ${num(v.sigma)} S/m`], scattering: ['Scattering', v => v.scattering, s => `S ${num(s.S)}`] };
const EDIT = [['eps_r', 'Permittivity', '', { min: 1, max: 1000 }, 1], ['sigma', 'Conductivity', 'S/m', { min: 0, max: 1e8 }, 1], ['thickness_m', 'Thickness', 'mm', { min: 0.001, max: 1e4 }, 1000], ['S', 'Scattering S', '', { min: 0, max: 1 }, 1]];
let win = null, shows = 'values', open = null, naming = null;
const close = () => { if (win) win.remove(); win = null; naming = null; };
document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
const button = (label, title, onclick) => h('button', { class: 'btn-text', title, onclick }, label);

export function openMaterials(id = null) { close(); open = id; wrong = ''; win = h('div', { class: 'window', onclick: e => { if (e.target === win) close(); } }); document.body.append(win); draw(); ask(null); }
function draw() {
  const at = (win.querySelector('.mt-body') || {}).scrollTop || 0;
  win.replaceChildren(h('div', { class: 'card window-card mt-card' },
    h('div', { class: 'card-head' }, h('span', { class: 'label' }, 'Materials'), pillsEl(Object.entries(VIEWS).map(([k, [label]]) => [k, label]), shows, k => { shows = k; draw(); }), h('span', { class: 'spacer' }), h('button', { class: 'btn-round sm', title: 'Close (Esc)', onclick: close, html: '<svg viewBox="0 0 16 16"><path d="m4 4 8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.3"/></svg>' })),
    h('div', { class: 'card-body mt-body' }, h('div', { class: 'note' }, 'Click a material to change it for this simulation. Finished runs keep the values they were traced with.'), mine(), libraryLine(), table())));
  win.querySelector('.mt-body').scrollTop = at;
}
// Said where the draft takes another library than the one in the table, which is the newest.
function libraryLine() {
  const d = B.draft, newest = d.fields.get('library_version').default, own = d.value('library_version');
  return own !== newest ? h('div', { class: 'note warn mt-own' }, `These are the values of library ${newest}. This draft uses library ${own}.`) : null;
}
// The kept sets: one is taken by choosing it, and the changes of this simulation are kept under a name.
function mine() {
  const any = Object.keys(changes()).length > 0, now = any ? sets.find(isNow) : null;
  if (naming !== null) {
    const i = h('input', { class: 'input sm mt-name', value: naming, placeholder: 'Name', maxlength: 60 }), there = () => sets.some(x => x.name === i.value.trim().replace(/\s+/g, ' '));
    const keep = h('button', { class: 'btn-text', onclick: async () => { const name = i.value; if (!name.trim()) return; const replace = there(); naming = null; await ask('save', { name, materials: changes(), carrier_hz: carrier(), replace }); if (wrong) { naming = name; draw(); } } }, 'Keep'), word = () => { keep.textContent = there() ? 'Replace' : 'Keep'; };
    i.oninput = word; i.onkeydown = e => { if (e.key === 'Enter') keep.click(); if (e.key === 'Escape') { e.stopPropagation(); naming = null; draw(); } }; word(); setTimeout(() => i.focus());
    return h('div', { class: 'mt-mine' }, i, keep, button('Cancel', '', () => { naming = null; wrong = ''; draw(); }), wrong ? h('span', { class: 'mt-wrong' }, wrong) : null);
  }
  const chip = x => h('button', { class: 'chip-b' + (x === now ? ' on' : ''), disabled: !!x.problem, title: x.problem || `${Object.keys(x.materials).map(nameOf).join(', ')}. Made at ${hz(x.carrier_hz)}`, onclick: () => { put(clone(x.materials)); draw(); } }, x.name);
  const drop = x => h('button', { class: 'mt-drop', title: `Delete ${x.name}`, onclick: () => ask('delete', { name: x.name, rev: x.rev }) }, '×');
  return h('div', { class: 'mt-mine' }, ...(sets.length ? [h('span', { class: 'mini' }, 'My materials'), ...sets.map(x => h('span', { class: 'mt-set' }, chip(x), S.readOnly ? null : drop(x)))] : []), h('span', { class: 'spacer' }),
    any && !now && !S.readOnly ? button('Keep as…', 'Save these changes under a name, for every project', () => { naming = ''; draw(); }) : null, any ? button('All as in the library', 'Undo every change', () => { put({}); draw(); }) : null,
    wrong ? h('span', { class: 'mt-wrong' }, wrong) : null, now && !same(now.carrier_hz, carrier()) ? h('div', { class: 'note warn' }, `“${now.name}” was made at ${hz(now.carrier_hz)}, and this simulation is at ${hz(carrier())}.`) : null);
}
function table() {
  const { bands = [], materials, material_sources: about = {} } = B.options, now = carrier(), [, part, say] = VIEWS[shows], on = b => same(b.carrier_hz, now) ? ' on' : '';
  const of = (m, b) => (m.bands[b.id] && part(m.bands[b.id])) || null, sources = [...new Set(materials.flatMap(m => bands.map(b => (of(m, b) || {}).source)).filter(Boolean))];
  // One sheet stands for the layers of a glazing, fitted anew in every band: that alone changes its thickness, and it explains its values.
  const fitted = m => shows === 'values' && new Set(Object.values(m.bands).map(v => v.thickness_m)).size > 1;
  const cell = (m, b) => { const v = of(m, b); return h('td', { class: 'mt-v' + on(b), title: (v && v.note) || null }, ...(v ? [h('div', { class: 'mono' }, say(v)), h('div', { class: `mt-kind ${v.kind}` }, v.kind, v.source ? h('sup', {}, String(sources.indexOf(v.source) + 1)) : '')] : ['—'])); };
  const source = id => { const s = about[id]; return h('li', {}, ...(s ? [s.url ? h('a', { href: s.url, target: '_blank', rel: 'noopener' }, s.title) : s.title, `, ${[s.year, s.where].filter(Boolean).join(', ')}${s.read === 'abstract only' ? '. Only the abstract was read' : ''}`] : [id])); };
  const words = m => { const own = changes()[m.id], v = valuesOf(own, libraryAt(m, now, bands), now); return !own ? [h('div', { class: 'mt-kind' }, 'library')] : [h('div', { class: 'mono' }, shows === 'scattering' ? `S ${num(v.S)}` : v.eps_r === null ? 'as in the job' : say(v)), h('div', { class: 'mt-kind own' }, 'changed')]; };
  const rows = m => { const mineCell = h('td', { class: 'mt-now' }, ...words(m)); return [h('tr', { class: 'mt-row' + (open === m.id ? ' open' : ''), onclick: () => { open = open === m.id ? null : m.id; draw(); } }, h('th', {}, m.label, fitted(m) ? h('div', { class: 'mt-kind', title: 'Rays meet one sheet. Its permittivity, conductivity and thickness are chosen in each band so that it reflects like the glazing' }, 'one sheet that reflects like the glazing') : null), mineCell, ...bands.map(b => cell(m, b))), open === m.id ? h('tr', { class: 'mt-edit' }, h('td', { colspan: bands.length + 2 }, editor(m, bands, () => mineCell.replaceChildren(...words(m))))) : null]; };
  return h('div', {}, h('table', { class: 'mt' }, h('thead', {}, h('tr', {}, h('th'), h('th', { class: 'mt-now' }, 'This simulation'), ...bands.map(b => h('th', { class: on(b).trim() }, b.label || hz(b.carrier_hz))))), h('tbody', {}, ...materials.flatMap(rows).filter(Boolean))), h('ol', { class: 'mt-src' }, ...sources.map(source)));
}
// The four values of one material, the library's where nothing is changed.
function editor(m, bands, told) {
  const lib = libraryAt(m, carrier(), bands), own = () => changes()[m.id], back = button('As in the library', 'Undo the changes of this material', () => { const all = clone(changes()); delete all[m.id]; put(all); draw(); });
  const strip = mine;                                            // the line of kept sets says whether these changes have a name
  const field = ([key, label, unit, limits, k]) => {
    const v = valuesOf(own(), lib, carrier())[key], shown = x => x === null ? '' : +(x * k).toPrecision(6);
    return h('label', { class: 'mt-field' }, h('span', { class: 'mini' }, label), h('span', {}, numInput(shown(v), { ...limits, step: 'any', onChange: x => { put({ ...changes(), [m.id]: withValue(own(), lib, carrier(), key, x / k) }); told(); back.hidden = false; win.querySelector('.mt-mine').replaceWith(strip()); } }), unit ? h('span', { class: 'mini' }, ` ${unit}`) : null));
  };
  back.hidden = !own();
  return h('div', { class: 'mt-fields', onclick: e => e.stopPropagation() }, ...EDIT.map(field), back, h('div', { class: 'mini mt-hint' }, 'Permittivity, conductivity and thickness hold at every carrier once you change one of them. S is the share of the field that scatters.'));
}
