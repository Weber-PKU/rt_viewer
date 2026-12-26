// The antenna designer: a floating panel in which the antenna of the stations or of the users is chosen, changed and looked at. It holds a draft;
// Apply hands it to the settings of Explore or to the form of Export, and everything on the page follows.
//
// A preset and its few settings come first. Elements, numbers and the wiring of ports are one step further, and changing one turns the
// antenna into a list of elements. Presets and what is allowed are the engine's (/api/antennas); how it radiates is worked out here (antenna.js).
import { CLASS_NAME, CLASSES, clone, fmt, h, matName, more } from './util.js';
import { S, curStation, currentLink, get, isTrack, postJson, scene, same, stationAntenna, stationsWith, userAntenna, wavelengthOf } from './state.js';
import { ARRAY, antennaText, apertureM, asList, circular, farFieldM, feedNames, isArray, mismatched, model, outlineOf, phaseErrorDeg, rememberOutline, rotation, slants } from './antenna.js';
import { AntennaView } from './antennaview.js';
import { numInput, pills, pillsEl, prow, selectEl, toggle } from './controls.js';
import { cssGradient, onTheme, seqStops } from './theme.js';
import { antennasChanged, exportAntennas, exportSettings } from './exportview.js';
import { buildParams } from './params.js';
import { polarNow } from './polarview.js';
import { refresh } from './request.js';

let D = null, offer = null, view = null, el = {}, asked = 0;             // the open designer, what the engine offers, its picture, its parts, the last preset asked for
const DRAFTS = new Map();                                                // run|view|side -> a designer that was closed before its draft was applied
const ORIGIN = new Map();                                                // antenna as text -> {preset, params, own, was}: where it came from, so that its settings can be shown again
const key = a => JSON.stringify(a), carrier = () => S.det.A.summary.frequency_hz, lam = () => wavelengthOf(S.det.A);
const settings = () => S.mode === 'export' ? exportAntennas() : S.settings;
const ICONS = { undo: 'M6.5 3 3 6.5 6.5 10M3 6.5h6.2a3.6 3.6 0 0 1 0 7.2H7', redo: 'M9.5 3 13 6.5 9.5 10M13 6.5H6.8a3.6 3.6 0 0 0 0 7.2H9', close: 'm4 4 8 8M12 4l-8 8', frame: 'M8 1v3M8 12v3M1 8h3M12 8h3M8 3.6a4.4 4.4 0 1 0 0 8.8 4.4 4.4 0 0 0 0-8.8z', bin: 'M3.5 4.5h9M6.5 4.5V3h3v1.5M4.8 4.5l.6 8.5h5.2l.6-8.5', pen: 'M3 13l.6-2.6 7-7 2 2-7 7z' };
const icon = (name, title, fn) => h('button', { class: 'btn-round sm', title, onclick: fn }, h('i', { class: 'dn-ic', html: `<svg viewBox="0 0 16 16"><path d="${ICONS[name]}" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>` }));
const text = (label, title, fn, off) => h('button', { class: 'btn-text sm', title, onclick: fn, disabled: off }, label);

