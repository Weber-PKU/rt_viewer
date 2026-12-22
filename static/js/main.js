// RT viewer: page state, requests, panels, channel views and the timeline.
//
// Every response (current A, reference B) is drawn with its own settings: its frame times, ports, frequency grid,
// markers and station. The reference frame shown is the one at the same physical time as the current frame.
import { $, h, esc, fmt, fmtInt, pct, db10, debounce, decode, download, CLASSES, CLASS_NAME, CLASS_SHORT, CLASS_COLOR,
  TYPE_NAME, matColor, matName, SEQ_STOPS, cssGradient, drawnRelMin, more, antennaText, slants, hz } from './util.js';
import { heatmap, lines, empty as emptyChart, attachHover } from './charts.js';
import { antennaGrid, beamDomain, antFreq, binFreq, binRange, isEmpty, nearest, arcLength } from './dsp.js';
import { SceneView } from './scene3d.js';
import { initOverview, showOverview } from './overview.js';
import { initNewRun, showNewRun } from './newrun.js';
import { initExportView, showExport, hideExport, exportOn, toggleUser, drawWorld } from './exportview.js';
import * as THREE from 'three';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';

// ------------------------------------------------------------------------------------------- state
const S = {
  runs: [], projects: [], runA: null, ref: null, cmp: 'off', det: {}, detCache: {}, linkId: null,
  settings: null, defaults: null,
  resp: { A: null, B: null }, refState: null,
  view: { beamO: 1, thickness: 1, colorBy: 'class', widthByPower: true, basis: 'panel', ant: 'mag', angle: 'aod_az', series: 'panel_power_db', plan: false, pot: 'cls' },
  filt: { bs: 'all', los: 'all', road: 'all', id: '', dmin: 0, dmax: 1000, sort: 'id' },
  frame: 0, playing: false, rate: 50, fps: 5, walkRate: 2, pinned: null, walk: null, pending: false, runGen: 0,
  mode: 'explore', tick: 0, trackRate: 100, series: new Map(),      // tracked worlds (campus_rt.rt_run/4): the world time, power-over-time jobs
};
// A tracked world run (campus_rt.rt_run/4) reads in the same layout: its timeline is the world time of one window, and a
// response holds one instant (the link at the current tick).
const isTrack = () => !!(S.det.A && S.det.A.track);
const TR = () => S.det.A.track;
let agentGroup, trackGroup, agentObjs = new Map(), trackLines = new Map();
const partGeo = new Map();
const clone = o => JSON.parse(JSON.stringify(o));
async function getJson(url, opts) {
  const r = await fetch(url, opts);
  const j = await r.json().catch(() => ({ error: `${r.status} ${r.statusText}` }));
  if (!r.ok || j.error) { const e = new Error(j.error || `${r.status}`); e.status = r.status; throw e; }
  return j;
}
const get = url => getJson(url);
const postJson = (url, body, signal) => getJson(url, { method: 'POST', body: JSON.stringify(body), signal, headers: { 'Content-Type': 'application/json' } });

let scene;
const tip = $('sceneTip');
const AGENT_COLOR = { body: '#6f86a6', rider: '#6f86a6', cycle: '#4d4d4d', shell: '#8d939b', windows: '#a9c9dd', cabin: '#8d939b' };

// ------------------------------------------------------------------------------------------- small UI factories
function pills(el, options, value, onChange) {
  el.innerHTML = '';
  for (const [v, label, title] of options) {
    const b = h('button', { class: String(v) === String(value) ? 'on' : '', title: title || '' }, label);
    b.onclick = () => { for (const x of el.children) x.classList.remove('on'); b.classList.add('on'); onChange(v); };
    el.append(b);
  }
  return el;
}
const pillsEl = (options, value, onChange, cls = 'pills sm') => pills(h('div', { class: cls }), options, value, onChange);
function selectEl(options, value, onChange) {
  const s = h('select', { class: 'select sm' }, ...options.map(([v, l]) => h('option', { value: v }, l)));
  s.value = value; s.onchange = () => onChange(s.value);
  return s;
}

// A slider; `snap` values (e.g. the traced downtilt) are taken exactly when the thumb comes within half a step.
function slider({ min, max, step, value, fmt: f = v => v, onInput, onChange, log, snap = [] }) {
  const toPos = v => log ? Math.log(v / min) / Math.log(max / min) * 1000 : v;
  const fromPos = p => {
    let v = log ? Math.round(min * Math.pow(max / min, p / 1000)) : +p;
    for (const s of snap) if (Math.abs(v - s) <= (step || 1) / 2) v = s;
    return v;
  };
  const inp = h('input', { type: 'range', min: log ? 0 : min, max: log ? 1000 : max, step: log ? 1 : 'any', value: toPos(value) });
  if (!log) inp.step = step;
  inp.value = toPos(value);
  const val = h('span', { class: 'val' }, f(value));
  const paint = () => inp.style.setProperty('--p', ((inp.value - inp.min) / (inp.max - inp.min) * 100) + '%');
  paint();
  inp.oninput = () => { paint(); const v = fromPos(inp.value); val.textContent = f(v); onInput && onInput(v); };
  inp.onchange = () => { onChange && onChange(fromPos(inp.value)); };
  return [inp, val];
}
function check(on, onChange, title) {
  const c = h('input', { type: 'checkbox', class: 'ck', title: title || '' });
  c.checked = on; c.onchange = () => onChange(c.checked);
  return c;
}
function prow(label, ...ctl) { return h('div', { class: 'prow' }, h('span', {}, label), h('div', { class: 'ctl' }, ...ctl)); }
function toggle(on, onChange) {
  const t = h('button', { class: 'toggle' + (on ? ' on' : '') });
  t.onclick = () => { t.classList.toggle('on'); onChange(t.classList.contains('on')); };
  return t;
}
function numInput(value, { min, max, step = 1, onChange }) {
  const i = h('input', { class: 'input sm num', type: 'number', value, min, max, step });
  i.onchange = () => { let v = +i.value; if (!isFinite(v)) v = value; if (min !== undefined) v = Math.max(min, v); if (max !== undefined) v = Math.min(max, v); i.value = v; onChange(v); };
  return i;
}

// ------------------------------------------------------------------------------------------- start
async function init() {
  scene = new SceneView($('scene'), {
    onPickUser: l => S.mode === 'export' ? toggleUser(l) : selectLink(l.id, false, true),          // a click in the scene keeps the view
    onHover: (hit, x, y) => sceneHover(hit, x, y),
    onClickRay: (ray, which) => { S.pinned = ray ? { ray, which } : null; scene.highlight(ray, which || 'A'); renderDetail(); drawPot(); },
  });
  agentGroup = new THREE.Group(); trackGroup = new THREE.Group();
  scene.scene.add(agentGroup, trackGroup);
  const openAt = (link, tick) => { setMode('explore'); if (isTrack()) S.tick = snap(tick); selectLink(link, true); if (isTrack()) { trackReadout(); drawPot(); } };
  const page = { open: openAt, getRun: () => (S.runA && S.det.A ? { id: S.runA, det: S.det.A } : null), getSettings: () => S.settings, getLink: () => S.linkId, getTick: () => S.tick, setTick, getJson, postJson, scene };
  initOverview(page); initExportView(page); initNewRun(page);
  attachHover($('charts'), $('chartTip')); attachHover($('exBelow'), $('chartTip'));
  attachHover($('modalBody'), $('chartTip'));
  $('refSave').onclick = saveRef; $('refClear').onclick = clearRef;
  pills($('viewMode'), [['3d', '3D'], ['plan', 'Plan']], '3d', v => scene.setView(v));
  pills($('pickMode'), [['link', 'Link'], ['path', 'Path']], 'link', v => scene.setOpts({ pick: v }));
  setBasisPills();
  buildDrawControls();
  $('frameBtn').onclick = () => S.mode === 'export' ? frameRun() : scene.frameLink();
  $('layersBtn').onclick = () => { $('layers').hidden = !$('layers').hidden; $('layersBtn').classList.toggle('on', !$('layers').hidden); };
  buildLayers();
  const clip = $('clipZ'), op = $('opac');
  const paint = i => i.style.setProperty('--p', ((i.value - i.min) / (i.max - i.min) * 100) + '%');
  clip.oninput = () => { paint(clip); $('clipZv').textContent = clip.value + ' m'; scene.setClip(+clip.value); };
  op.oninput = () => { paint(op); $('opacv').textContent = (+op.value).toFixed(2); scene.setOpacity(+op.value); };
  paint(clip); paint(op);
  $('sceneCtlBtn').onclick = () => { $('sceneCtl').hidden = !$('sceneCtl').hidden; $('sceneCtlBtn').classList.toggle('on', !$('sceneCtl').hidden); };
  const thick = $('thick');
  thick.oninput = () => { paint(thick); $('thickv').textContent = (+thick.value).toFixed(1) + '×'; S.view.thickness = +thick.value; scene.setOpts({ thickness: +thick.value }); };
  paint(thick);
  const lo = $('rayLo'), hi = $('rayHi');
  const rays = e => {
    let a = +lo.value, b = +hi.value;
    if (a > b) { if (e && e.target === lo) hi.value = b = a; else lo.value = a = b; }
    const f = $('rayOp').querySelector('.fill'); f.style.left = (a * 100) + '%'; f.style.width = ((b - a) * 100) + '%';
    $('rayOpv').textContent = `${a.toFixed(2)}–${b.toFixed(2)}`;
    if (e) scene.setOpts({ rayOpacity: [a, b] });
  };
  lo.oninput = rays; hi.oninput = rays; rays();
  $('prevLink').onclick = () => stepLink(-1);
  $('nextLink').onclick = () => stepLink(1);
  $('play').onclick = togglePlay;
  $('unpin').onclick = () => { S.pinned = null; scene.highlight(null); renderDetail(); drawPot(); };
  $('resetPaths').onclick = () => {                      // selection and drawing back to the defaults
    S.settings.filters = clone(S.defaults.filters); S.settings.draw = clone(S.defaults.draw);
    S.view.basis = S.settings.draw.basis; setBasisPills();
    S.view.colorBy = 'class'; S.view.widthByPower = true; S.view.thickness = 1; $('thick').value = 1; $('thick').oninput();
    scene.setOpts({ colorBy: 'class', widthByPower: true, thickness: 1 }); buildDrawControls(); refresh();
  };
  $('resetParams').onclick = () => {                     // parameter values only: path selection, open groups and scroll stay
    for (const k of PARAM_KEYS) S.settings[k] = clone(S.defaults[k]);
    buildParams(); refresh();
  };
  $('expScene').onclick = exportScene;
  $('expCharts').onclick = exportCharts;
  $('expJson').onclick = exportJson;
  $('expCsv').onclick = exportCsv;
  $('modalClose').onclick = closeModal;
  $('modal').onclick = e => { if (e.target === $('modal')) closeModal(); };
  document.querySelectorAll('.collapsible').forEach(el => el.onclick = () => { el.classList.toggle('closed'); $(el.dataset.target).hidden = el.classList.contains('closed'); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeModal();
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName) || ['overview', 'new'].includes(S.mode) || !S.det.A) return;
    const links = S.mode === 'explore';                  // Export shows the world's time, not one link; the Overview neither
    if (isTrack()) {                                     // a tracked world: left and right step the world time, up and down the links
      const big = e.ctrlKey || e.altKey ? 100 : e.shiftKey ? 10 : stepMs();
      if (e.key === 'ArrowRight') { setTick(S.tick + big); e.preventDefault(); }
      if (e.key === 'ArrowLeft') { setTick(S.tick - big); e.preventDefault(); }
      if (links && e.key === 'ArrowDown') { stepLink(1); e.preventDefault(); }
      if (links && e.key === 'ArrowUp') { stepLink(-1); e.preventDefault(); }
    } else if (links) {
      if (e.key === 'ArrowRight') { stepLink(1); e.preventDefault(); }
      if (e.key === 'ArrowLeft') { stepLink(-1); e.preventDefault(); }
    }
    if (e.key === ' ' && !['BUTTON', 'SUMMARY'].includes(e.target.tagName) && (links || isTrack())) { togglePlay(); e.preventDefault(); }
  });
  setupScrub(); setupSplit(); setupSceneResize(); buildCharts(); setRatePills();
  $('tickIn').onchange = () => setTick(+$('tickIn').value);
  window.addEventListener('resize', debounce(() => { renderCharts(); if (!$('modal').hidden) drawModal(); }, 120));

  const r = await get('/api/runs');
  S.runs = r.runs; S.projects = r.projects; checkVersion(r.viewer);
  setupProjects();
  const url = new URLSearchParams(location.search);
  const defRun = p => p && p.default_run && S.runs.find(x => x.project === p.key && x.path === p.default_run);
  const first = (url.get('run') && S.runs.some(x => x.id === url.get('run')) ? url.get('run') : null)
    || (defRun(S.projects[0]) || S.runs[0] || {}).id;
  fillRunSelects(first);
  if (!first) { showWarn([{ text: 'No project open. Open a folder that holds a .rtviewer manifest (Project +).' }]); return; }
  await loadRun(first, url.get('link') ? +url.get('link') : null, url.get('tick') !== null ? +url.get('tick') : null);
  setMode(['export', 'overview', 'new'].includes(url.get('view')) ? url.get('view') : 'explore');
  const cmp = url.get('ref') || url.get('cmp');
  if (cmp && S.runs.some(r => r.id === cmp && !r.track) && !isTrack()) {                 // a reference given in the address: that run, run settings
    const d = await runDetails(cmp);
    S.ref = { run: cmp, settings: clone(S.defaults), name: d.summary.name };
    S.det.B = d; S.cmp = ['side', 'split'].includes(url.get('mode')) ? url.get('mode') : 'off';
    renderRefChip(); applyCompare(); renderLinkList(); refresh();
  }
}

// The page is read from disk at every load, the server's code when it started: after an update they differ until a restart.
function checkVersion(v) {
  const page = document.querySelector('meta[name=rtv-version]').content, run = v && v.version;
  $('brandV').textContent = run ? 'v' + run : '';
  S.stale = page === run ? null : { kind: 'version', text: `The viewer on disk is newer (${page.startsWith('{') ? 'updated' : 'v' + page}) than the running one${run ? ` (v${run})` : ''}. Restart it: close its window and start it again.` };
}

// ------------------------------------------------------------------------------------------- views
// Explore: one link in detail. Export: the whole run on the plan, with the same scene and timeline. Overview: what the run is.
function setMode(m) {
  const was = S.mode; S.mode = m;
  pills($('pageMode'), [['explore', 'Explore'], ['export', 'Export'], ['overview', 'Overview'], ['new', 'New simulation']], m, setMode);
  document.body.dataset.view = m;
  $('app').hidden = m === 'overview' || m === 'new'; $('ovPage').hidden = m !== 'overview'; $('nrPage').hidden = m !== 'new';
  if (S.playing && m !== was) togglePlay();
  if (was === 'export' && m !== 'export') {
    hideExport(); scene.setOpts({ link: true }); trackGroup.visible = true;
    pills($('viewMode'), [['3d', '3D'], ['plan', 'Plan']], S.shape || '3d', v => scene.setView(v)); scene.setView(S.shape || '3d');
    if (S.linkId !== null) selectLink(S.linkId);
    requestAnimationFrame(() => { scene.resize(); applyCompare(); });  // the comparison comes back; what was drawn while hidden had no size
  }
  if (m === 'export') {
    if (was !== 'export') S.shape = scene.mode;
    scene.setCompare('off'); for (const id of ['tagA', 'tagB', 'splitHandle']) $(id).hidden = true; scene.setOpts({ link: false }); scene.setStations('A', S.det.A.stations, '*', null);
    pills($('viewMode'), [['3d', '3D'], ['plan', 'Plan']], 'plan', v => scene.setView(v)); scene.setView('plan');
    requestAnimationFrame(() => { scene.resize(); frameRun(); });
    if (isTrack()) { colourCarrier(); renderTrackTimeline(); }
    showExport().then(() => { if (isTrack()) fetchWorld(S.tick); else drawWorld(); });
  }
  if (m === 'overview') showOverview($('ovPage'));
  if (m === 'new') showNewRun($('nrPage'));
  updateUrl();
}
function frameRun() {
  const d = S.det.A;
  scene.frameAll([...d.stations.map(s => s.position), ...(d.track ? d.links.flatMap(l => d.track.ue_tracks[l.ue] || []) : d.links.map(l => l.position))]);
}

function setBasisPills() {
  pills($('basis'), [['panel', 'Panel'], ['omni', 'Omni']], S.view.basis, v => { S.view.basis = v; S.settings.draw.basis = v; renderAll(); refresh(); });
}

// ------------------------------------------------------------------------------------------- reference
async function runDetails(id, fresh = false) {
  if (fresh || !S.detCache[id]) S.detCache[id] = await get(`/api/run?id=${encodeURIComponent(id)}`);
  return S.detCache[id];
}
function saveRef() {                                       // a tracked run: the same run and tick with the Parameters frozen now
  if (!S.resp.A) return;
  S.ref = { run: S.runA, settings: clone(S.settings), name: S.det.A.summary.name };
  S.det.B = S.det.A; S.refState = null;
  renderRefChip(); applyCompare(); renderLinkList(); refresh();
}
function clearRef() {
  S.ref = null; S.det.B = null; S.resp.B = null; S.refState = null; S.cmp = 'off';
  if (S.pinned && S.pinned.which === 'B') { S.pinned = null; scene.highlight(null); }
  scene.setPaths('B', null); scene.setStations('B', null); scene.setLink('B', null);
  renderRefChip(); applyCompare(); renderLinkList(); renderAll();
  refresh();                                              // a pending pair is dropped and the current state fetched alone
}

