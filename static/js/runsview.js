// The card "Runs" of Simulation: the runs on every computer in use, how each stands, and what can be done with it. The states and the words are the
// engine's (`sim status`, `sim doctor`); the viewer asks for them in the background, and this page asks the viewer every few seconds
// while Simulation is open. A run belongs to the computer it runs on: closing the page ends nothing.
import { fmt, h, more, showIn } from './util.js';
import { B, hours, size } from './bench.js';
import { place } from './placeview.js';
import { stepsOf } from './taskview.js';
import { S } from './state.js';

const EVERY_MS = 2500, SOON_MS = 500, RECENT_S = 48 * 3600, SAID_MS = 8000;
const AT_WORK = new Set(['starting', 'running', 'pausing', 'retrying', 'checking', 'packing', 'judging']), PARTS = [['run', ['starting', 'running', 'pausing', 'retrying']], ['check', ['checking']], ['pack', ['packing']], ['doctor', ['judging']]];
const TONE = { SOUND: 'good', done: 'done', ATTENTION: 'warn', FAILED: 'bad', paused: 'warn', stopped: 'warn', failed: 'bad', unreadable: 'bad' };
let heard = null, box = null, adding = null, sum = null, again = () => {}, stop = () => {};   // heard: the last answer of the viewer; sum: where the number of runs at work stands
const open = new Set(), asking = new Set(), said = new Map(), doctors = new Map(), sure = new Set(), drawn = new Map();     // by run: open, the answer to a button, the doctor's report, whether Stop was pressed once, what is on the page

const keyOf = (c, p) => `${c.computer.alias}|${p.folder}`;

// The list, which is kept up to date until stopRuns() or until it is asked for anew.
export function runsBody(into = null) {
  let timer = null, over = false;
  stopRuns(); sum = into; box = h('div', { class: 'fo-list' }); drawn.clear();
  if (heard) draw(); else box.append(h('div', { class: 'note' }, 'Looking for runs…'));
  const look = async () => {
    let wait = EVERY_MS;
    if (!document.hidden) {
      try { heard = await B.ctx.getJson('/api/sim/runs'); if (over) return; draw(); if (heard.computers.some(c => !c.projects && !c.error)) wait = SOON_MS; } catch (e) { if (over) return; drawn.clear(); box.replaceChildren(h('div', { class: 'note warn' }, e.message)); }
    }
    timer = setTimeout(look, wait);
  };
  look(); again = () => { clearTimeout(timer); look(); };
  stop = () => { over = true; clearTimeout(timer); again = () => {}; };
  return [box, S.readOnly ? null : another()].filter(Boolean);
}
export function stopRuns() { stop(); }
export function lookAgain() { again(); }
// Opens a run in the list and brings it into view.
export function showRun(name, alias) {
  for (const c of heard ? heard.computers : []) for (const p of c.projects || []) if (p.name === name && c.computer.alias === alias) { open.add(keyOf(c, p)); draw(); showIn(box.parentElement, drawn.get(keyOf(c, p)).el); }
}

