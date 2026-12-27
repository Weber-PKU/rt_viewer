// Simulation as a workbench: one step after another, each showing its effect in the scene, with what the simulation
// takes always beside it. Nothing about a job is decided here: its fields, limits, risks, hours and disk come from the
// engine (/api/new/*). The last step runs it: here, with commands or by an agent (runview.js). All runs stand beside the steps (runsview.js).
//
// This file holds the frame: the steps, the scene, the time strip and the running estimate, and what sets a step or everything back.
// What each step contains is in benchsteps.js, the draft and its job in draft.js, the scene in benchscene.js.
import { debounce, fmt, h, showIn } from './util.js';
import { Draft } from './draft.js';
import { BY_HAND, fieldsOf, message, stepOf } from './jobfields.js';
import { flyButton } from './fly.js';
import { Motion } from './motion.js';
import { BenchScene } from './benchscene.js';
import { STEPS } from './benchsteps.js';
import { wavelength } from './bands.js';
import { S } from './state.js';
import { pillsEl } from './controls.js';
import { cancelTrial } from './trialview.js';
import { clickMap, opened as openHouse, pickUser, placeCar, streetClick } from './benchusers.js';
import { insideButton } from './inside.js';
import { place as chosenPlace } from './placeview.js';
import { runsBody, stopRuns } from './runsview.js';

export const hours = s => s >= 5400 ? `${fmt(s / 3600, 1)} h` : s >= 90 ? `${Math.round(s / 60)} min` : `${Math.max(1, Math.round(s))} s`;
export const size = b => b >= 2 ** 30 ? `${fmt(b / 2 ** 30, 1)} GB` : `${Math.max(1, Math.round(b / 2 ** 20))} MB`;

// What the steps work with. told: the engine's last answer about the draft, its messages as {text, fields}; time: the moment
// shown, in ms; trial: the last instant tried; house: the building that is looked into (benchusers.js). current(): the answer, while the draft is still
// what it was asked about.
export const B = { ctx: null, options: null, draft: null, told: null, step: 'scene', time: 0, picked: null, trial: null, height: 1.5, scene: null, motion: null, house: null, current: () => counted === figures() ? B.told : null };
let ui = null, asked = 0, opened = 0, asking = false, counted = '';        // asking: whether everything is to be set back; counted: what the last answer was about; asked: grows with every change and question, so that only the answer to the last one counts

export function initBench(ctx) { B.ctx = ctx; }

export async function showBench(page) {
  const me = ++opened;
  if (!ui) page.replaceChildren(h('div', { class: 'note bn-wait' }, 'Reading what the site offers…'));
  try { B.options = await B.ctx.getJson('/api/new/options'); } catch (e) {
    if (me === opened) { ui = null; page.replaceChildren(h('section', { class: 'card bn-none' }, h('div', { class: 'card-head' }, h('span', { class: 'label' }, 'Simulation')), h('div', { class: 'card-body' }, h('div', { class: 'note warn' }, e.message)))); }
    return;
  }
  if (me !== opened) return;
  if (B.options.problem) return showRunsOnly(page);
  B.draft ??= Draft.restore(B.options) || newDraft('tracked');
  if (!ui) build(page);
  ui.inside.classList.toggle('on', S.view.inside); ui.runs.replaceChildren(...runsBody(ui.atWork)); openStep(B.step); loadWorld(); changed();
}
// Without a site there is no job to prepare, but runs on servers can still be followed, steered and fetched.
function showRunsOnly(page) {
  closeStep(); ui = null;
  const card = (title, cls, ...body) => h('section', { class: `card ${cls}` }, h('div', { class: 'card-head' }, h('span', { class: 'label' }, title)), h('div', { class: 'card-body' }, ...body));
  page.replaceChildren(h('div', { class: 'bn-alone' }, card('Simulation', '', h('div', { class: 'note warn' }, `Nothing can be simulated from here: ${B.options.problem}.`)), card('Runs', 'bn-runs', ...runsBody())));
}
// A fresh draft; it begins with the world of the run that is open.
export function newDraft(kind, words = {}) {
  const run = B.ctx.getRun(), w = run && run.det.info && run.det.info.world;
  return new Draft(B.options, kind, { ...words, world: w && w.spec && w.spec.id });
}
// What the draft would be with nothing changed.
export const fresh = () => newDraft(B.draft.kind);
export function hideBench() { asked++; closeStep(); stopRuns(); play(false); cancelTrial(); }
// What the open step does again and again, such as asking for the state of the graphics cards, ends when it is closed or drawn anew.
const closers = [];
export function whileOpen(stop) { closers.push(stop); }
function closeStep() { while (closers.length) closers.pop()(); }

