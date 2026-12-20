// Page of tracked world runs (campus_rt.rt_run/4): time, link, paths at a tick, power over time, diffuse preview.
//
// One world window with every path tracked at 1 ms. The page asks the server for the world and the link's paths at a
// tick (/api/track/frame), for the preview paths with their interaction points (/api/track/preview, the preview nearest
// to the tick, since per-ms paths carry no points) and for the power of the link over the whole window
// (/api/track/series, read in the background and polled).
import * as THREE from 'three';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { $, h, esc, fmt, fmtInt, pct, decode, download, debounce, ACCENT } from './util.js';
import { lines, empty as emptyChart, attachHover } from './charts.js';
import { SceneView } from './scene3d.js';

// ------------------------------------------------------------------------------------------- constants
// Classes of a tracked path (track.py CLASSES) and the diffuse class of the preview; colours as in the main page.
const CLS = [
  { key: 'los', name: 'Line of sight', short: 'LOS', color: '#ec4647' },
  { key: 'specular', name: 'Specular', short: 'Specular', color: '#257de0' },
  { key: 'diffraction', name: 'Diffraction', short: 'Diffraction', color: '#f2a600' },
  { key: 'transmission', name: 'Transmission', short: 'Transm.', color: '#9a55c9' },
  { key: 'diffuse', name: 'Diffuse', short: 'Diffuse', color: '#00b894' },
];
const SEQ_NAME = 'R reflection · T transmission · D diffraction · S diffuse scattering';
const PATH_COLORS = ['#e4572e', '#17a398', '#7768ae', '#c9a227', '#3b7ddd'];
const INACTIVE = '#9b9b9b';
const AGENT_COLOR = { body: '#6f86a6', rider: '#6f86a6', cycle: '#4d4d4d', shell: '#8d939b', windows: '#a9c9dd', cabin: '#8d939b' };

// ------------------------------------------------------------------------------------------- state
const S = {
  runs: [], projects: [], runId: null, det: null, linkId: null, tick: 0,
  frame: null, pv: null, pvWait: null, inflight: false, dirty: false, gen: 0,
  filt: { bs: 'all' }, sel: null, hover: null, playing: false, rate: 100,
  disp: { agents: true, tracks: true, rays: true, inactive: true, n: 60, range: 40, diffPts: true, diffRays: false, rows: 100, thick: 1 },
  series: new Map(), strong: false, classes: true,
};
let scene, agentObjs = new Map(), partGeo = new Map(), trackLines = new Map(), trackGroup, agentGroup;
const lastRaySig = { v: '' };

async function getJson(url, opts) {
  const r = await fetch(url, opts);
  const j = await r.json().catch(() => ({ error: `${r.status} ${r.statusText}` }));
  if (!r.ok || j.error) { const e = new Error(j.error || `${r.status}`); e.status = r.status; throw e; }
  return j;
}
const get = url => getJson(url);
const post = (url, body) => getJson(url, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const clsOf = r => CLS[r.cls];
const objText = o => (o || []).map(n => n.replace(/^campus-/, '').replace(/_/g, ' ')).join(' → ');
const dbText = (v, d = 1) => (v === null || v === undefined) ? '—' : fmt(v, d);

function busy(on, text) { $('busy').hidden = !on; $('loadbar').hidden = !on; if (text) $('busyText').textContent = text; }
function showWarn(items) {
  const b = $('warnBox'); b.innerHTML = '';
  if (!items || !items.length) { b.hidden = true; return; }
  for (const w of items) b.append(h('div', { class: 'note warn' }, w));
  b.hidden = false;
}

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
function toggle(on, onChange) {
  const t = h('button', { class: 'toggle' + (on ? ' on' : '') });
  t.onclick = () => { t.classList.toggle('on'); onChange(t.classList.contains('on')); };
  return t;
}
function slider({ min, max, step, value, fmt: f = v => v, onInput }) {
  const inp = h('input', { type: 'range', min, max, step, value });
  const val = h('span', { class: 'val' }, f(value));
  const paint = () => inp.style.setProperty('--p', ((inp.value - inp.min) / (inp.max - inp.min) * 100) + '%');
  paint();
  inp.oninput = () => { paint(); val.textContent = f(+inp.value); onInput(+inp.value); };
  return [inp, val];
}
const prow = (label, ...ctl) => h('div', { class: 'prow' }, h('span', {}, label), h('div', { class: 'ctl' }, ...ctl));

// ------------------------------------------------------------------------------------------- start
async function init() {
  scene = new SceneView($('scene'), {
    onPickUser: u => selectUe(u.ue),
    onHover: sceneHover,
    onClickRay: () => {},
  });
  trackGroup = new THREE.Group(); agentGroup = new THREE.Group();
  scene.scene.add(trackGroup, agentGroup);
  attachHover($('powerPlot'), $('chartTip'));
  pills($('viewMode'), [['3d', '3D'], ['plan', 'Plan']], '3d', v => scene.setView(v));
  $('frameBtn').onclick = () => scene.frameLink();
  $('prevLink').onclick = () => stepLink(-1);
  $('nextLink').onclick = () => stepLink(1);
  $('play').onclick = togglePlay;
  $('expScene').onclick = () => download(`${stem()}_scene.png`, scene.screenshot());
  $('expJson').onclick = exportJson;
  document.querySelectorAll('.collapsible').forEach(el => el.onclick = () => { el.classList.toggle('closed'); $(el.dataset.target).hidden = el.classList.contains('closed'); });
  $('chkClasses').onchange = e => { S.classes = e.target.checked; drawPower(); };
  $('chkStrong').onchange = e => { S.strong = e.target.checked; if (S.strong) ensureSeries('paths', null); drawPower(); };
  $('tickIn').onchange = () => setTick(+$('tickIn').value);
  setupScrub(); setupSteps(); setupPowerClick();
  pills($('rate'), [[10, '10'], [100, '100'], [1000, '1k']], S.rate, v => { S.rate = +v; });
  document.addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    const big = e.ctrlKey || e.altKey ? 100 : e.shiftKey ? 10 : 1;
    if (e.key === 'ArrowRight') { setTick(S.tick + big); e.preventDefault(); }
    if (e.key === 'ArrowLeft') { setTick(S.tick - big); e.preventDefault(); }
    if (e.key === 'ArrowDown') { stepLink(1); e.preventDefault(); }
    if (e.key === 'ArrowUp') { stepLink(-1); e.preventDefault(); }
    if (e.key === ' ') { togglePlay(); e.preventDefault(); }
  });
  window.addEventListener('resize', debounce(() => drawPower(), 120));
  new ResizeObserver(() => drawPower()).observe($('powerPlot'));

  const r = await get('/api/runs');
  S.runs = r.runs; S.projects = r.projects;
  const url = new URLSearchParams(location.search);
  const want = url.get('run');
  const first = S.runs.find(x => x.id === want && x.track) || S.runs.find(x => x.track);
  if (want && S.runs.some(x => x.id === want && !x.track)) { location.replace(`/?run=${encodeURIComponent(want)}`); return; }
  fillSelects(first && first.id);
  if (!first) { showWarn(['No run of format campus_rt.rt_run/4 in the open projects.']); return; }
  await loadRun(first.id, url.get('link') ? +url.get('link') : null, url.get('tick') !== null ? +url.get('tick') : null);
}

