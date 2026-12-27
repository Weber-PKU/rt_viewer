// The antenna designer: a floating panel in which the antenna of the stations or of the users is chosen, changed and looked at. It holds a draft;
// Apply hands it to the settings of Explore or to the form of Export, and everything on the page follows.
//
// A preset and its few settings come first. Elements, numbers and the wiring of ports are one step further, and changing one turns the
// antenna into a list of elements. Presets and what is allowed are the engine's (/api/antennas); how it radiates is worked out here (antenna.js).
//
// What is being designed is kept in antennadraft.js, the kept antennas in antennashelf.js. This file shows them.
import { CLASS_NAME, CLASSES, clone, fmt, h, matName, more } from './util.js';
import { S, curStation, currentLink, isTrack, postJson, scene, same, stationAntenna, stationsWith, userAntenna, wavelengthOf } from './state.js';
import { ARRAY, antennaText, apertureM, asList, circular, farFieldM, feedNames, isArray, mismatched, model, outlineOf, phaseErrorDeg, rememberOutline, rotation, slants } from './antenna.js';
import { allDrafts, at, back, canUndo, entriesOf, entry, follow, keep, leave, leftBehind, make, making, nameKept, open, put, remember, settingsNow, settle, shown, turnOf, waits } from './antennadraft.js';
import { deleteAntenna, kept, keptAs, offered, renameAntenna, renewShelf, saveAntenna } from './antennashelf.js';
import { AntennaView } from './antennaview.js';
import { numInput, pills, pillsEl, prow, selectEl, toggle } from './controls.js';
import { cssGradient, onTheme, seqStops } from './theme.js';
import { antennasChanged } from './exportview.js';
import { buildParams } from './params.js';
import { polarNow } from './polarview.js';
import { refresh } from './request.js';

let D = null, view = null, el = {};                                      // the draft that is open, its picture, the parts of the panel
const carrier = () => S.det.A.summary.frequency_hz, lam = () => wavelengthOf(S.det.A);
const REGULAR = new Set(['single', 'array', 'line', 'panels', 'subarrays']);      // presets whose elements stand and are fed like an array
const ICONS = { undo: 'M6.5 3 3 6.5 6.5 10M3 6.5h6.2a3.6 3.6 0 0 1 0 7.2H7', redo: 'M9.5 3 13 6.5 9.5 10M13 6.5H6.8a3.6 3.6 0 0 0 0 7.2H9', close: 'm4 4 8 8M12 4l-8 8', frame: 'M8 1v3M8 12v3M1 8h3M12 8h3M8 3.6a4.4 4.4 0 1 0 0 8.8 4.4 4.4 0 0 0 0-8.8z', bin: 'M3.5 4.5h9M6.5 4.5V3h3v1.5M4.8 4.5l.6 8.5h5.2l.6-8.5', pen: 'M3 13l.6-2.6 7-7 2 2-7 7z' };
const icon = (name, title, fn) => h('button', { class: 'btn-round sm', title, onclick: fn }, h('i', { class: 'dn-ic', html: `<svg viewBox="0 0 16 16"><path d="${ICONS[name]}" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>` }));
const text = (label, title, fn, off) => h('button', { class: 'btn-text sm', title, onclick: fn, disabled: off }, label);

// ------------------------------------------------------------------------------------------- open, close, apply
const cur = () => at(D);
// Whether a draft waits for the stations or the users of the present view, also in the closed designer. The rows that open it say so.
const draftWaits = of => D && D.of === of && D.run === S.runA && D.mode === S.mode ? waits(D) : leftBehind(of);
function markDrafts() { for (const b of document.querySelectorAll('.an-open')) markDraft(b); }
export function markDraft(b) { b.querySelector('.an-draft').hidden = !draftWaits(b.dataset.of); }

export function openFromScene({ of, name }) { openDesigner(of, of === 'station' && (settingsNow().stations || {})[name] ? name : null); }
// Takes up a draft that was left, or begins with what is applied.
export async function openDesigner(of, name = null) {
  build(); if (D) leave(D);
  const d = D = open(of, name); d.asks = null;
  el.panel.hidden = false; place(); view.gain = localStorage.getItem('rtv.antenna.gain') || 'all'; draw(true); el.panel.focus({ preventScroll: true });
  const had = JSON.stringify([!!offered(), kept()]);
  try { await renewShelf(); } catch (e) { if (D === d && !offered()) say(e.message); return; }                                  // another window may have kept or deleted some
  if (D === d && JSON.stringify([!!offered(), kept()]) !== had) draw();
}
export function closeDesigner() { if (el.panel) el.panel.hidden = true; if (D) leave(D); D = null; pressed = changing = false; later = null; markDrafts(); }
// What is open, for the checks: the draft, the picture, the present entry `now` and what its fields show.
export const designerNow = () => D && { ...D, view, now: cur(), shown: shown(cur()), typed: cur().typed };
// Called when Parameters or the form of Export have changed; another run or view closes the panel.
export function syncDesigner() {
  if (!D) return;
  if (D.run !== S.runA || D.mode !== S.mode) return closeDesigner();
  if (follow(D)) draw();
}