// Whether the reference run has the current link at the same place: {ok, why}.
function refPairing(id = S.linkId) {
  if (!S.ref || !S.det.B) return { ok: false, why: null };
  const a = S.det.A.links.find(l => l.id === id), b = S.det.B.links.find(l => l.id === id);
  if (!b) return { ok: false, why: `Link ${id} is not in the reference run.` };
  const d = Math.hypot(...a.position.map((v, i) => v - b.position[i]));
  if (b.bs !== a.bs || d > 0.05) return { ok: false, why: `Link ${id} of the reference run is another link (station ${b.bs}, ${fmt(d, 2)} m away); not compared.` };
  return { ok: true, why: null };
}

const wrapRad = x => ((x + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
// The settings as they act on a link of a run: null ("as in the run") replaced by the run's value, ports clamped,
// lists sorted. Two settings that act the same compare equal.
function effective(s, det, link) {
  if (!s || !det) return null;
  const st = (link && det.stations.find(x => x.name === link.bs)) || det.stations[0] || {};
  const p = st.panel || det.system.panel, sy = det.system, b = s.bs;
  const tr = st.orientation || [0, 0, 0];
  const ort = b.orientation_deg && b.orientation_deg.some((v, i) => Math.abs(wrapRad(v * Math.PI / 180 - tr[i])) > 1e-6) ? b.orientation_deg.map(v => +(+v).toFixed(4)) : null;
  const pol = b.polarization ?? p.polarization, upol = s.ue.polarization ?? sy.ue.polarization;
  const two = x => x === 'VH' || x === 'cross';
  const rows = b.num_rows ?? p.num_rows, cols = b.num_cols ?? p.num_cols;
  return {
    bs: [rows, cols, b.vertical_spacing ?? p.vertical_spacing, b.horizontal_spacing ?? p.horizontal_spacing, b.pattern ?? p.pattern, pol, ort],
    ue: [s.ue.pattern ?? sy.ue.pattern, upol, s.ue.orientation_deg],
    motion: [s.motion.speed_kmh, s.motion.heading_deg],
    freq: [s.freq.num_prb ?? sy.num_prb, s.freq.scs_khz ?? sy.scs_hz / 1e3, s.freq.rbg_size ?? sy.rbg_size],
    time: [s.time.span_ms, s.time.step_ms, s.tau_ref],
    noise: [s.noise.p_tot_dbm, s.noise.nf_db, s.noise.iot_db, s.noise.noise_dbm_hz],
    port: [two(upol) ? s.port.q : 0, two(pol) ? s.port.s : 0, Math.min(s.port.m, rows * cols - 1)],
    filters: [[...s.filters.classes].sort(), s.filters.depths ? [...s.filters.depths].sort((x, y) => x - y) : null, [...s.filters.materials_off].sort(), !!s.filters.prune_channel],
    draw: [s.draw.n, s.draw.rel_db, s.draw.basis, !!s.draw.diffuse_points],
  };
}
const same = (a, c) => JSON.stringify(a) === JSON.stringify(c);
const SETTING_GROUPS = [['bs', 'station'], ['ue', 'user'], ['motion', 'motion'], ['freq', 'grid'], ['time', 'frames'], ['noise', 'noise'], ['port', 'ports'], ['filters', 'paths'], ['draw', 'drawing']];
function refDiffs() {
  if (!S.ref) return [];
  const d = [];
  if (S.ref.run !== S.runA) d.push('run');
  const l = currentLink(), a = effective(S.settings, S.det.A, l), b = effective(S.ref.settings, S.det.B || S.det.A, l);
  for (const [k, name] of SETTING_GROUPS) if (!same(a[k], b[k])) d.push(name);
  return d;
}
function renderRefChip() {
  const on = !!S.ref;
  renderParamSummaries();
  $('refChip').hidden = !on; $('cmpMode').hidden = !on;
  $('refSave').textContent = on ? 'Replace' : 'Save reference';
  pills($('cmpMode'), [['off', 'Off'], ['side', 'Side by side'], ['split', 'Split']], S.cmp, v => { S.cmp = v; applyCompare(); });
  if (!on) return;
  $('refText').textContent = S.ref.name;
  const d = refDiffs();
  $('refDiff').textContent = d.length ? 'differs: ' + d.join(', ') : 'same as current';
}

// ------------------------------------------------------------------------------------------- projects
function setupProjects() {
  const sel = $('projSel');
  const fill = () => {
    sel.innerHTML = '';
    for (const p of S.projects) sel.append(h('option', { value: p.key, title: p.path, disabled: !p.runs }, p.name + (!p.runs ? ' · no runs yet' : { tracked: ' · tracking', static: ' · static' }[p.kind] || ` · ${p.runs} runs`)));
    const cur = S.runs.find(r => r.id === S.runA);
    if (cur) sel.value = cur.project;
    const p = S.projects.find(x => cur && x.key === cur.project);
    document.title = p ? `RT viewer · ${p.name}` : 'RT viewer';
  };
  S.fillProjects = fill; fill();
  sel.onchange = () => { const p = S.projects.find(x => x.key === sel.value); const r = S.runs.find(x => x.project === p.key && x.path === p.default_run) || S.runs.find(x => x.project === p.key); if (r) { fillRunSelects(r.id); loadRun(r.id, S.linkId); } };
  const pop = $('projPop');
  $('projOpenBtn').onclick = async () => {
    pop.hidden = !pop.hidden; if (pop.hidden) return;
    $('projMsg').textContent = ''; $('projPath').focus();
    await fillProjectPop();
  };
  $('projGo').onclick = openProject;
  $('projPath').onkeydown = e => { if (e.key === 'Enter') openProject(); if (e.key === 'Escape') pop.hidden = true; };
}

async function fillProjectPop() {
  const pr = await get('/api/projects');
  const box = $('projRecent'); box.innerHTML = '';
  const open = new Set(pr.open.map(p => p.path));
  for (const path of pr.recent.filter(p => !open.has(p))) {
    const row = h('div', { class: 'recent', title: 'Open ' + path }, h('span', {}, path), h('span', { class: 'tag' }, 'recent'));
    row.onclick = () => { $('projPath').value = path; openProject(); };
    box.append(row);
  }
  for (const p of pr.open) {
    const x = h('button', { class: 'btn-round sm', title: `Close ${p.name}` }, h('span', { html: '<svg viewBox="0 0 16 16"><path d="m4 4 8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.3"/></svg>' }));
    x.onclick = e => { e.stopPropagation(); closeProject(p); };
    const skipped = p.skipped && p.skipped.length ? ` · ${p.skipped.length} skipped` : '';
    box.append(h('div', { class: 'recent open', title: p.path + (skipped ? '\n' + p.skipped.map(s => `${s.path}: ${s.reason}`).join('\n') : '') },
      h('span', {}, p.path), h('span', { class: 'tag' }, `open · ${p.runs} runs${skipped}`), pr.can_open ? x : null));
  }
  if (!pr.can_open) $('projMsg').textContent = 'This server is reachable from other hosts: projects are opened from its command line.';
}

async function reloadRuns() {
  const all = await get('/api/runs');
  S.runs = all.runs; S.projects = all.projects; S.detCache = {};
}

async function openProject() {
  const path = $('projPath').value.trim(); if (!path) return;
  $('projMsg').textContent = 'opening…';
  try {
    const r = await postJson('/api/projects/open', { path });
    await reloadRuns();
    const p = r.project, run = r.runs.find(x => x.path === p.default_run) || r.runs[0];
    if (run) { $('projPop').hidden = true; $('projMsg').textContent = ''; fillRunSelects(run.id); await loadRun(run.id, null); }
    else {                                               // stays open, so that the answer is seen
      const why = (p.skipped || []).map(x => x.reason);
      await fillProjectPop(); $('projMsg').textContent = `Opened, but it holds no run this viewer reads${why.length ? ': ' + why[0] : '.'}`;
    }
    S.fillProjects();
  } catch (e) { $('projMsg').textContent = e.message; }
}

async function closeProject(p) {
  try { await postJson('/api/projects/close', { key: p.key }); } catch (e) { $('projMsg').textContent = e.message; return; }
  await reloadRuns();
  const cur = S.runs.find(r => r.id === S.runA);
  if (S.ref && !S.runs.some(r => r.id === S.ref.run)) clearRef();
  if (!cur) {
    const next = S.runs[0];
    if (next) { fillRunSelects(next.id); await loadRun(next.id, null); }
    else { S.runA = null; S.resp.A = null; fillRunSelects(null); showWarn([{ text: 'No project open. Open a folder that holds a .rtviewer manifest (Project +).' }]); }
  }
  S.fillProjects(); await fillProjectPop();
}

function fillRunSelects(sel) {
  const A = $('runA');
  A.innerHTML = '';
  const groups = {};
  const proj = (S.runs.find(r => r.id === sel) || {}).project;
  for (const r of S.runs.filter(r => !proj || r.project === proj)) (groups[r.path.split('/').slice(0, -1).join('/')] ||= []).push(r);
  for (const [g, rs] of Object.entries(groups)) {
    const og = h('optgroup', { label: g });
    for (const r of rs) og.append(h('option', { value: r.id }, `${r.name} · ${r.links} links`));
    A.append(og);
  }
  if (sel) A.value = sel;
  A.parentElement.hidden = A.options.length < 2;             // a packed project holds one run: nothing to choose
  A.onchange = () => { if (A.value) loadRun(A.value, S.linkId); };
}

// ------------------------------------------------------------------------------------------- runs
// A newer call supersedes an older one: its result is dropped, and the scene keeps the newest buildings only.
async function loadRun(id, keepLink, tick = null) {
  const gen = ++S.runGen;
  busy(true, 'loading run');
  let d;
  try { d = await runDetails(id, true); } catch (e) {
    if (gen === S.runGen) { busy(false); if (S.runA) $('runA').value = S.runA; showWarn([{ text: `Cannot open run ${id}: ${e.message}` }]); }
    return;
  }
  if (gen !== S.runGen) return;
  S.runA = id; S.det.A = d;
  if (S.fillProjects) S.fillProjects();
  if (!S.defaults) { S.defaults = clone(d.defaults); S.settings = clone(d.defaults); }
  S.resp.A = null; S.pinned = null; scene.highlight(null); S.series = new Map(); S.walk = null;
  if (d.track) { if (S.ref && S.ref.run !== id) clearRef(); S.tick = snap(tick ?? d.track.time.start_ms); }
  setTrackMode(!!d.track);
  if (d.track) trackReadout();
  renderRunCard(d);
  buildLinkFilters(d);
  const matOf = f => { const stem = f.replace(/\.ply$/, ''); const m = d.materials.find(m => m.objects.some(o => o.name.endsWith(stem))); return m ? m.key : stem; };
  scene.loadScene(id, d.scene_files, matOf);
  if (d.track) { buildTracks(d); buildAgents(d); scene.setUsers([]); } else { clearWorld(); scene.setUsers(d.links); }
  const ids = d.links.map(l => l.id);
  S.linkId = ids.includes(keepLink) ? keepLink : (S.linkId !== null && ids.includes(S.linkId) ? S.linkId : ids[0]);
  buildDrawControls();
  buildParams();
  renderLinkList();
  selectLink(S.linkId, true);
  if (S.mode !== 'explore') setMode(S.mode);
}

// With a reference the channel views and metrics always compare; Off / Side by side / Split acts on the 3D scene only.
function applyCompare() {
  if (S.runA) updateUrl();
  const on = S.cmp !== 'off' && !!S.ref;
  scene.setCompare(on ? S.cmp : 'off');
  $('splitHandle').hidden = !(on && S.cmp === 'split');
  $('charts').classList.toggle('cmp', !!S.ref); $('centre').classList.toggle('cmp', !!S.ref);
  $('tagA').hidden = $('tagB').hidden = !on;
  if (on) {
    $('tagA').textContent = 'Ref · ' + S.ref.name; $('tagB').textContent = 'Current · ' + S.det.A.summary.name;
    const r = $('scene').getBoundingClientRect();
    $('splitHandle').style.left = (S.cmp === 'split' ? scene.split * r.width : r.width / 2) + 'px';
  }
  renderAll();
}

// The few facts needed while exploring; how the run was made and checked is in the Overview.
function renderRunCard(d) {
  const sy = d.system || {}, T = d.track && d.track.time, st = d.stations[0] || {}, users = new Set(d.links.map(l => T ? l.ue : l.point ?? l.id)).size;
  const rows = [
    T && ['Time', `${fmt((T.stop_ms - T.start_ms) / 1000, 1)} s, every ${stepMs() === 1 ? '' : stepMs() + ' '}ms`],
    ['Links', `${fmtInt(d.links.length)}: ${d.stations.length} stations × ${users} users`],
    ['Station', antennaText(st.panel || sy.panel)], ['User', antennaText({ num_rows: 1, num_cols: 1, ...sy.ue })],
    ['Carrier', `${hz(d.summary.frequency_hz)}, ${hz(sy.num_prb * 12 * sy.scs_hz)} wide`],
  ].filter(Boolean);
  $('runHead').textContent = '';
  $('runBody').replaceChildren(h('div', { class: 'run-title' }, d.info.name || d.summary.name),
    h('div', { class: 'kv' }, ...rows.flatMap(([k, v]) => [h('span', { class: 'k' }, k), h('span', { class: 'v' }, v)])),
    ...(d.notes || []).map(n => h('div', { class: 'note warn' }, n)),
    h('button', { class: 'btn-text sm run-more', onclick: () => setMode('overview') }, 'How it was made and checked'));
}

// ------------------------------------------------------------------------------------------- links
function buildLinkFilters(d) {
  const tk = !!d.track;
  $('fLos').parentElement.hidden = tk; $('fRoad').hidden = tk; $('fDmin').parentElement.hidden = tk;
  document.querySelector('#linkCard .list-head').className = 'list-head' + (tk ? ' tk' : '');
  document.querySelector('#linkCard .list-head').innerHTML = tk ? '<span>id</span><span>bs</span><span>UE</span><span class="r">d<sub>2D</sub> m</span>'
    : '<span>id</span><span>bs</span><span></span><span class="r">d<sub>2D</sub> m</span><span class="r">gain dB</span>';
  const names = d.stations.map(s => s.name);
  if (S.filt.bs !== 'all' && !names.includes(S.filt.bs)) S.filt.bs = 'all';
  pills($('fStation'), [['all', 'All'], ...names.map(s => [s, s])], S.filt.bs, v => { S.filt.bs = v; renderLinkList(); });
  pills($('fLos'), [['all', 'All'], ['los', 'LOS'], ['nlos', 'NLOS']], S.filt.los, v => { S.filt.los = v; renderLinkList(); });
  pills($('fSort'), [['id', 'id'], ['d', 'd'], ['g', 'gain']], S.filt.sort, v => { S.filt.sort = v; renderLinkList(); });
  const roads = [...new Set(d.links.map(l => String(l.road)))].sort((a, b) => (+a) - (+b) || a.localeCompare(b));
  if (S.filt.road !== 'all' && !roads.includes(S.filt.road)) S.filt.road = 'all';
  $('fRoad').innerHTML = ''; $('fRoad').append(h('option', { value: 'all' }, 'all roads'), ...roads.map(r => h('option', { value: r }, 'road ' + r)));
  $('fRoad').value = S.filt.road; $('fRoad').onchange = () => { S.filt.road = $('fRoad').value; renderLinkList(); };
  $('fId').oninput = debounce(() => { S.filt.id = $('fId').value.trim(); renderLinkList(); }, 150);
  const dmax = Math.ceil(Math.max(0, ...d.links.map(l => l.d2d_m || 0)) / 10) * 10;
  $('fDmax').value = S.filt.dmax = dmax; $('fDmin').value = S.filt.dmin = 0;
  $('fDmin').onchange = () => { S.filt.dmin = +$('fDmin').value; renderLinkList(); };
  $('fDmax').onchange = () => { S.filt.dmax = +$('fDmax').value; renderLinkList(); };
}

function filteredLinks() {
  const d = S.det.A; if (!d) return [];
  const f = S.filt;
  let ids = null;
  if (f.id) {
    ids = new Set();
    for (const part of f.id.split(/[ ,]+/)) {
      const m = part.match(/^(\d+)\s*-\s*(\d+)$/);
      if (m) for (let i = +m[1]; i <= +m[2]; i++) ids.add(i); else if (/^\d+$/.test(part)) ids.add(+part);
    }
  }
  if (d.track) return d.links.filter(l => (f.bs === 'all' || l.bs === f.bs) && (!ids || ids.has(l.id)));
  let L = d.links.filter(l => (f.bs === 'all' || l.bs === f.bs) && (f.los === 'all' || (f.los === 'los') === !!l.los) &&
    (f.road === 'all' || String(l.road) === f.road) && (l.d2d_m ?? 0) >= f.dmin && (l.d2d_m ?? 0) <= f.dmax && (!ids || ids.has(l.id)));
  if (f.sort === 'd') L = [...L].sort((a, b) => a.d2d_m - b.d2d_m);
  if (f.sort === 'g') L = [...L].sort((a, b) => (b.stored.path_gain_db ?? -999) - (a.stored.path_gain_db ?? -999));
  return L;
}

function renderLinkList() {
  if (!S.det.A) return;
  const L = filteredLinks(), box = $('linkList');
  $('linkCount').textContent = `${L.length} / ${S.det.A.links.length}`;
  box.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (const l of L) {
    const pr = S.ref ? refPairing(l.id) : { ok: true };
    if (isTrack()) {
      const row = h('div', { class: 'lrow tk' + (l.id === S.linkId ? ' on' : ''), 'data-id': l.id, title: `link ${l.id} · station ${l.bs} · UE ${l.ue} · distance at the start of the window` },
        h('span', {}, l.id), h('span', {}, l.bs), h('span', {}, l.ue), h('span', { class: 'r' }, fmt(l.d2d_m, 1)));
      row.onclick = () => selectLink(l.id);
      frag.append(row);
      continue;
    }
    const row = h('div', { class: 'lrow' + (l.id === S.linkId ? ' on' : ''), 'data-id': l.id, title: `link ${l.id} · station ${l.bs} · road ${l.road}${pr.ok ? '' : ' · ' + pr.why}` },
      h('span', {}, l.id), h('span', {}, l.bs), h('i', { class: 'los' + (l.los ? '' : ' n') }),
      h('span', { class: 'r' }, fmt(l.d2d_m, 1)), h('span', { class: 'r' + (pr.ok ? '' : ' miss') }, fmt(l.stored.path_gain_db, 1)));
    row.onclick = () => selectLink(l.id);
    frag.append(row);
  }
  box.append(frag);
  scrollToSelected();
}
function scrollToSelected() {
  const box = $('linkList'), on = box.querySelector('.lrow.on'); if (!on) return;
  const top = on.offsetTop - box.offsetTop, bot = top + on.offsetHeight;
  if (top < box.scrollTop) box.scrollTop = top - 4; else if (bot > box.scrollTop + box.clientHeight) box.scrollTop = bot - box.clientHeight + 4;
}

function stepLink(k) {
  const L = filteredLinks(); if (!L.length) return;
  const i = L.findIndex(l => l.id === S.linkId);
  selectLink(L[(i + k + L.length) % L.length].id);
}

function updateUrl() {
  history.replaceState(null, '', `?run=${encodeURIComponent(S.runA)}${S.mode === 'explore' ? '' : '&view=' + S.mode}&link=${S.linkId}${isTrack() ? '&tick=' + S.tick : ''}${S.ref && !isTrack() ? '&ref=' + encodeURIComponent(S.ref.run) + '&mode=' + S.cmp : ''}`);
}

function currentLink() { return S.det.A && S.det.A.links.find(l => l.id === S.linkId); }
function curStation() { const d = S.det.A, l = currentLink() || d.links[0]; return d.stations.find(x => x.name === l.bs) || d.stations[0]; }

function selectLink(id, reframe = false, keepCamera = false) {
  const prevBs = currentLink()?.bs;
  S.linkId = id;
  const l = currentLink(); if (!l) return;
  for (const r of $('linkList').children) r.classList.toggle('on', +r.dataset.id === id);
  scrollToSelected();
  const st = curStation();
  scene.setLink('A', l, st, null);
  if (!keepCamera) scene.frameLink();
  if (isTrack()) { colourCarrier(); applyTracks(); fetchWorld(S.tick); }
  scene.setStations('A', S.det.A.stations, l.bs, null);
  S.pinned = null; scene.highlight(null); renderDetail();
  updateUrl();
  const w = (S.det.A.walks || []).find(w => w.links.includes(id)) || null;
  if (!w) S.walk = null;
  else if (!S.walk || S.walk.bs !== w.bs || S.walk.traj !== w.traj) {
    const pos = w.links.map(i => S.det.A.links.find(x => x.id === i).position);
    S.walk = { ...w, cum: arcLength(pos) };
  }
  if (S.walk) S.frame = S.walk.links.indexOf(id);
  if (prevBs !== undefined && prevBs !== l.bs) buildParams();   // the station's own panel and orientation
  refresh();
}

// ------------------------------------------------------------------------------------------- parameters
const PARAM_KEYS = ['bs', 'ue', 'motion', 'freq', 'time', 'tau_ref', 'tau_ref_link', 'noise', 'port'];
const twoSlants = p => p === 'VH' || p === 'cross';

// Keeps the ports within the panel and the slants that exist.
function clampPorts() {
  const s = S.settings, st = curStation(), p = st.panel || S.det.A.system.panel, ue = S.det.A.system.ue;
  const M = (s.bs.num_rows ?? p.num_rows) * (s.bs.num_cols ?? p.num_cols);
  s.port.m = Math.min(s.port.m, M - 1);
  if (!twoSlants(s.ue.polarization ?? ue.polarization)) s.port.q = 0;
  if (!twoSlants(s.bs.polarization ?? p.polarization)) s.port.s = 0;
}

function buildParams() {
  const s = S.settings, box = $('params'), d = S.det.A;
  const st = curStation();
  const panel = st.panel || d.system.panel, ue = d.system.ue;
  const wasOpen = box.children.length ? new Set([...box.querySelectorAll('.pgroup:not(.closed)')].map(g => g.dataset.key)) : null;
  const scroll = $('left').scrollTop;
  requestAnimationFrame(() => { $('left').scrollTop = scroll; });
  clampPorts();
  box.innerHTML = '';
  const changed = () => { renderParamSummaries(); refreshSoon(); };
  const rebuilt = () => { clampPorts(); buildParams(); refreshSoon(); };     // the Ports group depends on these
  const group = (key, title, body, closed = true) => {
    if (wasOpen) closed = !wasOpen.has(key);                 // keep the groups as the user left them
    const g = h('div', { class: 'pgroup' + (closed ? ' closed' : ''), 'data-key': key },
      h('div', { class: 'pgroup-head' }, h('span', { class: 'label' }, title), h('span', { class: 'sum', id: 'sum-' + key })),
      h('div', { class: 'pgroup-body' }, ...body));
    g.firstChild.onclick = () => g.classList.toggle('closed');
    box.append(g);
  };
  const v = (o, k, dflt) => o[k] ?? dflt;
  // base station
  const ortBox = h('div', {});
  const drawOrt = () => {
    ortBox.innerHTML = '';
    if (!s.bs.orientation_deg) return;
    const tr = curStation().orientation.map(r => r * 180 / Math.PI);
    const names = [['Azimuth', 0, -180, 180], ['Downtilt', 1, -30, 60], ['Roll', 2, -90, 90]];
    for (const [n, i, lo, hi] of names) {
      const [inp, val] = slider({ min: lo, max: hi, step: 0.5, value: s.bs.orientation_deg[i], snap: [tr[i]], fmt: x => fmt(x, 1, '°'), onChange: x => { s.bs.orientation_deg[i] = x; changed(); } });
      ortBox.append(prow(n, inp, val));
    }
    ortBox.append(h('div', { class: 'note' }, 'The sliders snap to the traced angles, where the diffuse pass holds.'));
  };
  group('bs', `Base station ${st.name}`, [
    prow('Panel', numInput(v(s.bs, 'num_rows', panel.num_rows), { min: 1, max: 16, onChange: x => { s.bs.num_rows = x; rebuilt(); } }), h('span', { class: 'mini' }, '×'),
      numInput(v(s.bs, 'num_cols', panel.num_cols), { min: 1, max: 32, onChange: x => { s.bs.num_cols = x; rebuilt(); } })),
    prow('Spacing λ', numInput(v(s.bs, 'vertical_spacing', panel.vertical_spacing), { min: 0.1, max: 4, step: 0.05, onChange: x => { s.bs.vertical_spacing = x; changed(); } }), h('span', { class: 'mini' }, 'v  h'),
      numInput(v(s.bs, 'horizontal_spacing', panel.horizontal_spacing), { min: 0.1, max: 4, step: 0.05, onChange: x => { s.bs.horizontal_spacing = x; changed(); } })),
    prow('Element', selectEl([['tr38901', '38.901 sector'], ['iso', 'isotropic'], ['dipole', 'short dipole'], ['hw_dipole', 'half-wave dipole']], v(s.bs, 'pattern', panel.pattern), x => { s.bs.pattern = x === panel.pattern ? null : x; changed(); })),
    prow('Polarisation', pillsEl([['V', 'V'], ['H', 'H'], ['VH', 'VH'], ['cross', '±45']], v(s.bs, 'polarization', panel.polarization), x => { s.bs.polarization = x === panel.polarization ? null : x; rebuilt(); })),
    h('div', { class: 'trow' }, 'Override orientation', toggle(!!s.bs.orientation_deg, on => {
      s.bs.orientation_deg = on ? curStation().orientation.map(r => r * 180 / Math.PI) : null; drawOrt(); changed();   // exact angles: the diffuse pass stays valid until a slider moves
    })), ortBox,
  ], false);
  drawOrt();
  // user
  const ueBox = h('div', {});
  const drawUe = () => {
    ueBox.innerHTML = '';
    if (!s.ue.orientation_deg) return;
    for (const [n, i] of [['Yaw', 0], ['Pitch', 1], ['Roll', 2]]) {
      const [inp, val] = slider({ min: -180, max: 180, step: 1, value: s.ue.orientation_deg[i], fmt: x => fmt(x, 0, '°'), onChange: x => { s.ue.orientation_deg[i] = x; changed(); } });
      ueBox.append(prow(n, inp, val));
    }
  };
  group('ue', 'User', [
    ...(isTrack() ? [h('div', { class: 'note', style: { marginTop: 0 } }, 'Position, orientation and speed come from the world at the current tick.')] : []),
    prow('Element', selectEl([['iso', 'isotropic'], ['dipole', 'short dipole'], ['hw_dipole', 'half-wave dipole'], ['tr38901', '38.901 sector']], v(s.ue, 'pattern', ue.pattern), x => { s.ue.pattern = x === ue.pattern ? null : x; changed(); })),
    prow('Polarisation', pillsEl([['V', 'V'], ['H', 'H'], ['VH', 'VH'], ['cross', '±45']], v(s.ue, 'polarization', ue.polarization), x => { s.ue.polarization = x === ue.polarization ? null : x; rebuilt(); })),
    h('div', { class: 'trow' }, 'Override orientation', toggle(!!s.ue.orientation_deg, on => {
      const l = currentLink(); s.ue.orientation_deg = on ? (l.ue_orientation || [0, 0, 0]).map(r => Math.round(r * 180 / Math.PI)) : null; drawUe(); changed();
    })), ueBox,
  ]);
  drawUe();
  // motion
  const [spI, spV] = slider({ min: 0, max: 120, step: 0.5, value: s.motion.speed_kmh, fmt: x => fmt(x, 1, ' km/h'), onChange: x => { s.motion.speed_kmh = x; changed(); } });
  const [hdI, hdV] = slider({ min: -180, max: 180, step: 1, value: s.motion.heading_deg, fmt: x => fmt(x, 0, '°'), onChange: x => { s.motion.heading_deg = x; changed(); } });
  if (!isTrack()) group('motion', 'Motion', [prow('Speed', spI, spV), prow('Heading', hdI, hdV), h('div', { class: 'note' }, 'Heading 0° is +x (east), 90° is +y.')]);
  // frequency
  group('freq', 'Frequency grid', [
    prow('Carrier', h('span', { class: 'val mono', style: { width: 'auto' } }, `${fmt(d.summary.frequency_hz / 1e9, 2)} GHz (the run's)`)),
    prow('PRBs', pillsEl([[25, '25'], [52, '52'], [106, '106'], [133, '133'], [273, '273']], v(s.freq, 'num_prb', d.system.num_prb), x => { s.freq.num_prb = +x; changed(); })),
    prow('SCS kHz', pillsEl([[15, '15'], [30, '30'], [60, '60']], v(s.freq, 'scs_khz', d.system.scs_hz / 1e3), x => { s.freq.scs_khz = +x; changed(); })),
    prow('RBG size', pillsEl([[2, '2'], [4, '4'], [8, '8'], [16, '16']], v(s.freq, 'rbg_size', d.system.rbg_size), x => { s.freq.rbg_size = +x; changed(); })),
  ]);
  // time
  const [tsI, tsV] = slider({ min: 10, max: 2000, step: 10, value: s.time.span_ms, fmt: x => fmt(x, 0, ' ms'), onChange: x => { s.time.span_ms = x; changed(); }, log: true });
  if (!isTrack()) group('time', 'Frames', [prow('Span', tsI, tsV),
    prow('Step', pillsEl([[0.5, '0.5'], [1, '1'], [2, '2'], [5, '5'], [10, '10 ms']], s.time.step_ms, x => { s.time.step_ms = +x; changed(); })),
    prow('Phase ref.', pillsEl([['absolute', 'absolute'], ['los', 'LOS delay']], s.tau_ref, x => { s.tau_ref = x; changed(); }, 'pills sm')),
    h('div', { class: 'note' }, 'One reference delay per link, kept over all frames: absolute (as H.npy) or the line-of-sight distance / c. At most 2001 frames: a longer span gets a coarser step.')]);
  // noise
  const nz = s.noise;
  const mk = (k, lo, hi, st_, u) => { const [i_, v_] = slider({ min: lo, max: hi, step: st_, value: nz[k], fmt: x => fmt(x, 0, u), onChange: x => { nz[k] = x; changed(); } }); return [i_, v_]; };
  group('noise', 'Noise model', [prow('Tx power', ...mk('p_tot_dbm', 0, 46, 1, ' dBm')), prow('Noise fig.', ...mk('nf_db', 0, 15, 0.5, ' dB')),
    prow('Interference', ...mk('iot_db', 0, 30, 1, ' dB')), h('div', { class: 'note' }, '−174 dBm/Hz over the PRB bandwidth. Interference is one fixed allowance here, not computed from other cells.')]);
  // ports
  const Q = s.ue.polarization || ue.polarization, Sx = s.bs.polarization || panel.polarization;
  const M = (s.bs.num_rows || panel.num_rows) * (s.bs.num_cols || panel.num_cols);
  const portBody = [prow('Element', ...slider({ min: 1, max: Math.max(M, 2), step: 1, value: s.port.m + 1, fmt: x => '#' + x, onChange: x => { s.port.m = Math.min(x, M) - 1; changed(); } }))];
  if (twoSlants(Q)) portBody.push(prow('UE slant', pillsEl([[0, '1'], [1, '2']], s.port.q, x => { s.port.q = +x; changed(); })));
  if (twoSlants(Sx)) portBody.push(prow('BS slant', pillsEl([[0, '1'], [1, '2']], s.port.s, x => { s.port.s = +x; changed(); })));
  portBody.push(h('div', { class: 'note' }, 'The element shown in time × frequency; the slant pair of the antenna views, panel power, eType II loss and path powers. The SNR uses every port.'));
  group('port', 'Ports', portBody);
  renderParamSummaries();
}

function renderParamSummaries() {
  const s = S.settings, d = S.det.A; if (!d || !s) return;
  const l = currentLink() || d.links[0], st = curStation(), p = st.panel || d.system.panel;
  const cur = effective(s, d, l), dfl = effective(S.defaults, d, l);
  const ref = S.ref ? effective(S.ref.settings, S.det.B || d, l) : null;
  const groups = { bs: ['bs'], ue: ['ue'], motion: ['motion'], freq: ['freq'], time: ['time'], noise: ['noise'], port: ['port'] };
  const set = (k, txt) => {
    const e = $('sum-' + k); if (!e) return;
    e.textContent = txt; e.classList.toggle('mod', groups[k].some(g => !same(cur[g], dfl[g])));
    if (ref && groups[k].some(g => !same(cur[g], ref[g]))) e.append(h('span', { class: 'neq', title: 'differs from the reference' }, '≠ ref'));
  };
  const b = s.bs;
  set('bs', `${b.num_rows ?? p.num_rows}×${b.num_cols ?? p.num_cols} · ${b.pattern ?? p.pattern} · ${b.polarization ?? p.polarization}${cur.bs[6] ? ' · rotated' : ''}`);
  set('ue', `${s.ue.pattern ?? d.system.ue.pattern} · ${s.ue.polarization ?? d.system.ue.polarization} · ${s.ue.orientation_deg ? 'fixed' : 'as traced'}`);
  set('motion', `${fmt(s.motion.speed_kmh, 1)} km/h · ${fmt(s.motion.heading_deg, 0)}°`);
  set('freq', `${cur.freq[0]} PRB · ${cur.freq[1]} kHz · RBG ${cur.freq[2]}`);
  set('time', `${fmt(s.time.span_ms, 0)} ms / ${s.time.step_ms} ms`);
  set('noise', `${s.noise.p_tot_dbm} dBm · NF ${s.noise.nf_db} · IoT ${s.noise.iot_db}`);
  set('port', `element ${cur.port[2] + 1}${twoSlants(cur.ue[1]) || twoSlants(cur.bs[5]) ? ` · slants ${cur.port[0] + 1}/${cur.port[1] + 1}` : ''}`);
}

// ------------------------------------------------------------------------------------------- requests
let ctrl = null, reqNo = 0;
const refreshSoon = debounce(() => doRefresh(), 220);
const refresh = debounce(() => doRefresh(), 25);

function busy(on, text) { $('busy').hidden = !on; $('loadbar').hidden = !on; if (text) $('busyText').textContent = text; }

// Settings for a link of a run: on a walk the single instant t = 0 and one reference delay for the walk.
function forLink(st, det, id) {
  const w = det && det.walks.find(w => w.links.includes(id));
  return w ? { ...st, time: { ...st.time, span_ms: 0 }, tau_ref_link: w.links[0] } : st;
}

// One request for the current state and, with a reference, one for the reference. Every change of the state starts a
// new generation (reqNo); results of an older generation are dropped. A server that cannot be reached is retried
// with backoff; an answer with an error is shown and not retried.
async function doRefresh(attempt = 0) {
  if (!S.runA || S.linkId === null) return;
  if (ctrl) ctrl.abort();
  ctrl = new AbortController();
  const my = ++reqNo, signal = ctrl.signal;
  const tick = isTrack() ? S.tick : undefined;
  const runA = S.runA, linkId = S.linkId, ref = isTrack() && S.ref && S.ref.run !== runA ? null : S.ref, detB = S.det.B;
  busy(true, 'computing'); S.pending = true;
  const pairing = refPairing(linkId);
  try {
    const pa = postJson('/api/link', { run: runA, link: linkId, tick, settings: forLink(S.settings, S.det.A, linkId) }, signal);
    const pb = ref && pairing.ok
      ? postJson('/api/link', { run: ref.run, link: linkId, tick, settings: forLink(ref.settings, detB, linkId) }, signal)
        .then(x => ({ ok: x }), e => (e.name === 'AbortError' ? Promise.reject(e) : { err: e }))
      : Promise.resolve(null);
    const [a, b] = await Promise.all([pa, pb]);
    if (my !== reqNo) return;
    S.resp.A = prep(a);
    S.resp.B = b && b.ok ? prep(b.ok) : null;
    S.refState = !ref ? null : !pairing.ok ? { kind: 'missing', text: pairing.why } : (b && b.err ? { kind: 'error', text: 'Reference failed: ' + b.err.message } : null);
    const T = a.resolved.times_s.length;
    if (!S.walk && !isTrack() && S.frame >= T) S.frame = 0;
    const t = curTime(), l = isTrack() ? a.link : currentLink();
    scene.setLink('A', l, a.station, a.resolved, t);
    scene.setStations('A', S.det.A.stations, l.bs, a.resolved);
    if (S.resp.B) {
      scene.setLink('B', S.resp.B.link, S.resp.B.station, S.resp.B.resolved, t);
      scene.setStations('B', detB.stations, S.resp.B.link.bs, S.resp.B.resolved);
    } else { scene.setLink('B', null); scene.setStations('B', null); }
    scene.setPaths('A', S.resp.A); scene.setPaths('B', S.resp.B);
    if (S.mode === 'export') scene.setStations('A', S.det.A.stations, '*', null);
    if (isTrack() && a.track.tick === S.tick) applyWorld(a.track.world);
    rebindPin();
    renderAll();
  } catch (e) {
    if (e.name === 'AbortError' || my !== reqNo) return;
    console.error(e);
    if (e.status === undefined && attempt < 4) {                          // no answer: the server may be restarting
      showWarn([{ text: `Server not reachable (${e.message}); retrying` }]);
      setTimeout(() => { if (my === reqNo) doRefresh(attempt + 1); }, 800 * 2 ** attempt);
      return;
    }
    const shown = S.resp.A;
    if (!shown || shown.run !== runA || shown.link.id !== linkId) renderEmpty(`Link ${linkId}: no data (the request failed)`);
    showWarn([{ text: `Link ${linkId}: ${e.message}`, action: ['Retry', () => doRefresh()] }]);
  } finally {
    if (my === reqNo) {
      busy(false); S.pending = false;
      if (S.tickDirty) { S.tickDirty = false; refreshTick(); }          // the time moved while this answer was on its way
    }
  }
}

// No response for the selected link: nothing of another link or run stays on screen.
function renderEmpty(text) {
  S.resp.A = null; S.resp.B = null; S.pinned = null;
  scene.setPaths('A', null); scene.setPaths('B', null); scene.highlight(null);
  $('heroLabel').textContent = `Link ${S.linkId}`; $('heroNum').textContent = '—'; $('heroSub').textContent = ''; $('heroRead').textContent = text;
  for (const id of ['metrics', 'contrib']) $(id).innerHTML = '';
  $('metrics').append(h('div', { class: 'note' }, text));
  for (const c of CHARTS) { const { plot, sub } = chartEls[c.id]; sub.textContent = ''; const [cv] = canvasesFor(plot, 1); emptyChart(cv, 'no data'); }
  renderDetail();
}

// After a refresh the pinned ray is the same path of the new response (same pass and index), or none.
function rebindPin() {
  if (!S.pinned) return;
  const r = S.resp[S.pinned.which];
  const same = x => x.pass === S.pinned.ray.pass && (x.chain !== null && x.chain !== undefined ? x.chain === S.pinned.ray.chain : x.i === S.pinned.ray.i);
  const nr = r && r.paths.rays.find(same);
  if (nr) { S.pinned.ray = nr; scene.highlight(nr, S.pinned.which); } else { S.pinned = null; scene.highlight(null); }
}

function prep(r) {
  const out = r;
  if (r.channel) { out._H = decode(r.channel.H); out._tf = decode(r.channel.tf); }
  out._H0 = decode(r.H0);
  for (const k of Object.keys(r.spectra)) for (const b of ['panel', 'omni']) r.spectra[k]['_' + b] = decode(r.spectra[k][b]);
  const pos = decode(r.paths.scatter.pos), rel = decode(r.paths.scatter.rel_db);
  out._scatter = { pos, rel, n: pos ? pos.length / 3 : 0 };
  return out;
}

// ------------------------------------------------------------------------------------------- render all
function renderAll() {
  const A = S.resp.A; if (!A) return;
  renderHero(); renderMetrics(); renderContrib(); renderTimeline(); renderCharts(); renderLegend(); renderDetail();
  const w = [...A.warnings];
  if (S.refState) w.push({ kind: 'ref', text: S.refState.text });
  if (S.resp.B) for (const x of S.resp.B.warnings) if (x.kind !== 'span') w.push({ text: 'Reference: ' + x.text });
  if (S.ref) { renderRefChip(); $('tagA').textContent = 'Ref · ' + S.ref.name; $('tagB').textContent = 'Current · ' + S.det.A.summary.name; }
  if (!$('modal').hidden) drawModal();
  showWarn(w.filter(x => x.kind !== 'span'));
}

function showWarn(ws) {
  const box = $('warnBox');
  if (S.stale) ws = [S.stale, ...ws];
  box.innerHTML = '';
  box.hidden = !ws.length;
  for (const w of ws) {
    const n = h('div', { class: 'note warn' }, h('span', {}, w.text));
    if (w.action) { const b = h('button', { class: 'btn-text sm' }, w.action[0]); b.onclick = w.action[1]; n.append(b); }
    box.append(n);
  }
}

function renderHero() {
  const A = S.resp.A, l = A.link, om = A.metrics.omni || {};
  $('heroLabel').textContent = A.track ? `Link ${l.id} · station ${l.bs} → UE ${l.ue}` : `Link ${l.id} · station ${l.bs} · road ${l.road}`;
  $('heroNum').textContent = fmt(om.path_gain_db, 1);
  $('heroUnit').textContent = 'dB path gain';
  const los = om.has_los ? 'line of sight' : (l.los ? 'line of sight, no LOS path selected' : 'shadowed');
  $('heroSub').textContent = A.track ? `${los} · ${fmt(l.d2d_m, 1)} m · tick ${A.track.tick} ms` : `${los} · ${fmt(l.d2d_m, 1)} m`;
  const box = $('heroRead'); box.innerHTML = '';                   // path counts are in the Metrics card
  if (S.resp.B) box.append('ref ', h('b', {}, fmt((S.resp.B.metrics.omni || {}).path_gain_db, 1)), ' dB');
  box.hidden = !S.resp.B;
}

// ------------------------------------------------------------------------------------------- frames and times
function curTime() { return S.walk || isTrack() || !S.resp.A ? 0 : (S.resp.A.resolved.times_s[S.frame] ?? 0); }
// Index of the frame of response r at the current time, or -1 when r has no frame there (beyond its span).
function frameIdx(r) {
  if (!r) return -1;
  if (S.walk || r.track) return 0;
  const ts = r.resolved.times_s, t = curTime(), j = nearest(ts, t);
  const half = (r.resolved.step_ms || 0) * 1e-3 / 2 + 1e-9;
  return j >= 0 && Math.abs(ts[j] - t) <= half ? j : -1;
}

// ------------------------------------------------------------------------------------------- metrics
const panelSize = r => r && r.channel ? `${r.channel.rows} × ${r.channel.cols}` : (r ? `${r.resolved.bs_array.num_rows} × ${r.resolved.bs_array.num_cols}` : '');
const pairNote = r => slants(r.resolved.bs_array.polarization) * slants(r.resolved.ue_element.polarization) > 1 ? `; for user slant ${r.resolved.port.q + 1} and station slant ${r.resolved.port.s + 1} (Parameters, Ports)` : '';
const METRICS = [
  ['Panel power', r => r.metrics.panel.panel_power_db[frameIdx(r)], 'dB', 1, r => `mean element power of the ${panelSize(r)} panel channel at this frame (RBG centres)${pairNote(r)}`],
  ['SNR', r => r.metrics.panel.snr_db[frameIdx(r)], 'dB', 1, r => { const a = r.resolved.bs_array, n = a.num_rows * a.num_cols * slants(a.polarization), z = r.settings.noise; return `One layer over all ${n} station ports with full channel knowledge, received along the user's strongest direction. ${z.p_tot_dbm} dBm, noise figure ${z.nf_db} dB, ${z.iot_db} dB allowed for interference (Parameters, Noise model)`; }],
  ['Delay spread', r => r.metrics.omni?.ds_ns, 'ns', 1, () => 'power-weighted RMS delay (omni)'],
  ['K-factor', r => r.metrics.omni?.k_factor_db, 'dB', 1, () => 'line-of-sight power over the rest (omni); — without a selected LOS path'],
  ['ASD', r => r.metrics.omni?.asd_deg, '°', 1, () => 'azimuth spread of departure, TR 38.901 Annex A'],
  ['ASA', r => r.metrics.omni?.asa_deg, '°', 1, () => 'azimuth spread of arrival'],
  ['ZSD', r => r.metrics.omni?.zsd_deg, '°', 1, () => 'zenith spread of departure'],
  ['ZSA', r => r.metrics.omni?.zsa_deg, '°', 1, () => 'zenith spread of arrival'],
  ['eType II loss', r => r.metrics.panel.et2_loss_db?.[frameIdx(r)], 'dB', 2, r => `direction-energy loss of the Rel-16 eType II report (et2:2); 4 × 8 panel only${pairNote(r)}`],
  ['Particip. ratio', r => r.metrics.panel.spatial_pr?.[frameIdx(r)], '', 2, r => `effective number of directions of the spatial covariance over RBGs; 4 × 8 panel only${pairNote(r)}`],
];

// Tracked worlds: the first and third pass are counted per ms, the diffuse paths are the preview's strongest ones.
// The label is short; the explanation is in the tooltip.
function diffuseText(A) {
  const t = A.track; if (!t || !t.diffuse_kept) return null;
  const share = t.kept_share && t.kept_share.pass2;
  return `preview${share != null ? `, ${pct(share, 0)}` : ''}`;
}
const diffuseTip = A => `Per-ms diffuse paths are not stored. These ${fmtInt(A.track.diffuse_kept)} are the strongest ones of the preview at ${A.track.preview_tick} ms`
  + `${A.track.kept_share.pass2 != null ? `, ${pct(A.track.kept_share.pass2, 1)} of the diffuse power` : ''}. The metrics, contribution, channel and counts include only these diffuse paths; the other mechanisms are the complete per-ms paths.`;

function renderMetrics() {
  const A = S.resp.A, B = S.resp.B, box = $('metrics');
  box.innerHTML = '';
  const t = curTime() * 1e3;
  $('metricHead').textContent = A.track ? `tick ${A.track.tick} ms` : S.walk ? `step ${S.frame}` : `t = ${fmt(t, 1)} ms`;
  if (!B) {
    const g = h('div', { class: 'mgrid' });
    for (const [k, f, u, d, title] of METRICS) g.append(h('div', { class: 'mrow', title: title(A) }, h('span', { class: 'k' }, k), h('span', { class: 'v' }, fmt(f(A), d), h('small', {}, u))));
    box.append(g);
  } else {
    const tb = h('table', { class: 'mtable' }, h('tr', {}, h('th', {}, ''), h('th', {}, 'Ref'), h('th', {}, 'Current'), h('th', {}, 'Δ')));
    const rows = [['Path gain', r => r.metrics.omni?.path_gain_db, 'dB', 1, () => 'omni path gain of the selected paths'], ...METRICS];
    for (const [k, f, u, d, title] of rows) {
      const a = f(A), b = f(B);
      tb.append(h('tr', { title: title(A) + ' · Δ = current − reference' + (frameIdx(B) < 0 ? ' · the reference has no frame at this time' : '') },
        h('td', {}, k + (u ? ` (${u})` : '')), h('td', {}, fmt(b, d)), h('td', {}, fmt(a, d)), h('td', { class: 'd' }, (a != null && b != null && isFinite(a) && isFinite(b)) ? fmt(a - b, d) : '—')));
    }
    box.append(tb);
  }
  const cnt = A.counts.class, dt = diffuseText(A);
  box.append(h('div', { class: 'mcounts' }, ...CLASSES.map(c => h('span', { title: c === 'diffuse' && dt ? diffuseTip(A) : `${CLASS_NAME[c]}: ${cnt[c].sel} in the channel of ${cnt[c].all}` },
    h('i', { class: 'sw', style: { background: CLASS_COLOR[c] } }), CLASS_SHORT[c], h('b', {}, fmtInt(cnt[c].all)), c === 'diffuse' && dt ? h('small', { class: 'dim' }, ` (${dt})`) : null))));
  const sm = A.stored_metrics;
  if (sm && sm.path_gain_db !== undefined) {
    box.append(h('div', { class: 'note' }, `Stored for this link (run defaults, all paths): path gain ${fmt(sm.path_gain_db, 1)} dB, panel ${fmt(sm.panel_power_db, 1)} dB, eType II ${fmt(sm.et2_loss_db, 2)} dB.`));
  }
}

// ------------------------------------------------------------------------------------------- paths card
function selectionText(f, d) {
  const parts = [`mechanisms ${f.classes.map(c => CLASS_SHORT[c]).join(', ') || 'none'}`];
  if (f.depths) parts.push(`interactions ${[...f.depths].sort((a, b) => a - b).join(', ')}`);
  if (f.materials_off.length) parts.push(`without ${f.materials_off.map(matName).join(', ')}`);
  parts.push(`strongest ${fmtInt(d.n)} within ${d.rel_db === null ? 'any' : fmt(d.rel_db, 0) + ' dB'}`);
  if (f.prune_channel) parts.push('channel pruned');
  return parts.join(' · ');
}

// ------------------------------------------------------------------------------------------- paths & contribution
// One card for the selection of paths and what it contributes: each mechanism, interaction count and material appears
// once, with its power share (of the power basis chosen above), its path count and the toggle that includes it. How the
// selected paths are drawn is set in the display settings of the scene.
const kfmt = v => v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e4 ? Math.round(v / 1e3) + 'k' : v >= 1e3 ? (v / 1e3).toFixed(1) + 'k' : String(v);

function renderContrib() {
  const A = S.resp.A, B = S.resp.B, basis = S.view.basis, box = $('contrib'), s = S.settings, p = A.paths;
  box.innerHTML = '';
  const sh = A.shares[basis], f = s.filters, cnt = A.counts;
  const shB = B && !B.shares[basis].empty ? B.shares[basis] : null;
  const notes = () => {
    const say = [];
    say.push(h('div', { class: 'note' }, `${fmtInt(p.n_drawn)} rays${p.n_points ? ` and ${fmtInt(p.n_points)} scatter points` : ''} drawn of ${fmtInt(p.n_drawable)} paths with stored points (${fmtInt(p.n_selected)} ${f.prune_channel ? 'in the channel' : 'selected'}); diffuse points are stored for the strongest paths of each link only.`));
    if (A.track) {
      const t = A.track, d = t.preview_distance_ms;
      say.push(h('div', { class: 'note' }, `Geometry from the preview at ${t.preview_tick} ms (${d === 0 ? 'this tick' : `${Math.abs(d)} ms ${d < 0 ? 'before' : 'after'} the tick`}): ${fmtInt(t.with_points)} of ${fmtInt(t.paths_per_ms)} per-ms paths have points; the rest are counted, not drawn.`));
    }
    if (p.basis_note) box.append(h('div', { class: 'note warn' }, 'Drawing ' + p.basis_note + '.'));
    box.append(more('drawn', `${fmtInt(p.n_drawn + p.n_points)} of ${fmtInt(p.n_selected)} paths drawn`, ...say));
    if (S.ref) {
      const l = currentLink(), a = effective(s, S.det.A, l), b = effective(S.ref.settings, S.det.B || S.det.A, l);
      if (!same(a.filters, b.filters) || !same(a.draw, b.draw))
        box.append(h('div', { class: 'note', style: { color: 'var(--accent)' } }, 'Reference selection: ' + selectionText(S.ref.settings.filters, S.ref.settings.draw) + '.'));
    }
  };
  if (sh.empty) { box.append(h('div', { class: 'note' }, 'This link has no power in this basis (no path, or every path left out).')); notes(); return; }
  if (A.diffuse_excluded) box.append(h('div', { class: 'note warn', title: 'It holds only for the station polarisation and orientation it was traced with. An export can solve it again for these antennas (diffuse: full).' }, 'Without the diffuse paths for these antennas.'));
  // mechanisms
  const stack = h('div', { class: 'stack' }, ...CLASSES.map(c => h('i', { class: f.classes.includes(c) ? '' : 'off', style: { flex: `${sh.class[c] || 0} 1 0`, background: CLASS_COLOR[c] }, title: `${CLASS_NAME[c]} ${pct(sh.class[c], 2)}` })));
  const list = h('div', { class: 'share-list' + (shB ? ' ab' : '') });
  if (shB) list.append(h('span'), h('span'), h('span'), h('span', { class: 'v hd' }, 'cur'), h('span', { class: 'v2 hd' }, 'ref'));
  const toggleClass = c => { f.classes = f.classes.includes(c) ? f.classes.filter(x => x !== c) : [...f.classes, c]; refresh(); };
  for (const c of CLASSES) {
    const off = !f.classes.includes(c);
    list.append(check(!off, () => toggleClass(c), `include ${CLASS_NAME[c].toLowerCase()} paths`), h('i', { class: 'sw', style: { background: CLASS_COLOR[c] } }),
      h('span', { class: off ? 'off' : '', title: c === 'diffuse' && diffuseText(A) ? diffuseTip(A) : `${CLASS_NAME[c]}: ${fmtInt(cnt.class[c].all)} paths, ${fmtInt(cnt.class[c].sel)} in the channel` }, CLASS_NAME[c],
        h('span', { class: 'cnt' }, kfmt(cnt.class[c].all) + (c === 'diffuse' && diffuseText(A) ? ` (${diffuseText(A)})` : ''))),
      h('span', { class: 'v' + (off ? ' off' : '') }, pct(sh.class[c], 1)), h('span', { class: 'v2', title: 'reference' }, shB ? pct(shB.class[c], 1) : ''));
  }
  const slant = A.resolved.power_basis.panel;
  box.append(h('div', { class: 'sub' }, h('span', { class: 'label' }, 'Mechanism'), h('span', { class: 'r mini', title: basis === 'panel' ? 'power of each path through one panel element and the user antenna, for the slant pair of Ports' : 'isotropic antennas' },
    `${basis === 'panel' ? 'through the panel' + (slant ? ` (${slant})` : '') : 'omni'} · ${fmt(sh.total_db, 1)} dB total`)), stack, list);
  // interactions
  const dk = Object.keys(sh.depth).sort((a, b) => a - b);
  const mx = Math.max(...dk.map(k => sh.depth[k] || 0), 1e-9);
  const dOn = d => f.depths === null || f.depths === undefined || f.depths.includes(+d);
  const toggleDepth = k => { const all = dk.map(Number), cur = f.depths ?? all; f.depths = dOn(k) ? cur.filter(x => x !== +k) : [...cur, +k].sort((a, b) => a - b); if (f.depths.length === all.length) f.depths = null; refresh(); };
  box.append(h('div', { class: 'sub' }, h('span', { class: 'label' }, 'Interactions'), h('span', { class: 'r mini' }, 'tick to include')), h('div', { class: 'cols' }, ...dk.map(k => h('div', { class: 'c' + (dOn(k) ? '' : ' off'), title: `${k} interactions: ${pct(sh.depth[k], 2)} of the power, ${fmtInt(cnt.depth[k].all)} paths${shB ? ' · ref ' + pct(shB.depth[k], 2) : ''}` },
    h('span', {}, pct(sh.depth[k], 0)), h('i', { style: { height: Math.max(1, (sh.depth[k] || 0) / mx * 34) + 'px' } }), h('span', { class: 'ck' }, check(dOn(k), () => toggleDepth(k), `include paths with ${k} interactions`), k), h('span', { class: 'cnt' }, kfmt(cnt.depth[k].all))))));
  // materials
  const mats = Object.entries(sh.material).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const hb = h('div', { class: 'hbars' });
  const hbMore = h('div', { class: 'hbars' });
  for (const [k, [m, v]] of mats.entries()) {
    const off = f.materials_off.includes(m);
    (k < 5 || off ? hb : hbMore).append(check(!off, () => { f.materials_off = off ? f.materials_off.filter(x => x !== m) : [...f.materials_off, m]; refresh(); }, `include paths touching ${matName(m)}`),
      h('span', { class: 'k' + (off ? ' off' : ''), title: `${matName(m)}: ${fmtInt(cnt.material[m].all)} paths touch it` }, matName(m), h('span', { class: 'cnt' }, kfmt(cnt.material[m].all))), h('span', { class: 'bar' }, h('i', { style: { width: Math.max(0.5, v * 100) + '%', background: '#6f6f6c' } }),
      shB && shB.material[m] !== undefined && shB.material[m] !== null ? h('i', { class: 'b', style: { width: Math.max(0.5, shB.material[m] * 100) + '%' }, title: 'reference ' + pct(shB.material[m]) }) : null), h('span', { class: 'v' }, pct(v, 1)));
  }
  box.append(h('div', { class: 'sub' }, h('span', { class: 'label' }, 'Materials'), h('span', { class: 'r mini', title: 'Power of the paths touching each material. A path touching two counts in both, so the shares do not add up to one.' }, 'off removes every path touching it')), hb);
  if (hbMore.children.length) box.append(more('mats', `${hbMore.children.length / 4} weaker materials`, hbMore));
  box.append(h('div', { class: 'note' }, `The ${f.prune_channel ? 'channel (pruned selection)' : 'selection'} holds ${pct(sh.selected, 1)} of the ${basis === 'panel' ? 'panel' : 'omni'} power${shB ? ` (reference ${pct(shB.selected, 1)})` : ''}.`));
  notes();
}

// How the selected paths are drawn, in the display settings of the scene (the sliders button).
function buildDrawControls() {
  const box = $('drawCtl'); if (!box) return;
  box.innerHTML = '';
  const s = S.settings; if (!s) return;
  const d = s.draw, f = s.filters;
  const row = (label, title, ...ctl) => h('div', { class: 'srow', title }, h('span', { class: 'label' }, label), ...ctl);
  const [nI, nV] = slider({ min: 1, max: 3000, value: Math.max(1, d.n), log: true, fmt: x => fmtInt(x), onChange: x => { d.n = x; refresh(); } });
  const [tI, tV] = slider({ min: -100, max: 0, step: 1, value: d.rel_db ?? -100, fmt: x => fmt(x, 0, ' dB'), onChange: x => { d.rel_db = x; refresh(); } });
  box.append(
    row('Strongest', 'Draw at most this many paths', nI, nV),
    row('Threshold', 'Draw paths within this many dB of the strongest', tI, tV),
    row('Colour', 'Rays by mechanism or by power', pillsEl([['class', 'Mechanism'], ['power', 'Power']], S.view.colorBy, x => { S.view.colorBy = x; scene.setOpts({ colorBy: x }); renderLegend(); }), h('span')),
    row('Diffuse as', 'Draw diffuse paths as rays or as their scatter point', pillsEl([['rays', 'Rays'], ['points', 'Points']], d.diffuse_points ? 'points' : 'rays', x => { d.diffuse_points = x === 'points'; refresh(); }), h('span')),
    row('Width by power', 'Widths share a total that grows with the number of drawn rays, by power, between a lower and an upper limit', toggle(S.view.widthByPower, x => { S.view.widthByPower = x; scene.setOpts({ widthByPower: x }); }), h('span')),
    row('Prune the channel too', 'Apply the strongest-N and threshold rule to every selected path (with or without stored points): the channel, metrics, spectra and shares then use those paths only', toggle(!!f.prune_channel, x => { f.prune_channel = x; refresh(); }), h('span')));
}

// ------------------------------------------------------------------------------------------- path detail
function sceneHover(hit, x, y) {
  if (!hit) { tip.hidden = true; return; }
  tip.innerHTML = '';
  if (hit.kind === 'user' && S.mode === 'export') tip.append(h('div', { class: 't' }, isTrack() ? `UE ${hit.link.ue}` : `Point ${hit.link.point ?? hit.link.id}`), h('div', { class: 'mono' }, 'click: add or leave out its links'));
  else if (hit.kind === 'user' && isTrack()) {
    const l = hit.link;
    tip.append(h('div', { class: 't' }, `UE ${l.ue} · link ${l.id}`), h('div', { class: 'mono' }, `station ${l.bs} · tick ${S.tick} ms`));
  } else if (hit.kind === 'user') {
    const l = hit.link;
    tip.append(h('div', { class: 't' }, `Link ${l.id} · ${l.bs}`), h('div', { class: 'mono' }, `${l.los ? 'LOS' : 'NLOS'} · ${fmt(l.d2d_m, 1)} m · road ${l.road} · ${fmt(l.stored.path_gain_db, 1)} dB`));
  } else {
    const r = hit.ray, resp = S.resp[hit.which] || S.resp.A, basis = resp ? resp.paths.basis : 'panel';
    tip.append(h('div', { class: 't', style: { color: CLASS_COLOR[CLASSES[r.cls]] } }, `${CLASS_NAME[CLASSES[r.cls]]}${hit.which === 'B' ? ' · reference' : ''}`),
      h('div', { class: 'mono' }, seqText(r)),
      h('div', { class: 'mono' }, `${fmt(r.tau_ns, 1)} ns · ${fmt(r.rel_db, 1)} dB rel · ${fmt(basis === 'panel' ? r.p_panel_db : r.p_omni_db, 1)} dB ${basis}`));
  }
  tip.hidden = false;
  const tw = tip.offsetWidth;
  tip.style.left = Math.min(window.innerWidth - tw - 8, x + 14) + 'px'; tip.style.top = (y + 14) + 'px';
}
const seqText = r => ['BS', ...r.types.map((t, i) => `${TYPE_NAME[t] || t}${r.materials[i] ? ' (' + matName(r.materials[i]) + ')' : ''}`), 'UE'].join(' → ');

function renderDetail() {
  const card = $('detailCard'), p = S.pinned;
  card.hidden = !p;
  if (!p) return;
  const r = p.ray, box = $('detail');
  $('detailHead').textContent = `${p.which === 'B' ? 'ref · ' : ''}pass ${r.pass} · #${r.i}`;
  box.innerHTML = '';
  const nodes = [h('span', { class: 'node' }, h('b', {}, 'BS'))];
  r.types.forEach((t, i) => { nodes.push(h('span', { class: 'arr' }, '→'), h('span', { class: 'node' }, h('b', {}, TYPE_NAME[t] || t), h('small', {}, r.materials[i] ? matName(r.materials[i]) : 'object ' + r.objects[i]))); });
  nodes.push(h('span', { class: 'arr' }, '→'), h('span', { class: 'node' }, h('b', {}, 'UE')));
  const resp = S.resp[p.which] || S.resp.A;
  const tau0 = resp.spectra.delay.tau0_ns;
  const rows = [['Class', CLASS_NAME[CLASSES[r.cls]]], ['Delay', `${fmt(r.tau_ns, 2)} ns (excess ${fmt(r.tau_ns - tau0, 2)})`],
    ['Power, panel', `${fmt(r.p_panel_db, 1)} dB`], ['Power, omni', `${fmt(r.p_omni_db, 1)} dB`], ['Rel. strongest', `${fmt(r.rel_db, 1)} dB (${resp.paths.basis})`],
    ['Departure', `az ${fmt(r.aod[0], 1)}°, el ${fmt(r.aod[1], 1)}°`], ['Arrival', `az ${fmt(r.aoa[0], 1)}°, el ${fmt(r.aoa[1], 1)}°`],
    ['Doppler', `${fmt(r.fd_hz, 2)} Hz`]];
  box.append(h('div', { class: 'seq' }, ...nodes), h('div', { class: 'kv' }, ...rows.flatMap(([k, v]) => [h('span', { class: 'k' }, k), h('span', { class: 'v mono' }, v)])));
}

function renderLegend() {
  const box = $('legend'); box.innerHTML = '';
  const lg = h('div', { class: 'legend' });
  if (S.view.colorBy === 'class') for (const c of CLASSES) lg.append(h('div', { class: 'li' }, h('i', { class: 'ln', style: { background: CLASS_COLOR[c] } }), CLASS_NAME[c]));
  else {
    const rel = drawnRelMin(S.resp.A);
    lg.append(h('div', {}, 'power relative to the strongest'), h('i', { class: 'bar', style: { background: cssGradient(SEQ_STOPS.slice(2)) } }), h('div', { class: 'ends' }, h('span', {}, fmt(rel, 0) + ' dB'), h('span', {}, '0 dB')));
  }
  box.append(lg);
}

// ------------------------------------------------------------------------------------------- timeline
// Time in a tracked world is ms, whole or not: solutions are step_ms apart, and every time shown is one of theirs.
const stepMs = () => (TR().time.step_ms || 1);
const snap = t => { const T = TR().time, s = stepMs(), k = Math.round((clamp(t, T.start_ms, T.stop_ms) - T.start_ms) / s); return Math.round((T.start_ms + k * s) * 1000) / 1000; };
function frameCount() { if (isTrack()) { const T = TR().time; return Math.round((T.stop_ms - T.start_ms) / stepMs()) + 1; } return S.walk ? S.walk.links.length : S.resp.A ? S.resp.A.resolved.times_s.length : 1; }
const walkDist = i => S.walk.cum[Math.max(0, Math.min(S.walk.cum.length - 1, i))];

function setRatePills() {
  const mode = isTrack() ? 'track' : S.walk ? 'walk' : 'frames';
  if (S._rateMode === mode) return;
  S._rateMode = mode;
  const unit = S.walk ? 'steps/s' : 'ms/s';                       // the units ride in the dropdowns' text
  const drop = (el, vals, value, set, label = v => String(v)) => {     // a compact dropdown in place of the pills
    el.innerHTML = ''; el.append(selectEl(vals.map(v => [v, label(v)]), value, v => set(+v)));
  };
  const k = v => `${v >= 1000 ? `${v / 1000}k` : v} ${unit}`;
  if (isTrack()) drop($('rate'), [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000], S.trackRate, v => { S.trackRate = v; }, k);
  else if (S.walk) drop($('rate'), [0.5, 1, 2, 3, 5, 10], S.walkRate, v => { S.walkRate = v; }, k);
  else drop($('rate'), [5, 10, 20, 50, 100, 200, 500, 1000], S.rate, v => { S.rate = v; }, k);
  $('fps').hidden = !!S.walk;
  drop($('fps'), [1, 2, 3, 5, 10, 15, 20, 30, 60], S.fps, v => { S.fps = v; }, v => `${v} fps`);
}

// A tracked world: the timeline is the world time over the window, ticks mark the previews.
function renderTrackTimeline() {
  const T = TR().time, span = T.stop_ms - T.start_ms, A = S.resp.A;
  $('play').disabled = span <= 0;
  $('scrubTrack').style.background = '#dedcef';
  const ticks = $('scrubTicks'), labels = $('tlLabels'); ticks.innerHTML = ''; labels.innerHTML = '';
  if (span / T.preview_ms <= 400) for (let t = T.start_ms; t <= T.stop_ms; t += T.preview_ms) ticks.append(h('i', { style: { left: ((t - T.start_ms) / Math.max(1, span) * 100) + '%' } }));
  for (let k = 0; k <= 4; k++) labels.append(h('span', { style: { left: (k * 25) + '%' } }, `${Math.round(T.start_ms + span * k / 4)}${k === 4 ? ' ms' : ''}`));
  if (!A) { trackReadout(); return; }                        // no link computed yet (the page opened on another view)
  const d = A.track.preview_distance_ms;
  $('tlNote').textContent = `rays: ${A.track.preview_tick} ms`;
  $('tlNote').title = `The 3D rays come from the preview at ${A.track.preview_tick} ms (${d === 0 ? 'this tick' : Math.abs(d) + ' ms ' + (d < 0 ? 'before' : 'after')}): per-ms paths store no interaction points, so their geometry is drawn from the nearest preview. Power, metrics and channel are exact at this tick. Ticks on the scrubber mark the previews.`;
  trackReadout();
}
function trackReadout() {
  const T = TR().time, f = (S.tick - T.start_ms) / Math.max(1, T.stop_ms - T.start_ms);
  $('scrubKnob').style.left = (f * 100) + '%';
  $('tlNow').textContent = `t = ${S.tick} ms`;
  const A = S.resp.A;
  $('tlDist').textContent = A && A.track && A.track.tick === S.tick ? `UE ${fmt(A.resolved.speed_mps, 2)} m/s · link ${A.link.id}` : '';
  $('tlWarn').hidden = true;
  $('tickIn').step = stepMs(); $('tickIn').value = S.tick;
  S.frame = Math.round((S.tick - T.start_ms) / stepMs());
}
// Move the world to a tick: the agents at once, the link's paths and metrics when the server answers.
function setTick(t) {
  if (!isTrack()) return;
  if (!isFinite(+t)) return;
  t = snap(+t);
  if (t === S.tick && S.resp.A && S.resp.A.track && S.resp.A.track.tick === t) return;
  if (S.mode === 'export') { S.tick = t; trackReadout(); fetchWorld(t); updateUrl(); return; }
  S.tick = t; trackReadout(); if (!S.playing) fetchWorld(t); drawPot(); updateUrl(); refreshTick();   // playing: the response brings the world

}
// A new tick while dragging or playing: one request at a time; when an answer arrives the newest
// tick is asked for next, so the paths, the table, the metrics and the contribution follow the scrubber and end on its
// last position. (A debounce would wait for the drag to stop.)
let tickAt = 0, tickTimer = null;
function refreshTick() {
  clearTimeout(tickTimer);
  if (S.pending) { S.tickDirty = true; return; }
  const wait = 30 - (performance.now() - tickAt);
  if (wait > 0) { tickTimer = setTimeout(refreshTick, wait); return; }
  tickAt = performance.now();
  doRefresh();
}
let worldBusy = false, worldNext = null;
async function fetchWorld(t) {                               // cheap: poses only, so that scrubbing is smooth
  if (worldBusy) { worldNext = t; return; }
  worldBusy = true;
  try { const w = await postJson('/api/track/world', { run: S.runA, tick: t }); if (w.tick === S.tick || S.mode === 'export') applyWorld(w); } catch (e) { /* the link response follows */ }
  worldBusy = false;
  if (worldNext !== null) { worldNext = null; fetchWorld(S.tick); }
}
function setupSteps() {
  const box = $('steps'), s = isTrack() ? stepMs() : 1, up = [...(s < 1 ? [s] : []), ...[1, 10, 100].filter(k => k >= s)];
  box.innerHTML = '';
  for (const k of [...up.map(k => -k).reverse(), ...up]) {
    const b = h('button', { title: `${k > 0 ? '+' : '−'}${Math.abs(k)} ms` }, (k > 0 ? '+' : '−') + Math.abs(k));
    b.onclick = () => setTick(S.tick + k);
    box.append(b);
  }
}
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function renderTimeline() {
  const A = S.resp.A; if (!A) return;
  setRatePills();
  if (A.track) return renderTrackTimeline();
  if (S.walk) return renderWalkTimeline();
  const r = A.resolved, T = r.times_s.length, tEnd = r.times_s[T - 1];
  const track = $('scrubTrack'), ticks = $('scrubTicks'), labels = $('tlLabels');
  ticks.innerHTML = ''; labels.innerHTML = '';
  $('play').disabled = T <= 1;
  if (T <= 1) {                                                // a single instant: nothing to scrub or play
    track.style.background = '#dedcef';
    labels.append(h('span', { style: { left: '0%' } }, 'single instant, t = 0'));
    $('tlNote').textContent = 'One frame: set a span in Frames to see the channel evolve';
    setFrame(0, false);
    return;
  }
  const tv = r.t_valid_s;
  const frac = tv ? Math.min(1, tv / tEnd) : 1;
  track.style.background = frac >= 1 ? '#dedcef' : `linear-gradient(90deg, #dedcef 0 ${frac * 100}%, #f6c48f ${frac * 100}% 100%)`;
  const step = niceStep(tEnd * 1e3, 10);
  for (let t = 0; t <= tEnd * 1e3 + 1e-6; t += step) ticks.append(h('i', { style: { left: (t / (tEnd * 1e3) * 100) + '%' } }));
  labels.append(h('span', { style: { left: '0%' } }, '0 ms'));
  if (tv && frac < 1) labels.append(h('span', { style: { left: (frac * 100) + '%' } }, `${r.valid_span_m} m at ${fmt(tv * 1e3, 0)} ms`));
  labels.append(h('span', { style: { left: '100%' } }, `${fmt(tEnd * 1e3, 0)} ms`));
  $('tlNote').textContent = r.speed_mps > 0
    ? `Doppler from one snapshot · ${fmt(r.speed_mps * 3.6, 1)} km/h, heading ${fmt(A.settings.motion.heading_deg, 0)}° · f_D max ${fmt(r.fd_max_hz, 1)} Hz`
    : 'User at rest: the frames repeat the snapshot';
  setFrame(Math.min(S.frame, T - 1), false);
}
// A tick step that gives at most n ticks over span (> 0); 1 for an empty span.
const niceStep = (span, n) => { if (!(span > 0)) return 1; const s0 = span / n, m = Math.pow(10, Math.floor(Math.log10(s0))); return [1, 2, 5, 10].map(k => k * m).find(s => span / s <= n) || 10 * m; };

function renderWalkTimeline() {
  const n = S.walk.links.length, i = S.walk.links.indexOf(S.linkId);
  $('play').disabled = n <= 1;
  $('scrubTrack').style.background = '#dedcef';
  const ticks = $('scrubTicks'); ticks.innerHTML = '';
  const every = Math.max(1, Math.ceil(n / 60));
  for (let k = 0; k < n; k += every) ticks.append(h('i', { style: { left: (k / Math.max(1, n - 1) * 100) + '%' } }));
  const labels = $('tlLabels'); labels.innerHTML = '';
  labels.append(h('span', { style: { left: '0%' } }, 'step 0'), h('span', { style: { left: '100%' } }, `step ${n - 1} · ${fmt(walkDist(n - 1), 2)} m walked`));
  $('tlNote').textContent = `Walk ${S.walk.traj} of station ${S.walk.bs}: the stored positions, one trace each · one reference delay for the walk`;
  S.frame = Math.max(0, i);
  walkReadout();
}
function walkReadout() {
  const n = S.walk.links.length, i = S.frame;
  $('scrubKnob').style.left = (i / Math.max(1, n - 1) * 100) + '%';
  $('tlNow').textContent = `step ${i} / ${n - 1}`;
  $('tlDist').textContent = `${fmt(walkDist(i), 3)} m walked · link ${S.walk.links[i]}`;
  $('tlWarn').hidden = true;
}
const goWalkStep = debounce(i => selectLink(S.walk.links[i], false, true), 120);

function setFrame(i, redraw = true) {
  if (isTrack()) { if (redraw) setTick(TR().time.start_ms + i * stepMs()); return; }
  if (S.walk) {
    S.frame = Math.max(0, Math.min(S.walk.links.length - 1, i));
    walkReadout();
    if (redraw && S.walk.links[S.frame] !== S.linkId) goWalkStep(S.frame);
    return;
  }
  const A = S.resp.A; if (!A) return;
  const r = A.resolved, T = r.times_s.length;
  S.frame = Math.max(0, Math.min(T - 1, i));
  const t = curTime(), frac = T > 1 ? S.frame / (T - 1) : 0;
  $('scrubKnob').style.left = (frac * 100) + '%';
  const dist = r.speed_mps * t;
  $('tlNow').textContent = `t = ${fmt(t * 1e3, 1)} ms`;
  $('tlDist').textContent = `${fmt(dist, 3)} m · ${fmt(dist / r.wavelength_m, 2)} λ`;
  const over = dist > r.valid_span_m + 1e-9;
  $('tlWarn').hidden = !over;
  $('tlWarn').textContent = over ? `beyond ${r.valid_span_m} m: one snapshot no longer holds` : '';
  if (redraw) { scene.setFrame(t); renderFrameViews(); renderMetrics(); }
}

function setupScrub() {
  const sc = $('scrub');
  const go = e => { const r = sc.getBoundingClientRect(); const f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); setFrame(Math.round(f * (frameCount() - 1))); };
  const stop = () => { sc.onpointermove = null; };                 // a drag needs the button held: any release, cancel or lost capture ends it
  sc.addEventListener('pointerdown', e => { if (frameCount() <= 1 || e.button !== 0) return; sc.setPointerCapture(e.pointerId); go(e);
    sc.onpointermove = ev => { if (!(ev.buttons & 1)) { stop(); return; } go(ev); }; });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) sc.addEventListener(ev, stop);
}