// ------------------------------------------------------------------------------------------- the draft
// One antenna of the draft: {antenna, preset, params, own: the name it is kept under, was: the name it had before it was changed, turn: null if the station
// is to look as in the run again, whatever is set now}. preset is null for elements of one's own.
function entry(antenna) {
  const from = ORIGIN.get(key(antenna)); if (from) return { antenna: clone(antenna), ...clone(from) };
  if (!isArray(antenna)) return { antenna: clone(antenna), preset: null, params: {} };
  const one = antenna.num_rows * antenna.num_cols === 1;
  return { antenna: clone(antenna), preset: one ? 'single' : 'array', params: one ? { pattern: antenna.pattern, polarization: antenna.polarization } : clone(antenna) };
}
// The draft of what is set now: `common`, and for stations those with an antenna of their own.
function drafted(of) {
  const s = settings(), d = S.det.A;
  if (of === 'user') return { common: entry(userAntenna(s, d)), each: false, own: {} };
  const own = Object.fromEntries(Object.keys(s.stations || {}).map(n => [n, entry(stationAntenna(s, d, n))]));
  return { common: entry(stationAntenna({ bs: s.bs }, d, null)), each: Object.keys(own).length > 0, own };
}
const cur = () => D.name ? D.draft.own[D.name] : D.draft.common;
const entriesOf = d => [d.draft.common, ...(d.draft.each ? Object.values(d.draft.own) : [])];
// Whether a draft holds something that is not applied.
const waits = d => !!d.refused || key(drawn(d)) !== d.applied || entriesOf(d).some(e => e.turn === null);
const slot = (of, run = S.runA, mode = S.mode) => `${run}|${mode}|${of}`;
// Whether a draft waits for the stations or the users of the present view, also in the closed designer.
export const draftWaits = of => D && D.of === of && D.run === S.runA && D.mode === S.mode ? waits(D) : DRAFTS.has(slot(of));
// The rows that open the designer say so.
function markDrafts() { for (const b of document.querySelectorAll('.an-open')) markDraft(b); }
export function markDraft(b) { const on = draftWaits(b.dataset.of); b.querySelector('.an-draft').hidden = !on; }
// What a step of undo keeps: the draft without what is worked out from it.
const taken = () => JSON.parse(JSON.stringify([D.draft, D.name], (k, v) => k === 'm' ? undefined : v));
// Before every change; steps of one drag or one field count as one. A preset that is still on its way is not wanted any more.
function keep(group = null) {
  asked++; D.refused = D.wait = null;
  if (group === null || group !== D.group) { D.undo.push(taken()); if (D.undo.length > 100) D.undo.shift(); D.redo = []; }
  D.group = group;
}
function step(from, to) {
  if (!from.length) return;
  asked++; D.refused = D.wait = null;
  to.push(taken()); [D.draft, D.name] = from.pop(); D.group = null; draw();
}
function put(e) { if (D.name) D.draft.own[D.name] = e; else D.draft.common = e; }

// ------------------------------------------------------------------------------------------- open, close, apply
export function openFromScene({ of, name }) { openDesigner(of, of === 'station' && (settings().stations || {})[name] ? name : null); }
// Takes up a draft that was left, or begins with what is applied.
export async function openDesigner(of, name = null) {
  build(); park(); asked++;
  const left = DRAFTS.get(slot(of)), me = D = left || { of, name, draft: drafted(of), undo: [], redo: [], sel: new Set(), group: null, run: S.runA, mode: S.mode };
  DRAFTS.delete(slot(of)); D.applied = key(applied()); D.turned = turns(); D.name = name && D.draft.own[name] ? name : left && D.draft.own[D.name] ? D.name : null;
  el.panel.hidden = false; place(); view.gain = localStorage.getItem('rtv.antenna.gain') || 'all'; draw(true); el.panel.focus({ preventScroll: true });
  const had = offer; try { offer = await get('/api/antennas'); } catch (e) { if (!had) say(e.message); return; }               // another window may have kept or deleted some
  if (D === me && !same(had, offer)) draw();
}
// Lays aside what is open, if its draft is not applied.
function park() { if (!D) return; const k = slot(D.of, D.run, D.mode); if (waits(D)) DRAFTS.set(k, D); else DRAFTS.delete(k); D = null; }
export function closeDesigner() { asked++; if (el.panel) el.panel.hidden = true; park(); markDrafts(); }
// What is open, for the checks: {draft, name, sel, view}, or null.
export const designerNow = () => D && { ...D, view, now: cur() };
// Called when Parameters or the form of Export have changed: antennas set there are taken over, and undo leads back to the draft; a station turned there is
// marked anew; another run or view closes the panel.
export function syncDesigner() {
  if (!D) return;
  if (D.run !== S.runA || D.mode !== S.mode) return closeDesigner();
  if (D.applied !== key(applied())) { keep(); D.draft = drafted(D.of); if (D.name && !D.draft.own[D.name]) D.name = null; D.applied = key(applied()); D.turned = turns(); draw(); }
  else if (D.turned !== turns()) { D.turned = turns(); for (const e of entriesOf(D)) delete e.turn; draw(); }
}
const applied = () => { const s = settings(); return D.of === 'user' ? userAntenna(s, S.det.A) : [stationAntenna({ bs: s.bs }, S.det.A, null), Object.keys(s.stations || {}).map(n => [n, stationAntenna(s, S.det.A, n)])]; };
const drawn = d => d.of === 'user' ? d.draft.common.antenna : [d.draft.common.antenna, d.draft.each ? Object.entries(d.draft.own).map(([n, e]) => [n, e.antenna]) : []];
// How the stations are turned against the run, by Parameters or by Facing in Export: yaw, pitch, roll in degrees of a station or of all others (null), or null.
const turned = name => { const s = S.mode === 'export' ? exportSettings() : S.settings, own = name && (s.stations || {})[name]; return (own || s.bs || {}).orientation_deg || null; };
const turns = () => key([null, ...S.det.A.stations.map(s => s.name)].map(turned));