// ------------------------------------------------------------------------------------------- the list
// A part of the list is made anew only when it says something else, so that nothing moves under the pointer.
function kept(key, now, make) {
  const text = JSON.stringify(now), had = drawn.get(key);
  if (had && had.text === text) return had.el;
  const el = make(); drawn.set(key, { text, el }); return el;
}
// Puts these parts there; what is there already is not touched, so that a log keeps its place and a field its cursor.
function fill(el, parts) { if (parts.length !== el.childNodes.length || parts.some((p, i) => p !== el.childNodes[i])) el.replaceChildren(...parts); return el; }
function draw() {
  const n = heard.computers.flatMap(c => c.projects || []).filter(p => AT_WORK.has(p.state)).length; if (sum) sum.textContent = n ? `${n} at work` : '';
  const parts = heard.computers.map(c => {
    const key = `${c.computer.alias}|${c.computer.remote}|${c.computer.projects}`, runs = [...c.projects || []].sort((a, b) => time(b) - time(a)), recent = p => AT_WORK.has(p.state) || Date.now() / 1000 - time(p) < RECENT_S || p.state !== 'done';
    const tasks = heard.tasks.filter(t => t.kind !== 'fetch' && t.computer.alias === c.computer.alias && t.computer.projects === c.computer.projects), old = runs.filter(p => !recent(p));
    const head = kept(`head|${key}`, [c.name, c.engine, c.error, !!c.projects, runs.length], () => headOf(c, runs)), card = p => kept(keyOf(c, p), [p, p.progress && AT_WORK.has(p.state) ? Math.floor(ageOf(p.progress) / 60) : 0, taskOf(c, p), open.has(keyOf(c, p)), said.get(keyOf(c, p)), doctors.get(keyOf(c, p)), sure.has(keyOf(c, p))], () => cardOf(c, p));
    const doing = tasks.map(t => kept(`task|${t.id}`, t, () => h('div', { class: 'fo-run' }, h('div', { class: 'fo-head' }, h('b', { class: 'mono' }, t.name || 'engine and site')), h('div', { class: 'tk-list' }, ...stepsOf(t)))));
    const earlier = old.length ? kept(`old|${key}`, old.length, () => more(`old|${key}`, `Finished earlier (${old.length})`, h('div', { class: 'fo-list' }))) : null; if (earlier) fill(earlier.lastChild, old.map(card));
    return fill(kept(`computer|${key}`, '', () => h('div', { class: 'fo-computer' })), [head, ...doing, ...runs.filter(recent).map(card), earlier].filter(Boolean));
  });
  fill(box, parts.length ? parts : [kept('none', '', () => h('div', { class: 'note' }, 'This viewer opens single projects and no folder of them, so it has no list of runs.'))]);
  if (!S.readOnly) for (const c of heard.computers) for (const p of c.projects || []) if (open.has(keyOf(c, p))) askDoctor(c, p);
}
const way = q => q.work ?? q.share;                                              // how far it is: `work` also counts the launches ahead of what is solved
const ageOf = q => Date.now() / 1000 - Date.parse(q.updated) / 1000;                    // how long ago a run wrote down how far it is, in s
const time = p => Date.parse((p.progress && p.progress.updated) || p.started || 0) / 1000 || 0;
const taskOf = (c, p) => heard.tasks.find(t => t.kind === 'fetch' && t.name === p.name && t.computer.alias === c.computer.alias);

function headOf(c, runs) {
  const forget = !c.computer.here && !S.readOnly ? h('button', { class: 'btn-text sm', title: 'Take this server off the list. Its runs go on, and nothing there is changed', onclick: async () => { await B.ctx.postJson('/api/sim/keep', { computer: c.computer, on: false }); again(); } }, 'Hide') : null;
  return h('div', {}, h('div', { class: 'fo-where', title: c.computer.projects }, h('b', {}, c.computer.here ? `This computer` : c.name), h('span', { class: 'mini' }, c.computer.projects), forget),
    c.error ? h('div', { class: 'note warn' }, `${c.error}${c.projects ? ' What stands below was heard before.' : ''}`) : !c.projects ? h('div', { class: 'note' }, 'Asking…') : !runs.length ? h('div', { class: 'note' }, 'No run is here yet.') : null);
}