function stem() { return (S.det ? S.det.summary.name : 'run') + `_link${S.linkId}_t${S.tick}`; }

// ------------------------------------------------------------------------------------------- projects and runs
function goRun(id) {
  const r = S.runs.find(x => x.id === id); if (!r) return;
  if (r.track) { if (id !== S.runId) loadRun(id, S.linkId, null); }
  else location.href = `/?run=${encodeURIComponent(id)}`;
}
function fillSelects(sel) {
  const ps = $('projSel'), A = $('runA');
  ps.innerHTML = '';
  for (const p of S.projects) ps.append(h('option', { value: p.key, title: p.path }, `${p.name} · ${p.runs} runs`));
  const cur = S.runs.find(r => r.id === sel);
  if (cur) ps.value = cur.project;
  ps.onchange = () => {
    const p = S.projects.find(x => x.key === ps.value);
    const mine = S.runs.filter(x => x.project === p.key);
    const r = mine.find(x => x.track) || mine.find(x => x.path === p.default_run) || mine[0];
    if (r) goRun(r.id);
  };
  A.innerHTML = '';
  const groups = {};
  const proj = cur && cur.project;
  for (const r of S.runs.filter(r => !proj || r.project === proj)) (groups[r.path.split('/').slice(0, -1).join('/')] ||= []).push(r);
  for (const [g, rs] of Object.entries(groups)) {
    const og = h('optgroup', { label: g });
    for (const r of rs) og.append(h('option', { value: r.id }, `${r.name} · ${r.links} links${r.track ? ' · tracked' : ''}`));
    A.append(og);
  }
  if (sel) A.value = sel;
  A.onchange = () => goRun(A.value);
}

async function loadRun(id, keepLink, tick) {
  const gen = ++S.gen;
  busy(true, 'loading run');
  let d;
  try { d = await get(`/api/track/run?id=${encodeURIComponent(id)}`); } catch (e) {
    if (gen === S.gen) { busy(false); showWarn([`Cannot open run ${id}: ${e.message}`]); }
    return;
  }
  if (gen !== S.gen) return;
  S.runId = id; S.det = d; S.pv = null; S.pvWait = null; S.frame = null; S.series = new Map(); S.sel = null; S.strong = false;
  $('chkStrong').checked = false;
  document.title = `RT viewer · ${d.summary.name}`;
  fillSelects(id);
  const T = d.time;
  S.tick = clamp(tick ?? T.start_ms, T.start_ms, T.stop_ms);
  $('tickIn').min = T.start_ms; $('tickIn').max = T.stop_ms;
  renderRunCard(d); buildLinkList(); buildDisplay(); buildScrubMarks();
  showWarn(d.complete ? (d.notes || []) : ['This run is not marked complete: ticks beyond the last written block have no paths.']);
  scene.loadScene(id, d.scene_files, f => f.replace(/\.ply$/, ''));
  buildTracks(); await buildAgents();
  const ids = d.links.map(l => l.id);
  S.linkId = ids.includes(keepLink) ? keepLink : ids[0];
  selectLink(S.linkId, true);
  busy(false);
}