// An antenna as settings hold it: fields that are as in the run stay null, so that nothing counts as changed. `plain`: every field, as Export and stations have it.
function asSettings(a, base, turned, plain) {
  const none = { ...Object.fromEntries(ARRAY.map(k => [k, null])), elements: null, unit: null };
  if (plain) return { ...a, ...(turned ? { orientation_deg: turned } : {}) };
  return isArray(a) ? { ...none, ...Object.fromEntries(ARRAY.filter(k => a[k] !== (base[k] ?? null)).map(k => [k, a[k]])), orientation_deg: turned || null } : { ...none, elements: a.elements, unit: a.unit || 'm', orientation_deg: turned || null };
}
function apply() {
  const s = settings(), exp = S.mode === 'export', sys = S.det.A.system, d = D.draft;
  for (const e of [d.common, ...Object.values(d.own)]) ORIGIN.set(key(e.antenna), clone({ preset: e.preset, params: e.params, own: e.own, was: e.was }));
  if (D.of === 'user') s.ue = asSettings(d.common.antenna, sys.ue, (s.ue || {}).orientation_deg, exp);
  else {
    // Export keeps the way stations look apart from their antennas (Facing); there it goes back to the run's for all of them.
    const bs = (s.bs || {}).orientation_deg, before = s.stations || {}, own = (n, e) => exp || e.turn === null ? null : n in before ? before[n].orientation_deg : bs;
    if (exp && entriesOf(D).some(e => e.turn === null)) s.facing = 'run';
    s.bs = asSettings(d.common.antenna, sys.panel, exp || d.common.turn === null ? null : bs, exp);
    s.stations = d.each ? Object.fromEntries(Object.entries(d.own).map(([n, e]) => [n, asSettings(e.antenna, {}, own(n, e), true)])) : {};
  }
  for (const e of entriesOf(D)) delete e.turn;
  D.turned = turns();
  D.applied = key(applied());
  if (exp) antennasChanged(); else { buildParams(); if (currentLink()) scene.setStations('A', stationsWith(S.settings, S.det.A), curStation().name, null); polarNow(); refresh(); }
  draw();
}
function reset() {
  keep(); const s = { bs: {}, ue: {}, stations: {} }, d = S.det.A;
  if (D.of === 'user') D.draft.common = entry(userAntenna(s, d)); else { D.draft = { common: { ...entry(stationAntenna(s, d, null)), turn: null }, each: false, own: {} }; D.name = null; }
  D.sel.clear(); draw(true); apply();
}

