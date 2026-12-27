// The steps of Simulation: for each its title, one line that sums it up while it is closed, and its content. The
// content is built again after every choice; what is dragged in the scene goes through bench.js.
//
// The page holds what shapes the paths. Panel, bandwidth and the user's antenna are put on after a run, in Explore and Export.
// Users and movement have a file of their own (benchusers.js). Which field of a job stands in which step, by hand or under "Advanced settings", is listed in jobfields.js.
import { fmt, h } from './util.js';
import { numInput, pillsEl } from './controls.js';
import { advancedSettings, fieldRows, mini, note, row } from './benchrows.js';
import { B, changed, newDraft, drawScene, hours, loadWorld, redraw, startAdding } from './bench.js';
import { carrierField, carrierTold, detailSays } from './bands.js';
import { changesText, openMaterials } from './materials.js';
import { users } from './benchusers.js';
import { ways } from './waysview.js';
import { tryBody, trySum } from './trialview.js';
import { saveStep } from './runview.js';

// ------------------------------------------------------------------------------------------- 1 scene
const materialsField = { label: 'Materials', between: () => [h('span', { class: 'mini mt-sum' }, changesText()), h('button', { class: 'btn-text', onclick: () => openMaterials() }, 'Change…')],
  says: () => h('div', { class: 'fd-say' }, 'Permittivity, conductivity, thickness and scattering of every surface.') };
const scene = {
  id: 'scene', title: '1  Scene',
  sum: ({ draft: d }) => `${d.kind === 'tracked' ? 'moving world' : 'still scene'}, ${d.settings.scene.version}`,
  body: ({ draft: d }) => [
    row('Kind', pillsEl([['tracked', 'Moving world'], ['static', 'Still scene']], d.kind, k => { B.draft = newDraft(k, { name: d.name, note: d.note }); B.picked = null; B.trial = null; B.house = null; loadWorld(); changed(); redraw(); })),
    note(d.kind === 'tracked' ? 'People and vehicles move, and every path is followed over time.' : 'Users at fixed positions, at one instant.'),
    ...fieldRows(['scene.detail', 'scene.clutter', 'material_overrides'], { 'scene.detail': { says: detailSays }, material_overrides: materialsField }), ...advancedSettings('scene')],
};