// ------------------------------------------------------------------------------------------- the frame
function build(page) {
  const el = h('div', { id: 'benchScene' });
  ui = { top: h('div', { class: 'bn-top' }), steps: h('div', { class: 'bn-steps' }), cost: h('div', {}), say: h('div', { class: 'bn-say' }), counting: h('span', { class: 'head-val' }), runs: h('div', { class: 'card-body' }), atWork: h('span', { class: 'head-val' }), strip: h('div', { class: 'bn-strip' }), hint: h('div', { class: 'bn-hint', hidden: true }), inside: insideButton(() => drawScene()), rows: new Map() };
  const shape = pillsEl([['3d', '3D'], ['plan', 'Plan']], '3d', v => B.scene.view.setView(v), 'pills glass'), all = h('button', { class: 'btn-text glass', onclick: () => B.scene.frame() }, 'Show all');
  page.replaceChildren(ui.steps,
    h('div', { class: 'bn-mid' }, h('section', { class: 'card flush bn-scene' }, el, h('div', { class: 'ov ov-tr' }, shape, flyButton(), ui.inside, all), ui.hint), ui.strip),
    h('aside', { class: 'bn-side' }, h('section', { class: 'card bn-takes' }, h('div', { class: 'card-head' }, h('span', { class: 'label' }, 'What it takes'), ui.counting), h('div', { class: 'card-body' }, ui.cost, ui.say)),
      h('section', { class: 'card bn-runs' }, h('div', { class: 'card-head' }, h('span', { class: 'label' }, 'Runs'), ui.atWork), ui.runs)));
  B.scene = new BenchScene(el, {
    pickStation: name => { if (B.step !== 'stations') return openStep('stations', name); B.picked = B.picked === name ? null : name; redraw(); },
    moveStation: (name, [x, y]) => { const s = B.draft.station(name); s.position = [x, y, s.position[2]]; changed(); refreshNumbers(); B.scene.drawStations(); },
    turnStation: (name, az) => { B.draft.station(name).azimuth_deg = az; changed(); refreshNumbers(); B.scene.drawStations(); },
    toggleUser: pickUser, clickMap,
    pickGround: p => { const what = B.scene.adding, as = B.scene.addingAs; B.scene.setAdding(null); hint(''); if (p) place(p, what, as); },
    movePoint: (i, [x, y]) => { const p = B.draft.points[i]; if (Array.isArray(p)) B.draft.points[i] = [x, y, p[2]]; else p.at = [x, y]; changed(); },
    changed: () => redraw(),
  });
  ui.steps.append(ui.top);
  for (const s of STEPS) {
    const head = h('button', { class: 'bn-head', onclick: () => openStep(B.step === s.id ? null : s.id) }, h('b', {}, s.title), h('span', { class: 'bn-sum' })), body = h('div', { class: 'bn-body', hidden: true });
    const row = h('section', { class: 'card bn-step', 'data-step': s.id }, head, body);
    ui.rows.set(s.id, { row, body, sum: head.lastChild }); ui.steps.append(row);
  }
}
// Something placed by a click on the ground: a new station, or a user of a still scene.
function place(p, what, as) {
  if (B.step === 'stations') { const s = B.draft.addStation([+p[0].toFixed(2), +p[1].toFixed(2)], as || {}); B.picked = s.name; }
  else if (streetClick(p)) return;
  else if (what === 'car') return placeCar(p);
  else { B.draft.points.push([+p[0].toFixed(2), +p[1].toFixed(2), +(p[2] + B.height).toFixed(2)]); startAdding('user'); }
  changed(); redraw();
}
export function startAdding(what, as = null) { B.scene.setAdding(what, as); hint({ station: `Click where the new ${as && as.sectors > 1 ? 'site' : 'station'} stands.`, car: 'Click where the car is at the start.', user: 'Click to place a user in the street, or on a building to look inside; Esc ends it.' }[what]); }
export function hint(text) { ui.hint.hidden = !text; ui.hint.textContent = text; }
document.addEventListener('keydown', e => { if (e.key === 'Escape' && B.scene && B.scene.adding) { B.scene.setAdding(null); hint(''); } });