// ------------------------------------------------------------------------------------------- fitting the stored diffuse paths
// What the diffuse paths of a station were traced with, or null where the run has none.
export function tracedOf(st) {
  if (!((S.det.A.info || {}).passes || []).includes(2)) return null;
  return { polarization: ((st.traced_ports || {}).pass2 || {}).polarization || 'V', orientation: st.orientation };
}
// The elements of an antenna that do not fit them, as {rows, traced}; stations: those that carry it. The orientation set in Parameters counts,
// unless the draft takes it back (straight).
function unfit(a, stations, straight) {
  const m = model(a, lam()); let rows = new Set(), traced = null;
  for (const st of stations) {
    const t = tracedOf(st); if (!t) continue; traced = t;
    const o = straight ? null : turned(st.name), off = mismatched(m, rotation(o ? o.map(v => v * Math.PI / 180) : st.orientation), t);
    for (const i of [...off.polarization, ...off.orientation]) rows.add(i);
  }
  return { rows, traced };
}
const fitting = (a, traced) => isArray(a) ? { ...a, polarization: traced.polarization } : { ...a, elements: a.elements.map(e => ({ ...e, polarization: traced.polarization, orientation_deg: [0, 0, 0] })) };
// Whom the shown antenna belongs to.
const carriers = () => D.name ? S.det.A.stations.filter(s => s.name === D.name) : S.det.A.stations.filter(s => !(D.draft.each && D.draft.own[s.name]));
// Makes the antenna of the present station fit again, from its hint on the page.
export function fitAgain() {
  const s = S.settings, st = curStation(), t = tracedOf(st), own = s.stations[st.name], a = fitting(stationAntenna(s, S.det.A, st.name), t);
  if (own) s.stations[st.name] = asSettings(a, {}, null, true); else s.bs = asSettings(a, S.det.A.system.panel, null, false);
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
  el = { title: h('b', { class: 'mono' }), undo: icon('undo', 'Undo (Ctrl Z)', () => step(D.undo, D.redo)), redo: icon('redo', 'Redo (Ctrl Y)', () => step(D.redo, D.undo)), pic: h('div', { class: 'dn-pic' }), gain: h('div', { class: 'pills sm' }), peak: h('div', { class: 'dn-peak' }),
    size: h('span', { class: 'dn-size' }), far: h('div', { class: 'dn-far' }), side: h('div', { class: 'dn-side' }), hint: h('div', { class: 'dn-hint' }), foot: h('div', { class: 'dn-foot' }) };
  const head = h('div', { class: 'card-head dn-head' }, h('span', { class: 'label' }, 'Antenna'), el.title, h('span', { class: 'spacer' }), el.undo, el.redo, icon('close', 'Close (Esc)', closeDesigner));
  el.panel = h('section', { id: 'designer', class: 'card', tabindex: -1, hidden: true }, head,
    h('div', { class: 'dn-body' }, h('div', { class: 'dn-left' }, h('div', { class: 'dn-bar' }, h('span', { class: 'mini' }, 'Gain'), el.gain, h('span', { class: 'spacer' }), el.peak, icon('frame', 'Show all of it', () => { view.frame(); view.render(); })), el.pic, h('div', { class: 'dn-under' }, el.size, el.far)), el.side), el.hint, el.foot);
  document.body.append(el.panel);
  view = new AntennaView(el.pic, { select: pickElements, move, turn, grid: () => D.grid ?? lam() / 8, peak });
  onTheme(() => { view.retheme(); if (D) draw(); });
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
  if (ctrl && k === 'z') step(...(e.shiftKey ? [D.redo, D.undo] : [D.undo, D.redo])); else if (ctrl && k === 'y') step(D.redo, D.undo);
  else if (ctrl && k === 'a') pickElements(new Set(cur().m.elements.keys())); else if (ctrl && k === 'd') copy(); else if (k === 'delete' || k === 'backspace') remove();
  else if (nudge && D.sel.size) { move(nudge.map(v => v * view.told.grid()), true); } else return;
  e.preventDefault();
}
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
  now.type = 'text'; now.value = typed; now.setSelectionRange(typed.length, typed.length); now.type = 'number';                    // a number field does not tell or take a place for the cursor
  TYPED.add(now); now.addEventListener('blur', () => { if (TYPED.has(now) && now.isConnected) now.onchange(); }, { once: true });      // the browser tells a change only of what was typed since
}

const say = t => { el.hint.replaceChildren(h('span', { class: 'bad', title: t }, t)); };
function peak(db, range, of) {
  el.peak.replaceChildren(...(db === null ? [] : [h('span', { class: 'mono' }, fmt(db - range, 0)), h('i', { style: { background: cssGradient(seqStops().slice(1, 6)) } }), h('span', { class: 'mono' }, `${fmt(db, 1)} dBi`)]));
  el.peak.title = db === null ? '' : `Peak of ${of === null ? 'all ports sent together with equal shares' : `element ${of + 1}`}`;
}