let playT = null;
function togglePlay() {
  if (!S.playing && frameCount() <= 1) return;
  S.playing = !S.playing;
  $('playIcon').innerHTML = S.playing ? '<path d="M4.5 3.5h2.5v9H4.5zM9 3.5h2.5v9H9z" fill="currentColor"/>' : '<path d="M5 3.5v9l7.5-4.5z" fill="currentColor"/>';
  if (!S.playing) { cancelAnimationFrame(playT); return; }
  let last = performance.now(), acc = 0, shown = 0;
  const tick = now => {
    if (!S.playing || !S.resp.A) return;
    const due = now - shown >= 1000 / (S.fps || 5);          // at most S.fps frames per second (default 5)
    if (isTrack()) {                                        // the next tick once the last response has arrived
      acc += (now - last) / 1000 * S.trackRate; last = now;
      if (!(S.mode === 'export' ? worldBusy : S.pending) && due && acc >= stepMs()) { shown = now; const T = TR().time, adv = Math.floor(acc / stepMs()) * stepMs(); acc -= adv; setTick(S.tick + adv > T.stop_ms ? T.start_ms : S.tick + adv); }
      else if (S.pending) acc = Math.min(acc, Math.max(50, S.trackRate / (S.fps || 5)));
      playT = requestAnimationFrame(tick); return;
    }
    if (S.walk) {                                           // one trace per step: the next one once this one has arrived
      const arrived = !S.pending && S.resp.A.link.id === S.linkId;
      if (arrived && now - last >= 1000 / S.walkRate) {
        last = now; S.frame = (S.frame + 1) % S.walk.links.length; walkReadout();
        selectLink(S.walk.links[S.frame], false, true);
      }
      playT = requestAnimationFrame(tick); return;
    }
    const r = S.resp.A.resolved, dt = r.step_ms || 1;
    acc += (now - last) / 1000 * S.rate; last = now;
    const adv = Math.floor(acc / dt);
    if (adv > 0 && due) { shown = now; acc -= adv * dt; let i = S.frame + adv; if (i >= frameCount()) i = 0; setFrame(i); }
    playT = requestAnimationFrame(tick);
  };
  playT = requestAnimationFrame(tick);
}