// ------------------------------------------------------------------------------------------- left column
function renderRunCard(d) {
  const i = d.info, T = d.time, sy = d.info.system || {};
  const cnt = c => d.agents.filter(a => a.class === c).length;
  const kv = (k, v, mono) => [h('span', { class: 'k' }, k), h('span', { class: 'v' + (mono ? ' mono' : '') }, v)];
  $('runHead').textContent = d.summary.name;
  const body = $('runBody'); body.innerHTML = '';
  body.append(h('div', { class: 'run-note' }, i.note || ''), h('div', { class: 'kv' },
    ...kv('Window', `${T.start_ms}–${T.stop_ms} ms (${fmtInt(T.stop_ms - T.start_ms + 1)} ticks of 1 ms)`, true),
    ...kv('Blocks', `${T.block_ms} ms per file`, true),
    ...kv('Previews', `every ${T.preview_ms} ms`, true),
    ...kv('Stations', d.stations.map(s => s.name).join(' '), true),
    ...kv('UEs', `${d.ues.length}, ${d.links.length} links`, true),
    ...kv('Agents', `${cnt('pedestrian')} walking · ${cnt('standing')} standing · ${cnt('cyclist')} cyclists · ${cnt('car')} cars`),
    ...kv('Passes', `tracked per ms: ${d.passes.map(n => ['', 'first', 'diffuse', 'third'][n]).join(', ')}; diffuse: preview only`),
    ...kv('Carrier', `${fmt(d.summary.frequency_hz / 1e9, 2)} GHz`, true),
    ...kv('Scene', `${(i.scene || {}).version || ''} ${(i.scene || {}).detail || ''}`.trim() || '—', true),
    ...kv('Sionna RT', i.sionna_rt || '—', true),
    ...kv('Panel', sy.panel ? `${sy.panel.num_rows}×${sy.panel.num_cols} ${sy.panel.pattern}` : '—', true)));
}

function buildLinkList() {
  const d = S.det, st = ['all', ...d.stations.map(s => s.name)];
  pills($('fStation'), st.map(s => [s, s === 'all' ? 'All' : s]), S.filt.bs, v => { S.filt.bs = v; renderLinkList(); });
  renderLinkList();
}
const C0 = 299792458;
function filteredLinks() { return S.det.links.filter(l => S.filt.bs === 'all' || l.station === S.filt.bs); }
function renderLinkList() {
  const L = filteredLinks(), box = $('linkList');
  $('linkCount').textContent = `${L.length} / ${S.det.links.length}`;
  box.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (const l of L) {
    const row = h('div', { class: 'tk-lrow' + (l.id === S.linkId ? ' on' : ''), 'data-id': l.id, title: `link ${l.id} · station ${l.station} · UE ${l.ue}` },
      h('span', {}, l.id), h('span', {}, l.station), h('span', {}, l.ue), h('span', { class: 'r' }, fmt(l.tau_ref_s * C0, 0)));
    row.onclick = () => selectLink(l.id);
    frag.append(row);
  }
  box.append(frag);
  scrollToSelected();
}
function scrollToSelected() {
  const box = $('linkList'), on = box.querySelector('.tk-lrow.on'); if (!on) return;
  const top = on.offsetTop - box.offsetTop, bot = top + on.offsetHeight;
  if (top < box.scrollTop) box.scrollTop = top - 4; else if (bot > box.scrollTop + box.clientHeight) box.scrollTop = bot - box.clientHeight + 4;
}
function stepLink(k) {
  const L = filteredLinks(); if (!L.length) return;
  const i = L.findIndex(l => l.id === S.linkId);
  selectLink(L[(i + k + L.length) % L.length].id);
}

function buildDisplay() {
  const box = $('disp'), D = S.disp; box.innerHTML = '';
  const redraw = () => { lastRaySig.v = ''; drawRays(); applyTracks(); };
  const [clipI, clipV] = slider({ min: 2, max: 60, step: 1, value: 14, fmt: v => v + ' m', onInput: v => scene.setClip(v) });
  const [opI, opV] = slider({ min: 0.05, max: 1, step: 0.05, value: 0.85, fmt: v => v.toFixed(2), onInput: v => scene.setOpacity(v) });
  const [nI, nV] = slider({ min: 5, max: 500, step: 5, value: D.n, fmt: v => String(v), onInput: v => { D.n = v; redraw(); } });
  const [rI, rV] = slider({ min: 10, max: 90, step: 5, value: D.range, fmt: v => v + ' dB', onInput: v => { D.range = v; redraw(); } });
  const [tI, tV] = slider({ min: 0.5, max: 3, step: 0.1, value: D.thick, fmt: v => v.toFixed(1) + '×', onInput: v => { D.thick = v; redraw(); } });
  const rows = h('select', { class: 'select sm' }, ...[25, 50, 100, 300].map(n => h('option', { value: n }, n)));
  rows.value = D.rows; rows.onchange = () => { D.rows = +rows.value; request(); };
  box.append(
    h('div', { class: 'label', style: { margin: '0 0 4px' } }, 'World'),
    prow('Agents', toggle(D.agents, v => { D.agents = v; applyAgentsVisible(); })),
    prow('UE tracks', toggle(D.tracks, v => { D.tracks = v; applyTracks(); })),
    prow('Clip', clipI, clipV), prow('Opacity', opI, opV),
    h('div', { class: 'label', style: { margin: '8px 0 4px' } }, 'Paths (preview geometry)'),
    prow('Show paths', toggle(D.rays, v => { D.rays = v; redraw(); })),
    prow('Strongest', nI, nV), prow('Range', rI, rV), prow('Thickness', tI, tV),
    prow('Absent now', toggle(D.inactive, v => { D.inactive = v; redraw(); })),
    prow('Diffuse points', toggle(D.diffPts, v => { D.diffPts = v; redraw(); })),
    prow('Diffuse rays', toggle(D.diffRays, v => { D.diffRays = v; redraw(); })),
    prow('Table rows', rows));
  $('legend').innerHTML = '';
  const lg = h('div', { class: 'legend' });
  for (const c of CLS) lg.append(h('div', { class: 'li' }, h('span', { class: 'ln', style: { background: c.color } }), c.name));
  lg.append(h('div', { class: 'li' }, h('span', { class: 'ln', style: { background: INACTIVE, opacity: 0.5 } }), 'not present at this tick'));
  $('legend').append(lg);
}