// The title that was clicked stays under the pointer, also when a step above it closes.
export function openStep(id, picked = null) {
  const last = B.step, row = (ui.rows.get(id || last) || {}).row, top = row && row.getBoundingClientRect().top;
  if (id !== B.step) { B.scene.setAdding(null); hint(''); }
  if (id !== 'try') B.scene.setRays(null);
  B.step = id; if (picked) B.picked = picked;
  redraw();
  if (row) ui.steps.scrollTop += row.getBoundingClientRect().top - top;
  if (id && id !== last) showIn(ui.steps, row);
}

// ------------------------------------------------------------------------------------------- drawing
// Everything that depends on the draft, after a choice was made. While something is dragged, only the scene follows.
export function redraw() {
  closeStep();
  for (const s of STEPS) {
    const { row, body, sum } = ui.rows.get(s.id), on = s.id === B.step;
    row.classList.toggle('on', on); body.hidden = !on; sum.textContent = on ? '' : s.sum(B);
    if (on) body.replaceChildren(...s.body(B).filter(Boolean), h('div', { class: 'bn-next' }, ...next(s))); else body.replaceChildren();
  }
  const open = STEPS.find(s => s.id === B.step); if (open && open.told) open.told(B);
  drawBack(); tellRows(); drawStrip(); drawScene();
}
const next = s => { const n = STEPS[STEPS.indexOf(s) + 1]; return [h('span', { class: 'bn-back' }), n ? h('button', { class: 'btn-text', onclick: () => openStep(n.id) }, `Next: ${n.title} →`) : null]; };

// ------------------------------------------------------------------------------------------- back to the recommended settings
// The button of the open step is there while something in it differs; the one for everything asks once, since it throws work away.
function drawBack() {
  const d = B.draft, base = fresh(), differs = step => d.differs(step, fieldsOf(step), base), steps = Object.keys(BY_HAND).filter(s => s !== 'run');
  const button = (label, onclick, disabled = false) => h('button', { class: 'btn-text', onclick, disabled }, label), then = () => { B.picked = null; B.house = null; loadWorld(); changed(); redraw(); };
  const slot = ui.steps.querySelector('.bn-back');
  if (slot) slot.replaceChildren(...(steps.includes(B.step) && differs(B.step) ? [button('Back to recommended', () => { d.setBack(B.step, fieldsOf(B.step), base); then(); })] : []));
  const answer = yes => () => { asking = false; if (yes) { B.draft = newDraft(d.kind, { name: d.name, note: d.note }); then(); } else drawBack(); };
  ui.top.replaceChildren(...(asking ? [h('span', {}, 'Set everything back? Stations, users, time and all settings are lost; name, note and server stay.'), button('Set back', answer(true)), button('Keep', answer(false))]
    : [button('Back to the recommended settings', () => { asking = true; drawBack(); }, !steps.some(differs))]));
}
export function drawScene() {
  const d = B.draft, told = B.told || {}, house = openHouse(), at = B.step === 'users'; ui.inside.hidden = !(B.house && (at || B.step === 'try')); ui.inside.classList.toggle('on', S.view.inside);
  B.scene.show({ stations: d.stations, picked: B.picked, panel: panelOf(d), lam: wavelength(d.value('system.carrier_hz')), step: B.step, users: d.users || new Set(), window: d.kind === 'tracked' ? d.window : [0, 0],
    points: d.kind === 'static' && d.points && d.points.map(p => d.positionOf(p)), house, kinds: at && d.open ? d.buildings(told).filter(b => b.walls && !(house && house.name === b.name)) : null, more: d.kind === 'tracked' ? d.more.map(b => ({ at: b.building ? d.positionOf({ ...b, height_m: 1.5 }) : [...b.at, 1.5], text: '+' })) : [], dots: d.kind === 'static' && !d.points ? told.users : null, bare: d.value('foliage.season') === 'bare', crowns: d.settings.foliage ? crowns(told.scene_folder || B.options.scene_folder, d.settings.foliage.crowns) : null });
}
// The crowns of a scene, read once when leaves are first switched on; the scene is drawn again when they arrive.
const crownsOf = new Map();
function crowns(folder, file) {
  const key = `${folder}|${file || ''}`;
  if (!crownsOf.has(key)) {
    crownsOf.set(key, []);
    B.ctx.getJson(`/api/new/crowns?folder=${encodeURIComponent(folder)}${file ? `&file=${encodeURIComponent(file)}` : ''}`).then(r => { crownsOf.set(key, r.crowns); drawScene(); }, () => crownsOf.delete(key));
  }
  return crownsOf.get(key);
}
export const panelOf = d => ({ ...B.options.station_list[0].panel, ...(d.settings.system.panel || {}) });
// The numbers of the open step follow what is dragged in the scene without the step being built again.
function refreshNumbers() { for (const i of ui.steps.querySelectorAll('input[data-now]')) if (document.activeElement !== i) i.value = i._now(); }

