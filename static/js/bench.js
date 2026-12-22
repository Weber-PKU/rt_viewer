// Simulation as a workbench: one step after another, each showing its effect in the scene, with what the simulation
// takes always beside it. Nothing about a job is decided here: its fields, limits, risks, hours and disk come from the
// engine (/api/new/*). The page never starts a simulation; the last step gives the commands that do.
//
// This file holds the frame: the steps, the scene, the time strip and the running estimate. What each step contains is in
// benchsteps.js, the draft and its job in draft.js, the scene in benchscene.js.
import { debounce, fmt, h } from './util.js';
import { Draft } from './draft.js';
import { Fields } from './fields.js';
import { Motion } from './motion.js';
import { BenchScene } from './benchscene.js';
import { STEPS } from './benchsteps.js';
import { pillsEl } from './controls.js';
import { stopProgress } from './progressview.js';

export const hours = s => s >= 5400 ? `${fmt(s / 3600, 1)} h` : s >= 90 ? `${Math.round(s / 60)} min` : `${Math.max(1, Math.round(s))} s`;
export const size = b => b >= 2 ** 30 ? `${fmt(b / 2 ** 30, 1)} GB` : `${Math.max(1, Math.round(b / 2 ** 20))} MB`;

// What the steps work with. told: the engine's last answer about the draft; time: the moment shown, in ms; trial: the last
// instant tried; server: where the simulation will run (written into the commands only).
export const B = { ctx: null, options: null, fields: null, draft: null, told: null, step: 'scene', time: 0, picked: null, trial: null, server: null, height: 1.5, scene: null, motion: null };
let ui = null, asked = 0, opened = 0;

export function initBench(ctx) { B.ctx = ctx; }

export async function showBench(page) {
  const me = ++opened;
  if (!ui) page.replaceChildren(h('div', { class: 'note bn-wait' }, 'Reading what the site offers…'));
  try { B.options = await B.ctx.getJson('/api/new/options'); } catch (e) {
    if (me === opened) { ui = null; page.replaceChildren(h('section', { class: 'card bn-none' }, h('div', { class: 'card-head' }, h('span', { class: 'label' }, 'Simulation')), h('div', { class: 'card-body' }, h('div', { class: 'note warn' }, e.message)))); }
    return;
  }
  if (me !== opened) return;
  B.fields = new Fields(B.options.fields);
  if (!B.draft) {
    const kept = Draft.restore(B.options);
    B.draft = kept ? kept.draft : newDraft('tracked'); B.server = { gpu: 0, ...B.options.server, ...(kept && kept.server) };
  }
  if (!ui) build(page);
  openStep(B.step); loadWorld(); changed();
}
// A fresh draft; it begins with the world of the run that is open.
export function newDraft(kind, words = {}) {
  const run = B.ctx.getRun(), w = run && run.det.info && run.det.info.world;
  return new Draft(B.options, kind, { ...words, world: w && w.spec && w.spec.id });
}
export function hideBench() { stopProgress(); play(false); }

