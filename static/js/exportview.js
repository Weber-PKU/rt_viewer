// Export view: the whole run on the plan, with what to export chosen beside it. Left: links (a table of users and
// stations) and the project's exports. Middle: the page's own scene and timeline, so the world moves here as elsewhere,
// and below them the power of the chosen links over the run, on which the time range is dragged. Right: what to write.
// Every rule lives in the export tool (sim/data/exportspec.py of the engine): the page builds a request and shows what the
// server says about it (/api/export/plan).
import * as THREE from 'three';
import { $, CLASS_NAME, CLASSES, copyText, debounce, exportStep, fmt, fmtInt, h, hz, solvedMs } from './util.js';
import { color } from './theme.js';
import { heatmap, empty } from './charts.js';
import { S, stationAntenna, stationsWith, userAntenna, wavelengthOf } from './state.js';
import { antennaText } from './antenna.js';
import { antennaButton } from './antennarow.js';
import { designerHears, syncDesigner } from './designer.js';
import { exportUsers, whereWords } from './userplace.js';
import { bySite, hasSites } from './sites.js';

const size = b => b >= 2 ** 40 ? (b / 2 ** 40).toFixed(1) + ' TB' : b >= 2 ** 30 ? (b / 2 ** 30).toFixed(1) + ' GB' : b >= 2 ** 20 ? (b / 2 ** 20).toFixed(1) + ' MB' : Math.ceil(b / 1024) + ' KB';
const span = s => s >= 5400 ? (s / 3600).toFixed(1) + ' h' : s >= 90 ? Math.round(s / 60) + ' min' : Math.max(1, Math.round(s)) + ' s';
const FORMS = new Map();                      // run id -> form, kept while the page is open
let C = null, X = null, det = null, alive = 0, on = false, timer = null, ov = { links: {} }, marks = null, plan = null;

export function initExportView(ctx) {         // {getRun, getSettings, getLink, getTick, setTick, getJson, postJson, scene}
  C = ctx;
  marks = new THREE.Group(); marks.visible = false; C.scene.scene.add(marks);
}
export const exportOn = () => on;

// It starts small: the link of the Explore view and one second from the time shown. All links and the whole run are one
// click away. The antennas are the current system: 64 station ports (4 x 8, +-45 deg) and a user with one +-45 deg pair, whatever antennas the run
// was made with; the stored paths hold both polarizations. The grid is the run's.
function newForm() {
  const sy = det.system || {}, T = det.track && det.track.time, p = sy.panel || {};
  const id = C.getLink(), now = T ? solvedMs(Math.max(T.start_ms, Math.min(C.getTick(), T.stop_ms - 999)), T.step_ms) : 0;
  return { name: det.summary.name, links: new Set(det.links.some(l => l.id === id) ? [id] : [det.links[0].id]), t0: now, t1: T ? Math.min(now + 999, T.stop_ms) : 0, step: T ? exportStep(T.step_ms) : 1,
    channels: true, paths: false, freq: 'rbg', prbs: sy.num_prb, scs: sy.scs_hz / 1e3, rbg: sy.rbg_size, diffuse: T ? 'none' : 'full', filters: 'all', facing: 'run', turned: 'run', earlier: null,
    layout: 'links', gain: null, episode: 1000, split: 'test', userPorts: 'combined', phase: 'absolute', join: false,
    bs: { num_rows: 4, num_cols: 8, vertical_spacing: p.vertical_spacing ?? 0.5, horizontal_spacing: p.horizontal_spacing ?? 0.5, pattern: p.pattern || 'tr38901', polarization: T || diffusePol() === 'cross' ? 'cross' : p.polarization },
    ue: { num_rows: 1, num_cols: 1, vertical_spacing: 0.5, horizontal_spacing: 0.5, pattern: (sy.ue || {}).pattern || 'iso', polarization: 'cross' }, stations: {} };
}

// The polarization a static run's diffuse paths were traced with: they hold for that one only.
const diffusePol = () => { const s = det.stations[0] || {}, t = (s.traced_ports || {}).pass2 || (((det.passes || {})['2'] || {}).tx_ports); return t ? t.polarization : 'cross'; };

// The path selection of the Explore view as filters, or null when it keeps every path.
function pageFilters() {
  const f = (C.getSettings() || {}).filters || {};
  return (f.classes || CLASSES).length < CLASSES.length || f.depths || (f.materials_off || []).length ? { classes: f.classes, depths: f.depths, materials_off: f.materials_off } : null;
}
const filterText = f => [f.classes.length < CLASSES.length ? 'only ' + f.classes.map(c => CLASS_NAME[c].toLowerCase()).join(', ') : '',
  f.depths ? `${f.depths.join(', ')} interactions` : '', (f.materials_off || []).length ? `without ${f.materials_off.join(', ')}` : ''].filter(Boolean).join('; ');

