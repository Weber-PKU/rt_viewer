// The steps of Simulation: for each its title, one line that sums it up while it is closed, and its content. The
// content is built again after every choice; what is dragged in the scene goes through bench.js.
//
// A field of the job that no step shows by hand is listed, with its meaning, under "More settings" of the step it belongs
// to, so a field that the engine adds appears here by itself.
import { copyText, fmt, fmtInt, h, more, POL_TEXT, PATTERN_TEXT, slants } from './util.js';
import { numInput, pillsEl, selectEl } from './controls.js';
import { fieldRow, getAt, setAt } from './fields.js';
import { inWords } from './draft.js';
import { B, changed, newDraft, drawScene, hours, loadWorld, openStep, panelOf, redraw, size, startAdding } from './bench.js';
import { tryBody, trySum } from './trialview.js';
import { followBody } from './progressview.js';
import { S } from './state.js';

const row = (label, ...els) => h('div', { class: 'fd-row' }, h('span', { class: 'fd-l' }, label), h('div', { class: 'fd-c' }, ...els));
const mini = t => h('span', { class: 'mini' }, t);
const note = (...t) => h('div', { class: 'note' }, ...t);

// ------------------------------------------------------------------------------------------- fields of the job
// Fields shown by hand, with their short names. The rest go under "More settings".
const LABEL = {
  'scene.detail': 'Detail', 'scene.clutter': 'Street furniture', 'system.carrier_hz': 'Carrier', 'system.num_prb': 'Width in PRB', 'system.scs_hz': 'Subcarriers',
  'foliage.model': 'Trees', 'foliage.season': 'Season', 'world.ue_orientation': 'Holding', blockage: 'Bodies', discovery_ms: 'Find paths', launch_max: 'Launches, up to', solve_ms: 'CSI step',
  'pass1.samples_per_src': 'Main rays', 'pass1.max_depth': 'Main depth', 'pass2.samples_per_src': 'Diffuse rays', 'pass2.max_depth': 'Diffuse depth',
};
const WORDS = { cut: 'cut a path', knife_edge: 'shade it gradually', random: 'any way', heading: 'facing ahead' };
const BY_HAND = new Set(['name', 'note', 'site', 'stations', 'bs', 'ues', 'world.id', 'world.kind', 'window.start_ms', 'window.stop_ms', 'probes', 'points', 'part', 'server_alias', 'scene.version', 'scene.rt_dir', 'system.panel', 'system.ue', ...['num_rows', 'num_cols', 'pattern', 'polarization'].map(k => `system.panel.${k}`), 'system.ue.pattern', 'system.ue.polarization', 'sionna_rt', ...Object.keys(LABEL)]);
const stepOf = path => /^(scene|library_version|foliage|material_)/.test(path) ? 'scene' : /^(system|stations)/.test(path) ? 'stations' : /^(world|window|ues|blockage|probes|points|part|max_probes|traj)/.test(path) ? 'users' : 'cost';

// Rows for these fields, as far as the engine knows them and they fit the kind of simulation.
function fieldRows(...paths) {
  const d = B.draft, known = new Set(B.fields.of(d.kind).map(f => f.path));
  return paths.filter(p => known.has(p)).map(p => {
    const f = B.fields.get(p);
    return fieldRow(f, B.fields.value(d.settings, p), v => { setAt(d.settings, p, v ?? undefined); changed(); if (p.startsWith('foliage') || p.startsWith('scene')) redraw(); }, LABEL[p] || p, WORDS);
  });
}
const GROUP = { pass1: 'Main paths', pass2: 'Diffuse paths', pass3: 'Transmission through panes', guard: 'Buffers', material_overrides: 'Materials' };
function moreSettings(step) {
  const rest = B.fields.of(B.draft.kind).filter(f => !BY_HAND.has(f.path) && stepOf(f.path) === step).map(f => f.path);
  const set = rest.filter(p => getAt(B.draft.settings, p) !== undefined && JSON.stringify(getAt(B.draft.settings, p)) !== JSON.stringify(getAt(B.options[B.draft.kind], p))).length;
  const groups = new Map();                                                 // fields of one part of the job stay together, under its name
  for (const p of rest) { const g = p.includes('.') && GROUP[p.split('.')[0]] || ''; groups.set(g, [...(groups.get(g) || []), p]); }
  return rest.length ? [more(`bench-${step}`, `More settings (${rest.length})${set ? `, ${set} changed` : ''}`, ...[...groups].flatMap(([g, paths]) => [g ? h('div', { class: 'label fd-group' }, g) : null, ...fieldRows(...paths)]).filter(Boolean))] : [];
}

