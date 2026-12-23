// What the viewer does step by step in the background: copying to a server, starting, fetching (runs.py, Task). Each step says what
// it does, what came of it and, where it failed, what to do.
import { h } from './util.js';
import { B } from './bench.js';

const LOOK_MS = 600, MARK = { running: '…', done: '✓', failed: '!' };
const seconds = s => s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`;

export function stepsOf(t) {
  const stop = h('button', { class: 'btn-text sm', onclick: () => { stop.disabled = true; B.ctx.postJson('/api/sim/cancel', { id: t.id }).catch(() => {}); } }, 'Cancel');
  return [...t.steps.map(s => h('div', { class: `tk-step ${s.state}` }, h('i', {}, MARK[s.state]), h('div', {}, h('div', { class: 'tk-what' }, s.what, h('span', { class: 'mini' }, s.state === 'running' || s.s >= 2 ? seconds(s.s) : '')),
    s.share !== null ? h('div', { class: 'xp-bar' }, h('i', { style: { width: `${s.share * 100}%` } })) : null, s.says ? h('div', { class: 'tk-says' }, s.says) : null, s.do ? h('div', { class: 'tk-do' }, `→ ${s.do}`) : null))), t.can_cancel ? stop : null].filter(Boolean);
}
// Asks how far a task is and shows it until it ends; resolves with how it ended. What is shown is dropped once `alive` says no.
export async function follow(id, show, alive = () => true) {
  for (;;) {
    let t;
    try { t = await B.ctx.getJson(`/api/sim/task?id=${id}`); } catch (e) {
      if (e.status === undefined) { await new Promise(r => setTimeout(r, 3 * LOOK_MS)); if (alive()) continue; return null; }           // the viewer does not answer: it may be back soon
      t = { id, state: 'failed', steps: [{ what: 'Lost sight of it', state: 'failed', says: e.message, do: '', share: null, s: 0 }] };
    }
    if (!alive()) return null;
    show(t);
    if (t.state !== 'running') return t;
    await new Promise(r => setTimeout(r, LOOK_MS));
    if (!alive()) return null;
  }
}