// Whether the power of every station is written too. Until somebody chooses, as the engine has it: with a training dataset. It is taken from channels.
const gainOn = () => X.channels && (X.gain ?? X.layout === 'dataset');
// Whether the sectors of a site are written as one station. All of them must be chosen then, so whatever chooses one takes the others along.
const joined = () => X.join && hasSites(det.stations);
function whole(ids) {
  if (!joined()) return ids;
  const site = new Map(det.stations.map(s => [s.name, s.site || s.name])), key = l => `${l.ue}|${site.get(l.station)}`, on = new Set(ids), taken = new Set(det.links.filter(l => on.has(l.id)).map(key));
  return det.links.filter(l => taken.has(key(l))).map(l => l.id);
}
// How stations are turned against the run: {bs, stations: {name: yaw, pitch, roll in degrees, or null for the run's}}. Those not named look as bs says.
const NOT_TURNED = { bs: null, stations: {} };
const turnsOf = s => ({ bs: (s.bs || {}).orientation_deg || null, stations: Object.fromEntries(Object.entries(s.stations || {}).map(([n, a]) => [n, (a || {}).orientation_deg || null])) });
const anyTurn = t => t.bs || Object.values(t.stations).some(Boolean) ? t : null;
const facingNow = (how = X.facing) => (how === 'explore' ? anyTurn(turnsOf(C.getSettings() || {})) : how === 'earlier' ? (X.earlier || {}).facing : null) || NOT_TURNED;
const turnIn = (turn, n) => (n in turn.stations ? turn.stations[n] : turn.bs) || null;
// How a station looks with one of the choices of Facing: yaw, pitch, roll in degrees, or null as in the run.
export const facingTurn = (how, station) => turnIn(facingNow(how), station);
const withoutTurn = stations => Object.fromEntries(Object.entries(stations || {}).map(([n, a]) => { const { orientation_deg: _, ...rest } = stationAntenna({ bs: {}, stations }, det, n); return [n, rest]; }));
// Which way every station looks with these settings, in words.
function facingText(settings) {
  const at = stationsWith(settings, det).map(s => ({ name: s.name, deg: s.orientation.map(v => v * 180 / Math.PI) })), each = (i, d) => [...new Set(at.map(s => fmt(s.deg[i], d)))];
  const tilt = each(1, 1), roll = each(2, 0);
  return at.map(s => `${s.name} ${fmt(s.deg[0], 0)}°${tilt.length > 1 ? ` down ${fmt(s.deg[1], 1)}°` : ''}${roll.length > 1 ? ` roll ${fmt(s.deg[2], 0)}°` : ''}`).join(', ') + (tilt.length > 1 ? '' : `; tilt ${tilt[0]}°`) + (roll.length > 1 || roll[0] === '0' || roll[0] === '−0' ? '' : `; roll ${roll[0]}°`);
}
function request() {
  const st = C.getSettings() || {}, e = X.earlier || {}, tr = det.track, from = (how, page, old) => how === 'explore' ? page ?? null : how === 'earlier' ? old ?? null : null;
  const f = X.filters === 'explore' ? pageFilters() : X.filters === 'earlier' ? e.filters : null;
  const turn = facingNow(), at = n => turnIn(turn, n);
  // Every station is sent the way it looks: one with an antenna of its own takes nothing from bs, and one that is turned otherwise needs an entry.
  const stations = Object.fromEntries(det.stations.map(s => s.name).filter(n => X.stations[n] || JSON.stringify(at(n)) !== JSON.stringify(turn.bs || null)).map(n => [n, { ...(X.stations[n] || X.bs), ...(at(n) ? { orientation_deg: at(n) } : {}) }]));
  return { run: det.summary.id, name: X.name, links: [...X.links].sort((a, b) => a - b), freq: X.freq, diffuse: X.diffuse, station_gain: gainOn(), ...(joined() ? { join_sectors: true } : {}),
    ...(f ? { filters: f } : {}),
    settings: { bs: { ...X.bs, orientation_deg: turn.bs || null }, ...(Object.keys(stations).length ? { stations } : {}),
      ue: { ...X.ue, orientation_deg: from(X.turned, (st.ue || {}).orientation_deg, e.turned) }, freq: { num_prb: X.prbs, scs_khz: X.scs, rbg_size: X.rbg }, tau_ref: X.phase },
    ...(tr ? { t0_ms: X.t0, t1_ms: X.t1, step_ms: X.step, channels: X.channels, paths: X.paths, layout: X.layout } : {}),
    ...(tr && X.layout === 'dataset' ? { episode_ms: X.episode, split: X.split, user_ports: X.userPorts } : {}) };
}

// The antennas of the form, for the designer: {bs, ue, stations} as settings hold them; what it puts there takes effect at once.
export const exportAntennas = () => X;
// The settings as they are sent, with the way every station looks; for the checks.
export const exportSettings = () => request().settings;
export function antennasChanged() { build(); drawLinks(); drawStations(); poll(); }             // the form is made anew, its list of exports too
// Every station as it is exported, in the scene.
export function drawStations() { if (on && X) C.scene.setStations('A', stationsWith(request().settings, det), '*', null, wavelengthOf(det)); }
function likeExplore() { const s = C.getSettings(); X.bs = stationAntenna({ ...s, stations: {} }, det, null); X.ue = userAntenna(s, det); X.stations = withoutTurn(s.stations); X.facing = anyTurn(turnsOf(s)) ? 'explore' : 'run'; X.turned = (s.ue || {}).orientation_deg ? 'explore' : 'run'; antennasChanged(); }

// ---------------------------------------------------------------------------------------------- open and close
export async function showExport() {
  const r = C.getRun(); if (!r) return;
  const me = ++alive; det = r.det; on = true;
  if (!FORMS.has(r.id)) FORMS.set(r.id, newForm());
  X = FORMS.get(r.id); ov = { links: {} }; plan = null;
  try { if (det.track) ov = await C.getJson(`/api/run/overview?id=${encodeURIComponent(r.id)}`); } catch { /* the table works without power */ }
  if (me !== alive) return;
  build(); drawStations(); marks.visible = true; drawLinks(); poll();
}
export function hideExport() {
  on = false; alive++; clearTimeout(timer);
  if (marks) marks.visible = false;
  C.scene.setMarks([]); C.scene.setWorn([]); $('scrubRange').hidden = true;
}

