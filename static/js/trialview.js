// Step "Try one instant": the paths of the draft at one moment, traced on the GPU of the machine this viewer runs on. Each
// link of the answer can be picked, and its rays are drawn in the scene. A trial says whether stations and users see each
// other as intended, and what share of the power a launch with these rays misses; it is not a part of the simulation.
import { fmt, fmtInt, h, pct } from './util.js';
import { numInput, selectEl } from './controls.js';
import { B, redraw } from './bench.js';

const MAX_RAYS = 256e6, MAX_LINKS = 128;
let busy = null, rays = 64e6, failed = '', picked = null;

export const trySum = ({ trial }) => trial ? `${trial.links.length} links at ${fmt(trial.t / 1000, 2)} s${stale() ? ' (the job has changed since)' : ''}` : 'optional';
const stale = () => B.trial && B.trial.job !== JSON.stringify(B.draft.job());

export function tryBody({ draft: d, options, trial }) {
  const why = options.trial.problem, moving = d.kind === 'tracked';
  if (why) return [h('div', { class: 'note' }, `Not available here: ${why}. It works in a viewer that runs on the machine with the GPU.`), h('div', { class: 'note' }, 'This step is optional. The commands of step 6 run the whole simulation there.')];
  const pairs = wanted(d), go = h('button', { class: 'xp-go', disabled: !!busy || !pairs.length || pairs.length > MAX_LINKS }, busy ? 'Tracing…' : 'Try this instant');
  go.onclick = () => run(d, pairs);
  const count = selectEl([[16e6, '16 million'], [64e6, '64 million'], [128e6, '128 million'], [MAX_RAYS, '256 million, as in a run']], rays, v => { rays = +v; });
  return [moving ? h('div', { class: 'fd-row' }, h('span', { class: 'fd-l' }, 'Moment'), h('div', { class: 'fd-c' }, numInput(+(B.time / 1000).toFixed(2), { min: 0, max: d.world.duration_ms / 1000, step: 0.1, onChange: v => { B.time = v * 1000; redraw(); } }), h('span', { class: 'mini' }, 's, or drag the marker below the map'))) : null,
    h('div', { class: 'fd-row' }, h('span', { class: 'fd-l' }, 'Rays'), h('div', { class: 'fd-c' }, count, h('span', { class: 'mini' }, 'per station'))),
    h('div', { class: 'xp-act' }, go, h('span', { class: 'mini tr-wait' }, busy ? '' : pairs.length > MAX_LINKS ? `${fmtInt(pairs.length)} links are too many for a trial (${MAX_LINKS} at most): leave out stations or users.` : `${pairs.length} links; some seconds, the first time about a minute`)),
    failed ? h('div', { class: 'note warn' }, failed) : null, ...(trial ? result(trial) : [])].filter(Boolean);
}
// Every chosen station with every chosen user.
function wanted(d) {
  const users = d.kind === 'tracked' ? [...d.users] : (d.points || (B.told && B.told.users) || []).map((_, i) => i);
  return d.stations.filter(s => s.on).flatMap(s => users.map(u => [s.name, u]));
}

async function run(d, links) {
  const job = d.job(), t = d.kind === 'tracked' ? Math.round(B.time) : 0, t0 = performance.now();
  failed = '';
  busy = setInterval(() => { const w = document.querySelector('.tr-wait'); if (w) w.textContent = `${Math.round((performance.now() - t0) / 1000)} s`; }, 500);
  redraw();
  try {
    const r = await B.ctx.postJson('/api/new/trial', { job: { ...job, name: job.name || 'trial' }, t_ms: t, rays, links });
    B.trial = { ...r, t, job: JSON.stringify(job) }; picked = null;
  } catch (e) { failed = e.message; }
  clearInterval(busy); busy = null; redraw();
  if (B.trial && !failed) show([...B.trial.links].sort((a, b) => (b.gain_db ?? -999) - (a.gain_db ?? -999))[0]);
}

function result(r) {
  const best = Math.max(...r.links.map(l => l.gain_db ?? -Infinity)), width = g => `${Math.max(2, 100 + (g - best) * 1.6)}%`;
  const line = l => h('button', { class: 'tr-row' + (picked === l.id ? ' on' : ''), onclick: () => show(l), title: 'Show its rays' }, h('span', { class: 'mono' }, `${l.station} → ${l.ue ?? l.id}`), h('i', { class: 'los' + (l.los ? '' : ' n'), title: l.los ? 'line of sight' : 'no line of sight' }),
    h('span', { class: 'tr-bar' }, l.gain_db === null ? '' : h('u', { style: { width: width(l.gain_db) } })), h('span', { class: 'mono r' }, l.gain_db === null ? 'no path' : `${fmt(l.gain_db, 1)} dB`), h('span', { class: 'mono r dim' }, fmtInt(l.paths)));
  return [h('div', { class: 'sub' }, h('span', { class: 'label' }, `Path gain at ${fmt(r.t / 1000, 2)} s`), h('span', { class: 'r mini' }, `${fmt(r.seconds, 1)} s${r.missing_share != null ? ` · about ${pct(r.missing_share, 1)} of the power missed` : ''}`)),
    stale() ? h('div', { class: 'note risky' }, 'The job has changed since. Try again to see the change.') : null, ...r.warnings.map(w => h('div', { class: 'note warn' }, w)), h('div', { class: 'tr-list' }, ...r.links.map(line))].filter(Boolean);
}
async function show(link) {
  if (!link) return;
  picked = link.id; redraw();
  const now = B.trial;
  try {
    const answer = await B.ctx.postJson('/api/link', { run: now.run, link: link.id, want_h: false, settings: { time: { span_ms: 0 } } });
    if (B.trial === now && picked === link.id && B.step === 'try') { if (B.draft.kind === 'tracked') { B.time = now.t; B.scene.setTime(now.t); } B.scene.setRays(answer); }
  } catch (e) { failed = e.message; redraw(); }
}