// Draws the panel from the draft.
function draw(frame = false) { steady(() => redraw(frame)); markDrafts(); }
function redraw(frame) {
  const e = cur(), a = e.antenna, l = lam(), m = e.m = model(a, l);
  for (const x of entriesOf(D)) x.m = x === e ? m : model(x.antenna, l);
  for (const i of [...D.sel]) if (i >= m.elements.length) D.sel.delete(i);
  el.title.textContent = D.of === 'user' ? 'Users' : D.name ? `Station ${D.name}` : D.draft.each ? 'Common' : 'All stations';
  const off = D.of === 'station' && carriers().length ? unfit(a, carriers(), e.turn === null) : { rows: new Set() };
  view.setMarked(off.rows); view.selected = new Set(D.sel); view.show(a, m, outlineOf(a, l), { frame });
  gains(); under(a, m); side(D.refused ? { ...e, ...D.refused } : e, m); hint(m, off); foot();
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
  if (D.refused) return refusal(D.refused);
  if (m.problem) return say(m.problem);
  if (!n) return el.hint.replaceChildren();
  const round = m.elements.some(e => circular(e.polarization)), solve = isTrack() && !round ? ' Export can solve them again (diffuse: full).' : round ? ' They cannot be solved for circular elements.' : '';
  el.hint.replaceChildren(h('span', { title: `Diffuse scattering depends on the polarisation that arrives, so stored paths hold for elements polarised ${feedNames({ num_rows: 1, polarization: off.traced.polarization }).join(' and ')} that look as the station did.${solve}` },
    `${n === all ? all === 1 ? 'The element does not fit' : `None of the ${all} elements fits` : `${n} of ${all} elements ${n > 1 ? 'do' : 'does'} not fit`} the stored diffuse paths${S.mode === 'export' ? '' : ', which are left out'}`),
    text('Fit again', `Give these elements the polarisation and orientation that were traced${turned(D.name) ? S.mode === 'export' ? ', and let the stations look as in the run (Facing)' : ', and take back the orientation set in Parameters' : ''}`,
      () => { keep(); const o = cur(), back = turned(D.name) ? { turn: null } : {}; put({ ...entry(fitting(o.antenna, off.traced)), was: o.own || o.was, ...back }); draw(); }));
}
// Why the engine does not make a preset with these settings, with the setting by its name on the page. They stay in their fields, so that another one can
// be changed to suit them; the antenna is the last one that could be made. Where a distance is too small, one that leaves half a wave between is offered.
function refusal({ preset, params, own, says }) {
  const field = offer.presets.find(p => p.id === preset).params.find(p => says.startsWith(p.name + ' ')), least = /^\w+ must be at least ([\d.]+) wavelengths/.exec(says), fit = least && +(+least[1] + 0.5).toFixed(2);
  const t = field ? `${field.label}: ${says.slice(field.name.length + 1)}` : says;
  el.hint.replaceChildren(h('span', { title: t }, t), field && least ? text(`Take ${fit} λ`, 'Leaves half a wavelength between the panels', () => choose(preset, { ...params, [field.name]: fit }, own, `param ${field.name}`)) : '');
}
// What the server says to an antenna that was applied, when it refuses it.
export function designerHears(message) { if (D) say(message); }
function foot() { steady(buttons); }
function buttons() {
  const now = !waits(D), wrong = entriesOf(D).some(e => e.m && e.m.problem), save = S.readOnly ? '' : text('Keep as…', 'Save this antenna under a name, for every project', keepAs);
  el.undo.disabled = !D.undo.length; el.redo.disabled = !D.redo.length;
  const go = h('button', { class: 'xp-go', disabled: now || !!D.refused || wrong, title: wrong && !cur().m.problem ? 'The antenna of a station cannot be wired like this' : null, onclick: apply }, now ? 'Applied' : 'Apply');
  el.foot.replaceChildren(text('Reset', 'Back to the antenna of the run', reset), save, h('span', { class: 'spacer' }), go);
}