// ---------------------------------------------------------------------------------------------- small controls
const pills = (opts, key, after) => {
  const box = h('div', { class: 'pills sm' });
  for (const [v, text, tip] of opts) {
    const b = h('button', { class: X[key] === v ? 'on' : '', title: tip || null }, text);
    b.onclick = () => { X[key] = v; for (const o of box.children) o.classList.toggle('on', o === b); (after || changed)(); };
    box.append(b);
  }
  return box;
};
const num = (key, min, max, w = 56, step = 1) => {
  const i = h('input', { class: 'input sm num', type: 'number', value: X[key], min, max, step, style: { width: w + 'px' } });
  i.oninput = () => { const v = +i.value; if (i.value !== '' && isFinite(v)) { X[key] = step === 1 ? Math.round(v) : v; changed(); } };
  return i;
};
const pick = (key, opts) => {
  const s = h('select', { class: 'select sm' }, ...opts.map(([v, t]) => h('option', { value: v }, t)));
  s.value = X[key]; s.onchange = () => { X[key] = isNaN(+s.value) ? s.value : +s.value; changed(); };
  return s;
};
const check = (key, text, tip) => {
  const i = h('input', { type: 'checkbox' }); i.checked = X[key];
  i.onchange = () => { X[key] = i.checked; changed(); };
  return h('label', { class: 'xp-check', title: tip || null }, i, text);
};
// The tick follows the kind of files until it is touched.
function gainCheck() {
  const i = el.gain = h('input', { type: 'checkbox', class: 'xp-gain' }); i.onchange = () => { X.gain = i.checked; changed(); };
  return h('label', { class: 'xp-check', title: 'For the interference of a user: the power it receives from the stations that serve others (station_gain)' }, i, 'Power from every station');
}
const mini = t => h('span', { class: 'mini' }, t);
const row = (label, ...els) => h('div', { class: 'xp-row' }, h('span', { class: 'xp-l' }, label), h('div', { class: 'xp-c' }, ...els));
const link = (text, fn, tip) => h('button', { class: 'btn-text sm', onclick: fn, title: tip || null }, text);
const card = (title, head, ...kids) => h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('span', { class: 'label' }, title), head || ''), h('div', { class: 'card-body' }, ...kids));

let el = {};
function build() {
  const tr = det.track, T = tr && tr.time;
  el = { count: h('span', { class: 'head-val' }), table: h('div', { class: 'xp-table' }), places: h('div', { class: 'us-list' }), list: h('div', { class: 'xp-list' }), listHead: h('span', { class: 'head-val' }) };
  const names = det.stations.map(s => s.name);
  $('exLeft').replaceChildren(
    card('Links', el.count, h('div', { class: 'xp-tools' }, link('All', () => setLinks(det.links.map(l => l.id))), link('None', () => setLinks([])),
      names.length > 1 ? link('Strongest per user', strongest, 'The station with the most power for every user') : '', link('Current link', () => setLinks([C.getLink()]), 'The link shown in the Explore view')), el.table, el.places),
    card('Exports of this project', el.listHead, el.list));

  // time: numbers here, the curves below
  el.chart = h('div', { class: 'xp-time' }); el.sample = h('canvas'); el.sampleSub = h('div', { class: 'sub-title' });
  if (tr) {
    el.t0 = num('t0', T.start_ms, T.stop_ms, 66); el.t1 = num('t1', T.start_ms, T.stop_ms, 66);
    for (const i of [el.t0, el.t1]) i.addEventListener('change', drawTime);
  }
  $('exBelow').replaceChildren(...(tr ? [
    h('section', { class: 'card xp-timecard' }, h('div', { class: 'card-head' }, h('span', { class: 'label' }, 'Time'), h('div', { class: 'xp-tools' }, el.t0, mini('to'), el.t1, mini('ms, every'), num('step', T.step_ms, 1e5, 52, T.step_ms), mini('ms'),
      link('Whole run', () => range(T.start_ms, T.stop_ms)), link('1 s from here', () => range(C.getTick(), C.getTick() + 999), 'One second from the time shown above'))), h('div', { class: 'card-body' }, el.chart)),
    h('section', { class: 'card xp-samplecard' }, h('div', { class: 'card-head' }, h('span', { class: 'label' }, 'Trial'), el.sampleSub), h('div', { class: 'card-body' }, el.sample))] : []));

  // what may come from the Explore view or from an earlier export, each named where it is chosen
  const f = pageFilters(), st = C.getSettings() || {}, e = X.earlier || {}, angles = v => v.map(x => fmt(x, 0) + '°').join(', ');
  const sources = (key, base, page, old, tip) => {
    const opts = [[base[0], base[1]], ...(page ? [['explore', 'as in Explore', tip(page)]] : []), ...(old ? [['earlier', 'as in the export', tip(old)]] : [])];
    if (!opts.some(o => o[0] === X[key])) X[key] = base[0];
    return opts.length > 1 ? pills(opts, key, antennasChanged) : null;
  };
  const chosenText = (key, page, old, tip) => X[key] === 'explore' ? tip(page) : X[key] === 'earlier' ? tip(old) : '';
  const pathsFrom = sources('filters', ['all', 'all'], f, e.filters, filterText), facing = sources('facing', ['run', 'as in the run'], anyTurn(turnsOf(st)), e.facing, t => facingText({ bs: { orientation_deg: t.bs }, stations: Object.fromEntries(Object.entries(t.stations).map(([n, o]) => [n, { orientation_deg: o }])) })), turned = sources('turned', ['run', 'as in the run'], (st.ue || {}).orientation_deg, e.turned, angles);
  const facts = k => (el[k] = h('div', { class: 'xp-note' }));
  el.ds = h('div', {}, row('Episode', num('episode', 1, 1e6, 66), mini('ms, file'), (() => { const i = h('input', { class: 'input sm', value: X.split, style: { width: '58px' } }); i.oninput = () => { X.split = i.value.trim(); changed(); }; return i; })(), mini('.pt')),
    row('User ports', pills([['combined', 'one layer', 'Combined with the strongest receive direction per RBG and tick, as the v39 data'], ['both', 'both', 'Keep the user ports as an axis of their own']], 'userPorts')));
  el.go = h('button', { class: 'xp-go' }, 'Export'); el.go.onclick = start;
  el.name = h('input', { class: 'input', value: X.name, title: 'Name of the export folder' }); el.name.oninput = () => { X.name = el.name.value; };
  el.sum = h('div', { class: 'xp-sum' }); el.cost = h('div', { class: 'xp-cost' }); el.how = h('div', { class: 'xp-how' });
  el.cmd = h('textarea', { class: 'rp-cmd', readonly: true, hidden: true, rows: 7 });
  $('exRight').replaceChildren(
    h('div', { class: 'xp-scroll' }, h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('span', { class: 'label' }, 'What to write')),
      h('div', { class: 'card-body' },
        tr ? row('Content', check('channels', 'Channel H'), check('paths', 'Path tables', 'Every path of every tick: coefficient, delay, Doppler, directions, interactions')) : '',
        row('Diffuse', pills(tr ? [['none', 'none'], ['preview', 'preview'], ['full', 'full']] : [['none', 'none'], ['full', 'as traced']], 'diffuse')), facts('fDiffuse'),
        pathsFrom ? row('Paths', pathsFrom) : '', chosenText('filters', f, e.filters, filterText) ? h('div', { class: 'xp-note' }, chosenText('filters', f, e.filters, filterText)) : '',
        tr ? row('Files', pills([['links', 'one per link'], ['dataset', 'training dataset']], 'layout')) : '', tr ? el.ds : '', facts('fShape'),
        hasSites(det.stations) ? row('Sectors', pills([[false, 'three cells'], [true, 'one cell']], 'join', () => { X.links = new Set(whole([...X.links])); drawLinks(); })) : '', hasSites(det.stations) ? facts('fSites') : '', row('Also', gainCheck()), facts('fGain'))),
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('span', { class: 'label' }, 'Frequency')), h('div', { class: 'card-body' },
      row('Points', pills([['rbg', 'per RBG'], ['prb', 'per PRB']], 'freq')),
      row('Grid', num('prbs', 1, 275), mini('PRB ×'), pick('scs', [[15, '15 kHz'], [30, '30 kHz'], [60, '60 kHz'], [120, '120 kHz']]), mini(', RBG'), num('rbg', 1, 32, 44)), facts('fFreq'),
      row('Phase', pills([['absolute', 'absolute', 'The carrier phase of the full delay'], ['los', 'from LOS', 'Delays counted from the straight distance']], 'phase')))),
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('span', { class: 'label' }, 'Antennas')), h('div', { class: 'card-body' },
      row('Station', antennaButton('station')),
      facing ? row('Facing', facing) : '',
      row('User', antennaButton('user')), turned ? row('Turned', turned) : '', facts('fAnt'), sameAsExplore() ? '' : h('div', { class: 'xp-note' }, link('As in Explore', likeExplore, 'Take the antennas of the Explore view'))))),
    h('section', { class: 'card xp-foot' }, el.sum, el.cost, el.how, h('div', { class: 'xp-act' }, el.name, tr ? link('For the server', server, 'The same export as commands for the server that made the project') : '', el.go), el.cmd));
  drawWorld(); syncDesigner();
}