// ------------------------------------------------------------------------------------------- 1 scene
const scene = {
  id: 'scene', title: '1  Scene',
  sum: ({ draft: d }) => `${d.kind === 'tracked' ? 'moving world' : 'still scene'}, ${d.settings.scene.version} ${d.settings.scene.detail || ''}`,
  body: ({ draft: d }) => [
    row('Kind', pillsEl([['tracked', 'Moving world', 'People and vehicles move, and every path is followed over time'], ['static', 'Still scene', 'Users at fixed positions, one instant']], d.kind, k => { B.draft = newDraft(k, { name: d.name, note: d.note }); B.picked = null; B.trial = null; loadWorld(); changed(); redraw(); })),
    ...fieldRows('scene.detail', 'scene.clutter'), ...trees(d), ...moreSettings('scene')],
};
// Leaves are one choice for the user: none, in leaf, or bare branches.
function trees(d) {
  const f = B.fields.get('foliage.model'), s = B.fields.get('foliage.season'); if (!f || !s) return [];
  const now = d.settings.foliage ? d.settings.foliage.season || s.default : 'none', words = { leaf: 'in leaf', bare: 'bare crowns' };
  const set = v => { if (v === 'none') delete d.settings.foliage; else d.settings.foliage = { ...(d.settings.foliage || {}), model: f.choices.find(Boolean), season: v }; changed(); redraw(); };
  return [row('Trees', pillsEl([['none', 'trunks only'], ...s.choices.map(c => [c, words[c] || c])], now, set)), note(now === 'none' ? f.risk : s.risk)];
}