// ------------------------------------------------------------------------------------------- 2 stations
const stations = {
  id: 'stations', title: '2  Stations', told: carrierTold,
  sum: ({ draft: d }) => `${d.stations.filter(s => s.on).map(s => s.name + (s.sectors > 1 ? ` ×${s.sectors}` : '') + (d.changed(s) ? '*' : '')).join(', ')} · ${fmt(d.settings.system.carrier_hz / 1e9, 2)} GHz`,
  body: ({ draft: d }) => [
    h('div', { class: 'st-list', 'data-path': 'stations' }, ...d.stations.map(s => stationRow(d, s)), h('div', { class: 'fd-wrong' })),
    h('div', { class: 'xp-tools' }, ...adding()), note('Tick a station here, or drag and turn it on the map.'),
    ...fieldRows(['system.carrier_hz'], { 'system.carrier_hz': carrierField() }), note('Panel, bandwidth and user antenna are chosen after the run, in Explore and Export.')],
};
function stationRow(d, s) {
  const open = B.picked === s.name, tick = h('input', { type: 'checkbox', class: 'ck', title: 'Take part' });
  tick.checked = s.on; tick.onchange = () => { s.on = tick.checked; changed(); redraw(); };
  const head = h('div', { class: 'st-row' + (open ? ' on' : ''), onclick: e => { if (e.target !== tick) { B.picked = open ? null : s.name; redraw(); } } }, tick, h('b', {}, s.name),
    h('span', { class: 'mono' }, `${fmt(s.position[0], 1)}, ${fmt(s.position[1], 1)}`), h('span', { class: 'mono' }, `${fmt(s.position[2], 1)} m`), h('span', { class: 'mono' }, `${fmt(s.azimuth_deg, 0)}°`), h('span', { class: 'tag' }, s.sectors > 1 ? `${s.sectors} sectors` : !s.home ? 'new' : d.changed(s) ? 'moved' : ''));
  if (!open) return head;
  const num = (get, set, o) => { const i = numInput(+get().toFixed(2), { step: 'any', ...o, onChange: v => { set(v); changed(); drawScene(); } }); i.dataset.now = ''; i._now = () => +get().toFixed(2); return i; };
  const at = k => num(() => s.position[k], v => { s.position[k] = v; }, k === 2 ? { min: 1, max: 200 } : {});
  const name = h('input', { class: 'input sm', value: s.name, style: { width: '70px' } });
  name.onchange = () => { const n = name.value.trim(); if (/^[\w-]+$/.test(n) && d.free(n, s.sectors, s)) { s.name = n; B.picked = n; changed(); redraw(); } else name.value = s.name; };
  return h('div', { class: 'st-open' }, head, s.home ? null : row('Name', name), row('Place', at(0), at(1), mini('height'), at(2), mini('m')),
    row('Direction', num(() => s.azimuth_deg, v => { s.azimuth_deg = v; }, { min: -180, max: 360 }), mini(s.sectors > 1 ? '° sector 1' : '° azimuth'), num(() => s.downtilt_deg, v => { s.downtilt_deg = v; }, { min: -90, max: 90 }), mini('° down')),
    h('div', { class: 'xp-tools' }, s.home ? h('button', { class: 'btn-text sm', disabled: !d.changed(s), onclick: () => { d.resetStation(s); changed(); redraw(); } }, 'Back to the layout') : h('button', { class: 'btn-text sm', onclick: () => { d.removeStation(s.name); B.picked = null; changed(); redraw(); } }, 'Remove'), mini(s.sectors > 1 ? `Sectors 2 and 3 look ${360 / s.sectors}° and ${720 / s.sectors}° further. 0° is east.` : 'Azimuth 0° is east, 90° north.')));
}
// ------------------------------------------------------------------------------------------- 5 and 6
const trial = { id: 'try', title: '5  Try one instant', sum: trySum, body: tryBody };
const cost = {
  id: 'cost', title: '6  Accuracy and cost',
  sum: ({ draft: d, told, current }) => [d.kind === 'tracked' ? `launch every ${d.settings.discovery_ms} ms, step ${d.settings.solve_ms} ms` : '', told && told.estimate ? (current() ? hours(told.estimate.seconds) : '…') : ''].filter(Boolean).join(' · '),
  body: ({ draft: d }) => {
    // The job counts launches, the page repeats: one launch is none repeated.
    const repeat = change => [mini('while it finds new paths, at most'), numInput(d.value('launch_max') - 1, { min: 0, max: d.fields.get('launch_max').max - 1, onChange: n => change(Math.round(n) + 1) }), mini('times')];
    return [...fieldRows(['discovery_ms', 'launch_max', 'user_launches', 'solve_ms', ...['pass1', 'pass2', 'pass3'].flatMap(p => [`${p}.samples_per_src`, `${p}.max_depth`])],
      { discovery_ms: { stops: () => d.launchTimes(), fit: () => { d.window = d.window; } }, launch_max: { label: 'Repeat a launch', between: repeat, says: 'With other rays, where the last launch still found much that is new. Up to 3 times misses a quarter less power than never, for 1.4 times the launching time.' }, solve_ms: { stops: () => d.timeSteps() } }), ...advancedSettings('cost')];
  },
};

// Placed by one click on the map each: the sites that the engine offers, or a plain station.
const adding = () => (B.options.site_presets || [{ label: 'Station', what: '', source: '' }]).map(p => h('button', { class: 'btn-text sm', title: [p.what, p.source].filter(Boolean).join('\n') || null, onclick: () => startAdding('station', p) }, `+ ${p.label}`));

export const STEPS = [scene, stations, users, ways, trial, cost, saveStep];