// ------------------------------------------------------------------------------------------- one run
function cardOf(c, p) {
  const key = keyOf(c, p), on = open.has(key), q = p.progress, busy = AT_WORK.has(p.state), word = p.state === 'done' ? p.verdict || 'done' : p.state, turn = () => { if (!open.delete(key)) open.add(key); draw(); };
  const facts = [q && busy ? `${Math.floor(way(q) * 100)} %` : '', q && busy && q.left_s !== null ? `${hours(q.left_s)} left` : '', p.cards && busy ? `card${p.cards.length > 1 ? 's' : ''} ${p.cards.join(', ')}` : '', p.bytes ? size(p.bytes) : '', p.warnings.length ? `${p.warnings.length} warning${p.warnings.length > 1 ? 's' : ''}` : '', q && busy && ageOf(q) >= 60 ? `as of ${hours(ageOf(q))} ago` : ''].filter(Boolean).join(' · ');
  const look = ['ATTENTION', 'FAILED'].includes(p.verdict) && p.state !== 'done', points = p.points.filter(x => x.state !== 'ok'), task = taskOf(c, p);
  return h('div', { class: 'fo-run' + (on ? ' on' : '') }, h('button', { class: 'fo-head', onclick: turn, title: on ? 'Close' : S.readOnly ? 'See its stages and its log' : 'See its stages, its log and the doctor’s words' }, h('b', { class: 'mono' }, p.name), look && busy ? h('span', { class: `fo-word ${TONE[p.verdict]}` }, p.verdict) : null, h('span', { class: `fo-word ${TONE[word] || 'run'}` }, word), h('i', { class: 'fo-turn' })),
    q && busy ? h('div', { class: 'xp-bar' }, h('i', { style: { width: `${way(q) * 100}%` } })) : null, h('div', { class: 'mini' }, facts || p.headline),
    look && !on ? h('div', { class: 'fo-point' }, points.length ? `${points[0].what}: ${points[0].says}` : p.headline) : null, on ? details(c, p, points) : null,
    h('div', { class: 'xp-tools fo-do' }, ...buttons(c, p, key)), said.has(key) ? h('div', { class: 'note' + (said.get(key).ok ? '' : ' warn') }, h('span', {}, said.get(key).says)) : null, task ? h('div', { class: 'tk-list' }, ...stepsOf(task)) : null);
}
function details(c, p, points) {
  const held = !AT_WORK.has(p.state) && p.state !== 'done', at = held ? (p.progress && p.progress.state === 'done' ? 1 : 0) : PARTS.findIndex(([, states]) => states.includes(p.state)), done = p.state === 'done', told = doctors.get(keyOf(c, p)), report = told && told.state === p.state ? told : null, q = p.progress;
  const track = h('div', { class: 'fo-track' }, ...PARTS.map(([name], k) => h('span', { class: done || k < at ? 'done' : k === at ? held ? 'held' : 'now' : '' }, name)));
  const all = report && report.points ? report.points.filter(x => x.state !== 'ok') : points, next = (report && report.next) || p.next;
  return h('div', { class: 'fo-more' }, track, h('div', { class: 'mini' }, p.headline), q && AT_WORK.has(p.state) ? h('div', { class: 'mini' }, `Stage: ${q.stage}${q.total ? `, ${fmt(q.done, 0)} of ${fmt(q.total, 0)} ${q.unit}` : ''}, ${hours(q.elapsed_s)} so far${q.sessions > 1 ? `, in ${q.sessions} sessions` : ''}`) : null,
    ...p.warnings.map(w => h('div', { class: 'note warn' }, h('span', {}, w))), p.summary.length ? h('pre', { class: 'rn-cmd' }, p.summary.join('\n')) : null,
    S.readOnly ? null : h('div', { class: 'fo-doctor' }, h('b', {}, 'Doctor'), report ? h('span', { class: `fo-word ${TONE[report.verdict] || 'run'}` }, report.verdict || '') : h('span', { class: 'mini' }, 'is looking…'), report && report.error ? h('span', { class: 'mini' }, report.error) : null),
    ...all.map(x => h('div', { class: 'fo-point' }, h('b', {}, `${x.what}: `), x.says, x.do ? h('div', {}, `→ ${x.do}`) : null)), next && !all.some(x => x.do === next) ? h('div', { class: 'mini' }, next) : null,
    report && report.links && report.links.length ? linkTable(report.links) : null, h('div', { class: 'mini dim' }, p.folder));
}
const linkTable = links => more('links', `Links (${links.length})`, h('div', { class: 'fo-links mono' }, ...['link', 'has paths', 'in sight', 'path gain'].map(t => h('span', { class: 'dim' }, t)),
  ...links.flatMap(l => [`${l.station} → ${l.user}`, l.has_paths === null ? '—' : `${fmt(l.has_paths * 100, 0)} %`, l.line_of_sight === null ? '—' : `${fmt(l.line_of_sight * 100, 0)} %`, l.gain_db === null ? '—' : `${fmt(l.gain_db, 1)} dB`].map(t => h('span', {}, t)))));

