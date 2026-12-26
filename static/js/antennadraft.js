// The drafts of the antenna designer: what is being designed for the stations or the users of a run, before it is applied. No drawing here.
//
// A draft d holds one entry for the common antenna (or that of the users) and one for each station with an antenna of its own. All that belongs to one
// antenna is in its entry:
//     antenna           as the engine made it last: what is drawn, applied and kept
//     preset, params    the preset it came from and its settings; null for elements of one's own
//     own, was          {name, rev} of the kept antenna it is, and the name it had before it was changed
//     turn              yaw, pitch, roll in degrees of its stations, null for the run's (Explore; in Export the draft holds the choice of Facing instead)
//     typed             settings that are in the fields and not in the antenna: {preset, params, own, was, id} while the engine makes it, with `says` when it
//                       refused. As long as there is one, the antenna is not what the fields show, and is neither applied nor kept.
// An answer of the engine finds its entry by draft, station and id, wherever the user is by then, and does nothing if the entry has gone on.
import { clone, S, same, stationAntenna, userAntenna } from './state.js';
import { isArray, rememberOutline } from './antenna.js';
import { exportAntennas, facingTurn } from './exportview.js';

const DRAFTS = new Map();                                                // run|view|side -> a draft that was left before it was applied
const ORIGIN = new Map();                                                // antenna as text -> {preset, params, own, was}: where it came from, so that its settings can be shown again
const MOST_STEPS = 100, key = x => JSON.stringify(x);
let serial = 0;                                                          // of what the engine was asked to make

export const settingsNow = () => S.mode === 'export' ? exportAntennas() : S.settings;

// ------------------------------------------------------------------------------------------- entries
export function entry(antenna, turn = null) {
  const from = ORIGIN.get(key(antenna)), one = isArray(antenna) && antenna.num_rows * antenna.num_cols === 1;
  return { antenna: clone(antenna), ...(from ? clone(from) : !isArray(antenna) ? { preset: null, params: {} } : { preset: one ? 'single' : 'array', params: one ? { pattern: antenna.pattern, polarization: antenna.polarization } : clone(antenna) }), turn };
}
export const at = (d, name = d.name) => name ? d.draft.own[name] : d.draft.common;
export const entriesOf = d => [d.draft.common, ...(d.draft.each ? Object.values(d.draft.own) : [])];
// What the fields show, and whether the engine still makes it.
export const shown = e => e.typed || e;
export const making = e => !!e.typed && !e.typed.says;
export const nameKept = e => e.own ? e.own.name : e.was;
export function put(d, e, name = d.name) { if (name) d.draft.own[name] = e; else d.draft.common = e; }
export const remember = d => { for (const e of entriesOf(d)) ORIGIN.set(key(e.antenna), clone({ preset: e.preset, params: e.params, own: e.own, was: e.was })); };

// ------------------------------------------------------------------------------------------- against what is set
const byName = o => Object.entries(o).sort(([a], [b]) => a < b ? -1 : 1);
function setAntennas(of) {
  const s = settingsNow(), d = S.det.A;
  return key(of === 'user' ? userAntenna(s, d) : [stationAntenna({ bs: s.bs }, d, null), byName(s.stations || {}).map(([n]) => [n, stationAntenna(s, d, n)])]);
}
// How stations are turned as things are set: {'': the common orientation, name: that of a station}, or {facing} in Export.
function setTurns(of) {
  if (of === 'user') return {};
  const s = settingsNow(); if (S.mode === 'export') return { facing: s.facing };
  return clone(Object.fromEntries(['', ...S.det.A.stations.map(x => x.name)].map(n => [n, ((n && (s.stations || {})[n]) || s.bs || {}).orientation_deg || null])));       // a copy: a slider changes its numbers in place
}
function fresh(of) {
  const s = settingsNow(), d = S.det.A, turns = setTurns(of); if (of === 'user') return { common: entry(userAntenna(s, d)), each: false, own: {} };
  const own = Object.fromEntries(Object.keys(s.stations || {}).map(n => [n, entry(stationAntenna(s, d, n), turns[n] || null)]));
  return { common: entry(stationAntenna({ bs: s.bs }, d, null), turns[''] || null), each: Object.keys(own).length > 0, own, ...('facing' in turns ? turns : {}) };
}
const drawnAntennas = d => key(d.of === 'user' ? d.draft.common.antenna : [d.draft.common.antenna, d.draft.each ? byName(d.draft.own).map(([n, e]) => [n, e.antenna]) : []]);
function turnsApart(d) {
  if (d.of === 'user') return false;
  if ('facing' in d.set.turns) return d.draft.facing !== d.set.turns.facing;
  return !same(d.draft.common.turn, d.set.turns['']) || d.draft.each && Object.entries(d.draft.own).some(([n, e]) => !same(e.turn, d.set.turns[n]));
}
// Whether a draft holds something that is not applied.
export const waits = d => entriesOf(d).some(e => e.typed) || drawnAntennas(d) !== d.set.antennas || turnsApart(d);
// How a station looks in a draft: yaw, pitch, roll in degrees, or null as in the run.
export const turnOf = (d, station) => 'facing' in d.draft ? facingTurn(d.draft.facing, station) : ((d.draft.each && d.draft.own[station]) || d.draft.common).turn;