// ------------------------------------------------------------------------------------------- the frame
function build(page) {
  const el = h('div', { id: 'benchScene' });
  ui = { steps: h('div', { class: 'bn-steps' }), cost: h('div', {}), say: h('div', { class: 'bn-say' }), strip: h('div', { class: 'bn-strip' }), hint: h('div', { class: 'bn-hint', hidden: true }), rows: new Map() };
  const shape = pillsEl([['3d', '3D'], ['plan', 'Plan']], '3d', v => B.scene.view.setView(v), 'pills glass'), all = h('button', { class: 'btn-text glass', onclick: () => B.scene.frame() }, 'Show all');
  page.replaceChildren(ui.steps,
    h('div', { class: 'bn-mid' }, h('section', { class: 'card flush bn-scene' }, el, h('div', { class: 'ov ov-tr' }, shape, all), ui.hint), ui.strip),
    h('aside', { class: 'bn-side' }, h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('span', { class: 'label' }, 'What it takes')), h('div', { class: 'card-body' }, ui.cost, ui.say))));
  B.scene = new BenchScene(el, {
    pickStation: name => { if (B.step !== 'stations') return openStep('stations', name); B.picked = B.picked === name ? null : name; redraw(); },
    moveStation: (name, [x, y]) => { const s = B.draft.station(name); s.position = [x, y, s.position[2]]; changed(); refreshNumbers(); B.scene.drawStations(); },
    turnStation: (name, az) => { B.draft.station(name).azimuth_deg = az; changed(); refreshNumbers(); B.scene.drawStations(); },
    toggleUser: id => { const u = B.draft.users; if (!u.delete(id)) u.add(id); changed(); redraw(); },
    pickGround: p => { B.scene.setAdding(null); hint(''); if (!p) return; place(p); },
    movePoint: (i, [x, y]) => { B.draft.points[i] = [x, y, B.draft.points[i][2]]; changed(); },
    changed: () => redraw(),
  });
  for (const s of STEPS) {
    const head = h('button', { class: 'bn-head', onclick: () => openStep(B.step === s.id ? null : s.id) }, h('b', {}, s.title), h('span', { class: 'bn-sum' })), body = h('div', { class: 'bn-body', hidden: true });
    const row = h('section', { class: 'card bn-step', 'data-step': s.id }, head, body);
    ui.rows.set(s.id, { row, body, sum: head.lastChild }); ui.steps.append(row);
  }
}
// Something placed by a click on the ground: a new station, or a user of a still scene.
function place(p) {
  if (B.step === 'stations') { const s = B.draft.addStation([+p[0].toFixed(2), +p[1].toFixed(2), 10]); B.picked = s.name; }
  else { B.draft.points.push([+p[0].toFixed(2), +p[1].toFixed(2), +(p[2] + B.height).toFixed(2)]); startAdding('user'); }
  changed(); redraw();
}
export function startAdding(what) { B.scene.setAdding(what); hint(what === 'station' ? 'Click where the new station stands.' : 'Click to place a user; Esc ends it.'); }
function hint(text) { ui.hint.hidden = !text; ui.hint.textContent = text; }
document.addEventListener('keydown', e => { if (e.key === 'Escape' && B.scene && B.scene.adding) { B.scene.setAdding(null); hint(''); } });

export function openStep(id, picked = null) {
  if (id !== B.step) { B.scene.setAdding(null); hint(''); }
  if (id !== 'follow') stopProgress();
  if (id !== 'try') B.scene.setRays(null);
  B.step = id; if (picked) B.picked = picked;
  redraw();
  if (id) ui.rows.get(id).row.scrollIntoView({ block: 'nearest' });
}

