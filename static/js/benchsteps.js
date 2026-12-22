// The steps of Simulation: for each its title, one line that sums it up while it is closed, and its content. The
// content is built again after every choice; what is dragged in the scene goes through bench.js.
//
// The page holds what shapes the paths. Panel, bandwidth and the user's antenna are put on after a run, in Explore and Export.
// Which field of a job stands in which step, by hand or under "Advanced settings", is listed in jobfields.js.
import { fmt, fmtInt, h } from './util.js';
import { numInput, pillsEl, selectEl } from './controls.js';
import { advancedSettings, fieldRows, mini, note, row } from './benchrows.js';
import { B, changed, newDraft, drawScene, hours, loadWorld, redraw, startAdding } from './bench.js';
import { ways } from './waysview.js';
import { tryBody, trySum } from './trialview.js';
import { saveStep } from './runview.js';
import { followBody } from './progressview.js';

// ------------------------------------------------------------------------------------------- 1 scene
const scene = {
  id: 'scene', title: '1  Scene',
  sum: ({ draft: d }) => `${d.kind === 'tracked' ? 'moving world' : 'still scene'}, ${d.settings.scene.version}`,
  body: ({ draft: d }) => [
    row('Kind', pillsEl([['tracked', 'Moving world'], ['static', 'Still scene']], d.kind, k => { B.draft = newDraft(k, { name: d.name, note: d.note }); B.picked = null; B.trial = null; loadWorld(); changed(); redraw(); })),
    note(d.kind === 'tracked' ? 'People and vehicles move, and every path is followed over time.' : 'Users at fixed positions, at one instant.'),
    ...fieldRows(['scene.detail', 'scene.clutter']), ...advancedSettings('scene')],
};