// The doctor reads every file of a finished project, so it is asked when a run is opened, and again when its state has changed.
async function askDoctor(c, p) {
  const key = keyOf(c, p); if ((doctors.get(key) || {}).state === p.state || asking.has(key)) return;
  asking.add(key);
  try { doctors.set(key, { ...await B.ctx.postJson('/api/sim/doctor', { computer: c.computer, folder: p.folder }), state: p.state }); } catch (e) { doctors.set(key, { error: e.message, state: p.state }); }
  asking.delete(key);
  if (box && box.isConnected) draw();
}

// ------------------------------------------------------------------------------------------- what can be done
function buttons(c, p, key) {
  const b = (label, onclick, title = null) => h('button', { class: 'btn-text', onclick, title }, label), can = what => p.can.includes(what), tell = r => { said.set(key, r); sure.delete(key); draw(); again(); if (r.ok) setTimeout(() => { if (said.get(key) === r) { said.delete(key); if (box.isConnected) draw(); } }, SAID_MS); };
  const steer = (what, more_ = {}) => async e => {
    e.target.disabled = true; said.delete(key);
    try { tell({ ...await B.ctx.postJson(`/api/sim/${what}`, { computer: c.computer, folder: p.folder, ...more_ }), what }); } catch (x) { tell({ ok: false, says: x.message }); }
  };
  if (sure.has(key) && can('stop')) return [h('span', { class: 'fo-ask' }, 'Stop it now? What it computed since its last checkpoint is computed again when it is resumed.'), b('Stop', steer('stop')), b('Keep it running', () => { sure.delete(key); draw(); })];
  const last = said.get(key), card = h('input', { class: 'input', value: (p.cards || [0]).join(','), title: 'The graphics card on which it goes on, as nvidia-smi counts', style: { width: '46px' } }), cards = () => card.value.split(/[ ,]+/).filter(Boolean).map(Number);
  const fetching = taskOf(c, p), look = place_ => b('Open in Explore', async e => { e.target.disabled = true; try { await B.ctx.openFolder(place_, 'explore'); } catch (x) { tell({ ok: false, says: x.message }); } });
  return [can('pause') ? b('Pause', steer('pause'), 'It saves its state and frees the card') : null, ...(can('resume') ? [b('Resume', e => steer('resume', { cards: cards() })(e)), p.state === 'pausing' ? null : h('span', { class: 'mini' }, 'on card'), p.state === 'pausing' ? null : card] : []),
    last && !last.ok && last.what === 'resume' && last.doctor && last.doctor.verdict === 'ATTENTION' ? b('Resume anyway', e => steer('resume', { cards: cards(), anyway: true })(e)) : null, can('stop') ? b('Stop', () => { sure.add(key); draw(); }) : null,
    p.fetch && !p.here ? h('button', { class: 'btn-text', disabled: !!fetching && fetching.state === 'running', onclick: async e => { e.target.disabled = true; try { await B.ctx.postJson('/api/sim/fetch', { computer: c.computer, folder: p.folder }); again(); } catch (x) { tell({ ok: false, says: x.message }); } }, title: `Copy it to ${B.options.servers.fetched_to} and check every file` }, 'Fetch') : null,
    p.here && p.state === 'done' ? look(p.here) : null].filter(Boolean);
}

// Another server whose runs are to be seen: those that were started with the commands, or from another computer.
function another() {
  const p = place(); adding ??= { alias: '', projects: p.projects.server, remote: p.remote };
  const field = (k, o) => h('input', { class: 'input', value: adding[k], oninput: e => { adding[k] = e.target.value.trim(); }, ...o }), why = h('div', { class: 'fd-wrong' });
  const go = h('button', { class: 'btn-text', onclick: async () => { try { await B.ctx.postJson('/api/sim/keep', { computer: adding }); why.textContent = ''; again(); } catch (e) { why.textContent = e.message; } } }, 'Show its runs');
  return more('another', 'Another server', h('div', { class: 'fo-add' }, h('span', {}, 'Server'), field('alias', { list: 'sshNames2', placeholder: 'its name after ssh' }), h('span', {}, 'Projects in'), field('projects'), h('span', {}, 'Engine and site in'), field('remote', { placeholder: '~, the home' })),
    h('datalist', { id: 'sshNames2' }, ...B.options.servers.names.map(n => h('option', { value: n }))), h('div', { class: 'xp-tools' }, go), why);
}