// ------------------------------------------------------------------------------------------- scene: agents, tracks
function loadPly(url) {
  return new Promise(res => new PLYLoader().load(url, g => { g.computeVertexNormals(); res(g); }, undefined, () => res(null)));
}
async function buildAgents() {
  for (const g of agentObjs.values()) agentGroup.remove(g);
  agentObjs = new Map();
  const parts = [...new Set(S.det.agents.flatMap(a => a.parts))];
  for (const p of parts) if (!partGeo.has(S.runId + p)) partGeo.set(S.runId + p, await loadPly(`/api/track/mesh?run=${encodeURIComponent(S.runId)}&part=${encodeURIComponent(p)}`));
  for (const a of S.det.agents) {
    const g = new THREE.Group(); g.visible = false; g.userData = { agent: a };
    for (const p of a.parts) {
      const geo = partGeo.get(S.runId + p); if (!geo) continue;
      const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: AGENT_COLOR[p] || '#999999', flatShading: true }));
      m.userData = { part: p }; g.add(m);
    }
    agentObjs.set(a.id, g); agentGroup.add(g);
  }
  agentGroup.visible = S.disp.agents;
}
function applyAgentsVisible() { agentGroup.visible = S.disp.agents; scene.render(); }
function colourCarrier() {
  const ue = currentLink() && S.det.ues.find(u => u.id === currentLink().ue);
  for (const [id, g] of agentObjs) for (const m of g.children) {
    const carrier = ue && ue.agent === id;
    m.material.color.set(carrier ? ACCENT : (AGENT_COLOR[m.userData.part] || '#999999'));
  }
}

function buildTracks() {
  for (const l of trackLines.values()) { trackGroup.remove(l); l.geometry.dispose(); l.material.dispose(); }
  trackLines = new Map();
  for (const [ue, pts] of Object.entries(S.det.ue_tracks)) {
    if (pts.length < 2) continue;
    const geo = new THREE.BufferGeometry().setFromPoints(pts.map(p => new THREE.Vector3(p[0], p[1], 0.15)));
    const ln = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0x7a7a7a, transparent: true, opacity: 0.5 }));
    trackLines.set(+ue, ln); trackGroup.add(ln);
  }
  applyTracks();
}
function applyTracks() {
  const sel = currentLink() ? currentLink().ue : null;
  trackGroup.visible = S.disp.tracks;
  for (const [ue, ln] of trackLines) {
    const on = ue === sel;
    ln.material.color.set(on ? ACCENT : 0x7a7a7a); ln.material.opacity = on ? 0.95 : 0.4; ln.renderOrder = on ? 3 : 1;
  }
  scene.render();
}

function sceneHover(hit, x, y) {
  const tip = $('sceneTip');
  if (!hit || hit.kind !== 'user') { tip.hidden = true; return; }
  const l = S.det.links.find(k => k.ue === hit.link.ue && k.station === (currentLink() || {}).station);
  tip.innerHTML = `<div class="t">UE ${hit.link.ue}</div><div class="mono">${l ? `link ${l.id}` : ''}</div>`;
  tip.hidden = false; tip.style.left = (x + 14) + 'px'; tip.style.top = (y - 34) + 'px';
}

// ------------------------------------------------------------------------------------------- selecting
function currentLink() { return S.det && S.det.links.find(l => l.id === S.linkId); }
function selectUe(ue) {
  const st = (currentLink() || {}).station;
  const l = S.det.links.find(k => k.ue === ue && k.station === st) || S.det.links.find(k => k.ue === ue);
  if (l) selectLink(l.id);
}
function selectLink(id, reframe = false) {
  const prev = currentLink();
  S.linkId = id;
  const l = currentLink(); if (!l) return;
  for (const r of $('linkList').children) r.classList.toggle('on', +r.dataset.id === id);
  scrollToSelected();
  S.pv = null; S.pvWait = null; S.frame = null; S.sel = null; lastRaySig.v = '';
  scene.setStations('A', S.det.stations, l.station, null);
  placeUe(null);
  S.needFrame = reframe || !prev || prev.station !== l.station;      // frame the link once its user has a position
  colourCarrier(); applyTracks();
  $('linkHead').textContent = `${l.id} · ${l.station} → UE ${l.ue}`;
  $('heroLabel').textContent = `Link ${l.id} · total power`;
  updateUrl();
  ensureSeries('total', null);
  request();
}
function updateUrl() {
  history.replaceState(null, '', `?run=${encodeURIComponent(S.runId)}&link=${S.linkId}&tick=${S.tick}`);
}