// ------------------------------------------------------------------------------------------- 2 stations
const stations = {
  id: 'stations', title: '2  Stations',
  sum: ({ draft: d }) => `${d.stations.filter(s => s.on).map(s => s.name + (d.changed(s) ? '*' : '')).join(', ')} · ${fmt(d.settings.system.carrier_hz / 1e9, 2)} GHz`,
  body: ({ draft: d }) => [
    h('div', { class: 'st-list', 'data-path': 'stations' }, ...d.stations.map(s => stationRow(d, s)), h('div', { class: 'fd-wrong' })),
    h('div', { class: 'xp-tools' }, h('button', { class: 'btn-text sm', onclick: () => startAdding('station') }, 'Add a station'), note('Tick a station here, or drag and turn it on the map.')),
    ...fieldRows(['system.carrier_hz']), note('Panel, bandwidth and user antenna are chosen after the run, in Explore and Export.')],
};
function stationRow(d, s) {
  const open = B.picked === s.name, tick = h('input', { type: 'checkbox', class: 'ck', title: 'Take part' });
  tick.checked = s.on; tick.onchange = () => { s.on = tick.checked; changed(); redraw(); };
  const head = h('div', { class: 'st-row' + (open ? ' on' : ''), onclick: e => { if (e.target !== tick) { B.picked = open ? null : s.name; redraw(); } } }, tick, h('b', {}, s.name),
    h('span', { class: 'mono' }, `${fmt(s.position[0], 1)}, ${fmt(s.position[1], 1)}`), h('span', { class: 'mono' }, `${fmt(s.position[2], 1)} m`), h('span', { class: 'mono' }, `${fmt(s.azimuth_deg, 0)}°`), h('span', { class: 'tag' }, !s.home ? 'new' : d.changed(s) ? 'moved' : ''));
  if (!open) return head;
  const num = (get, set, o) => { const i = numInput(+get().toFixed(2), { step: 'any', ...o, onChange: v => { set(v); changed(); drawScene(); } }); i.dataset.now = ''; i._now = () => +get().toFixed(2); return i; };
  const at = k => num(() => s.position[k], v => { s.position[k] = v; }, k === 2 ? { min: 1, max: 200 } : {});
  const name = h('input', { class: 'input sm', value: s.name, style: { width: '70px' } });
  name.onchange = () => { const n = name.value.trim(); if (/^[\w-]+$/.test(n) && !d.station(n)) { s.name = n; B.picked = n; changed(); redraw(); } else name.value = s.name; };
  return h('div', { class: 'st-open' }, head, s.home ? null : row('Name', name), row('Place', at(0), at(1), mini('height'), at(2), mini('m')),
    row('Direction', num(() => s.azimuth_deg, v => { s.azimuth_deg = v; }, { min: -180, max: 360 }), mini('° azimuth'), num(() => s.downtilt_deg, v => { s.downtilt_deg = v; }, { min: -90, max: 90 }), mini('° down')),
    h('div', { class: 'xp-tools' }, s.home ? h('button', { class: 'btn-text sm', disabled: !d.changed(s), onclick: () => { d.resetStation(s); changed(); redraw(); } }, 'Back to the layout') : h('button', { class: 'btn-text sm', onclick: () => { d.removeStation(s.name); B.picked = null; changed(); redraw(); } }, 'Remove'), mini('Azimuth 0° is east, 90° north.')));
}
// ------------------------------------------------------------------------------------------- 3 users and movement
const users = {
  id: 'users', title: '3  Users and movement',
  sum: ({ draft: d, told }) => d.kind === 'tracked' ? `${d.world.id}, ${fmt((d.window[1] - d.window[0]) / 1000, 1)} s, ${d.users.size} of ${d.world.users.length} users` : d.points ? `${d.points.length} placed by hand` : `${told && told.users ? fmtInt(told.users.length) : ''} from ${d.file.file.split('/').pop()}`,
  body: ({ draft: d }) => d.kind === 'tracked' ? movingBody(d) : stillBody(d),
};
// A row that takes the engine's messages about a field.
const placed = (path, el) => { el.dataset.path = path; el.append(h('div', { class: 'fd-wrong' })); return el; };
function movingBody(d) {
  const w = d.world, sec = k => numInput(d.window[k] / 1000, { min: 0, max: w.duration_ms / 1000, step: 'any', onChange: v => { const x = [...d.window]; x[k] = v * 1000; if (x[1] > x[0]) d.window = x; changed(); redraw(); } });
  const chip = u => h('button', { class: 'chip-b' + (d.users.has(u) ? ' on' : ''), onclick: () => { if (!d.users.delete(u)) d.users.add(u); changed(); redraw(); } }, String(u));
  const all = on => () => { d.users = new Set(on ? w.users : []); changed(); redraw(); };
  return [placed('world.id', row('World', selectEl(B.options.worlds.map(x => [x.id, `${x.id} · ${fmt((x.duration_ms || 0) / 1000, 0)} s`]), w.id, id => { d.setWorld(id); loadWorld(); changed(); }))),
    note(Object.entries(w.bodies || {}).map(([k, n]) => `${n} ${k}`).join(', ') || 'no bodies'),
    placed('window.stop_ms', row('Time', sec(0), mini('to'), sec(1), mini('s'), h('button', { class: 'btn-text sm', onclick: () => { d.window = [0, w.duration_ms]; changed(); redraw(); } }, 'Whole world'))),
    placed('ues', row('Users', h('div', { class: 'chips-b' }, ...w.users.map(chip), h('button', { class: 'btn-text sm', onclick: all(true) }, 'All'), h('button', { class: 'btn-text sm', onclick: all(false) }, 'None')))),
    note('Click users on the map to take them or leave them out. The violet line is the way they go in the chosen time.'), ...advancedSettings('users')];
}
function stillBody(d) {
  const hand = !!d.points;
  return [row('Users', pillsEl([['file', 'From a file'], ['hand', 'Placed by hand']], hand ? 'hand' : 'file', v => { d.points = v === 'hand' ? [] : null; if (v === 'hand') { for (const s of d.stations) s.on = true; startAdding('user'); } changed(); redraw(); })),
    ...(hand ? [row('Height', numInput(B.height, { min: 0.1, max: 100, step: 0.1, onChange: v => { B.height = v; } }), mini('m above the ground or roof')),
      placed('points', row('Placed', mini(`${d.points.length} users`), h('button', { class: 'btn-text sm', onclick: () => startAdding('user') }, 'Place more'), h('button', { class: 'btn-text sm', disabled: !d.points.length, onclick: () => { d.points.pop(); changed(); redraw(); } }, 'Remove the last')))]
      : [placed('probes', row('File', selectEl(B.options.users_files.map(u => [u.file, `${u.file.split('/').pop()} · ${fmtInt(u.users)}`]), d.file.file, f => { d.setFile(f); changed(); redraw(); }))), row('Take one in', numInput(d.every, { min: 1, max: 10000, onChange: v => { d.every = Math.round(v); changed(); } }), mini('users of each station'))]),
    ...advancedSettings('users')];
}

// ------------------------------------------------------------------------------------------- 5, 6 and 8
const trial = { id: 'try', title: '5  Try one instant', sum: trySum, body: tryBody };
const cost = {
  id: 'cost', title: '6  Accuracy and cost',
  sum: ({ draft: d, told }) => [d.kind === 'tracked' ? `launch every ${d.settings.discovery_ms} ms, step ${d.settings.solve_ms} ms` : '', told && told.estimate ? hours(told.estimate.seconds) : ''].filter(Boolean).join(' · '),
  body: ({ draft: d }) => {
    // The job counts launches, the page repeats: one launch is none repeated.
    const repeat = change => [mini('while it finds new paths, at most'), numInput(d.value('launch_max') - 1, { min: 0, max: d.fields.get('launch_max').max - 1, onChange: n => change(Math.round(n) + 1) }), mini('times')];
    return [...fieldRows(['discovery_ms', 'launch_max', 'solve_ms', ...['pass1', 'pass2', 'pass3'].flatMap(p => [`${p}.samples_per_src`, `${p}.max_depth`])],
      { discovery_ms: { stops: () => d.launchTimes(), fit: () => { d.window = d.window; } }, launch_max: { label: 'Repeat a launch', between: repeat, says: 'With other rays, where the last launch still found much that is new. Up to 3 times misses a quarter less power than never, for 1.4 times the launching time.' }, solve_ms: { stops: () => d.timeSteps() } }), ...advancedSettings('cost')];
  },
};
const follow = { id: 'follow', title: '8  Follow, check, export', sum: () => '', body: followBody };

export const STEPS = [scene, stations, users, ways, trial, cost, saveStep, follow];