// An antenna as settings hold it: fields that are as in the run stay null, so that nothing counts as changed. `plain`: every field, as Export and stations have it.
function asSettings(a, base, turn, plain) {
  const none = { ...Object.fromEntries(ARRAY.map(k => [k, null])), elements: null, unit: null };
  if (plain) return { ...a, ...(turn ? { orientation_deg: [...turn] } : {}) };
  return isArray(a) ? { ...none, ...Object.fromEntries(ARRAY.filter(k => a[k] !== (base[k] ?? null)).map(k => [k, a[k]])), orientation_deg: turn ? [...turn] : null } : { ...none, elements: a.elements, unit: a.unit || 'm', orientation_deg: turn ? [...turn] : null };
}
function apply() {
  const s = settingsNow(), exp = S.mode === 'export', sys = S.det.A.system, d = D.draft; remember(D);
  if (D.of === 'user') s.ue = asSettings(d.common.antenna, sys.ue, (s.ue || {}).orientation_deg, exp);
  else {
    if (exp) s.facing = d.facing;                                        // Export keeps the way stations look apart from their antennas, one choice for all
    s.bs = asSettings(d.common.antenna, sys.panel, exp ? null : d.common.turn, exp);
    s.stations = d.each ? Object.fromEntries(Object.entries(d.own).map(([n, e]) => [n, asSettings(e.antenna, {}, exp ? null : e.turn, true)])) : {};
  }
  settle(D);
  if (exp) antennasChanged(); else { buildParams(); if (currentLink()) scene.setStations('A', stationsWith(S.settings, S.det.A), curStation().name, null, lam()); polarNow(); refresh(); }
  draw();
}
function reset() {
  keep(D); const s = { bs: {}, ue: {}, stations: {} }, d = S.det.A;
  if (D.of === 'user') D.draft.common = entry(userAntenna(s, d));
  else { D.draft = { common: entry(stationAntenna(s, d, null)), each: false, own: {}, ...('facing' in D.draft ? { facing: 'run' } : {}) }; D.name = null; }
  D.sel.clear(); draw(true); apply();
}

// ------------------------------------------------------------------------------------------- fitting the stored diffuse paths
// What the diffuse paths of a station were traced with, or null where the run has none.
export function tracedOf(st) {
  if (!((S.det.A.info || {}).passes || []).includes(2)) return null;
  return { polarization: ((st.traced_ports || {}).pass2 || {}).polarization || 'V', orientation: (st.traced_orientation || {}).pass2 || st.orientation };
}
// The elements of the shown antenna that do not fit them, as {rows, traced}, with the way its stations look in the draft.
function unfit(m, stations) {
  const rows = new Set(); let traced = null;
  for (const st of stations) {
    const t = tracedOf(st); if (!t) continue; traced = t;
    const o = turnOf(D, st.name), off = mismatched(m, rotation(o ? o.map(v => v * Math.PI / 180) : st.orientation), t);
    for (const i of [...off.polarization, ...off.orientation]) rows.add(i);
  }
  return { rows, traced };
}
// How a station must look for its paths: as in the run (null), or as it was traced where that is not the same.
const straight = st => { const t = tracedOf(st); return !t || t.orientation.every((v, i) => Math.abs(v - st.orientation[i]) < 1e-6) ? null : t.orientation.map(v => v * 180 / Math.PI); };
const fitting = (a, traced) => isArray(a) ? { ...a, polarization: traced.polarization } : { ...a, elements: a.elements.map(e => ({ ...e, polarization: traced.polarization, orientation_deg: [0, 0, 0] })) };
// Whom the shown antenna belongs to.
const carriers = () => D.name ? S.det.A.stations.filter(s => s.name === D.name) : S.det.A.stations.filter(s => !(D.draft.each && D.draft.own[s.name]));
// Makes the antenna of the present station fit again, from its hint on the page.
export function fitAgain() {
  const s = S.settings, st = curStation(), t = tracedOf(st), own = s.stations[st.name], a = fitting(stationAntenna(s, S.det.A, st.name), t);
  if (own) s.stations[st.name] = asSettings(a, {}, straight(st), true); else s.bs = asSettings(a, S.det.A.system.panel, straight(st), false);
  buildParams(); polarNow(); refresh();
}

// ------------------------------------------------------------------------------------------- near or far
// The line under an antenna: {text, bad, title}, or null for a single point, which is far from everything. near: what the last answer says of the nearest wave
// (far_field.station or .user), for this antenna's link; null if it says nothing. brief: for a narrow column.
export function farLine(a, near, without, brief = false) {
  const l = lam(), D_ = apertureM(model(a, l)), need = farFieldM(D_, l); if (need < 1e-6) return null;
  const n = v => v < 1 ? `${fmt(v * 100, 0)} cm` : `${fmt(v, v < 100 ? 1 : 0)} m`, rule = `One direction per path holds for all elements from 2 D² / λ on, with D = ${n(D_)}, twice the way from the centre to the outermost element. There its phase is off by 22.5°.`;
  const left = without && without.paths ? `\nLeft out: ${without.paths} path${without.paths > 1 ? 's' : ''} without stored points, ${fmt(without.share * 100, 0)} % of the power.` : '';
  if (!near) return { text: `Far field: needs ${n(need)}`, bad: false, title: rule + left };
  const d = near.distance_m, ok = d >= need, kind = CLASS_NAME[CLASSES[near.cls]].toLowerCase();
  const where = near.at === null ? `${kind}, ${n(d)} long${near.types.includes(1) ? '. A mirror moves the source as far away as the path is long' : ''}` : `${kind}, whose nearest ${near.types[near.at] === 8 ? 'edge' : 'rough surface'}${near.material ? ` (${matName(near.material)})` : ''} is ${n(d)} away along the path`;
  const title = `${rule}\nNearest path with at least 1 % of the power of link ${S.resp.A.link.id}: ${where}.${left}`;
  if (brief) return { text: `Far field: ${n(d)} of ${n(need)} needed${ok ? ' ✓' : `, up to ${fmt(phaseErrorDeg(D_, l, d), 0)}° ✗`}`, bad: !ok, title };
  return { text: `Far field: needs ${n(need)}, nearest path ${n(d)}${ok ? ' ✓' : `, phase error up to ${fmt(phaseErrorDeg(D_, l, d), 0)}° ✗`}`, bad: !ok, title };
}
// The answer belongs to one link of Explore. It says nothing of an export, nor of an antenna that the link's station does not carry.
export function farEl(a, of, name, brief) {
  const r = S.resp.A, own = n => D && D.of === 'station' && !brief && D.draft.each && D.draft.own[n];
  const mine = S.mode === 'explore' && r && r.link.id === S.linkId && (of === 'user' || (name ? name === r.link.station : !own(r.link.station))) ? r.far_field : null, f = farLine(a, mine && mine[of].nearest, mine && mine.without_points, brief);
  return f ? h('div', { class: 'far-line' + (f.bad ? ' bad' : ''), title: f.title }, f.text) : h('div', { class: 'far-line' });
}