function setupSceneResize() {
  const wrap = $('sceneWrap'), grip = $('sceneGrip');
  const apply = hpx => { wrap.style.height = hpx ? hpx + 'px' : ''; };
  apply(+localStorage.getItem('rtv.sceneH') || 0);
  grip.addEventListener('pointerdown', e => {
    grip.setPointerCapture(e.pointerId);
    const y0 = e.clientY, h0 = wrap.getBoundingClientRect().height;
    grip.onpointermove = ev => {
      const hpx = Math.round(Math.max(260, Math.min(window.innerHeight - 260, h0 + ev.clientY - y0)));
      apply(hpx); localStorage.setItem('rtv.sceneH', hpx);
    };
  });
  grip.addEventListener('pointerup', () => { grip.onpointermove = null; renderCharts(); });
  grip.addEventListener('dblclick', () => { localStorage.removeItem('rtv.sceneH'); apply(0); renderCharts(); });
}

function setupSplit() {
  const hd = $('splitHandle');
  hd.addEventListener('pointerdown', e => {
    hd.setPointerCapture(e.pointerId);
    const r = $('scene').getBoundingClientRect();
    hd.onpointermove = ev => { const f = (ev.clientX - r.left) / r.width; scene.setSplit(f); hd.style.left = (scene.split * r.width) + 'px'; };
  });
  hd.addEventListener('pointerup', () => { hd.onpointermove = null; });
}