// ------------------------------------------------------------------------------------------- the time strip of a moving world
let playing = null;
function drawStrip() {
  const d = B.draft, on = d.kind === 'tracked' && B.motion;
  ui.strip.hidden = !on; if (!on) return;
  const T = d.world.duration_ms, pc = t => `${t / T * 100}%`, sec = t => fmt(t / 1000, 1);
  const knob = h('i', { class: 'bs-now' }), win = h('i', { class: 'bs-win', title: 'The stretch that is simulated: drag it or its ends' }), left = h('i', { class: 'bs-end' }), right = h('i', { class: 'bs-end' }), bar = h('div', { class: 'bs-bar' }, win, left, right, knob), text = h('span', { class: 'mono' });
  const put = () => { const [x, y] = d.window; win.style.left = left.style.left = pc(x); win.style.width = pc(y - x); right.style.left = pc(y); knob.style.left = pc(B.time); text.textContent = `${sec(B.time)} s · simulated ${sec(x)}–${sec(y)} s of ${sec(T)} s`; };
  const button = h('button', { class: 'btn-play sm', title: 'Play the world', onclick: () => play(!playing) }, h('span', { html: playing ? '<svg viewBox="0 0 16 16"><path d="M4.5 3.5h2.5v9H4.5zM9 3.5h2.5v9H9z" fill="currentColor"/></svg>' : '<svg viewBox="0 0 16 16"><path d="M5 3.5v9l7.5-4.5z" fill="currentColor"/></svg>' }));
  ui.strip.replaceChildren(button, bar, text); ui.stripPut = put; put();
  const at = e => { const r = bar.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * T; }, least = 100;                                              // the strip changes the stretch by about so many ms
  const drag = (el, start) => { el.onpointerdown = e => { e.stopPropagation(); bar.setPointerCapture(e.pointerId); const move = start(at(e)); move(at(e)); bar.onpointermove = ev => move(at(ev)); }; };
  bar.onpointerup = bar.onpointercancel = () => { const w = bar.onpointermove; bar.onpointermove = null; if (w) drawScene(); };
  const set = (x, y) => { d.setWindow(x, y, least); put(); changed(); };
  drag(bar, () => t => { B.time = Math.round(t); put(); B.scene.setTime(B.time); });
  drag(win, t0 => { const [x, y] = d.window; return t => { const k = Math.max(-x, Math.min(T - y, t - t0)); set(x + k, y + k); }; });
  drag(left, () => t => set(Math.min(t, d.window[1] - least), d.window[1])); drag(right, () => t => set(d.window[0], Math.max(t, d.window[0] + least)));
}
function play(on) {
  cancelAnimationFrame(playing); playing = null;
  if (on && B.motion) {
    let last = performance.now();
    const step = now => { const [a, b] = B.draft.window; B.time += now - last; last = now; if (B.time > b || B.time < a) B.time = a; B.scene.setTime(B.time); if (ui.stripPut) ui.stripPut(); playing = requestAnimationFrame(step); };
    playing = requestAnimationFrame(step);
  }
  if (ui) drawStrip();
}
// The movement of the chosen world, read once per world.
const worlds = new Map();
export async function loadWorld() {
  const id = B.draft.world.id;
  if (id && !worlds.has(id)) try { worlds.set(id, new Motion(await B.ctx.getJson(`/api/new/world?id=${encodeURIComponent(id)}`))); } catch (e) { hint(e.message); return; }
  if (id !== B.draft.world.id) return;                   // another choice was made meanwhile
  B.motion = id ? worlds.get(id) : null; B.scene.setMotion(B.motion, B.options.cars); B.time = Math.min(B.time, B.draft.world.duration_ms); redraw();
}