// ------------------------------------------------------------------------------------------- the panel
function build() {
  if (el.panel) return;
  el = { title: h('b', { class: 'mono' }), undo: icon('undo', 'Undo (Ctrl Z)', () => again('undo')), redo: icon('redo', 'Redo (Ctrl Y)', () => again('redo')), pic: h('div', { class: 'dn-pic' }), gain: h('div', { class: 'pills sm' }), peak: h('div', { class: 'dn-peak' }),
    size: h('span', { class: 'dn-size' }), far: h('div', { class: 'dn-far' }), side: h('div', { class: 'dn-side' }), hint: h('div', { class: 'dn-hint' }), foot: h('div', { class: 'dn-foot' }),
    reset: text('Reset', 'Back to the antenna of the run', () => reset()), save: text('Keep as…', 'Save this antenna under a name, for every project', () => askFor({ what: 'keep', value: nameKept(cur()) || '' })), go: h('button', { class: 'xp-go', onclick: () => apply() }) };
  const head = h('div', { class: 'card-head dn-head' }, h('span', { class: 'label' }, 'Antenna'), el.title, h('span', { class: 'spacer' }), el.undo, el.redo, icon('close', 'Close (Esc)', closeDesigner));
  el.panel = h('section', { id: 'designer', class: 'card', tabindex: -1, hidden: true }, head,
    h('div', { class: 'dn-body' }, h('div', { class: 'dn-left' }, h('div', { class: 'dn-bar' }, h('span', { class: 'mini' }, 'Gain'), el.gain, h('span', { class: 'spacer' }), el.peak, icon('frame', 'Show all of it', () => { view.frame(); view.render(); })), el.pic, h('div', { class: 'dn-under' }, el.size, el.far)), el.side), el.hint, el.foot);
  document.body.append(el.panel);
  view = new AntennaView(el.pic, { select: pickElements, move, turn, grid: () => D.grid ?? lam() / 8, peak });
  onTheme(() => { view.retheme(); if (D) draw(); });
  el.panel.addEventListener('pointerdown', e => { pressed = !!e.target.closest('button, input, select, summary'); }, true);
  for (const t of ['pointerup', 'pointercancel']) document.addEventListener(t, () => { if (pressed) setTimeout(() => { pressed = false; catchUp(); }); }, true);
  el.panel.addEventListener('change', holdOn, true);
  // Keys pressed in the panel are its own: the scene behind it neither moves nor plays.
  el.panel.addEventListener('keydown', e => { keys(e); e.stopPropagation(); });
  el.panel.addEventListener('pointerdown', e => { if (!e.target.closest('input, select, button, summary')) el.panel.focus({ preventScroll: true }); }, true);
  el.panel.addEventListener('input', e => TYPED.add(e.target), true); el.panel.addEventListener('change', e => TYPED.delete(e.target), true);
  document.addEventListener('pointerdown', e => { if (D && !el.panel.contains(e.target) && el.panel.contains(document.activeElement)) document.activeElement.blur(); }, true);
  head.addEventListener('pointerdown', e => {
    if (e.target.closest('button')) return; const r = el.panel.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top; head.setPointerCapture(e.pointerId);
    head.onpointermove = ev => place(ev.clientX - dx, ev.clientY - dy); head.onpointerup = () => { head.onpointermove = null; localStorage.setItem('rtv.antenna.place', JSON.stringify(D_place)); };
  });
  addEventListener('resize', () => { if (D) place(); });
}
let D_place = JSON.parse(localStorage.getItem('rtv.antenna.place') || 'null');
function place(x, y) {
  const r = el.panel.getBoundingClientRect(), most = [innerWidth - r.width - 8, innerHeight - r.height - 8]; if (x !== undefined) D_place = [x, y];
  const at = D_place || [most[0] - 2, 56]; el.panel.style.left = Math.max(8, Math.min(most[0], at[0])) + 'px'; el.panel.style.top = Math.max(8, Math.min(most[1], at[1])) + 'px';
}
function keys(e) {
  const field = ['INPUT', 'SELECT'].includes(e.target.tagName), ctrl = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
  if (e.key === 'Escape') { if (!field) return closeDesigner(); el.panel.focus({ preventScroll: true }); return; }
  if (e.key === 'Tab') return around(e);
  if (field && !(ctrl && 'zy'.includes(k) && (e.target.tagName === 'SELECT' || !TYPED.has(e.target)))) return;        // a field that was not typed in leaves undo to the panel
  const nudge = { ArrowLeft: [0, 1, 0], ArrowRight: [0, -1, 0], ArrowUp: [0, 0, 1], ArrowDown: [0, 0, -1] }[e.key];      // as one looks along the antenna: its left is to the left
  if (ctrl && k === 'z') again(e.shiftKey ? 'redo' : 'undo'); else if (ctrl && k === 'y') again('redo');
  else if (ctrl && k === 'a') pickElements(new Set(cur().m.elements.keys())); else if (ctrl && k === 'd') copy(); else if (k === 'delete' || k === 'backspace') remove();
  else if (nudge && D.sel.size) { move(nudge.map(v => v * view.told.grid()), true); } else return;
  e.preventDefault();
}
function again(way) { if (back(D, way)) draw(); }
// Another choice of elements begins another step of undo.
function pickElements(s) { D.sel = s; D.group = null; draw(); }