// ------------------------------------------------------------------------------------------- channel views
const CHARTS = [
  { id: 'ant', title: 'Antenna domain', ctl: () => pillsEl([['mag', '|h|'], ['phase', '∠h']], S.view.ant, v => { S.view.ant = v; renderCharts(); drawModal(); }) },
  { id: 'beam', title: 'Beam domain', ctl: () => pillsEl([[1, '×1'], [2, '×2'], [4, '×4'], [8, '×8']], S.view.beamO, v => { S.view.beamO = +v; renderCharts(); drawModal(); }) },
  { id: 'af', title: 'Antenna × frequency' },
  { id: 'tf', title: 'Time × frequency' },
  { id: 'pdp', title: 'Power delay profile' },
  { id: 'ang', title: 'Angular spectrum', ctl: () => { const s = selectEl([['aod_az', 'AoD'], ['aoa_az', 'AoA'], ['aod_el', 'EoD'], ['aoa_el', 'EoA']], S.view.angle, v => { S.view.angle = v; renderCharts(); drawModal(); }); s.title = 'AoD, AoA: azimuth of departure, of arrival. EoD, EoA: elevation of departure, of arrival'; return s; } },
  { id: 'dop', title: 'Doppler spectrum' },
  { id: 'pot', title: 'Over time', track: true, ctl: () => { const s = selectEl([['cls', 'power by class'], ['paths', 'power of the strongest paths'], ['snr', 'SNR'], ...Object.entries(CURVES).map(([k, c]) => [k, c.name])], S.view.pot, v => { S.view.pot = v; document.querySelectorAll('select.over-time').forEach(x => { x.value = v; }); drawPot(); drawModal(); }); s.classList.add('over-time'); s.title = 'What to show over the window'; return s; } },
  { id: 'ser', title: 'Over frames', ctl: () => { const s = selectEl([['panel_power_db', 'power'], ['snr_db', 'SNR'], ['et2_loss_db', 'eType II'], ['spatial_pr', 'PR']], S.view.series, v => { S.view.series = v; renderCharts(); drawModal(); }); s.title = 'panel power, SNR, eType II loss or participation ratio'; return s; } },
];
const chartEls = {};