const sameAsExplore = () => { const s = C.getSettings(); return JSON.stringify([X.bs, X.ue, X.stations, X.facing, X.turned]) === JSON.stringify([stationAntenna({ ...s, stations: {} }, det, null), userAntenna(s, det), withoutTurn(s.stations), anyTurn(turnsOf(s)) ? 'explore' : 'run', (s.ue || {}).orientation_deg ? 'explore' : 'run']); };

// ---------------------------------------------------------------------------------------------- links
const power = l => ov.links[l.id] ? ov.links[l.id].mean_db : l.stored ? l.stored.path_gain_db : null;
function setLinks(ids) { X.links = new Set(whole(ids)); drawLinks(); }
function flip(some) { const ids = whole(some), all = ids.every(i => X.links.has(i)); ids.forEach(i => all ? X.links.delete(i) : X.links.add(i)); drawLinks(); }
export function toggleUser(l) { if (on) flip(det.links.filter(x => x.ue === l.ue).map(x => x.id)); }
function strongest() {
  const best = new Map();
  for (const l of det.links) { const p = power(l), k = l.ue; if (p !== null && p !== undefined && (!best.has(k) || p > power(best.get(k)))) best.set(k, l); }
  setLinks([...best.values()].map(l => l.id));
}
function drawLinks() {
  const tr = det.track, sites = bySite(det.stations), names = sites.flatMap(g => g.stations.map(s => s.name));
  const users = [...new Set(det.links.map(l => l.ue))].sort((a, b) => a - b), at = new Map(det.links.map(l => [`${l.ue}|${l.station}`, l]));
  const kind = tr ? new Map(tr.ues.map(u => [u.id, (tr.agents.find(a => a.id === u.agent) || {}).class])) : new Map();
  const box = (ids, text, cl, tip) => {
    const n = ids.filter(i => X.links.has(i)).length, i = h('input', { type: 'checkbox', tabindex: cl === 'cell' ? -1 : 0 });
    i.checked = ids.length > 0 && n === ids.length; i.indeterminate = n > 0 && n < ids.length; i.onchange = () => flip(ids);
    return h('label', { class: `xp-${cl}` + (n ? ' on' : ''), title: tip }, i, h('span', {}, text));
  };
  const two = hasSites(det.stations), first = new Set(sites.filter(g => g.sectors).flatMap(g => [g.stations[0].name])), linksOf = names_ => det.links.filter(l => names_.includes(l.station)).map(l => l.id), deep = { rowspan: two ? 2 : null };
  const top = el.table.scrollTop, of = u => names.map(n => at.get(`${u}|${n}`)).filter(Boolean).map(l => l.id);
  el.table.replaceChildren(h('table', {},
    h('thead', { class: two ? 'two' : '' }, h('tr', {}, h('th', deep, box(det.links.map(l => l.id), 'All', 'hd', 'Every link')), ...sites.map(g => g.sectors ? h('th', { colspan: g.stations.length, class: 'site' }, box(linksOf(g.stations.map(s => s.name)), g.name, 'hd', `Every link of site ${g.name}`)) : h('th', deep, box(linksOf([g.name]), g.name, 'hd', `Every link of station ${g.name}`)))),
      two ? h('tr', {}, ...sites.filter(g => g.sectors).flatMap(g => g.stations.map(s => h('th', { class: first.has(s.name) ? 'site' : '' }, box(linksOf([s.name]), String(s.sector), 'hd', `Every link of ${s.name}`))))) : ''),
    h('tbody', {}, ...users.map(u => h('tr', {}, h('th', { title: whereWords(det, u) || kind.get(u) || null }, box(of(u), `UE ${u}`, 'hd', `Every station of this user${whereWords(det, u) || kind.get(u) ? ` (${whereWords(det, u) || kind.get(u)})` : ''}`)),
      ...names.map(n => { const l = at.get(`${u}|${n}`), p = l && power(l); return h('td', { class: first.has(n) ? 'site' : '' }, l ? box([l.id], p === null || p === undefined ? `${l.id}` : p.toFixed(0).replace('-', '−'), 'cell', `Link ${l.id}${p === null || p === undefined ? '' : `: mean path gain ${p} dB`}`) : ''); }))))));
  el.table.scrollTop = top;
  const taken = [...new Set(chosen().map(l => l.ue))].sort((a, b) => a - b); exportUsers(taken);                  // where the chosen users are, if not in the street
  el.places.replaceChildren(...taken.map(u => [u, whereWords(det, u)]).filter(([, w]) => w).map(([u, w]) => h('div', { class: 'us-row' }, h('i', { class: 'us-no' }, String(u)), h('span', { class: 'us-say' }, w))));
  el.count.textContent = `${X.links.size} of ${det.links.length} · path gain, dB`;
  el.count.title = det.track ? 'Mean over the run, V transmitter and both receive ports, without diffuse' : 'V transmitter and both receive ports';
  drawTime(); drawWorld(); changed();
}

