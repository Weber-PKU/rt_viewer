// Step "Follow, check, export": simulations under way or lately done in the folders this viewer opens. How each stands is the word
// of the engine's doctor (progress.py), with its reasons and what to do. While the step is open, the runs are asked for again every
// half minute.
import { copyText, fmt, h } from './util.js';
import { B, hours, size } from './bench.js';

const EVERY_MS = 30000, TONE = { READY: 'good', RUNNING: 'run', SOUND: 'good', ATTENTION: 'warn', FAILED: 'bad' };
let timer = null, box = null;
const said = new Map();                                                         // path of a project -> the doctor's last word on it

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
  const cards = runs.map(r => h('div', { class: 'fo-run' }, ...card(r, said.get(r.path))));
  into.replaceChildren(...(runs.length ? cards : [h('div', { class: 'note' }, 'No simulation is under way in the folders this viewer opens. One on another computer is seen by a viewer that runs there, and block 3 of step 7 says how it stands.')]),
    h('div', { class: 'mini dim' }, `Read at ${new Date().toLocaleTimeString('en-GB')}, again every ${EVERY_MS / 1000} s.`));
  runs.forEach(async (r, i) => {
    try { said.set(r.path, await B.ctx.getJson(`/api/new/doctor?path=${encodeURIComponent(r.path)}`)); } catch (e) { said.set(r.path, { error: e.message }); }
    cards[i].replaceChildren(...card(r, said.get(r.path)));
  });
}

// One run. d: the doctor's report, as `doctor --json` writes it; undefined while it is asked for.
function card(r, d) {
  const name = h('b', { class: 'mono' }, r.name);
  if (!d) return [h('div', { class: 'fo-head' }, name, h('span', { class: 'mini' }, 'the doctor is looking…'))];
  if (d.error) return [h('div', { class: 'fo-head' }, name), h('div', { class: 'note warn' }, d.error)];
  const p = d.progress, facts = p ? [p.left_s != null ? `about ${hours(p.left_s)} left` : null, p.bytes ? size(p.bytes) : null].filter(Boolean).join(' · ') : '';
  return [h('div', { class: 'fo-head' }, name, h('span', { class: `fo-word ${TONE[d.verdict]}` }, d.verdict)), h('div', { class: 'mini' }, d.headline),
    p ? h('div', { class: 'xp-bar' }, h('i', { style: { width: `${p.share * 100}%` } })) : null, facts ? h('div', { class: 'mini' }, facts) : null,
    ...d.points.filter(x => x.state !== 'ok').map(x => h('div', { class: 'fo-point' }, h('b', {}, `${x.what}: `), x.says, x.do ? h('div', {}, `→ ${x.do}`) : null)),
    d.next ? h('div', { class: 'note' }, d.next) : null, d.links && d.links.length ? linkTable(d.links) : null, h('div', { class: 'xp-tools' }, ...actions(r, d))].filter(Boolean);
}
const linkTable = links => h('details', { class: 'more' }, h('summary', {}, `Links (${links.length})`), h('div', { class: 'fo-links mono' }, ...['link', 'has paths', 'in sight', 'path gain'].map(t => h('span', { class: 'dim' }, t)),
  ...links.flatMap(l => [`${l.station} → ${l.user}`, `${fmt(l.has_paths * 100, 0)} %`, `${fmt(l.line_of_sight * 100, 0)} %`, l.gain_db == null ? '—' : `${fmt(l.gain_db, 1)} dB`].map(t => h('span', {}, t)))));

function actions(r, d) {
  const open = (label, view) => h('button', { class: 'btn-text sm', onclick: () => B.ctx.openProject(r.project, view) }, label);
  if (d.verdict === 'RUNNING') {
    const pause = h('button', { class: 'btn-text sm' }, 'Copy the command that pauses it');
    pause.onclick = () => copyText(`touch '${r.path}'/runs/*/'${r.name}'/PAUSE`).then(() => { pause.textContent = 'Copied'; }, () => {});
    return [pause];
  }
  return r.project ? [open('Explore', 'explore'), open('Export', 'export')] : [];
}