// ------------------------------------------------------------------------------------------- what it takes
// After every change the draft is kept, and the engine says what it means. Until it has answered, the figures of the earlier choice are pale, so
// that nobody takes them for this one's and nothing below them moves. Name and note change no figure. An answer that is still
// on its way at a change is about another draft and is dropped, also in the short while before the next question.
const cards = () => chosenPlace().cards;
const figures = () => JSON.stringify([{ ...B.draft.job(), name: '', note: '' }, cards().length]);
export function changed() { asked++; B.draft.keep(); describe(); drawBack(); if (ui.stripPut) ui.stripPut(); if (B.told) tellFigures(); }
const describe = debounce(async () => {
  const me = ++asked, d = B.draft, j = d.job(), missing = d.missing(), about = figures();
  let told;
  try { told = await B.ctx.postJson('/api/new/describe', { job: { ...j, name: j.name || 'unnamed' }, cards: cards() }); } catch (e) { told = { problems: [e.message], advice: [], estimate: null }; }
  if (me !== asked) return;
  counted = about; B.told = { ...told, problems: (missing ? [missing] : told.problems).map(message), advice: told.advice.map(message) };
  if (told.meshes && told.meshes.length) B.scene.setMeshes(told.meshes); else if (!B.scene.meshKey) B.scene.setMeshes(B.options.meshes);   // a job with problems shows no scene: the last one stays
  tellFigures(); tellRows(); drawScene();
}, 160);
function tellFigures() {
  drawCost(); for (const s of STEPS) if (s.id !== B.step) ui.rows.get(s.id).sum.textContent = s.sum(B); else if (s.told) s.told(B);
}

function drawCost() {
  const now = !!B.current(); for (const el of [ui.cost, ui.say]) el.classList.toggle('old', !now);
  ui.counting.textContent = now ? '' : 'Counting…'; if (!now) return;
  const { estimate: e, problems, advice, links } = B.told, ok = e && !problems.length, n = cards().length;
  ui.cost.replaceChildren(...(ok ? [h('div', { class: 'bn-big' }, h('div', {}, h('b', {}, hours(e.seconds)), h('span', {}, n > 1 ? `on ${n} GPUs` : 'on one GPU')), h('div', {}, h('b', {}, size(e.bytes)), h('span', {}, 'on disk'))),
    h('div', { class: 'bn-parts' }, ...Object.entries(e.parts).filter(([, s]) => s > 0).flatMap(([k, s]) => [h('span', {}, k), h('i', {}, h('u', { style: { width: `${s / e.seconds * 100}%` } })), h('span', { class: 'mono' }, hours(s))])),
    h('div', { class: 'note' }, `${links ? `${links.toLocaleString('en-US')} links. ` : ''}${e.times ? `Users in ${e.buildings} building${e.buildings > 1 ? 's' : ''} make it ${e.times} times as long, since each needs launches of its own. ` : ''}Estimated from speeds measured on ${e.on}, good to about a third.`)] : []));
  ui.say.replaceChildren(...problems.map(p => h('div', { class: 'bad' }, p.text, goTo(p))), ...(ok ? advice : []).map(p => h('div', { class: 'risky' }, h('b', {}, 'Risky: '), p.text, goTo(p))), ...(ok && !advice.length ? [h('div', { class: 'good' }, 'Nothing risky.')] : []));
}
// A way to the step where a message can be dealt with.
function goTo({ fields }) {
  const id = fields.map(stepOf).find(Boolean), step = STEPS.find(s => s.id === id);
  return step ? h('div', {}, h('button', { class: 'btn-text sm', onclick: () => openStep(id) }, `Go to ${step.title}`)) : null;
}
// The open step says it beside the control as well: at the first field of the message that has a row there.
function tellRows() {
  const rows = [...ui.steps.querySelectorAll('[data-path]')], slot = r => r.querySelector(':scope > .fd-wrong, :scope > div > .fd-wrong');
  for (const r of rows) slot(r).replaceChildren();
  for (const p of B.told ? B.told.problems : []) {
    const at = p.fields.map(f => rows.find(r => r.dataset.path === f)).find(Boolean), time = p.fields.some(f => f.startsWith('window.'));
    if (at) slot(at).append(h('div', {}, p.text, time ? h('button', { class: 'btn-text sm', onclick: () => { B.draft.window = B.draft.window; changed(); redraw(); } }, 'Round the time') : null));
  }
}
export { ui as benchUi };
