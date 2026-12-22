// RT viewer: the start of the page, its views (Explore, Simulation, Export) and opening a run.
//
// Every response (current A, reference B) is drawn with its own settings: its frame times, ports, frequency grid,
// markers and station. The reference frame shown is the one at the same physical time as the current frame.
import { $, debounce } from './util.js';
import { pills } from './controls.js';
import { attachHover } from './charts.js';
import { clone, get, getJson, isTrack, PARAM_KEYS, postJson, S, scene, setScene, snap, stepMs } from './state.js';
import { SceneView } from './scene3d.js';
import { buildDrawControls, buildLayers, renderRunCard, sceneHover, setBasisPills } from './cards.js';
import { buildCharts, closeModal, drawModal, renderCharts } from './channelviews.js';
import { drawWorld, hideExport, initExportView, showExport, toggleUser } from './exportview.js';
import { buildLinkFilters, renderLinkList, selectLink, selectPath, stepLink } from './links.js';
import { hideBench, initBench, showBench } from './bench.js';
import { drawPot } from './overtime.js';
import { closeOverview, initOverview, openOverview, overviewOpen } from './overview.js';
import { buildParams } from './params.js';
import { fillRunSelects, reloadRuns, setupProjects } from './projectmenu.js';
import { applyCompare, clearRef, renderRefChip, saveRef, setupSplit } from './reference.js';
import { busy, refresh, showWarn } from './request.js';
import { exportCharts, exportCsv, exportJson, exportScene } from './saveview.js';
import { renderTrackTimeline, setRatePills, setTick, setupSceneResize, setupScrub, togglePlay, trackReadout } from './timeline.js';
import { applyTracks, buildAgents, buildTracks, clearWorld, colourCarrier, fetchWorld, initWorld, setTrackMode, trackGroup } from './world.js';
import { onTheme, toggleTheme } from './theme.js';

// ------------------------------------------------------------------------------------------- start
async function init() {
  setScene(new SceneView($('scene'), {
    onPickUser: l => S.mode === 'export' ? toggleUser(l) : selectLink(l.id, false, true),          // a click in the scene keeps the view
    onHover: (hit, x, y) => sceneHover(hit, x, y),
    onClickRay: selectPath,
  }));
  initWorld();
  const openAt = (link, tick) => { setMode('explore'); if (isTrack()) S.tick = snap(tick); selectLink(link, true); if (isTrack()) { trackReadout(); drawPot(); } };
  const page = { open: openAt, getRun: () => (S.runA && S.det.A ? { id: S.runA, det: S.det.A } : null), getSettings: () => S.settings, getLink: () => S.linkId, getTick: () => S.tick, setTick, getJson, postJson, scene, openProject: openProjectIn };
  initOverview(page); initExportView(page); initBench(page);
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
  $('unpin').onclick = () => selectPath(null);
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
  $('themeBtn').onclick = toggleTheme;
  onTheme(() => { scene.retheme(); if (!S.runA) return; applyTracks(); colourCarrier(); refresh(); if (S.mode !== 'explore') setMode(S.mode); });
  $('expScene').onclick = exportScene;
  $('expCharts').onclick = exportCharts;
  $('expJson').onclick = exportJson;
  $('expCsv').onclick = exportCsv;
  $('modalClose').onclick = closeModal;
  $('modal').onclick = e => { if (e.target === $('modal')) closeModal(); };
  document.querySelectorAll('.collapsible').forEach(el => el.onclick = () => { el.classList.toggle('closed'); $(el.dataset.target).hidden = el.classList.contains('closed'); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { closeModal(); closeOverview(); }
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName) || S.mode === 'simulation' || overviewOpen() || !S.det.A) return;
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
  const view = { export: 'export', simulation: 'simulation', new: 'simulation' }[url.get('view')] || 'explore';       // new: addresses before v2
  setMode(view);
  if (url.get('view') === 'overview') openOverview();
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
// Explore: one link in detail. Export: the whole run on the plan, with the same scene and timeline. Simulation: prepare the next run.
export function setMode(m) {
  const was = S.mode; S.mode = m;
  pills($('pageMode'), [['explore', 'Explore'], ['simulation', 'Simulation'], ['export', 'Export']], m, setMode);
  document.body.dataset.view = m;
  $('app').hidden = m === 'simulation'; $('benchPage').hidden = m !== 'simulation'; closeOverview();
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
  if (m === 'simulation') showBench($('benchPage')); else if (was === 'simulation') hideBench();
  updateUrl();
}

function frameRun() {
  const d = S.det.A;
  scene.frameAll([...d.stations.map(s => s.position), ...(d.track ? d.links.flatMap(l => d.track.ue_tracks[l.ue] || []) : d.links.map(l => l.position))]);
}

// ------------------------------------------------------------------------------------------- reference
async function runDetails(id, fresh = false) {
  if (fresh || !S.detCache[id]) S.detCache[id] = await get(`/api/run?id=${encodeURIComponent(id)}`);
  return S.detCache[id];
}

// ------------------------------------------------------------------------------------------- runs
// The material of a mesh file: that of the object it is named after.
function materialOfFile(d, file) {
  const stem = file.replace(/\.ply$/, ''), m = d.materials.find(m => m.objects.some(o => o.name.endsWith(stem)));
  return m ? m.key : stem;
}

// Open the default run of a project in one of the views, reading the list again if it is new.
async function openProjectIn(key, view) {
  if (!S.projects.some(p => p.key === key)) await reloadRuns();
  const p = S.projects.find(x => x.key === key), run = S.runs.find(r => r.project === key && r.path === (p && p.default_run)) || S.runs.find(r => r.project === key);
  if (!run) return;
  fillRunSelects(run.id); setMode(view === 'export' ? 'export' : 'explore'); await loadRun(run.id, null);
  if (view === 'overview') openOverview();
}

// A newer call supersedes an older one: its result is dropped, and the scene keeps the newest buildings only.
export async function loadRun(id, keepLink, tick = null) {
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
  scene.loadScene(d.scene_files.map(f => ({ url: `/api/scene?run=${encodeURIComponent(id)}&file=${encodeURIComponent(f)}`, key: materialOfFile(d, f) })));
  if (d.track) { buildTracks(d); buildAgents(d); scene.setUsers([]); } else { clearWorld(); scene.setUsers(d.links); }
  const ids = d.links.map(l => l.id);
  S.linkId = ids.includes(keepLink) ? keepLink : (S.linkId !== null && ids.includes(S.linkId) ? S.linkId : ids[0]);
  buildDrawControls();
  buildParams();
  renderLinkList();
  selectLink(S.linkId, true);
  if (S.mode !== 'explore') setMode(S.mode);
}

export function updateUrl() {
  history.replaceState(null, '', `?run=${encodeURIComponent(S.runA)}${S.mode === 'explore' ? '' : '&view=' + S.mode}&link=${S.linkId}${isTrack() ? '&tick=' + S.tick : ''}${S.ref && !isTrack() ? '&ref=' + encodeURIComponent(S.ref.run) + '&mode=' + S.cmp : ''}`);
}

init().catch(e => { console.error(e); showWarn([{ text: 'Start failed: ' + e.message }]); });