function buildCharts() {
  const box = $('charts');
  for (const c of CHARTS) {
    const exp = h('button', { class: 'btn-round sm', title: 'Enlarge' }, h('span', { html: '<svg viewBox="0 0 16 16"><path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>' }));
    const ctl = h('div', { class: 'ctl' }, c.ctl ? c.ctl() : null, exp);
    const sub = h('div', { class: 'sub-title' });
    const plot = h('div', { class: 'plot' });
    const card = h('section', { class: 'card chart hm', 'data-id': c.id }, h('div', { class: 'card-head' }, h('span', { class: 'label' }, c.title), ctl), sub, plot);
    exp.onclick = () => openModal(c);
    box.append(card);
    chartEls[c.id] = { card, sub, plot, ctl };
  }
  plotClick(chartEls.pot.plot);
}

function canvasesFor(plot, n) {
  if (plot.children.length !== n || [...plot.children].some(c => c.tagName !== 'CANVAS')) {
    plot.innerHTML = '';
    for (let i = 0; i < n; i++) plot.append(h('canvas'));
  }
  return [...plot.children];
}

function runs() { return S.resp.B ? [['Ref', S.resp.B], ['Current', S.resp.A]] : [['Current', S.resp.A]]; }   // reference first (left)
const sideName = k => k === 'Ref' ? 'Reference' : 'Current';

// The frame of response r at the current time, for its own slant pair: the channel layout and the frame actually held.
function frameData(r) {
  const ch = r.channel;
  if (!ch || !r._H) return { empty: 'no channel in this response' };
  if (r.no_power) return { empty: 'no power in the selection' };
  const ti = frameIdx(r);
  if (ti < 0) return { empty: `no frame at ${fmt(curTime() * 1e3, 1)} ms (span ${fmt(r.resolved.span_ms, 0)} ms)` };
  const [, F, K] = ch.H.shape, M = ch.rows * ch.cols, p = r.resolved.port;
  const off = (p.q * ch.S + p.s) * M;
  const j = nearest(ch.frame_times_s, r.resolved.times_s[ti]);
  if (isEmpty(r._H, j, F, K, off, M)) return { empty: 'no power at this frame' };
  return { H: r._H, F, K, M, off, j, rows: ch.rows, cols: ch.cols, tShown: ch.frame_times_s[j], exact: Math.abs(ch.frame_times_s[j] - r.resolved.times_s[ti]) < 1e-9 };
}
const frameNote = d => `${fmt(d.tShown * 1e3, 1)} ms${d.exact ? '' : ' (nearest stored frame)'}`;
const mhzOf = r => r.resolved.freqs_prb_hz.map(f => f / 1e6);