// ------------------------------------------------------------------------------------------- the right side
function side(e, m) {
  const top = el.side.scrollTop, group = (title, ...kids) => h('div', { class: 'dn-group' }, title ? h('div', { class: 'label' }, title) : '', ...kids);
  el.side.replaceChildren(...[D.of === 'station' ? group(null, ...stations()) : null, group('Preset', ...presets(e)), elements(e, m)].filter(Boolean)); el.side.scrollTop = top;
}

function stations() {
  const d = D.draft, all = S.det.A.stations, choose = n => { asked++; D.refused = D.wait = null; D.name = n; D.sel.clear(); D.group = null; draw(true); };
  const sw = h('div', { class: 'trow' }, 'Each station its own', toggle(d.each, on => { keep(); d.each = on; if (!on) { d.own = {}; D.name = null; } draw(); }));
  if (!d.each) return [sw];
  const row = (n, label, what, right, e) => h('div', { class: 'dn-st' + (D.name === n ? ' on' : '') + (e && e.m && e.m.problem ? ' bad' : ''), title: e && (e.m && e.m.problem || antennaText(e.antenna)) || null, onclick: () => { if (n === null || d.own[n]) choose(n); } }, h('b', { class: 'mono' }, label), h('span', { class: 'dn-what' }, what), right);
  return [sw, h('div', { class: 'dn-stations' }, row(null, 'Common', antennaText(d.common.antenna), h('span'), d.common),
    ...all.map(s => row(s.name, s.name, d.own[s.name] ? antennaText(d.own[s.name].antenna) : 'common', (() => { const t = toggle(!!d.own[s.name], on => { keep(); if (on) { d.own[s.name] = clone({ ...d.common, m: undefined }); choose(s.name); } else { delete d.own[s.name]; if (D.name === s.name) D.name = null; draw(); } }); t.title = `An antenna of its own for station ${s.name}`; t.addEventListener('click', ev => ev.stopPropagation()); return t; })(), d.own[s.name]))) ];
}