// ------------------------------------------------------------------------------------------- drawing
// Everything that depends on the draft, after a choice was made. While something is dragged, only the scene follows.
export function redraw() {
  for (const s of STEPS) {
    const { row, body, sum } = ui.rows.get(s.id), on = s.id === B.step;
    row.classList.toggle('on', on); body.hidden = !on; sum.textContent = on ? '' : s.sum(B);
    if (on) body.replaceChildren(...s.body(B), ...next(s)); else body.replaceChildren();
  }
  drawStrip(); drawScene();
}
const next = s => { const n = STEPS[STEPS.indexOf(s) + 1]; return n ? [h('div', { class: 'bn-next' }, h('button', { class: 'btn-text', onclick: () => openStep(n.id) }, `Next: ${n.title} →`))] : []; };
export function drawScene() {
  const d = B.draft, told = B.told || {};
  B.scene.show({ stations: d.stations, picked: B.picked, panel: panelOf(d), step: B.step, users: d.users || new Set(), window: d.kind === 'tracked' ? d.window : [0, 0],
    points: d.kind === 'static' && d.points, dots: d.kind === 'static' && !d.points ? told.users : null, crowns: d.settings.foliage ? crowns(told.scene_folder || B.options.scene_folder, d.settings.foliage.crowns) : null });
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
  const at = e => { const r = bar.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * T; }, grid = 100, snap = t => Math.round(t / grid) * grid;
  const drag = (el, start) => { el.onpointerdown = e => { e.stopPropagation(); bar.setPointerCapture(e.pointerId); const move = start(at(e)); move(at(e)); bar.onpointermove = ev => move(at(ev)); }; };
  bar.onpointerup = bar.onpointercancel = () => { const w = bar.onpointermove; bar.onpointermove = null; if (w) drawScene(); };
  const set = (x, y) => { d.window = [Math.max(0, snap(x)), Math.min(T, snap(y))]; put(); changed(); };
  drag(bar, () => t => { B.time = Math.round(t); put(); B.scene.setTime(B.time); });
  drag(win, t0 => { const [x, y] = d.window; return t => { const k = Math.max(-x, Math.min(T - y, t - t0)); set(x + k, y + k); }; });
  drag(left, () => t => set(Math.min(t, d.window[1] - grid), d.window[1])); drag(right, () => t => set(d.window[0], Math.max(t, d.window[0] + grid)));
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
  const id = B.draft.kind === 'tracked' ? B.draft.world.id : null;
  if (id && !worlds.has(id)) try { worlds.set(id, new Motion(await B.ctx.getJson(`/api/new/world?id=${encodeURIComponent(id)}`))); } catch (e) { hint(e.message); return; }
  if (id !== (B.draft.kind === 'tracked' ? B.draft.world.id : null)) return;                   // another choice was made meanwhile
  B.motion = id ? worlds.get(id) : null; B.scene.setMotion(B.motion); B.time = Math.min(B.time, B.draft.world.duration_ms || 0); redraw();
}

// ------------------------------------------------------------------------------------------- what it takes
// After every change the draft is kept, and the engine says what it means.
export function changed() { B.draft.keep(B.server); describe(); }
const describe = debounce(async () => {
  const me = ++asked, d = B.draft, j = d.job(), missing = d.missing();
  let told;
  try { told = await B.ctx.postJson('/api/new/describe', { job: { ...j, name: j.name || 'unnamed' } }); } catch (e) { told = { problems: [e.message], advice: [], estimate: null }; }
  if (me !== asked) return;
  B.told = told;
  if (missing) told.problems = [missing];
  if (told.meshes && told.meshes.length) B.scene.setMeshes(told.meshes); else if (!B.scene.meshKey) B.scene.setMeshes(B.options.meshes);   // a job with problems shows no scene: the last one stays
  drawCost(); drawScene();
  for (const s of STEPS) if (s.id !== B.step) ui.rows.get(s.id).sum.textContent = s.sum(B); else if (s.told) s.told(B);
}, 160);

function drawCost() {
  const { estimate: e, problems, advice, links } = B.told, ok = e && !problems.length;
  ui.cost.replaceChildren(...(ok ? [h('div', { class: 'bn-big' }, h('div', {}, h('b', {}, hours(e.seconds)), h('span', {}, 'on one GPU')), h('div', {}, h('b', {}, size(e.bytes)), h('span', {}, 'on disk'))),
    h('div', { class: 'bn-parts' }, ...Object.entries(e.parts).filter(([, s]) => s > 0).flatMap(([k, s]) => [h('span', {}, k), h('i', {}, h('u', { style: { width: `${s / e.seconds * 100}%` } })), h('span', { class: 'mono' }, hours(s))])),
    h('div', { class: 'note' }, `${links ? `${links.toLocaleString('en-US')} links. ` : ''}Estimated from speeds measured on ${e.on}, good to about a third.`)] : []));
  ui.say.replaceChildren(...problems.map(p => h('div', { class: 'bad' }, p)), ...(ok ? advice : []).map(p => h('div', { class: 'risky' }, h('b', {}, 'Risky: '), p)), ...(ok && !advice.length ? [h('div', { class: 'good' }, 'Nothing risky.')] : []));
}
export { ui as benchUi };