// ------------------------------------------------------------------------------------------- time
function setTick(t, fromScrub = false) {
  if (!S.det) return;
  const T = S.det.time;
  t = clamp(Math.round(+t), T.start_ms, T.stop_ms);
  if (!isFinite(t)) return;
  S.tick = t;
  paintTime();
  request();
}
function paintTime() {
  const T = S.det.time, f = (S.tick - T.start_ms) / Math.max(1, T.stop_ms - T.start_ms);
  $('scrubKnob').style.left = (f * 100) + '%';
  $('tlNow').textContent = `t = ${S.tick} ms`;
  $('tickIn').value = S.tick;
  drawPower();
}
function setupScrub() {
  const sc = $('scrub');
  const go = e => {
    const r = sc.getBoundingClientRect(), T = S.det.time;
    setTick(T.start_ms + clamp((e.clientX - r.left) / r.width, 0, 1) * (T.stop_ms - T.start_ms), true);
  };
  sc.addEventListener('pointerdown', e => { if (!S.det) return; sc.setPointerCapture(e.pointerId); go(e); sc.onpointermove = go; });
  sc.addEventListener('pointerup', () => { sc.onpointermove = null; });
}
function buildScrubMarks() {
  const T = S.det.time, span = T.stop_ms - T.start_ms || 1;
  const ticks = $('scrubTicks'); ticks.innerHTML = '';
  const n = Math.floor(span / T.preview_ms) + 1;
  if (n <= 400) for (let t = T.start_ms; t <= T.stop_ms; t += T.preview_ms) ticks.append(h('i', { style: { left: ((t - T.start_ms) / span * 100) + '%' } }));
  const lab = $('tlLabels'); lab.innerHTML = '';
  for (let k = 0; k <= 4; k++) lab.append(h('span', { style: { left: (k * 25) + '%' } }, Math.round(T.start_ms + span * k / 4)));
  $('tlRange').textContent = `${T.start_ms}–${T.stop_ms} ms`;
  $('tlNote').textContent = `ticks mark the previews (every ${T.preview_ms} ms)`;
  paintTime();
}
function setupSteps() {
  const box = $('steps');
  for (const k of [-100, -10, -1, 1, 10, 100]) {
    const b = h('button', { title: `${k > 0 ? '+' : '−'}${Math.abs(k)} ms` }, (k > 0 ? '+' : '−') + Math.abs(k));
    b.onclick = () => setTick(S.tick + k);
    box.append(b);
  }
}
let playRaf = null;
function togglePlay() {
  if (!S.det) return;
  S.playing = !S.playing;
  $('playIcon').innerHTML = S.playing ? '<path d="M4.5 3.5h2.5v9H4.5zM9 3.5h2.5v9H9z" fill="currentColor"/>' : '<path d="M5 3.5v9l7.5-4.5z" fill="currentColor"/>';
  if (!S.playing) { cancelAnimationFrame(playRaf); return; }
  let last = performance.now(), acc = 0;
  const step = now => {
    if (!S.playing) return;
    acc += (now - last) / 1000 * S.rate; last = now;
    if (!S.inflight && acc >= 1) {                           // the next tick once the last one has arrived
      const T = S.det.time;
      let t = S.tick + Math.floor(acc); acc -= Math.floor(acc);
      if (t > T.stop_ms) t = T.start_ms;
      setTick(t);
    } else if (S.inflight) acc = Math.min(acc, 50);
    playRaf = requestAnimationFrame(step);
  };
  playRaf = requestAnimationFrame(step);
}

// ------------------------------------------------------------------------------------------- frames
function request() {
  if (!S.det || S.linkId === null) return;
  if (S.inflight) { S.dirty = true; return; }
  S.inflight = true; S.dirty = false;
  const run = S.runId, tick = S.tick, link = S.linkId, gen = S.gen;
  post('/api/track/frame', { run, tick, link, top: S.disp.rows }).then(f => {
    if (gen === S.gen && link === S.linkId) { S.frame = f; applyFrame(f); }
  }).catch(e => { if (gen === S.gen) showWarn([`Cannot read tick ${tick}: ${e.message}`]); }).finally(() => {
    S.inflight = false;
    if (S.dirty || (gen === S.gen && S.tick !== tick)) request();
  });
}

function placeUe(f) {
  const l = currentLink(); if (!l) return;
  const st = S.det.stations.find(s => s.name === l.station);
  let pos = null, ort = [0, 0, 0];
  if (f) { const k = f.ues.id.indexOf(l.ue); if (k >= 0) { pos = f.ues.pos[k]; ort = f.ues.ort[k]; } }
  if (!pos) pos = S.lastUe || st.position;
  S.lastUe = pos;
  scene.setLink('A', { position: pos, ue_orientation: ort }, st, null, 0);
}

function applyFrame(f) {
  // agents
  const shown = new Set(f.agents.id);
  for (const [id, g] of agentObjs) if (!shown.has(id)) g.visible = false;
  f.agents.id.forEach((id, i) => {
    const g = agentObjs.get(id); if (!g) return;
    g.visible = true; g.position.set(f.agents.x[i], f.agents.y[i], 0); g.rotation.z = f.agents.yaw[i];
  });
  // UEs
  const sel = (currentLink() || {}).ue;
  scene.setUsers(f.ues.id.map((id, i) => ({ id, ue: id, position: f.ues.pos[i], los: id === sel })));
  placeUe(f);
  if (S.needFrame) { S.needFrame = false; scene.frameLink(); }
  scene.render();
  $('tickIn').value = f.tick;
  if (f.link) {
    renderHero(f); renderLinkInfo(f); renderPaths(f);
    const L = f.link;
    if (!S.pv || S.pv.link !== L.id || S.pv.tick !== L.preview_tick) loadPreview(L);
    else drawRays();
  }
  updateUrl();
}

async function loadPreview(L) {
  const key = `${L.id}:${L.preview_tick}`;
  if (S.pvWait === key) return;
  S.pvWait = key;
  const gen = S.gen, link = L.id;
  try {
    const pv = await post('/api/track/preview', { run: S.runId, link: L.id, tick: S.tick });
    if (gen !== S.gen || link !== S.linkId) return;
    pv.map = new Map(pv.paths.map((p, i) => [`${p.n}:${p.chain}`, i]));
    S.pv = pv; lastRaySig.v = '';
    drawRays(); renderDiffuse(); if (S.frame) { renderLinkInfo(S.frame); }
  } catch (e) { showWarn([`Cannot read the preview at ${S.tick} ms: ${e.message}`]); }
  finally { if (S.pvWait === key) S.pvWait = null; }
}