const forRole = x => (x.for || []).includes(D.of);
async function choose(preset, params, own, group = null) {
  const my = ++asked, whole = { ...Object.fromEntries((offer.presets.find(p => p.id === preset).params).map(p => [p.name, p.default])), ...params }, before = cur(), was = group ? before.own || before.was : undefined; let made; D.wait = { preset, params: whole };
  try { made = await postJson('/api/antennas/build', { preset, params, carrier_hz: carrier() }); } catch (e) { if (my === asked && D) { D.refused = { preset, params: whole, own, says: e.message, group }; D.wait = null; draw(); } return; }
  if (my !== asked || !D) return;
  keep(group); D.sel.clear(); rememberOutline(made.antenna, made.outline);
  put({ antenna: made.antenna, preset, params: whole, own, was: own ? undefined : was, turn: before.turn }); draw(group === null);
}
function presets(e) {
  if (!offer) return [h('div', { class: 'mini' }, '…')];
  const list = offer.presets.filter(forRole), p = offer.presets.find(x => x.id === e.preset), mine = offer.own.find(x => x.name === e.own), out = [];
  const quick = list.flatMap(x => x.quick.filter(q => q.for.includes(D.of)).map(q => ({ ...q, preset: x.id, name: x.id === 'handheld' || x.id === 'cpe' ? `${x.label}, ${q.label}` : q.label })));
  const isNow = q => e.preset === q.preset && !e.own && p && p.params.every(x => same(e.params[x.name] ?? x.default, q.params[x.name] ?? x.default));
  out.push(h('div', { class: 'dn-quick' }, ...quick.map(q => h('button', { class: 'chip-b' + (isNow(q) ? ' on' : ''), onclick: () => choose(q.preset, q.params) }, q.name))));
  const opt = (v, t, tip) => h('option', { value: v, title: tip || null }, t), pick = h('select', { class: 'select sm dn-pick', title: p ? [p.what, p.source].filter(Boolean).join('\n') : null }, h('optgroup', { label: 'Presets' }, ...list.map(x => opt(`p ${x.id}`, x.label, x.what))),
    offer.own.length ? h('optgroup', { label: 'My antennas' }, ...offer.own.map(x => opt(`o ${x.name}`, x.name))) : '', !e.preset && !mine ? opt('', 'Elements of your own') : p && !forRole(p) ? opt(`p ${p.id}`, p.label) : '');
  pick.value = mine ? `o ${mine.name}` : e.preset ? `p ${e.preset}` : ''; pick.onchange = () => { const v = pick.value; if (v.startsWith('p ')) choose(v.slice(2), {}); else if (v) takeOwn(offer.own.find(x => x.name === v.slice(2))); };
  out.push(h('div', { class: 'dn-line' }, pick, ...(mine && !S.readOnly ? [icon('pen', 'Rename', () => rename(mine)), icon('bin', 'Delete', ev => remove1(mine, ev))] : [])));
  if (p) out.push(...p.params.map(x => param(x, e)));
  return out;
}
const words = (x, v) => x.words ? x.words[x.choices.indexOf(v)] : String(v);
function param(x, e) {
  const v = e.params[x.name] ?? x.default, set = nv => choose(e.preset, { ...(D.wait && D.wait.preset === e.preset ? D.wait.params : e.params), [x.name]: nv }, undefined, `param ${x.name}`), unit = { wavelengths: 'λ', degrees: '°' }[x.unit] || x.unit;
  if (x.kind === 'pattern') return patternRow(x.label, v, set);
  if (x.name === 'polarization') return prow(x.label, polSelect(v, set));
  if (x.kind === 'integer' || x.kind === 'number') return prow(x.label, numInput(v, { min: x.min, max: x.max, step: x.kind === 'integer' ? 1 : unit === 'λ' ? 0.05 : 1, onChange: set }), h('span', { class: 'mini dn-unit' }, unit));
  if (x.kind === 'switch') return h('div', { class: 'trow' }, x.label, toggle(v, set));
  if (x.kind === 'places') return prow(x.label, h('div', { class: 'chips-b' }, ...Array.from({ length: x.max }, (_, i) => i + 1).map(n => h('button', { class: 'chip-b' + (v.includes(n) ? ' on' : ''), onclick: () => { const nv = v.includes(n) ? v.filter(y => y !== n) : [...v, n]; if (nv.length) set(nv); } }, String(n)))));
  return x.choices.length <= 2 && x.words.every(w => w.length < 12) ? prow(x.label, pillsEl(x.choices.map((c, i) => [c, x.words[i]]), v, set)) : prow(x.label, selectEl(x.choices.map(c => [String(c), words(x, c)]), String(v), s => set(x.choices.find(c => String(c) === s))));
}
const polSelect = (v, set) => selectEl([...(v === null ? [['', 'mixed']] : []), ...offer.polarizations.map(p => [p.id, p.label])], v ?? '', s => { if (s) set(s); });
// The kind of an element; a cosine lobe has its exponent beside it.
function patternRow(label, v, set) {
  const n = /^cos(\d+)$/.exec(v || ''), info = offer.patterns.find(p => p.id === (n ? 'cos<n>' : v)), pick = selectEl([...(v === null ? [['', 'mixed']] : []), ...offer.patterns.map(p => [p.id, p.label])], n ? 'cos<n>' : v ?? '', s => { if (s) set(s === 'cos<n>' ? `cos${offer.patterns.find(p => p.id === s).n.default}` : s); });
  if (info) pick.title = [info.what, info.source].filter(Boolean).join('\n');
  return prow(label, pick, ...(n ? [h('span', { class: 'mini' }, 'n'), numInput(+n[1], { min: 1, max: 40, onChange: x => set(`cos${Math.round(x)}`) })] : []));
}