// ------------------------------------------------------------------------------------------- 2 stations and antennas
const antenna = a => `${a.num_rows > 1 || a.num_cols > 1 ? `${a.num_rows} × ${a.num_cols} ` : ''}${POL_TEXT[a.polarization]}`;
const userAntenna = d => ({ num_rows: 1, num_cols: 1, pattern: 'iso', polarization: 'cross', ...(d.settings.system.ue || {}) });
const stations = {
  id: 'stations', title: '2  Stations and antennas',
  sum: ({ draft: d }) => `${d.stations.filter(s => s.on).map(s => s.name + (d.changed(s) ? '*' : '')).join(', ')} · ${antenna(panelOf(d))} → ${antenna(userAntenna(d))} · ${fmt(d.settings.system.carrier_hz / 1e9, 2)} GHz`,
  body: ({ draft: d }) => [
    h('div', { class: 'st-list' }, ...d.stations.map(s => stationRow(d, s))),
    h('div', { class: 'xp-tools' }, h('button', { class: 'btn-text sm', onclick: () => startAdding('station') }, 'Add a station'), note('Tick a station here, or drag and turn it on the map.')),
    ...antennaRows(d), ...fieldRows('system.carrier_hz', 'system.num_prb', 'system.scs_hz'), ...moreSettings('stations')],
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
// The antennas are named in the job only as far as they differ from the engine's.
function antennaRows(d) {
  const sys = d.settings.system, base = B.options.station_list[0].panel, p = panelOf(d), u = userAntenna(d);
  const set = (key, k, v, own) => { const o = { ...(sys[key] || {}), [k]: v }; if (own && own[k] === v) delete o[k]; if (Object.keys(o).length) sys[key] = o; else delete sys[key]; changed(); redraw(); };
  const pol = (key, now, own) => pillsEl(Object.entries(POL_TEXT).map(([k, t]) => [k, t]), now, v => set(key, 'polarization', v, own));
  const element = (key, now, own) => selectEl(Object.entries(PATTERN_TEXT), now, v => set(key, 'pattern', v, own));
  return [row('Panel', numInput(p.num_rows, { min: 1, max: 16, onChange: v => set('panel', 'num_rows', v, base) }), mini('×'), numInput(p.num_cols, { min: 1, max: 32, onChange: v => set('panel', 'num_cols', v, base) }), pol('panel', p.polarization, base)),
    row('', element('panel', p.pattern, base), mini(`${p.num_rows * p.num_cols * slants(p.polarization)} ports`)), row('User', pol('ue', u.polarization), element('ue', u.pattern)),
    note('Antennas and bandwidth can be changed again after the run. The carrier cannot, and the stored diffuse paths keep the polarisation of the panel.')];
}

// ------------------------------------------------------------------------------------------- 3 users and movement
const users = {
  id: 'users', title: '3  Users and movement',
  sum: ({ draft: d, told }) => d.kind === 'tracked' ? `${d.world.id}, ${fmt((d.window[1] - d.window[0]) / 1000, 1)} s, ${d.users.size} of ${d.world.users.length} users` : d.points ? `${d.points.length} placed by hand` : `${told && told.users ? fmtInt(told.users.length) : ''} from ${d.file.file.split('/').pop()}`,
  body: ({ draft: d }) => d.kind === 'tracked' ? movingBody(d) : stillBody(d),
};
function movingBody(d) {
  const w = d.world, sec = k => numInput(d.window[k] / 1000, { min: 0, max: w.duration_ms / 1000, step: 0.1, onChange: v => { const x = [...d.window]; x[k] = v * 1000; if (x[1] > x[0]) d.window = x; changed(); redraw(); } });
  const chip = u => h('button', { class: 'chip-b' + (d.users.has(u) ? ' on' : ''), onclick: () => { if (!d.users.delete(u)) d.users.add(u); changed(); redraw(); } }, String(u));
  const all = on => () => { d.users = new Set(on ? w.users : []); changed(); redraw(); };
  return [row('World', selectEl(B.options.worlds.map(x => [x.id, `${x.id} · ${fmt((x.duration_ms || 0) / 1000, 0)} s`]), w.id, id => { d.setWorld(id); loadWorld(); changed(); })),
    note(Object.entries(w.bodies || {}).map(([k, n]) => `${n} ${k}`).join(', ') || 'no bodies'),
    row('Time', sec(0), mini('to'), sec(1), mini('s'), h('button', { class: 'btn-text sm', onclick: () => { d.window = [0, w.duration_ms]; changed(); redraw(); } }, 'Whole world')),
    row('Users', h('div', { class: 'chips-b' }, ...w.users.map(chip), h('button', { class: 'btn-text sm', onclick: all(true) }, 'All'), h('button', { class: 'btn-text sm', onclick: all(false) }, 'None'))),
    note('Click users on the map to take them or leave them out. The violet line is the way they go in the chosen time.'), ...fieldRows('world.ue_orientation', 'blockage'), ...moreSettings('users')];
}
function stillBody(d) {
  const hand = !!d.points;
  return [row('Users', pillsEl([['file', 'From a file'], ['hand', 'Placed by hand']], hand ? 'hand' : 'file', v => { d.points = v === 'hand' ? [] : null; if (v === 'hand') { for (const s of d.stations) s.on = true; startAdding('user'); } changed(); redraw(); })),
    ...(hand ? [row('Height', numInput(B.height, { min: 0.1, max: 100, step: 0.1, onChange: v => { B.height = v; } }), mini('m above the ground or roof')),
      row('Placed', mini(`${d.points.length} users`), h('button', { class: 'btn-text sm', onclick: () => startAdding('user') }, 'Place more'), h('button', { class: 'btn-text sm', disabled: !d.points.length, onclick: () => { d.points.pop(); changed(); redraw(); } }, 'Remove the last'))]
      : [row('File', selectEl(B.options.users_files.map(u => [u.file, `${u.file.split('/').pop()} · ${fmtInt(u.users)}`]), d.file.file, f => { d.setFile(f); changed(); redraw(); })), row('Take one in', numInput(d.every, { min: 1, max: 10000, onChange: v => { d.every = Math.round(v); changed(); } }), mini('users of each station'))]),
    ...moreSettings('users')];
}

// ------------------------------------------------------------------------------------------- 4 to 7
const trial = { id: 'try', title: '4  Try one instant', sum: trySum, body: tryBody };
const cost = {
  id: 'cost', title: '5  Accuracy and cost',
  sum: ({ draft: d, told }) => `${d.kind === 'tracked' ? `paths every ${d.settings.discovery_ms} ms, CSI every ${d.settings.solve_ms} ms · ` : ''}${told && told.estimate ? hours(told.estimate.seconds) : ''}`,
  body: () => [...fieldRows('discovery_ms', 'launch_max', 'solve_ms'), ...(B.draft.kind === 'tracked' ? [note('Finding paths is what takes the time. The CSI step is the time step of the channel, exact at every step: take the finest one you will need, for example one slot. An export can use a coarser step, not a finer one.')] : []),
    ...fieldRows('pass1.samples_per_src', 'pass1.max_depth', 'pass2.samples_per_src', 'pass2.max_depth'), ...moreSettings('cost')],
};
let saved = null;
const summary = {
  id: 'summary', title: '6  Summary and commands', sum: ({ draft: d }) => d.name || 'not named yet',
  told: b => { const old = document.querySelector('.bn-words'); if (old) old.replaceWith(words(b)); const go = document.querySelector('.bn-save'); if (go) go.disabled = !savable(); },
  body: ({ draft: d, server: s }) => {
    const text = (get, set, o) => { const i = h('input', { class: 'input', value: get, ...o }); i.oninput = () => { set(i.value); changed(); saved = null; }; return i; };
    const go = h('button', { class: 'xp-go bn-save', disabled: !savable() }, 'Save the job'), done = h('div', {}, ...(saved && saved.name === d.name ? savedPart(saved) : []));
    go.onclick = async () => {
      go.disabled = true;
      try { saved = { name: d.name, ...await B.ctx.postJson('/api/new/save', { job: d.job(), server: s }) }; B.options.names.push(d.name.trim()); done.replaceChildren(...savedPart(saved)); } catch (e) { done.replaceChildren(h('div', { class: 'note warn' }, e.message)); go.disabled = false; }
    };
    return [row('Name', text(d.name, v => { d.name = v; }, { placeholder: 'e.g. crowd_2s', title: 'Names the project folder: letters, digits, - and _' })), row('Note', text(d.note, v => { d.note = v; }, { placeholder: 'what it is for' })), words(B),
      row('Runs on', text(s.alias, v => { s.alias = v.trim(); }, { placeholder: 'ssh name of the server', style: { width: '150px' } }), mini('GPU'), numInput(s.gpu || 0, { min: 0, max: 15, onChange: v => { s.gpu = v; } })), row('Projects in', text(s.projects, v => { s.projects = v.trim(); })),
      h('div', { class: 'xp-act' }, go), done, note(S.readOnly ? `Saving is off: ${S.readOnly}.` : 'Nothing is started from this page. Saving writes the job file and gives the commands to run.')];
  },
};
const savable = () => { const n = B.draft.name.trim(); return !S.readOnly && !!n && !B.options.names.includes(n) && !!B.told && !B.told.problems.length; };
function words({ draft: d, told }) {
  const taken = B.options.names.includes(d.name.trim());
  return h('div', { class: 'bn-words kv' }, ...inWords(d, told, hours, size).flatMap(([k, v]) => [h('span', { class: 'k' }, k), h('span', { class: 'v' }, v)]), ...(taken && !(saved && saved.name === d.name) ? [h('span', { class: 'k' }, 'Name'), h('span', { class: 'v bad' }, 'There is a job of this name; choose another.')] : []));
}
function savedPart(r) {
  const cmd = h('textarea', { class: 'rp-cmd', readonly: true, rows: 11 }), copy = h('button', { class: 'btn-text sm' }, 'Copy');
  cmd.value = r.commands; copy.onclick = () => copyText(cmd.value).then(() => { copy.textContent = 'Copied'; }, () => cmd.select());
  return [h('div', { class: 'note good' }, `Saved as ${r.path}`), note('Run these lines in Git Bash on this computer:'), cmd, h('div', { class: 'xp-tools' }, copy, h('button', { class: 'btn-text sm', onclick: () => openStep('follow') }, 'Follow the run'))];
}
const follow = { id: 'follow', title: '7  Follow, check, export', sum: () => '', body: followBody };

export const STEPS = [scene, stations, users, trial, cost, summary, follow];