// ------------------------------------------------------------------------------------------- the focus
const controls = () => [...el.panel.querySelectorAll('button, input, select, summary')].filter(c => !c.disabled && c.offsetParent);
// Tab goes round in the panel.
function around(e) {
  const all = controls(), i = all.indexOf(document.activeElement); if (!all.length) return;
  if (e.shiftKey ? i <= 0 : i === all.length - 1) { e.preventDefault(); all[e.shiftKey ? all.length - 1 : 0].focus(); }
}
// What a control is called, whichever time it was made: its row and its place in it, or its own words.
function nameOf(c) {
  const row = c.closest('.prow, .trow, .dn-st'), part = [el.side, el.hint, el.foot, el.gain].findIndex(p => p.contains(c));
  return row ? `${part}|${row.firstChild.textContent}|${[...row.querySelectorAll('button, input, select')].indexOf(c)}` : `${part}|${c.tagName}|${c.tagName === 'SELECT' ? '' : c.title || c.textContent}`;
}
// Draws parts of the panel anew and gives the focus back to the control that had it, with what was typed there and not yet taken; else to the panel.
let drawing = 0;
const TYPED = new WeakSet();                                            // fields with something typed that no change event has told yet
function steady(rebuild) {
  const c = document.activeElement, mine = !drawing && el.panel.contains(c) && c !== el.panel, name = mine && nameOf(c), typed = mine && TYPED.has(c) ? c.value : null;
  // A field that is taken away while it has the focus tells its change once more, to what it was made for: that is out of date.
  const told = mine && c.onchange; if (told) c.onchange = null;
  drawing++; try { rebuild(); } finally { drawing--; }
  if (told && c.isConnected) c.onchange = told;
  if (!mine || el.panel.contains(document.activeElement) && document.activeElement === c && !c.disabled) return;
  const now = controls().find(x => nameOf(x) === name) || el.panel; now.focus({ preventScroll: true });
  if (now.tagName !== 'INPUT') return;
  if (typed === null) { now.select(); return; }
  const kind = now.type; now.type = 'text'; now.value = typed; now.setSelectionRange(typed.length, typed.length); now.type = kind;                    // a number field does not tell or take a place for the cursor
  TYPED.add(now); now.addEventListener('blur', () => { if (TYPED.has(now) && now.isConnected && now.onchange) { TYPED.delete(now); holdOn(); now.onchange(); } }, { once: true });      // the browser tells a change only of what was typed since
}

const say = t => { el.hint.replaceChildren(h('span', { class: 'bad', title: t }, t)); };
function peak(db, range, of, sure) {
  el.peak.replaceChildren(...(db === null ? [] : [h('span', { class: 'mono' }, fmt(db - range, 0)), h('i', { style: { background: cssGradient(seqStops().slice(1, 6)) } }), h('span', { class: 'mono' }, `${sure ? '' : 'about '}${fmt(db, 1)} dBi`)]));
  el.peak.title = db === null ? '' : `Peak of ${of === null ? 'all ports sent together with equal shares' : `element ${of + 1}`}${sure ? '' : '. So many elements this far apart can have a beam narrower than the directions that were tried'}`;
}