// The heatmap of chart id for response r: {data, rows, cols, o (options), sub} or {empty}.
function heatView(id, r, key) {
  if (id === 'tf' && S.walk) return walkTimeFreq(key === 'Ref' ? S.det.B : S.det.A, key === 'Ref' ? S.ref.settings : S.settings);
  if (id === 'tf') {
    if (!r._tf) return { empty: 'no channel in this response' };
    if (r.no_power) return { empty: 'no power in the selection' };
    const [T, F] = r.channel.tf.shape, tf = r._tf, ts = r.resolved.times_s, mhz = mhzOf(r);
    const data = new Float32Array(T * F);
    for (let t = 0; t < T; t++) for (let f = 0; f < F; f++) { const b = (t * F + f) * 2; data[f * T + t] = 10 * Math.log10(tf[b] * tf[b] + tf[b + 1] * tf[b + 1] + 1e-300); }
    const m = r.channel.element % (r.channel.rows * r.channel.cols);
    return { data, rows: F, cols: T, sub: `element ${m + 1} · ${T} frames × ${F} PRBs`,
      o: { originLower: true, x: [0, Math.max(ts[T - 1] * 1e3, 1e-3)], y: [mhz[0], mhz[mhz.length - 1]], xlabel: 'time (ms)', ylabel: 'MHz', vline: curTime() * 1e3,
        hover: (rr, c, v) => `${fmt(ts[c] * 1e3, 1)} ms, ${fmt(mhz[rr], 2)} MHz: ${fmt(v, 1)} dB` } };
  }
  const d = frameData(r); if (d.empty) return d;
  if (id === 'ant') {
    const f = Math.floor(d.F / 2), g = antennaGrid(d.H, d.j, d.F, d.K, d.off, d.rows, d.cols, f, S.view.ant);
    const phase = S.view.ant === 'phase';
    return { ...g, cyc: phase, sub: `${d.rows} × ${d.cols} · PRB ${f} · ${frameNote(d)}${phase ? ' · rel. element 1' : ''}`,
      o: { ...(phase ? { cmap: 'cyc', vmin: -Math.PI, vmax: Math.PI, unit: 'rad' } : {}), x: [0.5, d.cols + 0.5], y: [d.rows + 0.5, 0.5], xlabel: 'column', ylabel: 'row', xticks: [1, d.cols], yticks: [1, d.rows],
        hover: (rr, c, v) => `row ${rr + 1}, column ${c + 1} (element ${c * d.rows + rr + 1}): ${fmt(v, phase ? 2 : 1)} ${phase ? 'rad' : 'dB'}` } };
  }
  if (id === 'beam') {
    const b = beamDomain(d.H, d.j, d.F, d.K, d.off, d.rows, d.cols, S.view.beamO);
    return { ...b, sub: `2D DFT ×${S.view.beamO} · mean of ${d.F} PRBs · ${frameNote(d)}`,
      o: { originLower: true, x: binRange(b.cols), y: binRange(b.rows), xlabel: 'u (cycles/element)', ylabel: 'v (+ up)',
        hover: (rr, c, v) => `u ${fmt(binFreq(c, b.cols), 3)} (+: panel's left), v ${fmt(binFreq(rr, b.rows), 3)} (+: up): ${fmt(v, 1)} dB` } };
  }
  if (id === 'af') {
    const g = antFreq(d.H, d.j, d.F, d.K, d.off, d.M), mhz = mhzOf(r);
    return { ...g, sub: `${d.M} elements × ${d.F} PRBs · ${frameNote(d)}`,
      o: { x: [mhz[0], mhz[mhz.length - 1]], y: [d.M + 0.5, 0.5], xlabel: 'frequency (MHz)', ylabel: 'element', yticks: [1, 8, 16, 24, 32].filter(v => v <= d.M),
        hover: (rr, c, v) => `element ${rr + 1}, ${fmt(mhz[c], 2)} MHz: ${fmt(v, 1)} dB` } };
  }
  return { empty: '' };
}

// The stored channel of every step of the walk (H.npy: the run's RBG grid, t = 0) for one element; steps on x.
function walkTimeFreq(det, settings) {
  const w = det && det.walk_H; if (!w) return { empty: 'no stored channel (H.npy) for this walk' };
  if (!w._H) w._H = decode(w.H);
  const [, G, K] = w.H.shape, m = settings.port.m % K, n = S.walk.links.length, rbg = w.freqs_rbg_hz.map(f => f / 1e6);
  const data = new Float32Array(n * G);
  S.walk.links.forEach((id, t) => { const j = w.ids.indexOf(id); for (let g = 0; g < G; g++) { const b = ((j * G + g) * K + m) * 2; data[g * n + t] = j < 0 ? NaN : 10 * Math.log10(w._H[b] ** 2 + w._H[b + 1] ** 2 + 1e-300); } });
  return { data, rows: G, cols: n, sub: `stored channel (run settings) · element ${m + 1} · ${n} steps × ${G} RBGs`,
    o: { originLower: true, x: [-0.5, n - 0.5], y: [rbg[0], rbg[G - 1]], xlabel: 'step', ylabel: 'MHz', vline: S.frame,
      hover: (rr, c, v) => `step ${c} (${fmt(walkDist(c), 2)} m), ${fmt(rbg[rr], 2)} MHz: ${fmt(v, 1)} dB` } };
}

function spectrumSeries(r, key) {
  const sp = r.spectra[key], arr = sp['_' + S.view.basis];
  const nb = sp.bins, x0 = sp.edges[0], dx = (sp.edges[1] - sp.edges[0]) / nb;
  const out = [];
  const tot = new Float32Array(nb);
  CLASSES.forEach((c, ci) => {
    const y = new Float32Array(nb); let any = false;
    for (let i = 0; i < nb; i++) { const v = arr[ci * nb + i]; tot[i] += v; y[i] = v > 0 ? db10(v) : -Infinity; if (v > 0) any = true; }
    if (any) out.push({ y, x0, dx, color: CLASS_COLOR[c], name: CLASS_SHORT[c], width: 1.4 });
  });
  const ty = Float32Array.from(tot, v => v > 0 ? db10(v) : -Infinity);
  out.unshift({ y: ty, x0, dx, fill: 'rgba(25,25,25,0.07)', color: '#191919', name: 'total' });
  let mx = -Infinity; for (const v of ty) if (isFinite(v) && v > mx) mx = v;
  return { series: out, x: [x0, x0 + nb * dx], label: sp.label, max: mx, dx };
}

// Marker lines of a spectrum for response r: its own boresight, element beam edges (38.901 element only) and Doppler limits.
function markers(r, key) {
  const rs = r.resolved, sector = rs.bs_array.pattern === 'tr38901', vl = [];
  const wrapDeg = x => ((x + 540) % 360) - 180;
  if (key === 'aod_az') {
    const az = rs.bs_orientation_deg[0];
    vl.push({ x: wrapDeg(az), label: 'boresight' });
    if (sector) vl.push({ x: wrapDeg(az + 32.5), dash: [1, 3] }, { x: wrapDeg(az - 32.5), dash: [1, 3] });
  }
  if (key === 'aod_el') {
    const el = -rs.bs_orientation_deg[1];
    vl.push({ x: el, label: 'boresight' });
    if (sector) vl.push({ x: el + 32.5, dash: [1, 3] }, { x: el - 32.5, dash: [1, 3] });
  }
  if (key === 'doppler' && rs.fd_max_hz) vl.push({ x: rs.fd_max_hz, dash: [1, 3] }, { x: -rs.fd_max_hz, dash: [1, 3] });
  return vl;
}

function drawChart(id, plot, sub) {
  if (id === 'pot') return drawPotChart(plot, sub);
  const R = runs(), A = S.resp.A, pair = R.length > 1;
  const opt = (i, o) => pair ? { ...o, title: sideName(R[i][0]), cbar: i === R.length - 1, ylabel: i === 0 ? o.ylabel : '', ml: i === 0 ? 42 : 24, yticks: i === 0 ? o.yticks : [] } : o;
  plot.querySelectorAll('.ab').forEach(e => e.remove());
  if (['ant', 'beam', 'af', 'tf'].includes(id)) {
    const ds = R.map(([k, r]) => heatView(id, r, k));
    let mx = -Infinity;
    for (const d of ds) if (d.data) for (const v of d.data) if (isFinite(v) && v > mx) mx = v;
    const cvs = canvasesFor(plot, R.length);
    const subs = ds.map(d => d.sub || null), uniq = [...new Set(subs.filter(Boolean))];
    sub.textContent = uniq.length > 1 ? subs.map((s, i) => s && `${R[i][0] === 'Ref' ? 'ref' : 'current'}: ${s}`).filter(Boolean).join(' | ')
      : (uniq[0] || ds.map(d => d.empty).find(Boolean) || '');
    ds.forEach((d, i) => {
      if (d.empty !== undefined || !d.data) return emptyChart(cvs[i], d.empty || 'nothing to show', { title: pair ? sideName(R[i][0]) : null });
      const scale = d.cyc ? {} : { vmax: mx, vmin: mx - 30 };                       // one colour scale for both sides
      heatmap(cvs[i], d, opt(i, { ...d.o, ...scale }));
    });
  } else if (['pdp', 'ang', 'dop'].includes(id)) {
    const key = id === 'pdp' ? 'delay' : id === 'dop' ? 'doppler' : S.view.angle;
    const cvs = canvasesFor(plot, R.length);
    const per = R.map(([, r]) => spectrumSeries(r, key));
    let xr = null, label = '', mx = -Infinity;
    for (const s of per) { xr = xr ? [Math.min(xr[0], s.x[0]), Math.max(xr[1], s.x[1])] : s.x; label = s.label; mx = Math.max(mx, s.max); }
    const ylim = isFinite(mx) ? [mx - 50, mx + 3] : undefined;
    const subOf = (r, s) => {
      if (id === 'pdp') {
        const ov = r.spectra.delay.overflow ? r.spectra.delay.overflow[S.view.basis] : 0;
        return `${fmt(s.dx, 1)} ns bins · first ${fmt(r.spectra.delay.tau0_ns, 0)} ns${ov > 1e-3 ? ` · ${pct(ov, 1)} beyond ${fmt(s.x[1], 0)} ns` : ''}`;
      }
      if (id === 'dop') return r.resolved.speed_mps > 0 ? `${fmt(r.resolved.speed_mps * 3.6, 1)} km/h · ±${fmt(r.resolved.fd_max_hz, 1)} Hz` : 'user at rest: all power at 0 Hz';
      return '2° bins · world frame';
    };
    const subs = [...new Set(R.map(([, r], i) => subOf(r, per[i])))];
    sub.textContent = `${S.view.basis} · ` + (subs.length > 1 ? subs.map((s, i) => `${i ? 'current' : 'ref'}: ${s}`).join(' | ') : subs[0]);
    per.forEach((s, i) => {
      const r = R[i][1];
      if (!isFinite(s.max)) return emptyChart(cvs[i], 'no power in the selection', { title: pair ? sideName(R[i][0]) : null });
      lines(cvs[i], s.series, { x: xr, ylim, floorGaps: true, xlabel: label, ylabel: i === 0 ? 'dB' : '', ml: i === 0 ? 42 : 30, vlines: markers(r, key),
        title: pair ? sideName(R[i][0]) : null,
        xname: id === 'pdp' ? 'τ' : id === 'dop' ? 'f' : 'angle', xunit: id === 'pdp' ? 'ns' : id === 'dop' ? 'Hz' : '°' });
    });
  } else if (id === 'ser' && S.walk) {
    const [cv] = canvasesFor(plot, 1);
    const key = S.view.series, n = S.walk.links.length;
    // stored metrics at the run's settings; the SNR with each side's noise model over its run's bandwidth
    const val = (l, k, det, nz) => {
      const m = l.stored || {};
      if (k === 'snr_db') { const sy = det.system, bw = sy.num_prb * 12 * sy.scs_hz; return m.layer_gain_db == null ? NaN : nz.p_tot_dbm + m.layer_gain_db - (nz.noise_dbm_hz + nz.nf_db + nz.iot_db + 10 * Math.log10(bw)); }
      return m[k] ?? NaN;
    };
    const xs = Array.from({ length: n }, (_, i) => walkDist(i));
    const series = runs().map(([k]) => {
      const isRef = k === 'Ref', det = isRef ? S.det.B : S.det.A, nz = (isRef ? S.ref.settings : S.settings).noise;
      return { x: xs, y: Float32Array.from(S.walk.links, id => { const l = det.links.find(q => q.id === id); return l ? val(l, key, det, nz) : NaN; }), color: isRef ? '#191919' : '#6a4ce2', dash: isRef ? [4, 3] : null, width: 1.6, name: isRef ? 'reference' : 'current' };
    });
    let lo = Infinity, hi = -Infinity; for (const sr of series) for (const v of sr.y) if (isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const pad = Math.max(0.5, (hi - lo) * 0.15);
    sub.textContent = `stored metrics along the walk (run settings${key === 'snr_db' ? '; SNR with each side\'s noise model' : ''})`;
    if (isFinite(lo)) lines(cv, series, { x: [0, Math.max(xs[n - 1], 1e-3)], ylim: [lo - pad, hi + pad], xlabel: 'distance walked (m)', vlines: [{ x: walkDist(S.frame), dash: [], color: '#191919' }], xname: 'd', xunit: 'm', xdigits: 3 });
    else emptyChart(cv, 'no stored metrics for this walk');
  } else if (id === 'ser') {
    const [cv] = canvasesFor(plot, 1);
    const key = S.view.series;
    const series = R.map(([k, r]) => ({ x: r.resolved.times_s.map(x => x * 1e3), y: Float32Array.from(r.metrics.panel[key] || [], v => v ?? NaN), color: k === 'Ref' ? '#191919' : '#6a4ce2', dash: k === 'Ref' ? [4, 3] : null, width: 1.6, name: k === 'Ref' ? 'reference' : 'current' }));
    const unit = { panel_power_db: 'dB', snr_db: 'dB', et2_loss_db: 'dB', spatial_pr: '' }[key];
    let lo = Infinity, hi = -Infinity; for (const s of series) for (const v of s.y) if (isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const pad = Math.max(0.5, (hi - lo) * 0.15);
    const tEnd = Math.max(...R.map(([, r]) => r.resolved.times_s[r.resolved.times_s.length - 1] * 1e3), 1e-3);
    const bands = [];                                          // beyond 0.25 m, for each side's own speed
    for (const [k, r] of R) { const tv = r.resolved.t_valid_s; if (tv && tv * 1e3 < tEnd && !bands.some(b => Math.abs(b.x0 - tv * 1e3) < 1e-6)) bands.push({ x0: tv * 1e3, x1: tEnd, color: k === 'Ref' ? 'rgba(25,25,25,0.06)' : 'rgba(246,196,143,0.25)' }); }
    sub.textContent = `per frame · RBG centres${pair ? ' · reference dashed' : ''}`;
    if (isFinite(lo)) lines(cv, series, { x: [0, tEnd], ylim: [lo - pad, hi + pad], xlabel: 'time (ms)', ylabel: unit, vlines: [{ x: curTime() * 1e3, dash: [], color: '#191919' }], bands, xname: 't', xunit: 'ms' });
    else emptyChart(cv, key === 'et2_loss_db' || key === 'spatial_pr' ? 'needs a 4 × 8 panel with power' : 'no power in the selection');
  }
}

function renderCharts() {
  if (!S.resp.A) return;
  for (const c of CHARTS) if (!chartEls[c.id].card.hidden) drawChart(c.id, chartEls[c.id].plot, chartEls[c.id].sub);
}
const renderFrameViews = () => { for (const id of ['ant', 'beam', 'af', 'tf', 'ser']) if (!chartEls[id].card.hidden) drawChart(id, chartEls[id].plot, chartEls[id].sub); if (!$('modal').hidden) drawModal(); };

// ------------------------------------------------------------------------------------------- tracked worlds: the scene
// What differs for a tracked world: the charts over frames are replaced by the power over the window, the parameters of
// motion and frames go, a reference is the same run at the same tick, and the scene holds the agents and the UE tracks.
function setTrackMode(on) {
  document.body.classList.toggle('tracked', on);
  $('steps').hidden = !on; $('tickBox').hidden = !on; if (on) setupSteps();
  for (const c of CHARTS) chartEls[c.id].card.hidden = c.track ? !on : (on && ['tf', 'ser'].includes(c.id));
  S._rateMode = null;
  if (!on) $('tlNote').textContent = '';
}
function clearWorld() {
  for (const g of agentObjs.values()) agentGroup.remove(g);
  agentObjs = new Map();
  for (const l of trackLines.values()) { trackGroup.remove(l); l.geometry.dispose(); l.material.dispose(); }
  trackLines = new Map();
}
function loadPly(url) {
  return new Promise(res => new PLYLoader().load(url, g => { g.computeVertexNormals(); res(g); }, undefined, () => res(null)));
}
async function buildAgents(d) {
  clearWorld();
  const run = S.runA, gen = S.runGen;
  const parts = [...new Set(d.track.agents.flatMap(a => a.parts))];
  for (const p of parts) if (!partGeo.has(run + p)) partGeo.set(run + p, await loadPly(`/api/track/mesh?run=${encodeURIComponent(run)}&part=${encodeURIComponent(p)}`));
  if (gen !== S.runGen) return;
  for (const a of d.track.agents) {
    const g = new THREE.Group(); g.visible = false;
    for (const p of a.parts) {
      const geo = partGeo.get(run + p); if (!geo) continue;
      const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: AGENT_COLOR[p] || '#999999', flatShading: true }));
      m.userData = { part: p }; g.add(m);
    }
    agentObjs.set(a.id, g); agentGroup.add(g);
  }
  colourCarrier();
  if (S.worldNow) applyWorld(S.worldNow);
}
function buildTracks(d) {
  for (const l of trackLines.values()) { trackGroup.remove(l); l.geometry.dispose(); l.material.dispose(); }
  trackLines = new Map();
  for (const [ue, pts] of Object.entries(d.track.ue_tracks)) {
    if (pts.length < 2) continue;
    const geo = new THREE.BufferGeometry().setFromPoints(pts.map(p => new THREE.Vector3(p[0], p[1], 0.15)));
    const ln = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0x7a7a7a, transparent: true, opacity: 0.4 }));
    trackLines.set(+ue, ln); trackGroup.add(ln);
  }
  applyTracks();
}
function applyTracks() {
  const sel = isTrack() && S.mode !== 'export' && currentLink() ? currentLink().ue : null;
  for (const [ue, ln] of trackLines) {
    const on = ue === sel;
    ln.material.color.set(on ? 0x6a4ce2 : 0x7a7a7a); ln.material.opacity = on ? 0.95 : 0.4; ln.renderOrder = on ? 3 : 1;
  }
  scene.render();
}
function colourCarrier() {
  const l = S.mode === 'export' ? null : currentLink(), ue = l && isTrack() && TR().ues.find(u => u.id === l.ue);
  for (const [id, g] of agentObjs) for (const m of g.children) m.material.color.set(ue && ue.agent === id ? '#6a4ce2' : (AGENT_COLOR[m.userData.part] || '#999999'));
  scene.render();
}
// Agents and users at the poses of one tick; the users are those of the station of the current link.
function applyWorld(w) {
  if (!isTrack() || w.tick !== S.tick && S.mode !== 'export') return;
  S.worldNow = w;
  const shown = new Set(w.agents.id);
  for (const [id, g] of agentObjs) if (!shown.has(id)) g.visible = false;
  w.agents.id.forEach((id, i) => { const g = agentObjs.get(id); if (g) { g.visible = true; g.position.set(w.agents.x[i], w.agents.y[i], 0); g.rotation.z = w.agents.yaw[i]; } });
  if (S.mode === 'export') { drawWorld({ ...w, run: S.runA }); return; }
  const bs = (currentLink() || {}).bs, pos = new Map(w.ues.id.map((id, i) => [id, w.ues.pos[i]]));
  scene.setUsers(S.det.A.links.filter(l => l.bs === bs && pos.has(l.ue)).map(l => ({ ...l, position: pos.get(l.ue), los: l.id === S.linkId })));
  scene.render();
}

