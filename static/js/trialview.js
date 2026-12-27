// Step "Try one instant": the paths of the draft at one moment, traced on the graphics card of the computer this viewer runs on.
// Each link of the answer can be picked, and its rays are drawn in the scene. A trial says whether stations and users see each
// other as intended, and what share of the power a launch with these rays misses; it is not a part of the simulation.
//
// It ends when it is cancelled and when the page is left: the request is given up, and the viewer then ends the process that
// traces (trial.py).
import { fmt, fmtInt, h, pct } from './util.js';
import { numInput, selectEl } from './controls.js';
import { mini, note, row } from './benchrows.js';
import { message } from './jobfields.js';
import { sectorsOf } from './draft.js';
import { B, redraw } from './bench.js';
import { houseOf } from './benchusers.js';
import { ROOMS } from './indoors.js';

const MAX_RAYS = 256e6, MAX_LINKS = 128, LOOK_MS = 700, TIMES = 'The first one takes about a minute, the next ones a few seconds. After a mechanism was switched, one takes longer again.';
let busy = null, rays = 64e6, failed = '', picked = null;                       // busy: {since, stage, tag, stop: AbortController, timer} of the one under way

export const trySum = ({ trial }) => busy ? 'tracing…' : trial ? `${trial.links.length} links at ${fmt(trial.t / 1000, 2)} s${stale() ? ' (the job has changed since)' : ''}` : 'optional';
const stale = () => B.trial && B.trial.job !== JSON.stringify(B.draft.job());

export function tryBody({ draft: d, options, trial }) {
  const { problem, computer, card } = options.trial, moving = d.kind === 'tracked';
  if (problem) return [note(`Not available here: ${problem}. It works in a viewer that runs on the computer with the graphics card.`), note('This step is optional. Step 7 gives the commands for the whole simulation.')];
  const pairs = wanted(d), many = pairs.length > MAX_LINKS;
  const count = selectEl([[16e6, '16 million'], [64e6, '64 million'], [128e6, '128 million'], [MAX_RAYS, '256 million, as in a run']], rays, v => { rays = +v; });
  return [moving ? row('Moment', numInput(+(B.time / 1000).toFixed(2), { min: 0, max: d.world.duration_ms / 1000, step: 0.1, onChange: v => { B.time = v * 1000; redraw(); } }), mini('s, or drag the marker below the map')) : null,
    row('Rays', count, mini('per station')), note(`It runs on ${computer}, ${card}. ${TIMES}`),
    busy ? h('div', { class: 'tr-busy' }, h('span', { class: 'tr-stage' }, doing()), h('button', { class: 'btn-text', onclick: cancelTrial }, 'Cancel'))
      : h('div', { class: 'xp-act' }, h('button', { class: 'xp-go', disabled: !pairs.length || many, onclick: () => run(d, pairs) }, 'Try this instant'),
        mini(many ? `${fmtInt(pairs.length)} links are too many for a trial (${MAX_LINKS} at most): leave out stations or users.` : `${pairs.length} links`)),
    ...failed.split('\n').filter(Boolean).map(line => h('div', { class: 'note warn' }, message(line.replace(/^\s*- /, '')).text)), ...(trial && !busy ? result(trial) : [])].filter(Boolean);
}
// Every chosen station with every chosen user.
function wanted(d) {
  const users = d.kind === 'tracked' ? [...d.users] : (d.points || (B.told && B.told.users) || []).map((_, i) => i);
  return d.stations.filter(s => s.on).flatMap(sectorsOf).flatMap(s => users.map(u => [s.name, u]));
}

// ------------------------------------------------------------------------------------------- one trial
const doing = () => `${busy.stage[0].toUpperCase()}${busy.stage.slice(1)}… ${Math.round((performance.now() - busy.since) / 1000)} s`;
// The viewer knows what the process is doing; the page asks it while it waits.
async function look() {
  const me = busy;
  try { const { stage } = await B.ctx.getJson(`/api/new/trial?tag=${me.tag}`); if (stage) me.stage = stage; } catch { /* asked again soon */ }
  const el = document.querySelector('.tr-stage'); if (el && busy === me) el.textContent = doing();
}
export function cancelTrial() { if (busy) busy.stop.abort(); }

async function run(d, links) {
  const job = d.job(), t = d.kind === 'tracked' ? Math.round(B.time) : 0, me = busy = { since: performance.now(), stage: 'starting', tag: Math.random().toString(36).slice(2), stop: new AbortController() };
  failed = ''; me.timer = setInterval(look, LOOK_MS); redraw();
  try {
    const r = await B.ctx.postJson('/api/new/trial', { job: { ...job, name: job.name || 'trial' }, t_ms: t, rays, links, tag: me.tag }, me.stop.signal);
    B.trial = { ...r, t, job: JSON.stringify(job) }; picked = null;
  } catch (e) { failed = me.stop.signal.aborted ? 'Cancelled. The next one starts anew and takes about a minute again.' : e.message; }
  clearInterval(me.timer); busy = null; redraw();
  if (B.trial && !failed) show([...B.trial.links].sort((a, b) => (b.gain_db ?? -999) - (a.gain_db ?? -999))[0]);
}

function result(r) {
  const best = Math.max(...r.links.map(l => l.gain_db ?? -Infinity)), width = g => `${Math.max(2, 100 + (g - best) * 1.6)}%`;
  const line = l => h('button', { class: 'tr-row' + (picked === l.id ? ' on' : ''), onclick: () => show(l), title: 'Show its rays' }, h('span', { class: 'mono' }, `${l.station} → ${l.ue ?? l.id}`), h('i', { class: 'los' + (l.los ? '' : ' n'), title: l.los ? 'line of sight' : 'no line of sight' }),
    h('span', { class: 'tr-bar' }, l.gain_db === null ? '' : h('u', { style: { width: width(l.gain_db) } })), h('span', { class: 'mono r' }, l.gain_db === null ? 'no path' : `${fmt(l.gain_db, 1)} dB`), h('span', { class: 'mono r dim' }, fmtInt(l.paths)));
  return [h('div', { class: 'sub' }, h('span', { class: 'label' }, `Path gain at ${fmt(r.t / 1000, 2)} s`), h('span', { class: 'r mini' }, `${fmt(r.seconds, 1)} s${r.missing_share != null ? ` · about ${pct(r.missing_share, 1)} of the power missed` : ''}`)),
    stale() ? h('div', { class: 'note risky' }, 'The job has changed since. Try again to see the change.') : null, ...r.warnings.map(w => h('div', { class: 'note warn' }, w)), h('div', { class: 'tr-list' }, ...r.links.map(line)), r.links.some(l => l.id === picked && houseOf(l.ue)) ? h('div', { class: 'note' }, ROOMS) : null].filter(Boolean);
}
async function show(link) {
  if (!link) return;
  picked = link.id; B.house = houseOf(link.ue); redraw();
  const now = B.trial;
  try {
    const answer = await B.ctx.postJson('/api/link', { run: now.run, link: link.id, want_h: false, settings: { time: { span_ms: 0 } } });
    if (B.trial === now && picked === link.id && B.step === 'try') { if (B.draft.kind === 'tracked') { B.time = now.t; B.scene.setTime(now.t); } B.scene.setRays(answer); }
  } catch (e) { failed = e.message; redraw(); }
}