// Draws the panel from the draft.
// Not while a control of the panel is pressed, nor while a field tells its change: the click, or the Tab that led on, would find other controls.
let pressed = false, changing = false, later = null;
function draw(frame = false) {
  if (!D) return;
  if (!pressed && !changing) { later = null; steady(() => redraw(frame)); return markDrafts(); }
  const l = lam(); for (const e of entriesOf(D)) e.m ??= model(e.antenna, l);
  later = !!later || frame; if (!D.asks) buttons(); markDrafts();
}
const holdOn = () => { changing = true; setTimeout(() => { changing = false; catchUp(); }); };
const catchUp = () => { if (later !== null && !pressed && !changing) draw(later); };
function redraw(frame) {
  const e = cur(), a = e.antenna, l = lam(), m = e.m = model(a, l);
  for (const x of entriesOf(D)) x.m = x === e ? m : model(x.antenna, l);
  for (const i of [...D.sel]) if (i >= m.elements.length) D.sel.delete(i);
  el.title.textContent = D.of === 'user' ? 'Users' : D.name ? `Station ${D.name}` : D.draft.each ? 'Common' : 'All stations';
  const off = D.of === 'station' && carriers().length ? unfit(m, carriers()) : { rows: new Set() };
  view.setMarked(off.rows); view.selected = new Set(D.sel); view.show(a, m, outlineOf(a, l), { frame, regular: isArray(a) || REGULAR.has(e.preset) });
  gains(); under(a, m); side({ ...e, ...shown(e) }, m); hint(m, off); foot();
}
function gains() {
  const n = D.sel.size ? Math.min(...D.sel) + 1 : 1;
  pills(el.gain, [['off', 'Off'], ['element', `Element ${n}`], ['all', 'All ports']], view.gain, v => { localStorage.setItem('rtv.antenna.gain', v); view.setGain(v); });
}
const cm = v => fmt(v * 100, 1).replace(/\.0$/, '');
function under(a, m) {
  const p = m.elements.map(e => e.position), span = [0, 1, 2].map(i => Math.max(...p.map(x => x[i])) - Math.min(...p.map(x => x[i]))).filter(v => v > 1e-6), plural = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`;
  el.size.textContent = `${plural(m.elements.length, 'element')}, ${plural(m.numPorts, 'port')}${span.length ? `, ${span.map(cm).join(' × ')} cm` : ''}`;
  el.far.replaceChildren(farEl(a, D.of, D.name));
}
export function renewFar() { if (D && !el.panel.hidden) under(cur().antenna, cur().m || model(cur().antenna, lam())); }
function hint(m, off) {
  const n = off.rows.size, all = m.elements.length;
  if (cur().sick) return say(`${cur().sick.name} cannot be used: ${cur().sick.problem}`);
  if (cur().typed) return making(cur()) ? el.hint.replaceChildren() : refusal(cur().typed);
  if (m.problem) return say(m.problem);
  if (!n) return el.hint.replaceChildren();
  const round = m.elements.some(e => circular(e.polarization)), solve = isTrack() && !round ? ' Export can solve them again (diffuse: full).' : round ? ' They cannot be solved for circular elements.' : '';
  el.hint.replaceChildren(h('span', { title: `Diffuse scattering depends on the polarisation that arrives, so stored paths hold for elements polarised ${feedNames({ num_rows: 1, polarization: off.traced.polarization }).join(' and ')} that look as the station did.${solve}` },
    `${n === all ? all === 1 ? 'The element does not fit' : `None of the ${all} elements fits` : `${n} of ${all} elements ${n > 1 ? 'do' : 'does'} not fit`} the stored diffuse paths${S.mode === 'export' ? '' : ', which are left out'}`),
    text('Fit again', `Give these elements the polarisation and orientation that were traced${carriers().some(st => turnOf(D, st.name)) ? S.mode === 'export' ? ', and let the stations look as in the run (Facing)' : ', and take back the orientation set in Parameters' : ''}`, fitDraft));
}
function fitDraft() {
  keep(D); const e = cur(), on = carriers(), ways = [...new Set(on.map(st => JSON.stringify(straight(st))))];
  if ('facing' in D.draft && on.some(st => turnOf(D, st.name))) D.draft.facing = 'run';
  put(D, { ...entry(fitting(e.antenna, tracedOf(on[0])), ways.length === 1 ? JSON.parse(ways[0]) : null), own: null, was: nameKept(e) }); draw();
}
// Why the engine does not make a preset with these settings, with the setting by its name on the page. They stay in their fields, so that another one can
// be changed to suit them; the antenna is the last one that could be made. Where a distance is too small, one that leaves half a wave between is offered.
function refusal({ preset, params, own, says }) {
  const field = offered().presets.find(p => p.id === preset).params.find(p => says.startsWith(p.name + ' ')), least = /^\w+ must be at least ([\d.]+) wavelengths/.exec(says), fit = field && least && +least[1] <= field.max && +Math.min(field.max, +least[1] + 0.5).toFixed(2);
  const t = field ? `${field.label}: ${says.slice(field.name.length + 1)}` : says;
  el.hint.replaceChildren(h('span', { title: t }, t), fit ? text(`Take ${fit} λ`, 'Leaves up to half a wavelength between the panels', () => choose(preset, { ...params, [field.name]: fit }, own, `param ${field.name}`)) : '');
}
// What the server says to an antenna that was applied, when it refuses it.
export function designerHears(message) { if (D) say(message); }
function foot() { steady(buttons); }
// The buttons stay the same ones, so that a press on one is not lost when something is drawn meanwhile.
function buttons() {
  el.undo.disabled = !canUndo(D); el.redo.disabled = !D.redo.length;
  if (D.asks && D.asks.at !== D.name) D.asks = null;                      // it was asked for the antenna of another station
  if (D.asks) return el.foot.replaceChildren(...nameForm(D.asks));
  const all = entriesOf(D), idle = !waits(D), wrong = all.some(e => e.m && e.m.problem), busy = all.some(making), refused = all.some(e => e.typed && !making(e));
  const why = busy ? 'The engine makes what you chose' : refused && !cur().typed ? 'The settings of a station do not go together' : wrong && !(cur().m || {}).problem ? 'The antenna of a station cannot be wired like this' : '';
  // What the fields show and the antenna is not can be neither applied nor kept.
  el.go.disabled = idle || wrong || busy || refused; el.go.textContent = idle ? 'Applied' : 'Apply'; el.go.title = why; el.go.classList.toggle('making', busy);
  el.save.hidden = !!S.readOnly; el.save.disabled = !!cur().typed || !!(cur().m || {}).problem;
  if (el.go.parentElement !== el.foot) el.foot.replaceChildren(el.reset, el.save, h('span', { class: 'spacer' }), el.go);
}
function askFor(a) { a.at = D.name; D.asks = a; foot(); const i = el.foot.querySelector('input'); i.focus(); i.select(); }

// ------------------------------------------------------------------------------------------- the right side
function side(e, m) {
  const top = el.side.scrollTop, group = (title, ...kids) => h('div', { class: 'dn-group' }, title ? h('div', { class: 'label' }, title) : '', ...kids);
  el.side.replaceChildren(...[D.of === 'station' ? group(null, ...stations()) : null, group('Preset', ...presets(e)), elements(e, m)].filter(Boolean)); el.side.scrollTop = top;
}

function stations() {
  const d = D.draft, all = S.det.A.stations, choose = n => { D.asks = null; D.name = n; D.sel.clear(); D.group = null; draw(true); };
  const sw = h('div', { class: 'trow' }, 'Each station its own', toggle(d.each, on => { keep(D); d.each = on; if (!on) { d.own = {}; D.name = null; } draw(); }));
  if (!d.each) return [sw];
  const row = (n, label, what, right, e) => h('div', { class: 'dn-st' + (D.name === n ? ' on' : '') + (e && (e.m && e.m.problem || e.typed && e.typed.says) ? ' bad' : ''), title: e && (e.m && e.m.problem || e.typed && e.typed.says || antennaText(e.antenna)) || null, onclick: () => { if (n === null || d.own[n]) choose(n); } }, h('b', { class: 'mono' }, label), h('span', { class: 'dn-what' }, what), right);
  return [sw, h('div', { class: 'dn-stations' }, row(null, 'Common', antennaText(d.common.antenna), h('span'), d.common),
    ...all.map(s => row(s.name, s.name, d.own[s.name] ? antennaText(d.own[s.name].antenna) : 'common', (() => { const t = toggle(!!d.own[s.name], on => { keep(D); if (on) { d.own[s.name] = clone({ ...d.common, m: undefined, typed: undefined, sick: undefined }); choose(s.name); } else { delete d.own[s.name]; if (D.name === s.name) D.name = null; draw(); } }); t.title = `An antenna of its own for station ${s.name}`; t.addEventListener('click', ev => ev.stopPropagation()); return t; })(), d.own[s.name]))) ];
}

const forRole = x => (x.for || []).includes(D.of);
// Has the engine make a preset for the shown antenna. The fields show it at once; what is drawn follows with the answer, also in a draft that was left.
function choose(preset, params, own = null, group = null) {
  const whole = { ...Object.fromEntries(offered().presets.find(p => p.id === preset).params.map(p => [p.name, p.default])), ...params }, hz = carrier(); delete cur().sick;
  return make(D, D.name, { preset, params: whole, own, group }, (p, given) => postJson('/api/antennas/build', { preset: p, params: given, carrier_hz: hz }), (d, made) => { if (D === d) draw(made); else markDrafts(); });
}
function presets(e) {
  const offer = offered(); if (!offer) return [h('div', { class: 'mini' }, '…')];
  const list = offer.presets.filter(forRole), p = offer.presets.find(x => x.id === e.preset), mine = e.sick ? kept().find(x => x.rev === e.sick.rev && x.name === e.sick.name) : keptAs(e), out = [], word = x => `o ${x.rev} ${x.name}`;
  const quick = list.flatMap(x => x.quick.filter(q => q.for.includes(D.of)).map(q => ({ ...q, preset: x.id, name: x.id === 'handheld' || x.id === 'cpe' ? `${x.label}, ${q.label}` : q.label })));
  const isNow = q => e.preset === q.preset && !mine && p && p.params.every(x => same(e.params[x.name] ?? x.default, q.params[x.name] ?? x.default));
  out.push(h('div', { class: 'dn-quick' }, ...quick.map(q => h('button', { class: 'chip-b' + (isNow(q) ? ' on' : ''), onclick: () => choose(q.preset, q.params) }, q.name))));
  const opt = (v, t, tip) => h('option', { value: v, title: tip || null }, t), pick = h('select', { class: 'select sm dn-pick', title: p ? [p.what, p.source].filter(Boolean).join('\n') : null }, h('optgroup', { label: 'Presets' }, ...list.map(x => opt(`p ${x.id}`, x.label, x.what))),
    kept().length ? h('optgroup', { label: 'My antennas' }, ...kept().map(x => opt(word(x), x.problem ? `${x.name} (unusable)` : x.name, x.problem))) : '', !e.preset && !mine ? opt('', 'Elements of your own') : p && !forRole(p) ? opt(`p ${p.id}`, p.label) : '');
  pick.value = mine ? word(mine) : e.preset ? `p ${e.preset}` : ''; pick.onchange = () => { const v = pick.value, x = kept().find(k => word(k) === v); if (v.startsWith('p ')) choose(v.slice(2), {}); else if (x) takeOwn(x); };
  out.push(h('div', { class: 'dn-line' }, pick, ...(mine && !S.readOnly ? [mine.problem ? '' : icon('pen', 'Rename', () => askFor({ what: 'rename', item: mine, value: mine.name })), icon('bin', 'Delete', ev => discard(mine, ev))] : [])));
  if (p) out.push(...p.params.map(x => param(x, e)));
  return out;
}
const words = (x, v) => x.words ? x.words[x.choices.indexOf(v)] : String(v);
function param(x, e) {
  const v = e.params[x.name] ?? x.default, set = nv => choose(e.preset, { ...shown(cur()).params, [x.name]: nv }, null, `param ${x.name}`), unit = { wavelengths: 'λ', degrees: '°' }[x.unit] || x.unit;
  if (x.kind === 'pattern') return patternRow(x.label, v, set);
  if (x.name === 'polarization') return prow(x.label, polSelect(v, set));
  if (x.kind === 'integer' || x.kind === 'number') return prow(x.label, numInput(v, { min: x.min, max: x.max, step: x.kind === 'integer' ? 1 : unit === 'λ' ? 0.05 : 1, onChange: set }), h('span', { class: 'mini dn-unit' }, unit));
  if (x.kind === 'switch') return h('div', { class: 'trow' }, x.label, toggle(v, set));
  if (x.kind === 'places') return prow(x.label, h('div', { class: 'chips-b' }, ...Array.from({ length: x.max }, (_, i) => i + 1).map(n => h('button', { class: 'chip-b' + (v.includes(n) ? ' on' : ''), onclick: () => { const nv = v.includes(n) ? v.filter(y => y !== n) : [...v, n]; if (nv.length) set(nv); } }, String(n)))));
  return x.choices.length <= 2 && x.words.every(w => w.length < 12) ? prow(x.label, pillsEl(x.choices.map((c, i) => [c, x.words[i]]), v, set)) : prow(x.label, selectEl(x.choices.map(c => [String(c), words(x, c)]), String(v), s => set(x.choices.find(c => String(c) === s))));
}
const polSelect = (v, set) => selectEl([...(v === null ? [['', 'mixed']] : []), ...offered().polarizations.map(p => [p.id, p.label])], v ?? '', s => { if (s) set(s); });
// The kind of an element; a cosine lobe has its exponent beside it.
function patternRow(label, v, set) {
  const n = /^cos(\d+)$/.exec(v || ''), info = offered().patterns.find(p => p.id === (n ? 'cos<n>' : v)), pick = selectEl([...(v === null ? [['', 'mixed']] : []), ...offered().patterns.map(p => [p.id, p.label])], n ? 'cos<n>' : v ?? '', s => { if (s) set(s === 'cos<n>' ? `cos${offered().patterns.find(p => p.id === s).n.default}` : s); });
  if (info) pick.title = [info.what, info.source].filter(Boolean).join('\n');
  return prow(label, pick, ...(n ? [h('span', { class: 'mini' }, 'n'), numInput(+n[1], { min: 1, max: 40, onChange: x => set(`cos${Math.round(x)}`) })] : []));
}

// ------------------------------------------------------------------------------------------- own antennas
// What a kept array leaves out is the run's, filled in now, so that what is shown is what is applied. One that cannot be used only says why.
function takeOwn(x) {
  if (x.problem) { cur().sick = x; delete cur().typed; return draw(); }
  const own = { name: x.name, rev: x.rev }; if (x.preset) return choose(x.preset, x.params, own);
  const antenna = D.of === 'user' ? userAntenna({ ue: x.antenna }, S.det.A) : stationAntenna({ bs: x.antenna }, S.det.A, null);
  keep(D); D.sel.clear(); rememberOutline(antenna, x.outline); put(D, { ...entry(antenna, cur().turn), own, was: null }); draw(true);
}
// The field for a name in place of the buttons: {what: 'keep' or 'rename', value, item, sure: the taken name that may be written over, sending}. It is part of the
// draft, so that an answer that comes meanwhile leaves it alone.
function nameForm(a) {
  const i = h('input', { class: 'input', value: a.value, maxlength: 60, placeholder: 'Name' }), ask = a.sure && a.sure === tidy(a.value);
  const go = () => send(a, i.value), close = () => { D.asks = null; foot(); el.panel.focus({ preventScroll: true }); };
  i.oninput = () => { a.value = i.value; if (a.sure) { a.sure = null; foot(); } }; i.onchange = () => {};
  i.onkeydown = e => { if (e.key === 'Enter') go(); if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const label = ask ? 'Replace it?' : a.what === 'keep' ? 'Save' : 'Rename';
  return [i, text('Cancel', null, close), h('button', { class: 'xp-go' + (a.sending ? ' making' : ''), disabled: !!a.sending || notYet(a), title: ask ? `There is an antenna ${a.sure} already` : null, onclick: go }, label)];
}
// Why a name cannot be sent now, by click or by key: what would be kept is still being made, was refused, or has ports that do not go together.
const notYet = a => a.what === 'keep' && !!(cur().typed || cur().sick || (cur().m || {}).problem);
const tidy = name => name.trim().replace(/\s+/g, ' ');
async function send(a, typed) {
  if (!D || a.sending || D.asks !== a || a.at !== D.name || notYet(a)) return;
  const d = D, e = cur(), name = tidy(typed); a.value = typed;
  if (a.what === 'keep' && kept().some(x => x.name === name) && a.sure !== name) { a.sure = name; return foot(); }                  // a name that is taken is asked about once more
  a.sending = true; foot();
  try {
    if (a.what === 'keep') {
      const item = await saveAntenna({ name, for: d.of, carrier_hz: carrier(), replace: a.sure === name, ...(e.preset ? { preset: e.preset, params: e.params } : { antenna: e.antenna, outline: outlineOf(e.antenna, lam()) }) });
      e.own = item; e.was = null;                                        // the entry that was sent, whatever is shown by now; if it has gone on, nothing refers to it
    } else {
      const item = await renameAntenna(a.item, name);
      for (const x of allDrafts(D)) for (const y of entriesOf(x)) for (const z of [y, y.typed]) if (z && z.own && z.own.name === a.item.name && z.own.rev === a.item.rev) z.own = item;
    }
    if (d.asks === a) d.asks = null;
  } catch (x) { a.sending = false; if (D === d) { foot(); say(x.message); } return; }
  if (D) draw();
}
async function discard(x, ev) {                                          // asks once more in place, no dialog
  const b = ev.currentTarget; if (!b.classList.contains('asking')) { b.classList.add('asking'); b.title = `Delete ${x.name}? Press again`; setTimeout(() => b.classList.remove('asking'), 3000); return; }
  const e = cur(), d = D;
  try { await deleteAntenna(x); if (e.sick) delete e.sick; if (D) draw(); } catch (y) { if (D === d) say(y.message); }
}

// ------------------------------------------------------------------------------------------- single elements
// The draft as a list of elements, to change them one by one. `change(e, i)` changes the chosen ones.
function edit(change, group = null) {
  keep(D, group); const list = asList(cur().antenna, lam()), box = outlineOf(cur().antenna, lam());
  for (const i of D.sel) change(list.elements[i], i);
  rememberOutline(list, box); ofElements(list); draw();
}
// A list of elements in place of the shown antenna. The name it was kept under is remembered, to keep it again.
function ofElements(list) { const e = cur(); put(D, { antenna: list, preset: null, params: {}, own: null, was: nameKept(e), turn: e.turn }); }
let dragged = null;
function move(d, done) {                                                 // d: from where the elements were when the drag began
  if (d === null) { dragged = null; D.group = null; return; }
  const from = done || !dragged ? new Map([...D.sel].map(i => [i, cur().m.elements[i].position])) : dragged; if (!done) dragged = from;
  edit((e, i) => { e.position = from.get(i).map((v, j) => +(v + d[j]).toFixed(6)); }, done ? 'nudge' : 'move');
}
function turn(o, done) {
  if (done) { D.group = null; return; }
  edit(e => { e.orientation_deg = [o[0], o[1], e.orientation_deg[2]]; }, 'turn');
}
function add(copies) {
  const m = cur().m, n = copies.length; if (m.elements.length + n > offered().most_elements) return say(`An antenna may have ${offered().most_elements} elements at most.`);
  keep(D); const list = asList(cur().antenna, lam()), at = list.elements.length; list.elements.push(...copies); D.sel = new Set(copies.map((_, i) => at + i)); ofElements(list); draw();
}
const beside = e => ({ ...clone(e), position: [e.position[0], +(e.position[1] - lam() / 2).toFixed(6), e.position[2]] });
function copy() { if (D.sel.size) { const m = cur().m, gap = Math.max(...[...D.sel].map(i => m.elements[i].position[1])) - Math.min(...[...D.sel].map(i => m.elements[i].position[1])); add([...D.sel].sort((a, b) => a - b).map(i => { const e = beside(m.elements[i]); e.position[1] = +(e.position[1] - gap).toFixed(6); return e; })); } }
function addOne() { const m = cur().m, low = m.elements.reduce((a, b) => b.position[1] < a.position[1] ? b : a); add([{ ...beside(low), port: null }]); }
function remove() {
  const m = cur().m; if (!D.sel.size) return; if (D.sel.size === m.elements.length) return say('An antenna needs at least one element.');
  keep(D); const list = asList(cur().antenna, lam()); list.elements = list.elements.filter((_, i) => !D.sel.has(i)); D.sel.clear(); ofElements(list); draw();
}
const freePort = m => Math.max(0, ...m.elements.map(e => e.port ?? 0)) + 1;

function elements(e, m) {
  if (!offered()) return null;
  const n = D.sel.size, rows = [...D.sel].sort((a, b) => a - b), some = rows.map(i => m.elements[i]), body = [];
  const one = f => { const v = some.map(f); return v.every(x => x === v[0]) ? v[0] : null; };
  // A number that all chosen elements get; empty where they differ.
  const num = (f, set, { k = 1, digits = 2, title, min = -1e4, max = 1e4, step = 1 } = {}) => { const v = one(f), i = h('input', { class: 'input sm num', type: 'number', value: v === null ? '' : +(v * k).toFixed(digits), placeholder: '—', title, step, min, max }); i.onchange = () => { if (i.value === '' || !isFinite(+i.value)) return draw(); const x = Math.max(min, Math.min(max, +i.value)) / k; edit(q => set(q, x)); }; return i; };
  const three = (label, field, titles, o) => prow(label, ...[0, 1, 2].map(j => num(q => q[field][j], (q, x) => { q[field] = q[field].map((v, i) => i === j ? x : v); }, { ...o, title: titles[j] })));
  body.push(h('div', { class: 'dn-line' }, h('span', { class: 'mini' }, n ? n === 1 ? `Element ${rows[0] + 1}` : `${n} of ${m.elements.length} chosen` : 'None chosen'), h('span', { class: 'spacer' }),
    text('All', 'Choose all (Ctrl A)', () => pickElements(new Set(m.elements.keys()))), text('Add', 'Another element beside the last one', addOne), text('Copy', 'Copy the chosen ones (Ctrl D)', copy, !n), text('Delete', 'Delete the chosen ones (Del)', remove, !n)));
  if (n) {
    const ports = [...new Set(rows.flatMap(i => m.ports[i]).filter(p => p >= 0))].sort((a, b) => a - b), shared = some.every(x => x.port !== null) && one(x => x.port) !== null;
    body.push(three('Position cm', 'position', ['x, ahead', 'y, to the left', 'z, up'], { k: 100, digits: 3, step: 0.5 }), three('Turned °', 'orientation_deg', ['yaw', 'pitch, positive looks down', 'roll'], { step: 5, min: -360, max: 360 }),
      patternRow('Element', one(x => x.pattern), v => edit(q => { q.pattern = v; })), prow('Polarisation', polSelect(one(x => x.polarization), v => edit(q => { q.polarization = v; }))),
      prow('Gain, phase', num(x => x.gain_db, (q, v) => { q.gain_db = v; }, { title: 'dB on top of the pattern, negative for a loss', step: 0.5, min: -200, max: 200 }), h('span', { class: 'mini' }, 'dB'), num(x => x.phase_deg, (q, v) => { q.phase_deg = v; }, { title: 'phase of the feed', step: 5, min: -3600, max: 3600 }), h('span', { class: 'mini' }, '°')),
      prow('Ports', h('span', { class: 'mini mono dn-ports', title: 'The ports that these elements feed' }, ports.length > 4 ? `${ports[0] + 1} … ${ports[ports.length - 1] + 1}` : ports.map(p => p + 1).join(', ')),
        n > 1 && !shared ? text('Wire together', 'These elements share one port for each polarisation', () => { const p = freePort(m); edit(q => { q.port = p; }); }, new Set(some.map(x => slants(x.polarization))).size > 1) : some.some(x => x.port !== null) ? text('Separate', 'A port of its own for each of these elements', () => edit(q => { q.port = null; })) : ''));
  }
  const l = lam(); body.push(prow('Grid', pillsEl([[l / 8, 'λ/8'], [l / 4, 'λ/4'], [l / 2, 'λ/2'], [0.005, '5 mm']], D.grid ?? l / 8, v => { D.grid = +v; })));
  return more('dn-elements', 'Elements and ports', h('div', { class: 'dn-elements', title: null }, ...body), h('div', { class: 'note' }, 'Drag an element to move it and the ball to turn it, Alt without the grid. Shift chooses several.'));
}