// ------------------------------------------------------------------------------------------- tracked worlds: curves over time
// Curves stored with the run (rtflow rtlib/curves.py): [array, colour, name, factor].
const CURVES = {
  delay: { name: 'delay spread', unit: 'ns', note: 'RMS delay spread', lines: [['delay_ns', '#191919', 'delay spread']] },
  angle: { name: 'angular spread', unit: 'deg', note: 'circular angular spreads (3GPP TR 38.901)', lines: [['asd_deg', '#e4572e', 'azimuth, station'], ['asa_deg', '#6a4ce2', 'azimuth, user'], ['zsd_deg', '#c9a227', 'zenith, station'], ['zsa_deg', '#17a398', 'zenith, user']] },
  k: { name: 'K factor', unit: 'dB', signed: true, note: 'line of sight over all other paths; empty without line of sight', lines: [['k_db', '#191919', 'K factor']] },
  doppler: { name: 'largest Doppler', unit: 'Hz', note: 'largest Doppler shift among the paths within 20 dB of the strongest', lines: [['doppler_hz', '#191919', 'Doppler']] },
  switched: { name: 'power switched', unit: '%', note: 'share of the power that appeared or vanished since the solution before', lines: [['switched', '#e4572e', 'switched', 100]] },
};
const sample = a => { const n = Math.ceil(a.length / 20000); return n <= 1 ? a : a.filter((_, i) => i % n === 0); };      // (Math.max takes no huge lists)
const POT_ML = 42, POT_MR = 10;
const PATH_COLORS = ['#e4572e', '#17a398', '#7768ae', '#c9a227', '#3b7ddd'];
const potKey = (kind, keys) => `${S.runA}|${S.linkId}|${kind}|${keys ? JSON.stringify(keys) : ''}`;
function ensureSeries(kind, keys, settings = null) {
  const key = potKey(kind, keys);
  if (S.series.has(key)) return S.series.get(key);
  const T = TR().time, n = frameCount();
  const st = { key, kind, keys, settings, n, step: stepMs(), t0: T.start_ms, arrays: {}, names: [], meta: [], done: 0, status: 'running', phase: '', error: null, link: S.linkId, run: S.runA };
  S.series.set(key, st);
  pollSeries(st);
  return st;
}
async function pollSeries(st) {
  try {
    const d = await postJson('/api/track/series', { run: st.run, link: st.link, kind: st.kind, keys: st.kind === 'snr' ? null : st.keys, settings: st.settings, from: st.done });
    if (S.series.get(st.key) !== st) return;
    st.status = d.status; st.phase = d.phase; st.error = d.error; st.meta = d.meta; st.names = d.names;
    if (d.step && d.step !== st.step) { st.step = d.step; st.n = d.total; st.arrays = {}; }
    for (const nm of d.names) if (!st.arrays[nm]) st.arrays[nm] = new Float32Array(st.n).fill(NaN);
    for (const [nm, o] of Object.entries(d.series)) st.arrays[nm].set(decode(o), d.from);
    st.done = d.done;
    drawPot();
    if (d.status === 'running') setTimeout(() => pollSeries(st), 350);
  } catch (e) { st.status = 'error'; st.error = e.message; drawPot(); }
}
let potRaf = 0;
function drawPot() {
  if (!isTrack() || potRaf) return;
  potRaf = requestAnimationFrame(() => { potRaf = 0; drawChart('pot', chartEls.pot.plot, chartEls.pot.sub); if (S.modal && S.modal.id === 'pot') drawModal(); });
}
function drawPotChart(plot, sub) {
  if (!isTrack()) return;
  const T = TR().time, [cv] = canvasesFor(plot, 1);
  const tot = ensureSeries('total', null);
  if (!tot.names.length) { sub.textContent = ''; return emptyChart(cv, tot.error ? tot.error : 'reading the blocks of this link …'); }
  const x0 = tot.t0 - tot.step / 2, ser = [];
  const add = (st, nm, o) => ser.push({ y: st.arrays[nm], x0, dx: st.step, ...o });
  let note = '';
  if (S.view.pot === 'snr') {                                  // the Metrics card's SNR, exact, every 10 ms, with the current Parameters
    const set = forLink(S.settings, S.det.A, S.linkId);
    const sn = ensureSeries('snr', JSON.stringify(set), set);
    const vl = [{ x: S.tick, color: '#6a4ce2', dash: [] }];
    if (!sn.names.length) { sub.textContent = ''; return emptyChart(cv, sn.error ? sn.error : 'computing the SNR …'); }
    sub.textContent = (sn.status === 'running' ? `computing ${Math.round(sn.done / sn.n * 100)}% · ` : '') + (sn.error ? sn.error + ' · ' : '')
      + `link ${S.linkId} · SNR of the Metrics card (panel, current Parameters), every ${sn.step} ms · click to move the time`;
    return lines(cv, [{ y: sn.arrays.snr, x0: sn.t0 - sn.step / 2, dx: sn.step, color: '#191919', width: 2, name: 'SNR' }],
      { x: [T.start_ms, T.stop_ms], vlines: vl, pad: 4, xlabel: 'tick (ms)', ylabel: 'SNR (dB)', xname: 'tick', xunit: 'ms', xdigits: 0, ml: POT_ML });
  }
  if (CURVES[S.view.pot]) {                                     // stored with the run
    const c = CURVES[S.view.pot], cu = ensureSeries('curves', null), what = `link ${S.linkId} · ${c.note}`;
    if (!cu.names.length || cu.error) { sub.textContent = ''; return emptyChart(cv, cu.error || 'reading …'); }
    c.lines.forEach(([nm, color, name, k]) => add(cu, nm, { y: k ? cu.arrays[nm].map(v => v * k) : cu.arrays[nm], color, width: 1.6, name }));
    const all = ser.flatMap(s => [...s.y]).filter(isFinite), lo = Math.min(0, ...[Math.min(...sample(all))]), hi = Math.max(...sample(all));
    sub.replaceChildren(what, ...(c.lines.length > 1 ? c.lines.flatMap(([, color, name]) => [' · ', h('span', { style: { color, fontWeight: 600 } }, name)]) : []), ' · click to move the time');
    return lines(cv, ser, { x: [T.start_ms, T.stop_ms], vlines: [{ x: S.tick, color: '#6a4ce2', dash: [] }], ylim: all.length ? [c.signed ? lo - 2 : 0, hi * 1.08 + 1e-6] : [0, 1], xlabel: 'time (ms)', ylabel: c.unit, xname: 't', xunit: 'ms', xdigits: stepMs() < 1 ? 3 : 0, ml: POT_ML });
  }
  if (S.view.pot === 'cls') {
    ['los', 'specular', 'diffraction', 'transmission'].forEach(c => add(tot, c, { color: { los: CLASS_COLOR.los, specular: CLASS_COLOR.specular, diffraction: CLASS_COLOR.diffraction, transmission: '#9a55c9' }[c], width: 1.2, name: c === 'transmission' ? 'Transmission' : CLASS_NAME[c] }));
  } else {
    const ps = ensureSeries('paths', null);
    ps.names.forEach((nm, i) => { const m = ps.meta[i]; add(ps, nm, { color: PATH_COLORS[i % PATH_COLORS.length], width: 1.3, name: `${m.seq || 'LOS'} ${(m.objs || []).map(o => o.replace(/^campus-/, '')).join(' → ')}`.trim() }); });
    if (ps.status === 'running') note = ` · ranking paths (${ps.phase})`;
    if (ps.error) note = ' · ' + ps.error;
  }
  add(tot, 'strongest', { color: '#8a8a8a', width: 1.2, dash: [4, 3], name: 'strongest path' });
  add(tot, 'total', { color: '#191919', width: 2, name: 'total' });
  const p = S.pinned && S.pinned.ray && S.pinned.ray.chain != null ? S.pinned.ray : null;
  if (p) { const ss = ensureSeries('paths', [[p.pass, p.chain]]); if (ss.names.length) add(ss, ss.names[0], { color: '#6a4ce2', width: 2.4, name: 'pinned path' }); }
  const vl = [{ x: S.tick, color: '#6a4ce2', dash: [] }];
  const pt = S.resp.A && S.resp.A.track && S.resp.A.track.preview_tick;
  if (pt != null) vl.push({ x: pt, color: '#b9b9b9', dash: [2, 3] });
  sub.textContent = (tot.status === 'running' ? `reading blocks ${Math.round(tot.done / tot.n * 100)}% · ` : '') + `link ${S.linkId} · path gain, without diffuse · click to move the time${note}`;
  lines(cv, ser, { x: [T.start_ms, T.stop_ms], vlines: vl, range: 70, pad: 4, floorGaps: true, xlabel: 'tick (ms)', ylabel: 'dB', xname: 'tick', xunit: 'ms', xdigits: 0, ml: POT_ML });
}
function plotClick(plot) {
  const go = e => {
    if (!isTrack()) return;
    const cv = plot.querySelector('canvas'); if (!cv) return;
    const r = cv.getBoundingClientRect(), T = TR().time, w = r.width - POT_ML - POT_MR;
    setTick(T.start_ms + clamp((e.clientX - r.left - POT_ML) / w, 0, 1) * (T.stop_ms - T.start_ms));
  };
  plot.addEventListener('pointerdown', e => { if (e.target.tagName !== 'CANVAS' || e.button !== 0) return; e.target.setPointerCapture(e.pointerId); go(e);
    const cv = e.target; cv.onpointermove = ev => { if (!(ev.buttons & 1)) { cv.onpointermove = null; return; } go(ev); };
    for (const k of ['pointercancel', 'lostpointercapture']) cv.addEventListener(k, () => { cv.onpointermove = null; }, { once: true }); });
  plot.addEventListener('pointerup', e => { if (e.target.tagName === 'CANVAS') e.target.onpointermove = null; });
}

// The enlarged chart: its own controls, subtitle and plot, redrawn with the page.
function openModal(c) {
  S.modal = c;
  $('modalTitle').textContent = c.title;
  const ctl = $('modalCtl'); ctl.innerHTML = '';
  if (c.ctl) ctl.append(c.ctl());
  $('modal').hidden = false;
  $('modalPlot').innerHTML = '';
  requestAnimationFrame(drawModal);
}
function drawModal() { if (S.modal && S.resp.A && !$('modal').hidden) drawChart(S.modal.id, $('modalPlot'), $('modalSub')); }
function closeModal() {
  if ($('modal').hidden) return;
  $('modal').hidden = true; S.modal = null;
  for (const c of CHARTS) if (c.ctl) { const el = chartEls[c.id].ctl; el.firstChild.replaceWith(c.ctl()); }   // controls in step with the modal's
}

// ------------------------------------------------------------------------------------------- layers
function buildLayers() {
  const box = $('layers');
  const opt = (label, key, def) => h('div', { class: 'trow' }, label, toggle(def, v => {
    scene.setOpts({ [key]: v });
    if (key === 'showBeam' || key === 'showOther') {
      const l = currentLink();
      scene.setStations('A', S.det.A.stations, l.bs, S.resp.A && S.resp.A.resolved);
      if (S.resp.B) scene.setStations('B', S.det.B.stations, S.resp.B.link.bs, S.resp.B.resolved);
    }
  }));
  box.append(h('div', { class: 'label', style: { marginBottom: '4px' } }, 'Layers'), opt('All users', 'showUsers', true), opt('3 dB beam (element)', 'showBeam', true), opt('Other stations', 'showOther', true));
}

// ------------------------------------------------------------------------------------------- export
// Names and contents follow the responses on screen, not the selection that may already have moved on.
const base = id => (id || 'run').split('/').pop();
const stem = () => { const A = S.resp.A; return A ? `${base(A.run)}_link${A.link.id}${A.track ? '_t' + A.track.tick : ''}${S.resp.B ? '_vs_ref_' + base(S.resp.B.run) : ''}` : 'rt_viewer'; };
function exportScene() { download(stem() + '_scene.png', scene.screenshot()); }
function exportCharts() {
  const cards = [...document.querySelectorAll('#charts .chart:not([hidden])')];
  if (!cards.length) return;
  const W = 4, cw = cards[0].clientWidth, ch = cards[0].clientHeight, dpr = window.devicePixelRatio || 1;
  const out = document.createElement('canvas'); out.width = W * cw * dpr; out.height = Math.ceil(cards.length / W) * ch * dpr;
  const ctx = out.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, out.width, out.height); ctx.scale(dpr, dpr);
  cards.forEach((card, i) => {
    const x0 = (i % W) * cw, y0 = Math.floor(i / W) * ch, rc = card.getBoundingClientRect();
    ctx.font = '500 10px Inter, sans-serif'; ctx.fillStyle = '#5d5d5d'; ctx.fillText(card.querySelector('.label').textContent.toUpperCase(), x0 + 10, y0 + 18);
    ctx.font = '10px "JetBrains Mono", monospace'; ctx.fillStyle = '#9b9b9b'; ctx.fillText(card.querySelector('.sub-title').textContent, x0 + 10, y0 + 32);
    for (const cv of card.querySelectorAll('canvas')) { const r = cv.getBoundingClientRect(); ctx.drawImage(cv, x0 + r.left - rc.left, y0 + r.top - rc.top, r.width, r.height); }
  });
  download(stem() + '_views.png', out.toDataURL('image/png'));
}
function strip(r) {
  if (!r) return null;
  const o = {};
  for (const [k, v] of Object.entries(r)) if (!k.startsWith('_')) o[k] = v;
  o.spectra = {};
  for (const [k, sp] of Object.entries(r.spectra)) o.spectra[k] = { label: sp.label, edges: sp.edges, bins: sp.bins, classes: CLASSES, panel: Array.from(sp._panel), omni: Array.from(sp._omni), ...(sp.overflow ? { overflow: sp.overflow, tau0_ns: sp.tau0_ns } : {}) };
  o.note = 'Arrays in {dtype, shape, b64}: little-endian float32, complex values as trailing [re, im]. channel.H [frames, PRBs, ports] at channel.frame_times_s; channel.tf [times, PRBs]; H0 [RBGs, ports] at t = 0.';
  return o;
}
function exportJson() {
  if (!S.resp.A) return;
  const data = { exported: new Date().toISOString(), current: strip(S.resp.A), reference: strip(S.resp.B) };
  download(stem() + '.json', new Blob([JSON.stringify(data)], { type: 'application/json' }));
}
// CSV: every row names its side (current or reference), run and link; the settings of each side head the file.
function exportCsv() {
  const A = S.resp.A; if (!A) return;
  const q = v => v === null || v === undefined ? '' : typeof v === 'string' ? '"' + v.replace(/"/g, '""') + '"' : String(v);
  const line = a => a.map(q).join(',');
  const sides = runs().map(([k, r]) => [k === 'Ref' ? 'reference' : 'current', r]);
  const out = ['# settings', line(['side', 'run', 'link', 'settings_json'])];
  for (const [side, r] of sides) out.push(line([side, r.run, r.link.id, JSON.stringify(r.settings)]));
  out.push('', '# drawn paths', line(['side', 'run', 'link', 'pass', 'index', 'class', 'interactions', 'sequence', 'tau_ns', 'p_panel_db', 'p_omni_db', 'rel_db', 'aod_az_deg', 'aod_el_deg', 'aoa_az_deg', 'aoa_el_deg', 'doppler_hz']));
  for (const [side, r] of sides) for (const p of r.paths.rays) out.push(line([side, r.run, r.link.id, p.pass, p.i, CLASSES[p.cls], p.depth, seqText(p), p.tau_ns, p.p_panel_db, p.p_omni_db, p.rel_db, ...p.aod, ...p.aoa, p.fd_hz]));
  out.push('', '# panel metrics per frame', line(['side', 'run', 'link', 't_ms', 'panel_power_db', 'snr_db', 'et2_loss_db', 'spatial_pr']));
  for (const [side, r] of sides) r.resolved.times_s.forEach((t, i) => out.push(line([side, r.run, r.link.id, t * 1e3, ...['panel_power_db', 'snr_db', 'et2_loss_db', 'spatial_pr'].map(m => (r.metrics.panel[m] || [])[i])])));
  out.push('', '# omni metrics of the selection', line(['side', 'run', 'link', 'metric', 'value']));
  for (const [side, r] of sides) for (const [m, v] of Object.entries(r.metrics.omni || {})) out.push(line([side, r.run, r.link.id, m, v]));
  download(stem() + '.csv', new Blob([out.join('\n')], { type: 'text/csv' }));
}

init().catch(e => { console.error(e); showWarn([{ text: 'Start failed: ' + e.message }]); });