// ---------------------------------------------------------------------------------------------- the world on the plan
const MOST_WORN = 60;                                          // users that are drawn with their antenna
const chosen = () => det.links.filter(l => X.links.has(l.id));
// Called at every time the page shows (main.js applyWorld): users, their labels and the chosen links at that time.
export function drawWorld(w = null) {
  if (!on || !det) return;
  if (w) drawWorld.w = w;
  w = drawWorld.w;
  const pos = new Map(), turn = new Map();
  if (det.track) { if (!w || w.run !== det.summary.id) return; w.ues.id.forEach((id, i) => { pos.set(id, w.ues.pos[i]); turn.set(id, w.ues.ort[i]); }); } else for (const l of det.links) { pos.set(l.ue, l.position); turn.set(l.ue, l.ue_orientation); }
  const sel = new Set(chosen().map(l => l.ue)), one = new Map(det.links.map(l => [l.ue, l]));
  // A chosen user stands there with the antenna that is exported, the others as dots; so do all where they are too many to draw.
  const here = [...sel].filter(k => pos.has(k)), worn = here.length <= MOST_WORN ? here : [], turned = request().settings.ue.orientation_deg;
  C.scene.setWorn(worn.map(k => ({ id: k, position: pos.get(k), angles: turned ? turned.map(v => v * Math.PI / 180) : turn.get(k) || [0, 0, 0] })), X.ue, wavelengthOf(det));
  C.scene.setUsers([...one].filter(([k]) => pos.has(k)).map(([k, l]) => ({ ...l, position: pos.get(k), color: sel.has(k) ? color.accent : color['user-off'], worn: worn.includes(k) })));
  C.scene.setMarks([...one].filter(([k]) => pos.has(k)).map(([k]) => ({ id: k, text: `UE ${k}`, pos: pos.get(k), dim: !sel.has(k) })));
  for (const c of [...marks.children]) { marks.remove(c); c.geometry.dispose(); c.material.dispose(); }
  const line = (pts, opacity, z = 0) => { const m = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts.map(p => new THREE.Vector3(p[0], p[1], z || p[2]))), new THREE.LineBasicMaterial({ color: color.accent, transparent: true, opacity, depthTest: false })); m.renderOrder = 6; marks.add(m); };
  const st = new Map(det.stations.map(s => [s.name, s.position])), n = X.links.size;
  for (const l of chosen()) if (pos.has(l.ue)) line([st.get(l.station), pos.get(l.ue)], n > 60 ? 0.2 : n > 16 ? 0.32 : 0.55);
  if (det.track) for (const u of sel) {                      // the way each chosen user goes during the chosen time
    const p = det.track.ue_tracks[u], s = (det.track.ue_track_start || {})[u] ?? det.track.time.start_ms;
    const part = p ? p.slice(Math.max(0, Math.floor((X.t0 - s) / 10)), Math.max(0, Math.ceil((X.t1 - s) / 10)) + 1) : [];
    if (part.length > 1) line(part, 1, 0.3);
  }
  C.scene.render(); drawNow();
}