// ------------------------------------------------------------------------------------------- own antennas
function takeOwn(x) {
  if (x.preset) return choose(x.preset, x.params, x.name);
  keep(); D.sel.clear(); rememberOutline(x.antenna, x.outline); put({ antenna: clone(x.antenna), preset: null, params: {}, own: x.name }); draw(true);
}
// A field in place of the buttons below: a name, and what is done with it.
function askName(label, value, done) {
  const i = h('input', { class: 'input', value, maxlength: 60, placeholder: 'Name' }), b = h('button', { class: 'xp-go' }, label), go = async () => { try { if (await done(i.value, b) !== false) draw(); } catch (e) { say(e.message); } };
  b.onclick = go; i.oninput = () => { b.textContent = label; b.title = ''; };
  i.onkeydown = e => { if (e.key === 'Enter') go(); if (e.key === 'Escape') { e.stopPropagation(); foot(); el.panel.focus({ preventScroll: true }); } };
  el.foot.replaceChildren(i, text('Cancel', null, foot), b); i.focus(); i.select();
}
// A name that is taken is asked about once more, in place.
function keepAs() {
  const e = cur(); let sure = null;
  askName('Save', e.own || e.was || '', async (name, b) => {
    name = name.trim().replace(/\s+/g, ' ');
    if (offer.own.some(x => x.name === name) && sure !== name) { sure = name; b.textContent = 'Replace it?'; b.title = `There is an antenna ${name} already`; return false; }
    offer.own = (await postJson('/api/antennas/save', { name, for: D.of, carrier_hz: carrier(), replace: sure === name, ...(e.preset ? { preset: e.preset, params: e.params } : { antenna: e.antenna, outline: outlineOf(e.antenna, lam()) }) })).own; e.own = name; delete e.was;
  });
}
function rename(x) { askName('Rename', x.name, async to => { offer.own = (await postJson('/api/antennas/rename', { name: x.name, to })).own; cur().own = to.trim().replace(/\s+/g, ' '); }); }
async function remove1(x, ev) {                                          // asks once more in place, no dialog
  const b = ev.currentTarget; if (!b.classList.contains('asking')) { b.classList.add('asking'); b.title = `Delete ${x.name}? Press again`; setTimeout(() => b.classList.remove('asking'), 3000); return; }
  try { offer.own = (await postJson('/api/antennas/delete', { name: x.name })).own; delete cur().own; draw(); } catch (e) { say(e.message); }
}

// ------------------------------------------------------------------------------------------- single elements
// The draft as a list of elements, to change them one by one. `change(e, i)` changes the chosen ones.
function edit(change, group = null) {
  keep(group); const list = asList(cur().antenna, lam()), box = outlineOf(cur().antenna, lam());
  for (const i of D.sel) change(list.elements[i], i);
  rememberOutline(list, box); ofElements(list); draw();
}
// A list of elements in place of the shown antenna. The name it was kept under is remembered, to keep it again.
function ofElements(list) { const e = cur(); put({ antenna: list, preset: null, params: {}, was: e.own || e.was, turn: e.turn }); }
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
  const m = cur().m, n = copies.length; if (m.elements.length + n > offer.most_elements) return say(`An antenna may have ${offer.most_elements} elements at most.`);
  keep(); const list = asList(cur().antenna, lam()), at = list.elements.length; list.elements.push(...copies); D.sel = new Set(copies.map((_, i) => at + i)); ofElements(list); draw();
}
const beside = e => ({ ...clone(e), position: [e.position[0], +(e.position[1] - lam() / 2).toFixed(6), e.position[2]] });
function copy() { if (D.sel.size) { const m = cur().m, gap = Math.max(...[...D.sel].map(i => m.elements[i].position[1])) - Math.min(...[...D.sel].map(i => m.elements[i].position[1])); add([...D.sel].sort((a, b) => a - b).map(i => { const e = beside(m.elements[i]); e.position[1] = +(e.position[1] - gap).toFixed(6); return e; })); } }
function addOne() { const m = cur().m, low = m.elements.reduce((a, b) => b.position[1] < a.position[1] ? b : a); add([{ ...beside(low), port: null }]); }
function remove() {
  const m = cur().m; if (!D.sel.size) return; if (D.sel.size === m.elements.length) return say('An antenna needs at least one element.');
  keep(); const list = asList(cur().antenna, lam()); list.elements = list.elements.filter((_, i) => !D.sel.has(i)); D.sel.clear(); ofElements(list); draw();
}
const freePort = m => Math.max(0, ...m.elements.map(e => e.port ?? 0)) + 1;

function elements(e, m) {
  if (!offer) return null;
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