// ------------------------------------------------------------------------------------------- panels
function renderHero(f) {
  const L = f.link;
  $('heroNum').textContent = dbText(L.total_db);
  $('heroSub').textContent = `${fmtInt(L.n_paths)} paths · tick ${f.tick} ms`;
  $('heroRead').innerHTML = CLS.slice(0, 4).map((c, k) => L.class_db[k] === null ? '' :
    `<span style="color:${c.color}">●</span> ${c.short} <b>${fmt(L.class_db[k], 1)}</b>`).filter(Boolean).join('<br>');
}

function renderLinkInfo(f) {
  const L = f.link, l = currentLink(), st = S.det.stations.find(s => s.name === l.station);
  const k = f.ues.id.indexOf(l.ue);
  const d = k >= 0 ? Math.hypot(...f.ues.pos[k].map((v, i) => v - st.position[i])) : null;
  const body = $('linkBody'); body.innerHTML = '';
  const dist = L.preview_distance_ms;
  const where = dist === 0 ? 'at this tick' : `${Math.abs(dist)} ms ${dist < 0 ? 'before' : 'after'} this tick`;
  const withGeom = S.pv && S.pv.link === L.id && S.pv.tick === L.preview_tick;
  body.append(
    h('div', { class: 'tk-big' }, dbText(L.total_db), h('small', {}, `dB total power · ${fmtInt(L.n_paths)} paths`)),
    h('div', { class: 'tk-sum' }, ...CLS.slice(0, 4).map((c, i) => h('span', { class: 'chip', title: c.name },
      h('span', { class: 'sw', style: { background: c.color } }), c.short, ' ', h('b', {}, L.class_db[i] === null ? '—' : fmt(L.class_db[i], 1))))),
    h('div', { class: 'kv', style: { marginTop: '6px' } },
      h('span', { class: 'k' }, 'Distance'), h('span', { class: 'v mono' }, d === null ? '—' : `${fmt(d, 1)} m (3D, at this tick)`),
      h('span', { class: 'k' }, 'Delay ref.'), h('span', { class: 'v mono' }, `${fmt(l.tau_ref_s * 1e9, 1)} ns`)),
    h('div', { class: 'tk-pv', html: `Geometry from the preview at <b>${L.preview_tick} ms</b> (${where}); per-ms paths carry no interaction points. `
      + `${L.in_preview} of the ${L.shown} rows below have geometry${withGeom ? '' : ' (loading)'}.` }));
}