// ------------------------------------------------------------------------------------------- undo
// A step holds all that an action can change: the antennas, whose they are, and the way the stations look. What is typed only is no part of it.
const bare = e => ({ ...e, m: undefined, typed: undefined, sick: undefined });      // of an entry, never by name alone: a station may be called anything
const step = d => JSON.stringify([{ ...d.draft, common: bare(d.draft.common), own: Object.fromEntries(Object.entries(d.draft.own).map(([n, e]) => [n, bare(e)])) }, d.name]);
// Before every change; those of one drag or one field, told by a group, count as one.
export function keep(d, group = null) {
  if (group !== null) group = `${d.name}|${group}`;
  if (group === null || group !== d.group) { d.undo.push(step(d)); if (d.undo.length > MOST_STEPS) d.undo.shift(); d.redo = []; }
  d.group = group;
}
export const canUndo = d => d.undo.length > 0 || !!at(d).typed;
// Back, or on with 'redo'. What is typed and not made goes first. Fields of another station that still belong to its antenna stay.
export function back(d, way = 'undo') {
  const e = at(d); if (way === 'undo' && e.typed) { delete e.typed; return true; }
  const [from, to] = way === 'undo' ? [d.undo, d.redo] : [d.redo, d.undo]; if (!from.length) return false;
  to.push(step(d)); const live = d.draft; [d.draft, d.name] = JSON.parse(from.pop()); d.group = null;
  for (const [n, e] of [[null, d.draft.common], ...Object.entries(d.draft.own)]) { const was = n ? live.own[n] : live.common; if (was && was.typed && same(was.antenna, e.antenna)) e.typed = was.typed; }
  return true;
}

// ------------------------------------------------------------------------------------------- open and leave
const slot = (of, run = S.runA, mode = S.mode) => `${run}|${mode}|${of}`;
// The draft of a side: the one that was left, or a new one of what is set.
export function open(of, name) {
  const k = slot(of), left = DRAFTS.get(k); DRAFTS.delete(k);
  const d = left || { of, run: S.runA, mode: S.mode, name: null, draft: fresh(of), undo: [], redo: [], group: null, sel: new Set(), set: { antennas: setAntennas(of), turns: setTurns(of) } };
  if (left) follow(d, false);
  if (name && d.draft.each && d.draft.own[name]) d.name = name; else if (name || !at(d)) d.name = null;
  return d;
}
export function leave(d) { const k = slot(d.of, d.run, d.mode); if (waits(d)) DRAFTS.set(k, d); else DRAFTS.delete(k); }
export const leftBehind = of => DRAFTS.has(slot(of));
export const allDrafts = open => [...DRAFTS.values(), ...(open ? [open] : [])];

// Brings a draft up to what was set elsewhere. Antennas set there are taken over if `taking`, and undo leads back to the draft; else they only count as
// what is applied. A station turned there is turned in the draft and in its steps too, except where a step had it otherwise. Whether anything changed.
export function follow(d, taking = true) {
  const now = { antennas: setAntennas(d.of), turns: setTurns(d.of) }, before = d.set, over = taking && now.antennas !== before.antennas;
  if (now.antennas === before.antennas && same(now.turns, before.turns)) return false;
  if (over) { keep(d); d.draft = fresh(d.of); if (!at(d)) d.name = null; }
  const moved = Object.keys(now.turns).filter(n => !same(now.turns[n], before.turns[n]));
  const turn = (draft, all) => {
    if ('facing' in draft) { if (moved.length && (all || draft.facing === before.turns.facing)) draft.facing = now.turns.facing; return; }
    for (const [n, e] of [['', draft.common], ...Object.entries(draft.own)]) if (moved.includes(n) && (all || same(e.turn, before.turns[n]))) e.turn = now.turns[n];
  };
  if (moved.length) { turn(d.draft, true); for (const steps of [d.undo, d.redo]) steps.forEach((s, i) => { const x = JSON.parse(s); turn(x[0], false); steps[i] = JSON.stringify(x); }); }
  d.set = now; return true;
}
// After the draft was applied.
export function settle(d) { d.set = { antennas: setAntennas(d.of), turns: setTurns(d.of) }; }

// ------------------------------------------------------------------------------------------- what the engine makes
// Has the engine make a preset for one entry. ask(preset, params) promises {antenna, outline}; tell(d, made) is called when the entry has changed.
export async function make(d, name, { preset, params, own = null, group = null }, ask, tell) {
  const e = at(d, name), id = ++serial; e.typed = { preset, params, own, was: own ? null : group ? nameKept(e) : null, id };
  tell(d, false);
  let made, says; try { made = await ask(preset, params); } catch (x) { says = x.message; }
  const now = at(d, name); if (!now || !now.typed || now.typed.id !== id) return;                                                   // the entry has gone on, or is no more
  if (says !== undefined) { now.typed = { ...now.typed, says }; tell(d, false); return; }
  keep(d, group); rememberOutline(made.antenna, made.outline);
  put(d, { antenna: made.antenna, preset, params, own, was: now.typed.was, turn: now.turn }, name); if (d.name === name) d.sel.clear();
  tell(d, group === null);
}