// ---------------------------------------------------------------------------------------------- time
function range(a, b) {
  const T = det.track.time;
  X.t0 = solvedMs(Math.max(T.start_ms, Math.min(a, b)), T.step_ms); X.t1 = Math.min(T.stop_ms, Math.round(Math.max(a, b))); el.t0.value = X.t0; el.t1.value = X.t1;
  drawTime(); drawWorld(); changed();
}
function drawNow() { const T = det.track && det.track.time, l = el.chart && el.chart.querySelector('.now'); if (l) { const x = (C.getTick() - T.start_ms) / (T.stop_ms - T.start_ms || 1) * 1000; l.setAttribute('x1', x); l.setAttribute('x2', x); } }
function drawTime() {
  if (!det.track) { $('scrubRange').hidden = true; return; }
  const T = det.track.time, W = 1000, H = 150, NS = 'http://www.w3.org/2000/svg', L = T.stop_ms - T.start_ms || 1;
  const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('preserveAspectRatio', 'none');
  const add = (tag, a) => { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, a[k]); svg.append(e); return e; };
  const x = t => (t - T.start_ms) / L * W, cur = Object.entries(ov.links).filter(([i]) => X.links.has(+i));
  const v = cur.flatMap(([, s]) => s.db.filter(d => d !== null)), lo = Math.min(...v), hi = Math.max(...v);
  add('rect', { x: x(X.t0), y: 0, width: Math.max(2, x(X.t1) - x(X.t0)), height: H, fill: 'var(--accent-soft)' });
  for (const [, s] of cur) {
    let d = '', pen = false;
    s.db.forEach((p, i) => { if (p === null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${x(ov.t_ms[i]).toFixed(1)} ${(6 + (hi - p) / Math.max(hi - lo, 1) * (H - 12)).toFixed(1)}`; pen = true; });
    add('path', { d, fill: 'none', stroke: color.accent, 'stroke-width': 1, 'stroke-opacity': cur.length > 8 ? 0.35 : 0.75, 'vector-effect': 'non-scaling-stroke' });
  }
  for (const t of [X.t0, X.t1]) add('line', { x1: x(t), x2: x(t), y1: 0, y2: H, stroke: color.accent, 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke' });
  add('line', { class: 'now', x1: 0, x2: 0, y1: 0, y2: H, stroke: color.ink, 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke' });
  el.chart.replaceChildren(svg, h('div', { class: 'xp-axis mono dim' }, h('span', {}, `${T.start_ms} ms`), h('span', {}, v.length ? `${fmt(lo, 0)} to ${fmt(hi, 0)} dB · drag: range · click: time` : 'drag: range · click: time'), h('span', {}, `${T.stop_ms} ms`)));
  drawNow();
  const s = $('scrubRange'); s.hidden = false; s.style.left = x(X.t0) / 10 + '%'; s.style.width = (x(X.t1) - x(X.t0)) / 10 + '%';
  svg.onpointerdown = e => {
    const r = svg.getBoundingClientRect(), ms = ev => T.start_ms + Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)) * L, a = ms(e); let drag = false;
    const move = ev => { if (drag || Math.abs(ev.clientX - e.clientX) > 3) { drag = true; range(Math.round(a / 10) * 10, Math.round(ms(ev) / 10) * 10); } };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); if (!drag) C.setTick(a); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  };
}

// ---------------------------------------------------------------------------------------------- what it holds and takes
const DIFFUSE = { none: 'Without the diffuse paths.', preview: 'The strongest diffuse paths, kept every 100 ms; only for the polarization the run was made with.', full: 'All diffuse paths, solved again at every tick for these antennas. Needs a GPU.' };
const cm = v => (v * 100).toFixed(1);
const antennaFacts = a => `${a.ports} port${a.ports > 1 ? 's' : ''}, ${a.spacing_m && a.elements > 1 ? `elements ${a.spacing_m.map(cm).join(' × ')} cm apart` : a.elements > 1 ? `${a.elements} elements` : 'one element'}`;
let seq = 0;
const changed = debounce(() => ask(true), 150);
async function ask(retry) {
  if (!on) return;
  el.ds.hidden = X.layout !== 'dataset'; el.gain.checked = gainOn(); el.gain.disabled = !X.channels; el.fDiffuse.textContent = det.track ? DIFFUSE[X.diffuse] : '';
  const n = ++seq, spec = request();
  let p; try { p = await C.postJson('/api/export/plan', { spec }); } catch (e) { p = { problem: e.message }; }
  if (!on || n !== seq) return;
  plan = p; show(p);
  // Try a small piece by itself when it costs little; the full diffuse pass takes the GPU for a minute, so only on request.
  if (retry && !S.readOnly && !p.problem && !p.blocked && det.track && !p.test && p.diffuse !== 'full') setTimeout(() => { if (on && n === seq) trial(); }, 900);
  if (p.test === 'running') setTimeout(() => { if (on && n === seq) ask(false); }, 700);
}
async function trial() { try { await C.postJson('/api/export/test', { spec: request() }); } catch (e) { el.how.textContent = e.message; return; } ask(false); }
function show(p) {
  const bad = !!(S.readOnly || p.problem || p.blocked), f = p.facts;
  el.go.disabled = bad; el.sum.classList.toggle('bad', bad);
  el.sum.textContent = p.problem || (S.readOnly ? `Exporting is off: ${S.readOnly}.` : p.blocked ? `Not on this computer: ${p.blocked}.${det.track ? ' Use the commands for the server.' : ''}` : '');
  el.cost.replaceChildren(); el.how.replaceChildren();
  if (p.problem) { designerHears(p.problem); drawSample(null); return; }
  const total = p.bytes_H + (p.bytes_paths || 0), big = (v, t) => h('div', {}, h('b', {}, v), h('span', {}, t));
  el.cost.append(big(span(p.seconds), 'time'), big(size(total), 'on disk'), big(fmtInt(p.links * p.ticks), det.track ? 'link ticks' : 'links'));
  const how = { test: 'Time measured on a trial of this export.', earlier: `Time from ${p.experience} earlier export${p.experience > 1 ? 's' : ''} of this kind.`, typical: det.track ? 'Typical time; not measured yet.' : '' }[p.known];
  el.how.append(p.test === 'running' ? 'Trying a small piece to measure the time…' : p.test_error ? `The trial failed: ${p.test_error}` : how,
    p.bytes_paths && p.bytes_H ? ` H ${size(p.bytes_H)}, path tables about ${size(p.bytes_paths)}.` : '', ` ${size(p.free_bytes)} free.`,
    det.track && p.test !== 'done' && p.test !== 'running' && !p.blocked && !S.readOnly ? link('Try now', trial, p.diffuse === 'full' ? 'Takes about a minute on the GPU' : 'Takes a few seconds') : '');
  el.fShape.textContent = p.channels ? `H [${p.shape.map((s, i) => `${fmtInt(s)} ${p.axes[i]}`).join(', ')}], complex64${p.layout === 'links' ? ', one array per link' : '; an episode is one station. Physical path gain: no noise or interference folded in'}.` : 'Path tables only.';
  if (el.fSites) el.fSites.textContent = sitesText(f);
  const chosen_ = X.links.size, more = p.links_computed - chosen_;         // links to the sectors of one cell are written as one
  el.fGain.textContent = !X.channels ? 'It is taken from the channels, so it needs Channel H.' : !p.station_gain ? '' : `For computing interference: how strongly each chosen user receives each of the ${joined() ? bySite(det.stations).length : det.stations.length} stations, as the mean of |H|²${det.track ? p.layout === 'dataset' ? ' over an episode' : ' at every tick' : ''}. ${more ? `${fmtInt(more)} more link${more > 1 ? 's are' : ' is'} computed for it, which takes about ${+(p.links_computed / chosen_).toFixed(1)} times as long.` : 'All links of these users are exported anyway, so it takes no longer.'}`;
  el.fFreq.replaceChildren(facts([['Carrier', `${hz(f.carrier_hz)}, λ ${(f.wavelength_m * 100).toFixed(2)} cm`], ['Bandwidth', `${hz(f.bandwidth_hz)} (${f.num_prb} PRB of ${hz(f.prb_hz)})`],
    ['Points', `${f.points}${f.spacing_hz ? `, ${hz(f.spacing_hz)} apart` : ''}`], ['From', `${hz(f.first_hz)} to ${hz(f.last_hz)} around the carrier`],
    ['RBGs', `${f.rbgs} of ${hz(f.rbg_hz)}${f.last_rbg_hz !== f.rbg_hz ? `, the last ${hz(f.last_rbg_hz)}` : ''}`]]));
  const sent = request().settings, uturn = sent.ue.orientation_deg;
  const kinds = [...new Set(Object.values(f.station_antennas).map(antennaFacts))];
  el.fAnt.replaceChildren(facts([['Station', kinds.length > 1 ? Object.entries(f.station_antennas).map(([n, a]) => `${n} ${a.ports}`).join(', ') + ' ports' : kinds[0]], ['User', `${antennaFacts(f.user_antenna)}, ${uturn ? `turned to ${uturn.map(v => fmt(v, 0) + '°').join(', ')}` : "each user's own orientation"}`],
    ['Facing', facingText(sent)]]));
  drawSample(p.sample);
}
// "Each sector is a station of its own." or "M is one station with 192 ports: those of sector 1, then 2, then 3."
function sitesText(f) {
  if (!joined()) return 'Each sector is a station of its own, and the others of its site interfere with it.';
  const on = bySite(det.stations).filter(g => g.sectors && g.stations.every(s => f.station_antennas[s.name])).map(g => `${g.name} is one station with ${g.stations.reduce((n, s) => n + f.station_antennas[s.name].ports, 0)} ports`);
  return `${on.join(', ') || 'A site is one station'}: those of sector 1, then 2, then 3.`;
}
const facts = rows => h('div', { class: 'xp-facts' }, ...rows.flatMap(([k, v]) => [h('span', {}, k), h('span', {}, v)]));
function drawSample(s) {
  if (!det.track || !el.sample) return;
  if (!s) { el.sampleSub.textContent = ''; empty(el.sample, plan && plan.test === 'running' ? 'trying a small piece…' : 'one channel appears here after a trial'); return; }
  const F = s.db.length, K = s.db[0].length, d = new Float32Array(F * K);
  for (let k = 0; k < K; k++) for (let f = 0; f < F; f++) d[k * F + f] = s.db[f][k];
  el.sampleSub.textContent = `|H| of link ${s.link} at ${s.tick} ms`;
  heatmap(el.sample, { data: d, rows: K, cols: F }, { x: [0, F], y: [K, 0], xlabel: X.freq === 'rbg' ? 'RBG' : 'PRB', ylabel: 'port (user × station)', range: 40, hover: (r, c, v) => `port ${r}, ${X.freq.toUpperCase()} ${c}: ${fmt(v, 1)} dB` });
}

// ---------------------------------------------------------------------------------------------- start, server, list
async function start() {
  el.go.disabled = true;
  try { await C.postJson('/api/export/start', { spec: request() }); } catch (e) { el.sum.textContent = e.message; el.sum.classList.add('bad'); }
  el.go.disabled = false; poll();
}
async function server() {
  if (!el.cmd.hidden) { el.cmd.hidden = true; return; }
  try { el.cmd.value = (await C.postJson('/api/export/server', { spec: request() })).text; } catch (e) { el.cmd.value = e.message; }
  el.cmd.hidden = false; el.cmd.select();
}
let atHand = false;                                          // whether the page is on the computer of the viewer, so that a folder can be opened there
async function poll() {
  clearTimeout(timer);
  const me = alive, run = det.summary.id;
  let r; try { ({ exports: r, at_hand: atHand } = await C.getJson(`/api/exports?run=${encodeURIComponent(run)}`)); } catch { return; }
  if (me !== alive) return;
  el.listHead.textContent = r.length || 'none yet';
  if (!el.list.querySelector('.asking')) el.list.replaceChildren(...r.map(item));     // a question being answered stays
  if (r.some(x => x.status === 'running')) timer = setTimeout(poll, 1000);
}
const act = (what, x) => C.postJson(`/api/export/${what}`, { run: det.summary.id, id: x.id }).catch(e => { el.sum.textContent = e.message; el.sum.classList.add('bad'); }).then(poll);
function item(x) {
  const run = x.status === 'running', may = !S.readOnly, part = x.total ? (x.done || 0) / x.total : 0;
  const facts_ = [x.links ? `${x.links} links` : '', x.ticks > 1 ? `${fmtInt(x.ticks)} ticks` + (x.start_ms !== null && x.start_ms !== undefined ? ` (${x.start_ms}–${x.stop_ms} ms)` : '') : '',
    x.diffuse && x.diffuse !== 'none' ? `diffuse ${x.diffuse}` : '', x.layout === 'dataset' ? 'dataset' : '', (x.request || {}).join_sectors ? 'sectors joined' : '', x.station_gain ? 'power from every station' : '', size(x.bytes), !run && x.seconds ? span(x.seconds) : ''].filter(Boolean).join(' · ');
  const drop = link('Discard', e => {                          // asks once more in place, no dialog
    const b = e.target; if (b.classList.contains('asking')) { b.classList.remove('asking'); act('discard', x); return; }
    b.classList.add('asking'); b.textContent = 'Delete its files?'; setTimeout(() => { if (b.classList.contains('asking')) { b.classList.remove('asking'); b.textContent = 'Discard'; } }, 4000);
  }, 'Delete what this unfinished export has written');
  return h('div', { class: 'xp-item', title: x.path },
    h('div', { class: 'xp-line' }, h('span', { class: `xp-state ${x.status}`, title: x.elsewhere ? 'Started by another viewer, or by this one before it was restarted' : null }, run || x.resumable && x.total ? `${x.status} ${Math.round(part * 100)} %` : x.status), h('span', { class: 'mono xp-id' }, x.id)),
    h('div', { class: 'dim' }, facts_, run && x.left_s ? ` · about ${span(x.left_s)} left` : ''),
    x.error || x.warnings.length ? h('div', { class: 'xp-err' }, x.error || x.warnings.join('; ')) : '',
    run || x.resumable && x.total ? h('div', { class: 'xp-bar' }, h('i', { style: { width: part * 100 + '%' } })) : '',
    h('div', { class: 'xp-tools' }, run && may ? link('Stop', () => act('stop', x), 'Keeps what is written; it can be continued') : '', x.resumable && may ? link('Continue', () => act('resume', x), 'Goes on where it stopped') : '',
      x.request ? link('Same settings', () => reuse(x), 'Fill the form with the settings of this export') : '', x.status !== 'done' ? '' : atHand ? link('Open folder', () => act('show', x), 'Shows its files on this computer') : h('a', { class: 'btn-text sm', href: `/api/export/download?run=${encodeURIComponent(det.summary.id)}&id=${encodeURIComponent(x.id)}`, download: '', title: 'Brings its files to the computer you sit at, as one zip' }, 'Download'),
      link('Copy path', e => copyText(x.path).then(() => { e.target.textContent = 'Copied'; }, () => { e.target.textContent = x.path; })), may && ['stopped', 'interrupted', 'error'].includes(x.status) ? drop : ''));
}
function reuse(x) {
  const q = x.request, s = q.settings || {}, b = s.bs || {}, u = s.ue || {}, f = s.freq || {}, d = newForm(), sy = det.system || {};
  const own = withoutTurn(s.stations), bs = stationAntenna({ bs: b }, det, null);
  for (const n of Object.keys(own)) if (JSON.stringify(own[n]) === JSON.stringify(bs)) delete own[n];                      // sent only because it was turned
  const old = { filters: q.filters || null, facing: anyTurn(turnsOf(s)), turned: u.orientation_deg || null };
  Object.assign(d, { name: x.id.replace(/^\d{8}-\d{6}_/, ''), earlier: old, filters: old.filters ? 'earlier' : 'all', facing: old.facing ? 'earlier' : 'run', turned: old.turned ? 'earlier' : 'run', links: new Set(Array.isArray(q.links) ? q.links : det.links.map(l => l.id)), t0: q.t0_ms ?? d.t0, t1: q.t1_ms ?? d.t1, step: q.step_ms ?? 1,
    channels: q.channels ?? true, paths: !!q.paths, freq: q.freq || 'rbg', prbs: f.num_prb ?? d.prbs, scs: f.scs_khz ?? d.scs, rbg: f.rbg_size ?? d.rbg, diffuse: q.diffuse || 'none', layout: q.layout || 'links', gain: q.station_gain ?? null,
    episode: q.episode_ms || 1000, split: q.split || 'test', userPorts: q.user_ports || 'combined', phase: s.tau_ref || 'absolute', join: !!q.join_sectors, bs, ue: userAntenna({ ue: u }, det), stations: own });
  FORMS.set(det.summary.id, d); X = d; antennasChanged();
}