function renderPaths(f) {
  const L = f.link, body = $('pathBody');
  $('pathHead').textContent = `${L.shown} strongest of ${fmtInt(L.n_paths)}`;
  const wrap = body.querySelector('.ptable-wrap');
  const top = wrap ? wrap.scrollTop : 0;
  const rows = L.rows.map(r => {
    const c = clsOf(r), key = `${r.n}:${r.chain}`;
    return `<tr class="prow2${S.sel === key ? ' sel' : ''}" data-key="${key}" data-geom="${r.geom ? 1 : 0}">`
      + `<td title="${r.geom ? 'drawn from the preview' : 'not in the preview: no geometry'}"><span class="geo${r.geom ? '' : ' n'}"></span></td>`
      + `<td><span class="cls"><i style="background:${c.color}"></i>${esc(c.short)}</span></td>`
      + `<td title="${esc(SEQ_NAME)}"><span class="seq">${r.order}${r.seq ? ' ' + esc(r.seq) : ''}</span></td>`
      + `<td class="objs" title="${esc(objText(r.objs))}">${esc(objText(r.objs)) || '—'}</td>`
      + `<td class="r">${fmt(r.p_db, 1)}</td><td class="r">${fmt(r.tau_ns, 1)}</td><td class="r">${fmt(r.fd_hz, 1)}</td></tr>`;
  }).join('');
  body.innerHTML = `<div class="ptable-wrap"><table class="ptable"><colgroup><col style="width:22px"><col style="width:84px"><col style="width:44px"><col><col style="width:44px"><col style="width:62px"><col style="width:58px"></colgroup><thead><tr><th title="geometry from the preview"></th><th>Class</th><th title="${esc(SEQ_NAME)}">Order</th><th>Objects</th>`
    + `<th class="r">P dB</th><th class="r" title="delay">Delay ns</th><th class="r" title="Doppler shift">Doppler</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  const w2 = body.querySelector('.ptable-wrap'); w2.scrollTop = top;
  const tb = body.querySelector('tbody');
  tb.onmouseover = e => { const tr = e.target.closest('tr'); hoverPath(tr ? tr.dataset.key : null); };
  tb.onmouseleave = () => hoverPath(null);
  tb.onclick = e => { const tr = e.target.closest('tr'); if (tr) pickPath(tr.dataset.key); };
}

function renderDiffuse() {
  const pv = S.pv, body = $('diffBody'); if (!pv) return;
  const D = pv.diffuse;
  $('diffHead').textContent = `preview ${pv.tick} ms`;
  const top = D.paths.slice(0, 8).map(p => `<tr><td><span class="seq">${p.seq.split(' ').length} ${esc(p.seq)}</span></td><td class="objs" title="${esc(objText(p.objs))}">${esc(objText(p.objs)) || '—'}</td>`
    + `<td class="r">${fmt(p.p_db, 1)}</td><td class="r">${fmt(p.tau_ns, 1)}</td></tr>`).join('');
  body.innerHTML = '';
  body.append(
    h('div', { class: 'note', style: { marginTop: 0 } }, 'Per-ms diffuse paths are not stored. The preview keeps the strongest ones at its own tick; they are not part of the total power above.'),
    h('div', { class: 'kv', style: { marginTop: '6px' } },
      h('span', { class: 'k' }, 'Kept paths'), h('span', { class: 'v mono' }, fmtInt(D.n)),
      h('span', { class: 'k' }, 'Kept share'), h('span', { class: 'v mono' }, D.kept_share === null ? '—' : `${pct(D.kept_share, 1)} of the diffuse power`),
      h('span', { class: 'k' }, 'Kept power'), h('span', { class: 'v mono' }, `${dbText(D.p_db)} dB (V transmit, both receive ports)`)));
  if (top) body.append(h('div', { class: 'ptable-wrap', style: { maxHeight: '170px' }, html:
    `<table class="ptable small"><colgroup><col style="width:44px"><col><col style="width:48px"><col style="width:56px"></colgroup><thead><tr><th>Order</th><th>Objects</th><th class="r">P dB</th><th class="r">Delay ns</th></tr></thead><tbody>${top}</tbody></table>` }));
}

// ------------------------------------------------------------------------------------------- rays in the scene
function clearGroup(g) {
  for (const c of [...g.children]) {
    c.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => m.dispose()); });
    g.remove(c);
  }
}
function segs(pts) {
  const out = [];
  for (let q = 0; q + 5 < pts.length; q += 3) out.push(pts[q], pts[q + 1], pts[q + 2], pts[q + 3], pts[q + 4], pts[q + 5]);
  return out;
}
function addLines(group, pos, color, width, opacity, order) {
  if (!pos.length) return;
  const geo = new LineSegmentsGeometry(); geo.setPositions(pos);
  const mat = new LineMaterial({ color: new THREE.Color(color), linewidth: width, worldUnits: false, transparent: true, opacity, depthTest: true, depthWrite: false });
  mat.resolution.set(scene.el.clientWidth, scene.el.clientHeight);
  const ls = new LineSegments2(geo, mat); ls.userData = { seg: [] }; ls.renderOrder = order; group.add(ls);
}

function drawRays() {
  const f = S.frame, pv = S.pv, g = scene.groups.A;
  if (!f || !f.link || !pv || pv.link !== f.link.id) { clearGroup(g); lastRaySig.v = ''; scene.render(); return; }
  if (pv.tick !== f.link.preview_tick) return;                 // the preview of this tick is on its way
  const D = S.disp, now = f.link.now_db;
  const active = pv.paths.map((p, i) => now[i] !== null && now[i] !== undefined);
  const sig = [pv.link, pv.tick, D.rays, D.n, D.range, D.thick, D.inactive, D.diffPts, D.diffRays, S.det.ue_tracks ? 1 : 0,
    active.slice(0, Math.min(active.length, 500)).map(a => a ? 1 : 0).join('')].join('|');
  if (sig === lastRaySig.v) return;
  lastRaySig.v = sig;
  clearGroup(g);
  const NB = 5;
  if (D.rays && pv.paths.length) {
    const top = pv.paths[0].p_db ?? 0;
    const bins = new Map(), off = [];
    pv.paths.slice(0, D.n).forEach((p, i) => {
      if (p.p_db === null || p.p_db < top - D.range) return;
      if (!active[i]) { if (D.inactive) off.push(...segs(p.pts)); return; }
      const lvl = clamp(Math.floor((1 - (top - p.p_db) / D.range) * NB), 0, NB - 1);
      const key = p.cls + '|' + lvl;
      if (!bins.has(key)) bins.set(key, []);
      bins.get(key).push(...segs(p.pts));
    });
    addLines(g, off, INACTIVE, 0.9 * D.thick, 0.28, 4);
    for (const [key, pos] of [...bins].sort((a, b) => a[0].split('|')[1] - b[0].split('|')[1])) {
      const [cls, lvl] = key.split('|').map(Number);
      addLines(g, pos, CLS[cls].color, (0.9 + 1.5 * lvl / (NB - 1)) * D.thick, 0.35 + 0.6 * lvl / (NB - 1), 5 + lvl);
    }
  }
  const dp = pv.diffuse.paths;
  if (D.diffRays && dp.length) {
    const pos = []; dp.forEach(p => pos.push(...segs(p.pts)));
    addLines(g, pos, CLS[4].color, 0.8 * D.thick, 0.2, 3);
  }
  if (D.diffPts && dp.length) {
    const pts = []; dp.forEach(p => { for (let q = 3; q + 3 < p.pts.length; q += 3) pts.push(p.pts[q], p.pts[q + 1], p.pts[q + 2]); });
    if (pts.length) {
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const m = new THREE.Points(geo, new THREE.PointsMaterial({ size: 4, sizeAttenuation: false, color: new THREE.Color(CLS[4].color), transparent: true, opacity: 0.7, depthWrite: false }));
      m.renderOrder = 4; g.add(m);
    }
  }
  // the ray ends where the user was at the preview tick; mark that spot when the user has moved
  const k = f.ues.id.indexOf(currentLink().ue);
  if (k >= 0 && pv.tick !== f.tick) {
    const u = f.ues.pos[k], q = pv.ue_at_preview;
    if (Math.hypot(u[0] - q[0], u[1] - q[1], u[2] - q[2]) > 0.25) {
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.75, 24), new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false }));
      ring.position.set(q[0], q[1], q[2]); ring.rotation.x = 0; ring.renderOrder = 6; g.add(ring);
    }
  }
  scene.render();
  highlight(S.hover || S.sel);
}

function highlight(key) {
  const g = scene.groups.hl; clearGroup(g);
  const pv = S.pv, i = pv && key ? pv.map.get(key) : undefined;
  if (i !== undefined) {
    const p = pv.paths[i], pos = segs(p.pts);
    addLines(g, pos, '#191919', 5, 0.9, 20);
    addLines(g, pos, CLS[p.cls].color, 2.2, 1, 21);
  }
  scene.render();
}
function hoverPath(key) { S.hover = key; highlight(key || S.sel); }
function pickPath(key) {
  S.sel = S.sel === key ? null : key;
  for (const tr of $('pathBody').querySelectorAll('tr.prow2')) tr.classList.toggle('sel', tr.dataset.key === S.sel);
  highlight(S.hover || S.sel);
  if (S.sel) { const [n, c] = S.sel.split(':').map(Number); ensureSeries('paths', [[n, c]]); }
  drawPower();
}

// ------------------------------------------------------------------------------------------- power over time
function seriesKey(kind, keys) { return `${S.runId}|${S.linkId}|${kind}|${keys ? JSON.stringify(keys) : ''}`; }
function ensureSeries(kind, keys) {
  const key = seriesKey(kind, keys);
  if (S.series.has(key)) return S.series.get(key);
  const T = S.det.time, n = T.stop_ms - T.start_ms + 1;
  const st = { key, kind, keys, n, t0: T.start_ms, arrays: {}, names: [], meta: [], done: 0, status: 'running', phase: '', error: null, link: S.linkId, run: S.runId };
  S.series.set(key, st);
  pollSeries(st);
  return st;
}
async function pollSeries(st) {
  if (st.run !== S.runId) return;
  try {
    const d = await post('/api/track/series', { run: st.run, link: st.link, kind: st.kind, keys: st.keys, from: st.done });
    if (st.run !== S.runId || S.series.get(st.key) !== st) return;
    st.status = d.status; st.phase = d.phase; st.error = d.error; st.meta = d.meta; st.names = d.names;
    for (const nm of d.names) if (!st.arrays[nm]) st.arrays[nm] = new Float32Array(st.n).fill(NaN);
    for (const [nm, o] of Object.entries(d.series)) { const v = decode(o); st.arrays[nm].set(v, d.from); }
    st.done = d.done;
    drawPower();
    if (d.status === 'running') setTimeout(() => pollSeries(st), 350);
  } catch (e) {
    st.status = 'error'; st.error = e.message; drawPower();
  }
}

const POWER_ML = 42, POWER_MR = 10;
let powerRaf = 0;
function drawPower() {                                       // one redraw per animation frame
  if (powerRaf) return;
  powerRaf = requestAnimationFrame(() => { powerRaf = 0; paintPower(); });
}
function paintPower() {
  if (!S.det) return;
  const cv = $('powerCanvas'), T = S.det.time;
  const tot = S.series.get(seriesKey('total', null));
  const head = $('powerHead');
  if (!tot || !tot.names.length) { emptyChart(cv, tot && tot.error ? tot.error : 'reading the blocks of this link …'); head.textContent = ''; return; }
  const ser = [];
  const x0 = tot.t0 - 0.5;
  const add = (st, nm, o) => ser.push({ y: st.arrays[nm], x0, dx: 1, ...o });
  if (S.classes) CLS.slice(0, 4).forEach((c, i) => add(tot, c.key, { color: c.color, width: 1.2, name: c.name }));
  add(tot, 'strongest', { color: '#8a8a8a', width: 1.2, dash: [4, 3], name: 'strongest path' });
  add(tot, 'total', { color: '#191919', width: 2, name: 'total' });
  let note = '';
  if (S.strong) {
    const ps = ensureSeries('paths', null);
    if (ps.status === 'error') note = ' · ' + ps.error;
    ps.names.forEach((nm, i) => { const m = ps.meta[i]; add(ps, nm, { color: PATH_COLORS[i % PATH_COLORS.length], width: 1.3, name: `${CLS[m.cls].short} ${m.seq || ''} ${objText(m.objs)}`.trim() }); });
    if (ps.status === 'running') note = ` · ranking paths (${ps.phase})`;
  }
  if (S.sel) {
    const [n, c] = S.sel.split(':').map(Number);
    const ss = S.series.get(seriesKey('paths', [[n, c]]));
    if (ss && ss.names.length) add(ss, ss.names[0], { color: ACCENT, width: 2.4, name: 'selected path' });
  }
  const vl = [{ x: S.tick, color: ACCENT, dash: [] }];
  if (S.pv) vl.push({ x: S.pv.tick, color: '#b9b9b9', dash: [2, 3] });
  lines(cv, ser, { x: [T.start_ms, T.stop_ms], vlines: vl, range: 70, pad: 4, floorGaps: true, xlabel: 'tick (ms)', ylabel: 'dB', xname: 'tick', xunit: 'ms', xdigits: 0, ml: POWER_ML });
  head.textContent = tot.status === 'running' ? `reading blocks ${Math.round(tot.done / tot.n * 100)}%${note}` : `${fmtInt(tot.n)} ticks${note}`;
}
function setupPowerClick() {
  const cv = $('powerCanvas');
  const go = e => {
    if (!S.det) return;
    const r = cv.getBoundingClientRect(), T = S.det.time, w = r.width - POWER_ML - POWER_MR;
    const f = clamp((e.clientX - r.left - POWER_ML) / w, 0, 1);
    setTick(T.start_ms + f * (T.stop_ms - T.start_ms));
  };
  cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); go(e); cv.onpointermove = go; });
  cv.addEventListener('pointerup', () => { cv.onpointermove = null; });
}

// ------------------------------------------------------------------------------------------- export
function exportJson() {
  if (!S.frame || !S.frame.link) return;
  const blob = new Blob([JSON.stringify({ run: S.runId, tick: S.tick, link: S.frame.link, preview_tick: S.pv && S.pv.tick }, null, 1)], { type: 'application/json' });
  download(stem() + '.json', blob);
}

init();
