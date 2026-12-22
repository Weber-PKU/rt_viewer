// Step "Follow, check, export": simulations under way in the folders this viewer opens, read again every 30 seconds while
// the step is open, and what to do with one that is done. The engine writes the numbers (progress.json, summary.log).
import { copyText, fmt, h } from './util.js';
import { B, hours, size } from './bench.js';

const EVERY_MS = 30000;
const WORD = { starting: 'starting', running: 'running', checking: 'checking', packing: 'packing', retrying: 'trying again', done: 'done', failed: 'failed', paused: 'paused' };
let timer = null, box = null;

export function followBody() {
  box = h('div', { class: 'fo-list' }, h('div', { class: 'note' }, 'Looking for runs…'));
  stopProgress(); refresh(); timer = setInterval(refresh, EVERY_MS);
  return [box];
}
export function stopProgress() { clearInterval(timer); timer = null; }

async function refresh() {
  if (!box || document.hidden) return;
  const into = box;
  let runs;
  try { runs = (await B.ctx.getJson('/api/new/progress')).runs; } catch (e) { into.replaceChildren(h('div', { class: 'note warn' }, e.message)); return; }
  into.replaceChildren(...(runs.length ? runs.map(item) : [h('div', { class: 'note' }, 'No simulation is under way in the folders this viewer opens. A run on another machine is seen by a viewer that runs there; command 3 of the last step prints how far it is.')]),
    h('div', { class: 'mini dim' }, `Read at ${new Date().toLocaleTimeString('en-GB')}, again every ${EVERY_MS / 1000} s.`));
}

function item(r) {
  const share = r.state === 'done' ? 1 : r.total_ms ? r.done_ms / r.total_ms : null, warn = (r.warnings || []).length;
  const facts = [share !== null && r.state !== 'done' ? `${Math.round(share * 100)} %` : null, r.total_ms && r.state !== 'done' ? `${fmt(r.done_ms / 1000, 2)} of ${fmt(r.total_ms / 1000, 2)} s` : null, r.left_s != null && r.state === 'running' ? `about ${hours(r.left_s)} left` : null,
    r.elapsed_s != null ? `${hours(r.elapsed_s)} used` : null, r.bytes != null ? size(r.bytes) : null, r.sessions > 1 ? `started ${r.sessions} times` : null].filter(Boolean);
  return h('div', { class: 'fo-run' }, h('div', { class: 'fo-head' }, h('b', { class: 'mono' }, r.name), h('span', { class: `fo-state ${r.state}` }, WORD[r.state] || r.state), r.stage && r.state === 'running' ? h('span', { class: 'mini' }, r.stage) : null),
    share === null ? null : h('div', { class: 'xp-bar' }, h('i', { style: { width: `${share * 100}%` } })), h('div', { class: 'mini' }, facts.join(' · ') || r.status),
    ...(r.warnings || []).map(w => h('div', { class: 'note warn' }, w)), !warn && r.state === 'running' ? h('div', { class: 'mini good' }, 'no warnings') : null,
    r.state === 'failed' ? h('div', { class: 'note warn' }, r.status) : null, r.log.length ? h('details', { class: 'more' }, h('summary', {}, 'Summary lines'), h('pre', { class: 'fo-log' }, r.log.join('\n'))) : null, h('div', { class: 'xp-tools' }, ...actions(r)));
}
function actions(r) {
  const cmd = (label, text) => { const b = h('button', { class: 'btn-text sm', title: text }, label); b.onclick = () => copyText(text).then(() => { b.textContent = 'Copied'; }, () => {}); return b; };
  if (r.state === 'running') return [cmd('Copy: pause it', `touch '${r.path}'/runs/*/'${r.name}'/PAUSE`)];
  if (r.state === 'done' && r.project) return [h('button', { class: 'btn-text sm', onclick: () => B.ctx.openProject(r.project, 'overview') }, 'See its checks'), h('button', { class: 'btn-text sm', onclick: () => B.ctx.openProject(r.project, 'explore') }, 'Explore'), h('button', { class: 'btn-text sm', onclick: () => B.ctx.openProject(r.project, 'export') }, 'Export')];
  return [];
}
