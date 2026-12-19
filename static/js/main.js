// RT viewer: page state, requests, panels, channel views and the timeline.
import { $, h, fmt, fmtInt, pct, db10, debounce, decode, download, CLASSES, CLASS_NAME, CLASS_SHORT, CLASS_COLOR,
  TYPE_NAME, matColor, matName, SEQ_STOPS, cssGradient } from './util.js';
import { heatmap, lines, attachHover } from './charts.js';
import { SceneView } from './scene3d.js';

// ------------------------------------------------------------------------------------------- state
const S = {
  runs: [], runA: null, ref: null, cmp: 'off', det: {}, detCache: {}, linkId: null,
  settings: null, defaults: null,
  resp: { A: null, B: null },
  view: { beamO: 1, thickness: 1, colorBy: 'class', widthByPower: true, basis: 'panel', ant: 'mag', angle: 'aod_az', series: 'panel_power_db', plan: false },
  filt: { bs: 'all', los: 'all', road: 'all', id: '', dmin: 0, dmax: 1000, sort: 'id' },
  frame: 0, playing: false, rate: 50, pinned: null, walkStep: null,
};
const clone = o => JSON.parse(JSON.stringify(o));
const get = (url) => fetch(url).then(r => r.ok ? r.json() : r.json().then(e => Promise.reject(new Error(e.error || r.status))));

let scene;
const tip = $('sceneTip');

// ------------------------------------------------------------------------------------------- small UI factories
function pills(el, options, value, onChange) {
  el.innerHTML = '';
  for (const [v, label, title] of options) {
    const b = h('button', { class: v === value ? 'on' : '', title: title || '' }, label);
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

function slider({ min, max, step, value, fmt: f = v => v, onInput, onChange, log }) {
  const toPos = v => log ? Math.log(v / min) / Math.log(max / min) * 1000 : v;
  const fromPos = p => log ? Math.round(min * Math.pow(max / min, p / 1000)) : +p;
  const inp = h('input', { type: 'range', min: log ? 0 : min, max: log ? 1000 : max, step: log ? 1 : step, value: toPos(value) });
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
  i.onchange = () => { let v = +i.value; if (min !== undefined) v = Math.max(min, v); if (max !== undefined) v = Math.min(max, v); i.value = v; onChange(v); };
  return i;
}

// ------------------------------------------------------------------------------------------- start
async function init() {
  scene = new SceneView($('scene'), {
    onPickUser: l => selectLink(l.id, false, true),          // a click in the scene keeps the view
    onHover: (hit, x, y) => sceneHover(hit, x, y),
    onClickRay: (ray, which) => { S.pinned = ray ? { ray, which } : null; scene._hlWhich = which; scene.highlight(ray); renderDetail(); },
  });
  attachHover($('charts'), $('chartTip'));
  attachHover($('modalBody'), $('chartTip'));
  $('refSave').onclick = saveRef; $('refClear').onclick = clearRef;
  pills($('viewMode'), [['3d', '3D'], ['plan', 'Plan']], '3d', v => scene.setView(v));
  pills($('pickMode'), [['link', 'Link'], ['path', 'Path']], 'link', v => scene.setOpts({ pick: v }));
  pills($('basis'), [['panel', 'Panel'], ['omni', 'Omni']], S.view.basis, v => { S.view.basis = v; S.settings.draw.basis = v; renderAll(); refresh(); });
  pills($('rate'), [[10, '10'], [50, '50'], [200, '200']], S.rate, v => { S.rate = +v; });
  $('frameBtn').onclick = () => scene.frameLink();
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
  $('unpin').onclick = () => { S.pinned = null; scene.highlight(null); renderDetail(); };
  $('resetPaths').onclick = () => {                      // selection and drawing back to the defaults
    S.settings.filters = clone(S.defaults.filters); S.settings.draw = clone(S.defaults.draw);
    S.view.colorBy = 'class'; S.view.widthByPower = true; S.view.thickness = 1; $('thick').value = 1; $('thick').oninput();
    scene.setOpts({ colorBy: 'class', widthByPower: true, thickness: 1 }); refresh();
  };
  $('resetContrib').onclick = () => {                    // every mechanism, interaction count and material included again
    S.settings.filters = { ...clone(S.defaults.filters), prune_channel: S.settings.filters.prune_channel }; refresh();
  };
  $('resetParams').onclick = () => {                     // parameter values only: path selection, open groups and scroll stay
    for (const k of PARAM_KEYS) S.settings[k] = clone(S.defaults[k]);
    buildParams(); refresh();
  };
  $('expScene').onclick = exportScene;
  $('expCharts').onclick = exportCharts;
  $('expJson').onclick = exportJson;
  $('expCsv').onclick = exportCsv;
  $('modalClose').onclick = () => { $('modal').hidden = true; };
  $('modal').onclick = e => { if (e.target === $('modal')) $('modal').hidden = true; };
  document.querySelectorAll('.collapsible').forEach(el => el.onclick = () => { el.classList.toggle('closed'); $(el.dataset.target).hidden = el.classList.contains('closed'); });
  document.addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.key === 'ArrowRight') { stepLink(1); e.preventDefault(); }
    if (e.key === 'ArrowLeft') { stepLink(-1); e.preventDefault(); }
    if (e.key === ' ') { togglePlay(); e.preventDefault(); }
    if (e.key === 'Escape') { $('modal').hidden = true; }
  });
  setupScrub(); setupSplit(); setupSceneResize(); buildCharts();
  window.addEventListener('resize', debounce(() => renderCharts(), 120));

  const r = await get('/api/runs');
  S.runs = r.runs; S.projects = r.projects;
  setupProjects();
  const url = new URLSearchParams(location.search);
  const defRun = p => p && p.default_run && S.runs.find(x => x.project === p.key && x.path === p.default_run);
  const first = (url.get('run') && S.runs.some(x => x.id === url.get('run')) ? url.get('run') : null)
    || (defRun(S.projects[0]) || S.runs[0] || {}).id;
  fillRunSelects(first);
  if (!first) showWarn([{ text: 'No project open. Open a folder that holds a .rtviewer manifest (Project +).' }]);
  if (first) await loadRun(first, url.get('link') ? +url.get('link') : null);
  const cmp = url.get('ref') || url.get('cmp');
  if (cmp && S.runs.some(r => r.id === cmp)) {                 // a reference given in the address: that run, run settings
    const d = await runDetails(cmp);
    S.ref = { run: cmp, settings: clone(S.defaults), name: d.summary.name };
    S.det.B = d; S.cmp = ['side', 'split'].includes(url.get('mode')) ? url.get('mode') : 'off';
    renderRefChip(); applyCompare(); refresh();
  }
}

// ------------------------------------------------------------------------------------------- reference
const refLink = () => S.ref ? S.linkId : null;           // the reference is evaluated on the current link
async function runDetails(id) {
  if (!S.detCache[id]) S.detCache[id] = await get(`/api/run?id=${encodeURIComponent(id)}`);
  return S.detCache[id];
}
function saveRef() {
  S.ref = { run: S.runA, settings: clone(S.settings), name: S.det.A.summary.name };
  S.det.B = S.det.A;
  renderRefChip(); applyCompare(); refresh();
}
function clearRef() { S.ref = null; S.det.B = null; S.cmp = 'off'; renderRefChip(); applyCompare(); }
const SETTING_GROUPS = [['bs', 'station'], ['ue', 'user'], ['motion', 'motion'], ['freq', 'grid'], ['time', 'frames'], ['tau_ref', 'phase ref.'], ['noise', 'noise'], ['port', 'ports'], ['filters', 'paths'], ['draw', 'drawing']];
function refDiffs() {
  if (!S.ref) return [];
  const d = [];
  if (S.ref.run !== S.runA) d.push('run');
  for (const [k, name] of SETTING_GROUPS) if (JSON.stringify(S.ref.settings[k]) !== JSON.stringify(S.settings[k])) d.push(name);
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
    for (const p of S.projects) sel.append(h('option', { value: p.key, title: p.path }, `${p.name} · ${p.runs} runs`));
    const cur = S.runs.find(r => r.id === S.runA);
    if (cur) sel.value = cur.project;
  };
  S.fillProjects = fill; fill();
  sel.onchange = () => { const p = S.projects.find(x => x.key === sel.value); const r = S.runs.find(x => x.project === p.key && x.path === p.default_run) || S.runs.find(x => x.project === p.key); if (r) { fillRunSelects(r.id); loadRun(r.id, S.linkId); } };
  const pop = $('projPop');
  $('projOpenBtn').onclick = async () => {
    pop.hidden = !pop.hidden; if (pop.hidden) return;
    $('projMsg').textContent = ''; $('projPath').focus();
    const pr = await get('/api/projects');
    const box = $('projRecent'); box.innerHTML = '';
    const open = new Set(pr.open.map(p => p.path));
    for (const path of pr.recent.filter(p => !open.has(p))) { const row = h('div', { class: 'recent', title: 'open' }, h('span', {}, path), h('span', {}, 'recent')); row.onclick = () => { $('projPath').value = path; openProject(); }; box.append(row); }
    for (const p of pr.open) box.append(h('div', { class: 'recent', title: p.path }, h('span', {}, p.path), h('span', {}, 'open')));
  };
  $('projGo').onclick = openProject;
  $('projPath').onkeydown = e => { if (e.key === 'Enter') openProject(); if (e.key === 'Escape') pop.hidden = true; };
}

async function openProject() {
  const path = $('projPath').value.trim(); if (!path) return;
  $('projMsg').textContent = 'opening…';
  const r = await fetch('/api/projects/open', { method: 'POST', body: JSON.stringify({ path }), headers: { 'Content-Type': 'application/json' } }).then(x => x.json());
  if (r.error) { $('projMsg').textContent = r.error; return; }
  const all = await get('/api/runs');
  S.runs = all.runs; S.projects = all.projects;
  const p = r.project, run = r.runs.find(x => x.path === p.default_run) || r.runs[0];
  $('projPop').hidden = true;
  if (run) { fillRunSelects(run.id); await loadRun(run.id, null); }
  S.fillProjects();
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
  A.value = sel;
  A.onchange = () => loadRun(A.value, S.linkId);
}

// ------------------------------------------------------------------------------------------- runs
async function loadRun(id, keepLink) {
  busy(true, 'loading run');
  const d = await get(`/api/run?id=${encodeURIComponent(id)}`);
  S.runA = id; S.det.A = d; S.detCache[id] = d;
  if (S.fillProjects) S.fillProjects();
  if (!S.defaults) { S.defaults = clone(d.defaults); S.settings = clone(d.defaults); }
  renderRunCard(d);
  buildLinkFilters(d);
  const matOf = f => { const stem = f.replace(/\.ply$/, ''); const m = d.materials.find(m => m.objects.some(o => o.name.endsWith(stem))); return m ? m.key : stem; };
  scene.loadScene(id, d.scene_files, matOf);
  scene.setUsers(d.links, null);
  const ids = d.links.map(l => l.id);
  S.linkId = ids.includes(keepLink) ? keepLink : (S.linkId !== null && ids.includes(S.linkId) ? S.linkId : ids[0]);
  buildParams();
  renderLinkList();
  selectLink(S.linkId, true);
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
  if (!S.ref) { S.resp.B = null; scene.setPaths('B', null); }
  else if (!S.resp.B) refresh();
  renderAll();
}

function renderRunCard(d) {
  const i = d.info, p1 = i.pass1, p2 = i.pass2, pas = d.passes;
  const mech = c => !c ? '—' : [c.los && 'LOS', c.specular_reflection && 'specular', c.diffraction && ('diffraction' + (c.diffraction_lit_region ? ' (lit region)' : '') + (c.edge_diffraction ? ' + edges' : '')),
    c.diffuse_reflection && 'diffuse', c.refraction && 'refraction'].filter(Boolean).join(', ');
  const pass = (c, k) => !c ? '—' : `${mech(c)} · depth ${c.max_depth} · ${(c.samples_per_src).toExponential(2).replace('e+', 'e')} ${k === 2 ? 'samples' : 'rays'}${c.seeds ? ' · seeds ' + c.seeds.join(',') : ' · seed ' + c.seed}${k === 2 && i.vertex_top && i.vertex_top.pass2 ? ` · points of ${i.vertex_top.pass2} strongest` : ''}`;
  const ov = i.material_overrides ? Object.entries(i.material_overrides).map(([k, v]) => {
    const law = v.model && v.model.law; return `${matName(k)}${law ? ` ε′ ${law[0]}, σ ${law[2]} S/m` : ' ' + JSON.stringify(v)}`;
  }).join('; ') : 'none';
  const ver = (pas['1'] || pas['2'] || {}).versions || {};
  const sc = i.scene || {};
  const rows = [
    ['Scene', `${sc.version} · ${sc.detail} · ${sc.rt_dir || 'rt'}${sc.clutter ? ' · clutter' : ''}`],
    ['Materials', `library v${i.library_version} · overrides: ${ov}`],
    ['Pass 1', pass(p1, 1)], ['Pass 2', pass(p2, 2)],
    ['Sionna RT', `${i.sionna_rt || '—'}${ver.mitsuba ? ' · mitsuba ' + ver.mitsuba : ''}${ver.drjit ? ' · drjit ' + ver.drjit : ''}`],
    ['Code', i.code_version || '—'],
    ['Run time', `${fmt(i.seconds / 60, 1)} min on ${i.host || '—'}${i.gpu_peak_mib ? ' · GPU peak ' + fmtInt(i.gpu_peak_mib) + ' MiB' : ''}`],
    ['Created', i.created || '—'], ['Links', `${i.links} over ${(i.stations || []).length} stations (${(i.stations || []).join(', ')})`],
    ['Carrier', `${(i.frequency_hz / 1e9).toFixed(2)} GHz · ${i.system.num_prb} PRB · ${i.system.scs_hz / 1e3} kHz · RBG ${i.system.rbg_size}`],
  ];
  $('runHead').textContent = d.summary.group;
  $('runBody').innerHTML = '';
  $('runBody').append(h('div', { class: 'run-title' }, i.name), h('div', { class: 'run-note' }, i.note || ''),
    h('div', { class: 'kv' }, ...rows.flatMap(([k, v]) => [h('span', { class: 'k' }, k), h('span', { class: 'v' }, v)])));
}

// ------------------------------------------------------------------------------------------- links
function buildLinkFilters(d) {
  const st = [['all', 'All'], ...d.stations.map(s => [s.name, s.name])];
  pills($('fStation'), st, S.filt.bs, v => { S.filt.bs = v; renderLinkList(); });
  pills($('fLos'), [['all', 'All'], ['los', 'LOS'], ['nlos', 'NLOS']], S.filt.los, v => { S.filt.los = v; renderLinkList(); });
  pills($('fSort'), [['id', 'id'], ['d', 'd'], ['g', 'gain']], S.filt.sort, v => { S.filt.sort = v; renderLinkList(); });
  const roads = [...new Set(d.links.map(l => l.road))].sort((a, b) => (+a) - (+b));
  $('fRoad').innerHTML = ''; $('fRoad').append(h('option', { value: 'all' }, 'all roads'), ...roads.map(r => h('option', { value: r }, 'road ' + r)));
  $('fRoad').value = S.filt.road; $('fRoad').onchange = () => { S.filt.road = $('fRoad').value; renderLinkList(); };
  $('fId').oninput = debounce(() => { S.filt.id = $('fId').value.trim(); renderLinkList(); }, 150);
  const dmax = Math.ceil(Math.max(...d.links.map(l => l.d2d_m || 0)) / 10) * 10;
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
  let L = d.links.filter(l => (f.bs === 'all' || l.bs === f.bs) && (f.los === 'all' || (f.los === 'los') === !!l.los) &&
    (f.road === 'all' || String(l.road) === f.road) && (l.d2d_m ?? 0) >= f.dmin && (l.d2d_m ?? 0) <= f.dmax && (!ids || ids.has(l.id)));
  if (f.sort === 'd') L = [...L].sort((a, b) => a.d2d_m - b.d2d_m);
  if (f.sort === 'g') L = [...L].sort((a, b) => (b.stored.path_gain_db ?? -999) - (a.stored.path_gain_db ?? -999));
  return L;
}

function renderLinkList() {
  const L = filteredLinks(), box = $('linkList');
  const inB = S.det.B ? new Set(S.det.B.links.map(l => l.id)) : null;
  $('linkCount').textContent = `${L.length} / ${S.det.A.links.length}`;
  box.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (const l of L) {
    const row = h('div', { class: 'lrow' + (l.id === S.linkId ? ' on' : ''), 'data-id': l.id, title: `link ${l.id} · station ${l.bs} · road ${l.road}${inB && !inB.has(l.id) ? ' · not in B' : ''}` },
      h('span', {}, l.id), h('span', {}, l.bs), h('i', { class: 'los' + (l.los ? '' : ' n') }),
      h('span', { class: 'r' }, fmt(l.d2d_m, 1)), h('span', { class: 'r' + (inB && !inB.has(l.id) ? ' miss' : '') }, fmt(l.stored.path_gain_db, 1)));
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
  history.replaceState(null, '', `?run=${encodeURIComponent(S.runA)}&link=${S.linkId}${S.ref ? '&ref=' + encodeURIComponent(S.ref.run) + '&mode=' + S.cmp : ''}`);
}

function currentLink() { return S.det.A && S.det.A.links.find(l => l.id === S.linkId); }

function selectLink(id, reframe = false, keepCamera = false) {
  const prevBs = currentLink()?.bs;
  S.linkId = id;
  const l = currentLink(); if (!l) return;
  for (const r of $('linkList').children) r.classList.toggle('on', +r.dataset.id === id);
  scrollToSelected();
  const st = S.det.A.stations.find(s => s.name === l.bs);
  scene.setLink(l, st, null);
  if (!keepCamera) { scene.frameLink(); scene._framed = true; }
  scene.setStations(S.det.A.stations, l.bs, null);
  S.pinned = null; scene.highlight(null); renderDetail();
  updateUrl();
  S.walk = S.det.A.walks.find(w => w.links.includes(id)) || null;
  refresh();
}

// ------------------------------------------------------------------------------------------- parameters
const PARAM_KEYS = ['bs', 'ue', 'motion', 'freq', 'time', 'tau_ref', 'tau_ref_link', 'noise', 'port'];

function buildParams() {
  const s = S.settings, box = $('params'), d = S.det.A;
  const st = d.stations.find(x => x.name === (currentLink() || d.links[0]).bs) || d.stations[0];
  const panel = st.panel, ue = d.system.ue;
  const wasOpen = box.children.length ? new Set([...box.querySelectorAll('.pgroup:not(.closed)')].map(g => g.dataset.key)) : null;
  const scroll = $('left').scrollTop;
  requestAnimationFrame(() => { $('left').scrollTop = scroll; });
  box.innerHTML = '';
  const changed = () => { renderParamSummaries(); refreshSoon(); };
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
  const bsOrt = () => s.bs.orientation_deg;
  const ortBox = h('div', {});
  const drawOrt = () => {
    ortBox.innerHTML = '';
    if (!bsOrt()) return;
    const names = [['Azimuth', 0, -180, 180], ['Downtilt', 1, -30, 60], ['Roll', 2, -90, 90]];
    for (const [n, i, lo, hi] of names) {
      const [inp, val] = slider({ min: lo, max: hi, step: 0.5, value: s.bs.orientation_deg[i], fmt: x => fmt(x, 1, '°'), onChange: x => { s.bs.orientation_deg[i] = x; changed(); } });
      ortBox.append(prow(n, inp, val));
    }
  };
  group('bs', 'Base station', [
    prow('Panel', numInput(v(s.bs, 'num_rows', panel.num_rows), { min: 1, max: 16, onChange: x => { s.bs.num_rows = x; changed(); } }), h('span', { class: 'mini' }, '×'),
      numInput(v(s.bs, 'num_cols', panel.num_cols), { min: 1, max: 32, onChange: x => { s.bs.num_cols = x; changed(); } })),
    prow('Spacing λ', numInput(v(s.bs, 'vertical_spacing', panel.vertical_spacing), { min: 0.1, max: 4, step: 0.05, onChange: x => { s.bs.vertical_spacing = x; changed(); } }), h('span', { class: 'mini' }, 'v  h'),
      numInput(v(s.bs, 'horizontal_spacing', panel.horizontal_spacing), { min: 0.1, max: 4, step: 0.05, onChange: x => { s.bs.horizontal_spacing = x; changed(); } })),
    prow('Element', selectEl([['tr38901', '38.901 sector'], ['iso', 'isotropic'], ['dipole', 'short dipole'], ['hw_dipole', 'half-wave dipole']], v(s.bs, 'pattern', panel.pattern), x => { s.bs.pattern = x === panel.pattern ? null : x; changed(); })),
    prow('Polarisation', pillsEl([['V', 'V'], ['H', 'H'], ['VH', 'VH'], ['cross', '±45']], v(s.bs, 'polarization', panel.polarization), x => { s.bs.polarization = x === panel.polarization ? null : x; changed(); })),
    h('div', { class: 'trow' }, 'Override orientation', toggle(!!bsOrt(), on => {
      s.bs.orientation_deg = on ? st.orientation.map(r => r * 180 / Math.PI) : null; drawOrt(); changed();   // exact angles: the diffuse pass stays valid until a slider moves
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
    prow('Element', selectEl([['iso', 'isotropic'], ['dipole', 'short dipole'], ['hw_dipole', 'half-wave dipole'], ['tr38901', '38.901 sector']], v(s.ue, 'pattern', ue.pattern), x => { s.ue.pattern = x === ue.pattern ? null : x; changed(); })),
    prow('Polarisation', pillsEl([['V', 'V'], ['H', 'H'], ['VH', 'VH'], ['cross', '±45']], v(s.ue, 'polarization', ue.polarization), x => { s.ue.polarization = x === ue.polarization ? null : x; changed(); })),
    h('div', { class: 'trow' }, 'Override orientation', toggle(!!s.ue.orientation_deg, on => {
      const l = currentLink(); s.ue.orientation_deg = on ? (l.ue_orientation || [0, 0, 0]).map(r => Math.round(r * 180 / Math.PI)) : null; drawUe(); changed();
    })), ueBox,
  ]);
  drawUe();
  // motion
  const [spI, spV] = slider({ min: 0, max: 120, step: 0.5, value: s.motion.speed_kmh, fmt: x => fmt(x, 1, ' km/h'), onChange: x => { s.motion.speed_kmh = x; changed(); } });
  const [hdI, hdV] = slider({ min: -180, max: 180, step: 1, value: s.motion.heading_deg, fmt: x => fmt(x, 0, '°'), onChange: x => { s.motion.heading_deg = x; changed(); } });
  group('motion', 'Motion', [prow('Speed', spI, spV), prow('Heading', hdI, hdV), h('div', { class: 'note' }, 'Heading 0° is +x (east), 90° is +y.')]);
  // frequency
  group('freq', 'Frequency grid', [
    prow('Carrier', h('span', { class: 'val mono', style: { width: 'auto' } }, '3.5 GHz (fixed)')),
    prow('PRBs', pillsEl([[25, '25'], [52, '52'], [106, '106'], [133, '133'], [273, '273']], v(s.freq, 'num_prb', d.system.num_prb), x => { s.freq.num_prb = +x; changed(); })),
    prow('SCS kHz', pillsEl([[15, '15'], [30, '30'], [60, '60']], v(s.freq, 'scs_khz', d.system.scs_hz / 1e3), x => { s.freq.scs_khz = +x; changed(); })),
    prow('RBG size', pillsEl([[2, '2'], [4, '4'], [8, '8'], [16, '16']], v(s.freq, 'rbg_size', d.system.rbg_size), x => { s.freq.rbg_size = +x; changed(); })),
  ]);
  // time
  const [tsI, tsV] = slider({ min: 10, max: 2000, step: 10, value: s.time.span_ms, fmt: x => fmt(x, 0, ' ms'), onChange: x => { s.time.span_ms = x; changed(); }, log: true });
  group('time', 'Frames', [prow('Span', tsI, tsV),
    prow('Step', pillsEl([[0.5, '0.5'], [1, '1'], [2, '2'], [5, '5'], [10, '10 ms']], s.time.step_ms, x => { s.time.step_ms = +x; changed(); })),
    prow('Phase ref.', pillsEl([['absolute', 'absolute'], ['los', 'LOS delay']], s.tau_ref, x => { s.tau_ref = x; changed(); }, 'pills sm')),
    h('div', { class: 'note' }, 'One reference delay per link, kept over all frames: absolute (as H.npy) or the line-of-sight distance / c.')]);
  // noise
  const nz = s.noise;
  const mk = (k, lo, hi, st_, u) => { const [i_, v_] = slider({ min: lo, max: hi, step: st_, value: nz[k], fmt: x => fmt(x, 0, u), onChange: x => { nz[k] = x; changed(); } }); return [i_, v_]; };
  group('noise', 'Noise model', [prow('Tx power', ...mk('p_tot_dbm', 0, 46, 1, ' dBm')), prow('Noise fig.', ...mk('nf_db', 0, 15, 0.5, ' dB')),
    prow('Interference', ...mk('iot_db', 0, 30, 1, ' dB')), h('div', { class: 'note' }, '−174 dBm/Hz over the PRB bandwidth; MRT gain of the panel.')]);
  // ports
  const Q = (s.ue.polarization || ue.polarization), Sx = (s.bs.polarization || panel.polarization);
  const two = p => p === 'VH' || p === 'cross';
  const portBody = [prow('Element', ...(() => { const [i_, v_] = slider({ min: 1, max: (s.bs.num_rows || panel.num_rows) * (s.bs.num_cols || panel.num_cols), step: 1, value: s.port.m + 1, fmt: x => '#' + x, onChange: x => { s.port.m = x - 1; changed(); } }); return [i_, v_]; })())];
  if (two(Q)) portBody.push(prow('UE slant', pillsEl([[0, '1'], [1, '2']], s.port.q, x => { s.port.q = +x; changed(); })));
  if (two(Sx)) portBody.push(prow('BS slant', pillsEl([[0, '1'], [1, '2']], s.port.s, x => { s.port.s = +x; changed(); })));
  portBody.push(h('div', { class: 'note' }, 'The element shown in time × frequency; the slants shown in the antenna views and metrics.'));
  group('port', 'Ports', portBody);
  renderParamSummaries();
}

function renderParamSummaries() {
  const s = S.settings, dflt = S.defaults, d = S.det.A; if (!d) return;
  const l = currentLink() || d.links[0];
  const st = d.stations.find(x => x.name === l.bs) || d.stations[0], p = st.panel;
  const refKeys = { bs: ['bs'], ue: ['ue'], motion: ['motion'], freq: ['freq'], time: ['time', 'tau_ref'], noise: ['noise'], port: ['port'] };
  const set = (k, txt, mod) => {
    const e = $('sum-' + k); if (!e) return;
    e.textContent = txt; e.classList.toggle('mod', !!mod);
    if (S.ref && refKeys[k].some(q => JSON.stringify(S.ref.settings[q]) !== JSON.stringify(s[q]))) e.append(h('span', { class: 'neq', title: 'differs from the reference' }, '≠ ref'));
  };
  const b = s.bs;
  const effBs = o => ({ r: o.num_rows ?? p.num_rows, c: o.num_cols ?? p.num_cols, vs: o.vertical_spacing ?? p.vertical_spacing, hs: o.horizontal_spacing ?? p.horizontal_spacing, pt: o.pattern ?? p.pattern, pol: o.polarization ?? p.polarization, o: o.orientation_deg });
  const effUe = o => ({ pt: o.pattern ?? d.system.ue.pattern, pol: o.polarization ?? d.system.ue.polarization, o: o.orientation_deg });
  const effF = o => ({ n: o.num_prb ?? d.system.num_prb, s: o.scs_khz ?? d.system.scs_hz / 1e3, g: o.rbg_size ?? d.system.rbg_size });
  const same = (a, c) => JSON.stringify(a) === JSON.stringify(c);
  set('bs', `${b.num_rows ?? p.num_rows}×${b.num_cols ?? p.num_cols} · ${b.pattern ?? p.pattern} · ${b.polarization ?? p.polarization}${b.orientation_deg ? ' · rotated' : ''}`,
    !same(effBs(b), effBs(dflt.bs)));
  set('ue', `${s.ue.pattern ?? d.system.ue.pattern} · ${s.ue.polarization ?? d.system.ue.polarization} · ${s.ue.orientation_deg ? 'fixed' : 'as traced'}`, !same(effUe(s.ue), effUe(dflt.ue)));
  set('motion', `${fmt(s.motion.speed_kmh, 1)} km/h · ${fmt(s.motion.heading_deg, 0)}°`, JSON.stringify(s.motion) !== JSON.stringify(dflt.motion));
  set('freq', `${s.freq.num_prb ?? d.system.num_prb} PRB · ${s.freq.scs_khz ?? d.system.scs_hz / 1e3} kHz`, !same(effF(s.freq), effF(dflt.freq)));
  set('time', `${fmt(s.time.span_ms, 0)} ms / ${s.time.step_ms} ms`, JSON.stringify(s.time) !== JSON.stringify(dflt.time) || s.tau_ref !== dflt.tau_ref);
  set('noise', `${s.noise.p_tot_dbm} dBm · NF ${s.noise.nf_db} · IoT ${s.noise.iot_db}`, JSON.stringify(s.noise) !== JSON.stringify(dflt.noise));
  set('port', `element ${s.port.m + 1}`, JSON.stringify(s.port) !== JSON.stringify(dflt.port));
}

// ------------------------------------------------------------------------------------------- requests
let ctrl = null, reqNo = 0;
const refreshSoon = debounce(() => doRefresh(), 220);
const refresh = debounce(() => doRefresh(), 25);

function busy(on, text) { $('busy').hidden = !on; $('loadbar').hidden = !on; if (text) $('busyText').textContent = text; }

async function doRefresh() {
  if (!S.runA || S.linkId === null) return;
  if (ctrl) ctrl.abort();
  ctrl = new AbortController();
  const my = ++reqNo;
  busy(true, 'computing');
  const settings = S.walk ? { ...S.settings, time: { ...S.settings.time, span_ms: 0 }, tau_ref_link: S.walk.links[0] } : S.settings;
  const body = run => JSON.stringify({ run, link: S.linkId, settings });
  const post = run => fetch('/api/link', { method: 'POST', body: body(run), signal: ctrl.signal, headers: { 'Content-Type': 'application/json' } })
    .then(r => r.json());
  try {
    const rl = refLink();
    const wantB = S.ref && S.det.B && S.det.B.links.some(l => l.id === rl);
    const postRef = () => { const rs = S.ref.settings, rw = S.det.B.walks.find(w => w.links.includes(rl));
      const st = rw ? { ...rs, time: { ...rs.time, span_ms: 0 }, tau_ref_link: rw.links[0] } : rs;
      return fetch('/api/link', { method: 'POST', body: JSON.stringify({ run: S.ref.run, link: rl, settings: st }), signal: ctrl.signal, headers: { 'Content-Type': 'application/json' } }).then(r => r.json()); };
    const [a, b] = await Promise.all([post(S.runA), wantB ? postRef() : Promise.resolve(null)]);
    if (my !== reqNo) return;
    if (a.error) throw new Error(a.error);
    S.resp.A = prep(a); S.resp.B = b && !b.error ? prep(b) : null;
    S.missingB = S.ref && !wantB;
    const T = a.resolved.times_s.length;
    if (S.frame >= T) S.frame = 0;
    const l = currentLink();
    scene.setLink(l, a.station, a.resolved, a.resolved.times_s[curFrame()]);
    scene.setStations(S.det.A.stations, l.bs, a.resolved);
    scene.setPaths('A', S.resp.A); scene.setPaths('B', S.resp.B);
    renderAll();
  } catch (e) {
    if (e.name !== 'AbortError' && my === reqNo) { console.error(e); showWarn([{ text: 'Request failed: ' + e.message + ' (retrying)' }]); setTimeout(() => { if (my === reqNo) doRefresh(); }, 800); }
  } finally { if (my === reqNo) busy(false); }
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
  renderHero(); renderMetrics(); renderPaths(); renderContrib(); renderTimeline(); renderCharts(); renderLegend(); renderDetail();
  const w = [...A.warnings];
  if (S.missingB) w.push({ kind: 'missing', text: `Link ${refLink()} is not in the reference run.` });
  if (S.resp.B && S.resp.B.diffuse_excluded) w.push({ text: 'Reference: diffuse pass left out of the panel channel.' });
  if (S.ref) renderRefChip();
  showWarn(w.filter(x => x.kind !== 'span'));
}

function showWarn(ws) {
  const box = $('warnBox');
  box.innerHTML = '';
  box.hidden = !ws.length;
  for (const w of ws) box.append(h('div', { class: 'note warn' }, w.text));
}

function renderHero() {
  const A = S.resp.A, l = A.link, om = A.metrics.omni || {};
  $('heroLabel').textContent = `Link ${l.id} · station ${l.bs} · road ${l.road}`;
  $('heroNum').textContent = fmt(om.path_gain_db, 1);
  $('heroUnit').textContent = 'dB path gain';
  const los = om.has_los ? 'line of sight' : (l.los ? 'line of sight, no LOS path selected' : 'shadowed');
  $('heroSub').textContent = `${los} · ${fmt(l.d2d_m, 1)} m`;
  const c = A.counts.total;
  $('heroRead').innerHTML = `<b>${fmtInt(c.sel)}</b> of ${fmtInt(c.all)} paths selected` + (S.resp.B ? ` · ref <b>${fmt((S.resp.B.metrics.omni || {}).path_gain_db, 1)}</b> dB` : '');
}

// ------------------------------------------------------------------------------------------- metrics
const METRICS = [
  ['Panel power', r => r.metrics.panel.panel_power_db[curFrame()], 'dB', 1, 'mean element power of the 4 × 8 panel channel at this frame (RBG centres)'],
  ['SNR', r => r.metrics.panel.snr_db[curFrame()], 'dB', 1, 'rtlib.metrics.snr_db: transmit power, −174 dBm/Hz, noise figure and interference allowance, MRT gain'],
  ['Delay spread', r => r.metrics.omni?.ds_ns, 'ns', 1, 'power-weighted RMS delay (omni)'],
  ['K-factor', r => r.metrics.omni?.k_factor_db, 'dB', 1, 'line-of-sight power over the rest (omni)'],
  ['ASD', r => r.metrics.omni?.asd_deg, '°', 1, 'azimuth spread of departure, TR 38.901 Annex A'],
  ['ASA', r => r.metrics.omni?.asa_deg, '°', 1, 'azimuth spread of arrival'],
  ['ZSD', r => r.metrics.omni?.zsd_deg, '°', 1, 'zenith spread of departure'],
  ['ZSA', r => r.metrics.omni?.zsa_deg, '°', 1, 'zenith spread of arrival'],
  ['eType II loss', r => r.metrics.panel.et2_loss_db?.[curFrame()], 'dB', 2, 'direction-energy loss of the Rel-16 eType II report (et2:2), 4 × 8 panel'],
  ['Particip. ratio', r => r.metrics.panel.spatial_pr?.[curFrame()], '', 2, 'effective number of directions of the spatial covariance over RBGs'],
];

function renderMetrics() {
  const A = S.resp.A, B = S.resp.B, box = $('metrics');
  box.innerHTML = '';
  const t = A.resolved.times_s[curFrame()] * 1e3;
  $('metricHead').textContent = `t = ${fmt(t, 1)} ms`;
  if (!B) {
    const g = h('div', { class: 'mgrid' });
    for (const [k, f, u, d, title] of METRICS) g.append(h('div', { class: 'mrow', title }, h('span', { class: 'k' }, k), h('span', { class: 'v' }, fmt(f(A), d), h('small', {}, u))));
    box.append(g);
  } else {
    const tb = h('table', { class: 'mtable' }, h('tr', {}, h('th', {}, ''), h('th', {}, 'Ref'), h('th', {}, 'Current'), h('th', {}, 'Δ')));
    const rows = [['Path gain', r => r.metrics.omni?.path_gain_db, 'dB', 1], ...METRICS];
    for (const [k, f, u, d, title] of rows) {
      const a = f(A), b = f(B);
      tb.append(h('tr', { title: (title || '') + ' · Δ = current − reference' }, h('td', {}, k + (u ? ` (${u})` : '')), h('td', {}, fmt(b, d)), h('td', {}, fmt(a, d)), h('td', { class: 'd' }, (a != null && b != null) ? fmt(a - b, d) : '—')));
    }
    box.append(tb);
  }
  const cnt = A.counts.class;
  box.append(h('div', { class: 'mcounts' }, ...CLASSES.map(c => h('span', { title: `${CLASS_NAME[c]}: ${cnt[c].sel} selected of ${cnt[c].all}` },
    h('i', { class: 'sw', style: { background: CLASS_COLOR[c] } }), CLASS_SHORT[c], h('b', {}, fmtInt(cnt[c].all))))));
  const sm = A.stored_metrics;
  if (sm && sm.path_gain_db !== undefined) {
    box.append(h('div', { class: 'note' }, `Stored for this link (run defaults, all paths): path gain ${fmt(sm.path_gain_db, 1)} dB, panel ${fmt(sm.panel_power_db, 1)} dB, eType II ${fmt(sm.et2_loss_db, 2)} dB.`));
  }
}

// ------------------------------------------------------------------------------------------- paths card
function renderPaths() {
  const A = S.resp.A, s = S.settings, box = $('paths');
  box.innerHTML = '';
  const f = s.filters, cnt = A.counts;
  const on = c => f.classes.includes(c);
  const chipsCls = h('div', { class: 'chips' }, ...CLASSES.map(c => {
    const ch = h('span', { class: 'chip' + (on(c) ? '' : ' off') + (c === 'diffuse' && A.diffuse_excluded ? ' warn' : ''), title: `${CLASS_NAME[c]}: ${cnt.class[c].all} paths` },
      h('i', { class: 'sw', style: { background: CLASS_COLOR[c] } }), CLASS_SHORT[c], h('span', { class: 'n' }, fmtInt(cnt.class[c].all)));
    ch.onclick = () => { f.classes = on(c) ? f.classes.filter(x => x !== c) : [...f.classes, c]; refresh(); };
    return ch;
  }));
  box.append(h('div', { class: 'sub' }, h('span', { class: 'label' }, 'Mechanism')), chipsCls);
  if (A.diffuse_excluded) box.append(h('div', { class: 'note warn' }, 'Diffuse pass not in the panel channel: it holds only for the polarisation and orientation it was traced with.'));
  const depths = Object.keys(cnt.depth).map(Number);
  const dOn = d => f.depths === null || f.depths === undefined || f.depths.includes(d);
  box.append(h('div', { class: 'sub' }, h('span', { class: 'label' }, 'Interactions')), h('div', { class: 'chips' }, ...depths.map(d => {
    const ch = h('span', { class: 'chip' + (dOn(d) ? '' : ' off'), title: `${cnt.depth[d].all} paths with ${d} interactions` }, String(d), h('span', { class: 'n' }, fmtInt(cnt.depth[d].all)));
    ch.onclick = () => { const cur = f.depths ?? depths; f.depths = dOn(d) ? cur.filter(x => x !== d) : [...cur, d].sort(); if (f.depths.length === depths.length) f.depths = null; refresh(); };
    return ch;
  })));
  const mats = A.materials.filter(m => cnt.material[m] && cnt.material[m].all > 0);
  box.append(h('div', { class: 'sub' }, h('span', { class: 'label' }, 'Materials'), h('span', { class: 'r mini' }, 'off removes every path touching it')), h('div', { class: 'chips' }, ...mats.map(m => {
    const off = f.materials_off.includes(m);
    const ch = h('span', { class: 'chip' + (off ? ' off' : ''), title: `${cnt.material[m].all} paths touch ${matName(m)}` }, h('i', { class: 'sw sq', style: { background: matColor(m) } }), matName(m), h('span', { class: 'n' }, fmtInt(cnt.material[m].all)));
    ch.onclick = () => { f.materials_off = off ? f.materials_off.filter(x => x !== m) : [...f.materials_off, m]; refresh(); };
    return ch;
  })));
  const d = s.draw;
  const [nI, nV] = slider({ min: 1, max: 3000, value: d.n, log: true, fmt: x => fmtInt(x), onChange: x => { d.n = x; refresh(); } });
  const [tI, tV] = slider({ min: -100, max: 0, step: 1, value: d.rel_db, fmt: x => fmt(x, 0, ' dB'), onChange: x => { d.rel_db = x; refresh(); } });
  box.append(h('div', { class: 'sub' }, h('span', { class: 'label' }, 'Drawing')),
    prow('Strongest', nI, nV), prow('Threshold', tI, tV),
    prow('Colour', pillsEl([['class', 'Mechanism'], ['power', 'Power']], S.view.colorBy, x => { S.view.colorBy = x; scene.setOpts({ colorBy: x }); renderLegend(); })),
    prow('Diffuse as', pillsEl([['rays', 'Rays'], ['points', 'Points']], d.diffuse_points ? 'points' : 'rays', x => { d.diffuse_points = x === 'points'; refresh(); })),
    h('div', { class: 'trow', title: 'Widths share a total that grows with the number of drawn rays, by power, between a lower and an upper limit' }, 'Width by power', toggle(S.view.widthByPower, x => { S.view.widthByPower = x; scene.setOpts({ widthByPower: x }); })),
    h('div', { class: 'trow', title: 'Apply the strongest-N and threshold rule to the channel and metrics as well' }, 'Prune the channel too', toggle(!!f.prune_channel, x => { f.prune_channel = x; refresh(); })));
  const p = A.paths;
  box.append(h('div', { class: 'note' }, `${fmtInt(p.n_drawn)} drawn of ${fmtInt(p.n_drawable)} with stored points (${fmtInt(p.n_selected)} selected); diffuse points are stored for the strongest paths of each link only.`));
  if (S.ref && (JSON.stringify(S.ref.settings.filters) !== JSON.stringify(f) || JSON.stringify(S.ref.settings.draw) !== JSON.stringify(d))) {
    const rf = S.ref.settings.filters, rd = S.ref.settings.draw;
    const parts = [`mechanisms ${rf.classes.map(c => CLASS_SHORT[c]).join(', ') || 'none'}`];
    if (rf.depths) parts.push(`interactions ${rf.depths.join(', ')}`);
    if (rf.materials_off.length) parts.push(`without ${rf.materials_off.map(matName).join(', ')}`);
    parts.push(`strongest ${fmtInt(rd.n)} within ${fmt(rd.rel_db, 0)} dB`);
    if (rf.prune_channel) parts.push('channel pruned');
    box.append(h('div', { class: 'note', style: { color: 'var(--accent)' } }, 'Reference selection: ' + parts.join(' · ') + '.'));
  }
}

// ------------------------------------------------------------------------------------------- contribution
function renderContrib() {
  const A = S.resp.A, B = S.resp.B, basis = S.view.basis, box = $('contrib');
  box.innerHTML = '';
  const sh = A.shares[basis], f = S.settings.filters;
  const shB = B ? B.shares[basis] : null;
  if (basis === 'panel' && !sh.defined) box.append(h('div', { class: 'note warn' }, 'Panel shares leave out the diffuse pass (not valid for these antenna settings).'));
  const stack = h('div', { class: 'stack' }, ...CLASSES.map(c => h('i', { class: f.classes.includes(c) ? '' : 'off', style: { flex: `${sh.class[c]} 1 0`, background: CLASS_COLOR[c] }, title: `${CLASS_NAME[c]} ${pct(sh.class[c], 2)}` })));
  const list = h('div', { class: 'share-list' + (shB ? ' ab' : '') });
  if (shB) list.append(h('span'), h('span'), h('span'), h('span', { class: 'v hd' }, 'cur'), h('span', { class: 'v2 hd' }, 'ref'));
  const toggleClass = c => { f.classes = f.classes.includes(c) ? f.classes.filter(x => x !== c) : [...f.classes, c]; refresh(); };
  for (const c of CLASSES) {
    const off = !f.classes.includes(c);
    list.append(check(!off, () => toggleClass(c), `include ${CLASS_NAME[c].toLowerCase()} paths`), h('i', { class: 'sw', style: { background: CLASS_COLOR[c] } }), h('span', { class: off ? 'off' : '' }, CLASS_NAME[c]),
      h('span', { class: 'v' + (off ? ' off' : '') }, pct(sh.class[c], 1)), h('span', { class: 'v2', title: 'reference' }, shB ? pct(shB.class[c], 1) : ''));
  }
  box.append(h('div', { class: 'sub' }, h('span', { class: 'label' }, 'Mechanism'), h('span', { class: 'r mini' }, `${basis === 'panel' ? 'through the panel' : 'omni'} · ${fmt(sh.total_db, 1)} dB total`)), stack, list);
  // interactions
  const dk = Object.keys(sh.depth);
  const mx = Math.max(...dk.map(k => sh.depth[k]), 1e-9);
  const dOn = d => f.depths === null || f.depths === undefined || f.depths.includes(+d);
  const toggleDepth = k => { const all = dk.map(Number), cur = f.depths ?? all; f.depths = dOn(k) ? cur.filter(x => x !== +k) : [...cur, +k].sort(); if (f.depths.length === all.length) f.depths = null; refresh(); };
  box.append(h('div', { class: 'sub' }, h('span', { class: 'label' }, 'Interactions'), h('span', { class: 'r mini' }, 'tick to include')), h('div', { class: 'cols' }, ...dk.map(k => h('div', { class: 'c' + (dOn(k) ? '' : ' off'), title: `${k} interactions: ${pct(sh.depth[k], 2)}${shB ? ' · ref ' + pct(shB.depth[k], 2) : ''}` },
    h('span', {}, pct(sh.depth[k], 0)), h('i', { style: { height: Math.max(1, sh.depth[k] / mx * 34) + 'px' } }), h('span', { class: 'ck' }, check(dOn(k), () => toggleDepth(k), `include paths with ${k} interactions`), k)))));
  // materials
  const mats = Object.entries(sh.material).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const hb = h('div', { class: 'hbars' });
  for (const [m, v] of mats) {
    const off = f.materials_off.includes(m);
    hb.append(check(!off, () => { f.materials_off = off ? f.materials_off.filter(x => x !== m) : [...f.materials_off, m]; refresh(); }, `include paths touching ${matName(m)}`),
      h('span', { class: 'k' + (off ? ' off' : ''), title: matName(m) }, matName(m)), h('span', { class: 'bar' }, h('i', { style: { width: Math.max(0.5, v * 100) + '%', background: '#6f6f6c' } }),
      shB && shB.material[m] !== undefined ? h('i', { class: 'b', style: { width: Math.max(0.5, shB.material[m] * 100) + '%' }, title: 'reference ' + pct(shB.material[m]) }) : null), h('span', { class: 'v' }, pct(v, 1)));
  }
  box.append(h('div', { class: 'sub' }, h('span', { class: 'label' }, 'Materials')), h('div', { class: 'note', style: { marginTop: 0, marginBottom: '5px' } }, 'Power of the paths touching each material (overlapping, not additive).'), hb);
  box.append(h('div', { class: 'note' }, `The selection holds ${pct(sh.selected, 1)} of the ${basis === 'panel' ? 'panel' : 'omni'} power${shB ? ` (reference ${pct(shB.selected, 1)})` : ''}; channel views and metrics use the selection only.`));
}

// ------------------------------------------------------------------------------------------- path detail
function sceneHover(hit, x, y) {
  if (!hit) { tip.hidden = true; return; }
  if (hit.kind === 'user') {
    const l = hit.link;
    tip.innerHTML = `<div class="t">Link ${l.id} · ${l.bs}</div><div class="mono">${l.los ? 'LOS' : 'NLOS'} · ${fmt(l.d2d_m, 1)} m · road ${l.road} · ${fmt(l.stored.path_gain_db, 1)} dB</div>`;
  } else {
    const r = hit.ray;
    tip.innerHTML = `<div class="t" style="color:${CLASS_COLOR[CLASSES[r.cls]]}">${CLASS_NAME[CLASSES[r.cls]]}${hit.which === 'B' ? ' · reference' : ''}</div>` +
      `<div class="mono">${seqText(r)}</div><div class="mono">${fmt(r.tau_ns, 1)} ns · ${fmt(r.rel_db, 1)} dB rel · ${fmt(S.view.basis === 'panel' ? r.p_panel_db : r.p_omni_db, 1)} dB</div>`;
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
    ['Power, panel', `${fmt(r.p_panel_db, 1)} dB`], ['Power, omni', `${fmt(r.p_omni_db, 1)} dB`], ['Rel. strongest', `${fmt(r.rel_db, 1)} dB`],
    ['Departure', `az ${fmt(r.aod[0], 1)}°, el ${fmt(r.aod[1], 1)}°`], ['Arrival', `az ${fmt(r.aoa[0], 1)}°, el ${fmt(r.aoa[1], 1)}°`],
    ['Doppler', `${fmt(r.fd_hz, 2)} Hz`]];
  box.append(h('div', { class: 'seq' }, ...nodes), h('div', { class: 'kv' }, ...rows.flatMap(([k, v]) => [h('span', { class: 'k' }, k), h('span', { class: 'v mono' }, v)])));
}

function renderLegend() {
  const box = $('legend'); box.innerHTML = '';
  const lg = h('div', { class: 'legend' });
  if (S.view.colorBy === 'class') for (const c of CLASSES) lg.append(h('div', { class: 'li' }, h('i', { class: 'ln', style: { background: CLASS_COLOR[c] } }), CLASS_NAME[c]));
  else {
    const rel = S.settings.draw.rel_db ?? -40;
    lg.append(h('div', {}, 'power relative to the strongest'), h('i', { class: 'bar', style: { background: cssGradient(SEQ_STOPS.slice(2)) } }), h('div', { class: 'ends' }, h('span', {}, fmt(Math.min(-10, rel), 0) + ' dB'), h('span', {}, '0 dB')));
  }
  box.append(lg);
}

// ------------------------------------------------------------------------------------------- timeline
function frameCount() { return S.walk ? S.walk.links.length : S.resp.A ? S.resp.A.resolved.times_s.length : 1; }
const curFrame = () => S.walk ? 0 : S.frame;              // index into the frames of the current response
const walkLink = i => S.det.A.links.find(l => l.id === S.walk.links[i]);
const walkDist = i => { const a = walkLink(0).position, b = walkLink(i).position; return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]); };

function renderTimeline() {
  const A = S.resp.A; if (!A) return;
  $('rateLabel').textContent = S.walk ? 'steps/s' : 'ms/s';
  if (S.walk) return renderWalkTimeline();
  const r = A.resolved, T = r.times_s.length, tEnd = r.times_s[T - 1];
  const track = $('scrubTrack'), ticks = $('scrubTicks'), labels = $('tlLabels');
  const tv = r.t_valid_s;
  const frac = tv ? Math.min(1, tv / Math.max(tEnd, 1e-9)) : 1;
  track.style.background = frac >= 1 ? '#dedcef' : `linear-gradient(90deg, #dedcef 0 ${frac * 100}%, #f6c48f ${frac * 100}% 100%)`;
  ticks.innerHTML = '';
  const step = niceStep(tEnd * 1e3, 10);
  for (let t = 0; t <= tEnd * 1e3 + 1e-6; t += step) ticks.append(h('i', { style: { left: (t / (tEnd * 1e3) * 100) + '%' } }));
  labels.innerHTML = '';
  labels.append(h('span', { style: { left: '0%' } }, '0 ms'));
  if (tv && frac < 1) labels.append(h('span', { style: { left: (frac * 100) + '%' } }, `${r.valid_span_m} m at ${fmt(tv * 1e3, 0)} ms`));
  labels.append(h('span', { style: { left: '100%' } }, `${fmt(tEnd * 1e3, 0)} ms`));
  $('tlNote').textContent = r.speed_mps > 0
    ? `Doppler from one snapshot · ${fmt(r.speed_mps * 3.6, 1)} km/h, heading ${fmt(S.settings.motion.heading_deg, 0)}° · f_D max ${fmt(r.fd_max_hz, 1)} Hz`
    : 'User at rest: the frames repeat the snapshot';
  setFrame(Math.min(S.frame, T - 1), false);
}
const niceStep = (span, n) => { const s0 = span / n, m = Math.pow(10, Math.floor(Math.log10(s0))); return [1, 2, 5, 10].map(k => k * m).find(s => span / s <= n) || 10 * m; };

function renderWalkTimeline() {
  const n = S.walk.links.length, i = S.walk.links.indexOf(S.linkId);
  $('scrubTrack').style.background = '#dedcef';
  const ticks = $('scrubTicks'); ticks.innerHTML = '';
  const every = Math.max(1, Math.ceil(n / 60));
  for (let k = 0; k < n; k += every) ticks.append(h('i', { style: { left: (k / Math.max(1, n - 1) * 100) + '%' } }));
  const labels = $('tlLabels'); labels.innerHTML = '';
  labels.append(h('span', { style: { left: '0%' } }, 'step 0'), h('span', { style: { left: '100%' } }, `step ${n - 1} · ${fmt(walkDist(n - 1), 2)} m`));
  $('tlNote').textContent = `Walk ${S.walk.traj} of station ${S.walk.bs}: the stored positions, one trace each · one reference delay for the walk`;
  S.frame = Math.max(0, i);
  walkReadout();
}
function walkReadout() {
  const n = S.walk.links.length, i = S.frame;
  $('scrubKnob').style.left = (i / Math.max(1, n - 1) * 100) + '%';
  $('tlNow').textContent = `step ${i} / ${n - 1}`;
  $('tlDist').textContent = `${fmt(walkDist(i), 3)} m · link ${S.walk.links[i]}`;
  $('tlWarn').hidden = true;
}
const goWalkStep = debounce(i => selectLink(S.walk.links[i], false, true), 120);

function setFrame(i, redraw = true) {
  if (S.walk) {
    S.frame = Math.max(0, Math.min(S.walk.links.length - 1, i));
    walkReadout();
    if (redraw && S.walk.links[S.frame] !== S.linkId) goWalkStep(S.frame);
    return;
  }
  const A = S.resp.A; if (!A) return;
  const r = A.resolved, T = r.times_s.length;
  S.frame = Math.max(0, Math.min(T - 1, i));
  const t = r.times_s[curFrame()], frac = T > 1 ? S.frame / (T - 1) : 0;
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
  sc.addEventListener('pointerdown', e => { sc.setPointerCapture(e.pointerId); go(e); sc.onpointermove = go; });
  sc.addEventListener('pointerup', () => { sc.onpointermove = null; });
}

let playT = null;
function togglePlay() {
  S.playing = !S.playing;
  $('playIcon').innerHTML = S.playing ? '<path d="M4.5 3.5h2.5v9H4.5zM9 3.5h2.5v9H9z" fill="currentColor"/>' : '<path d="M5 3.5v9l7.5-4.5z" fill="currentColor"/>';
  if (!S.playing) { cancelAnimationFrame(playT); return; }
  let last = performance.now(), acc = 0;
  const tick = now => {
    if (!S.playing || !S.resp.A) return;
    if (S.walk) {                                           // one trace per step: advance when the last one has arrived
      if (now - last >= 1000 / (S.rate / 10) && $('busy').hidden) { last = now; setFrame((S.frame + 1) % S.walk.links.length); }
      playT = requestAnimationFrame(tick); return;
    }
    const r = S.resp.A.resolved, dt = (r.times_s[1] - r.times_s[0]) * 1e3 || 1;
    acc += (now - last) / 1000 * S.rate; last = now;
    const adv = Math.floor(acc / dt);
    if (adv > 0) { acc -= adv * dt; let i = S.frame + adv; if (i >= frameCount()) i = 0; setFrame(i); }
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
  { id: 'ant', title: 'Antenna domain', ctl: () => pillsEl([['mag', '|h|'], ['phase', '∠h']], S.view.ant, v => { S.view.ant = v; renderCharts(); }) },
  { id: 'beam', title: 'Beam domain', ctl: () => pillsEl([[1, '×1'], [2, '×2'], [4, '×4'], [8, '×8']], S.view.beamO, v => { S.view.beamO = +v; renderCharts(); }) },
  { id: 'af', title: 'Antenna × frequency' },
  { id: 'tf', title: 'Time × frequency' },
  { id: 'pdp', title: 'Power delay profile' },
  { id: 'ang', title: 'Angular spectrum', ctl: () => { const s = selectEl([['aod_az', 'AoD'], ['aoa_az', 'AoA'], ['aod_el', 'EoD'], ['aoa_el', 'EoA']], S.view.angle, v => { S.view.angle = v; renderCharts(); }); s.title = 'AoD, AoA: azimuth of departure, of arrival. EoD, EoA: elevation of departure, of arrival'; return s; } },
  { id: 'dop', title: 'Doppler spectrum' },
  { id: 'ser', title: 'Over frames', ctl: () => { const s = selectEl([['panel_power_db', 'power'], ['snr_db', 'SNR'], ['et2_loss_db', 'eType II'], ['spatial_pr', 'PR']], S.view.series, v => { S.view.series = v; renderCharts(); }); s.title = 'panel power, SNR, eType II loss or participation ratio'; return s; } },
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
    chartEls[c.id] = { card, sub, plot };
  }
}

function canvasesFor(plot, n) {
  if (plot.children.length !== n || [...plot.children].some(c => c.tagName !== 'CANVAS')) {
    plot.innerHTML = '';
    for (let i = 0; i < n; i++) plot.append(h('canvas'));
  }
  return [...plot.children];
}

function runs() { return S.resp.B ? [['Ref', S.resp.B], ['Current', S.resp.A]] : [['Current', S.resp.A]]; }   // reference first (left)

function frameData(r) {
  const ch = r.channel; if (!ch) return null;
  const H = r._H, [Tp, F, K] = ch.H ? r.channel.H.shape : [0, 0, 0];
  const fi = ch.frame_index;
  let j = 0, bd = Infinity;
  for (let k = 0; k < fi.length; k++) { const d = Math.abs(fi[k] - curFrame()); if (d < bd) { bd = d; j = k; } }
  const M = ch.rows * ch.cols, off = ((S.settings.port.q % ch.Q) * ch.S + (S.settings.port.s % ch.S)) * M;
  return { H, Tp, F, K, M, off, j, rows: ch.rows, cols: ch.cols };
}

function antennaGrid(r, mode) {
  const d = frameData(r); if (!d) return null;
  const { H, F, K, M, off, j, rows, cols } = d;
  const f = Math.floor(F / 2), base = ((j * F + f) * K + off) * 2;
  const data = new Float32Array(rows * cols);
  const re0 = H[base], im0 = H[base + 1], ph0 = Math.atan2(im0, re0);
  for (let c = 0; c < cols; c++) for (let rr = 0; rr < rows; rr++) {
    const m = c * rows + rr, re = H[base + 2 * m], im = H[base + 2 * m + 1];
    let v;
    if (mode === 'phase') { v = Math.atan2(im, re) - ph0; v = ((v + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI; }
    else v = 10 * Math.log10(re * re + im * im + 1e-300);
    data[rr * cols + c] = v;
  }
  return { data, rows, cols, fPrb: f };
}

function beamDomain(r, O = 4) {
  const d = frameData(r); if (!d) return null;
  const { H, F, K, off, j, rows, cols } = d;
  const NU = O * cols, NV = O * rows;
  const pw = new Float64Array(NU * NV);
  const cu = [], su = [], cv = [], sv = [];
  for (let u = 0; u < NU; u++) for (let c = 0; c < cols; c++) { const a = -2 * Math.PI * u * c / NU; cu.push(Math.cos(a)); su.push(Math.sin(a)); }
  for (let v = 0; v < NV; v++) for (let rr = 0; rr < rows; rr++) { const a = -2 * Math.PI * v * rr / NV; cv.push(Math.cos(a)); sv.push(Math.sin(a)); }
  const Ar = new Float64Array(rows * NU), Ai = new Float64Array(rows * NU);
  for (let f = 0; f < F; f++) {
    const base = ((j * F + f) * K + off) * 2;
    for (let rr = 0; rr < rows; rr++) for (let u = 0; u < NU; u++) {
      let sr = 0, si = 0;
      for (let c = 0; c < cols; c++) {
        const m = c * rows + rr, re = H[base + 2 * m], im = H[base + 2 * m + 1], wr = cu[u * cols + c], wi = su[u * cols + c];
        sr += re * wr - im * wi; si += re * wi + im * wr;
      }
      Ar[rr * NU + u] = sr; Ai[rr * NU + u] = si;
    }
    for (let v = 0; v < NV; v++) for (let u = 0; u < NU; u++) {
      let sr = 0, si = 0;
      for (let rr = 0; rr < rows; rr++) { const wr = cv[v * rows + rr], wi = sv[v * rows + rr], re = Ar[rr * NU + u], im = Ai[rr * NU + u]; sr += re * wr - im * wi; si += re * wi + im * wr; }
      pw[v * NU + u] += sr * sr + si * si;
    }
  }
  const data = new Float32Array(NU * NV);   // fftshift; row 0 = most negative vertical frequency (drawn at the bottom)
  for (let v = 0; v < NV; v++) for (let u = 0; u < NU; u++) {
    const vs = (v + NV / 2) % NV, us = (u + NU / 2) % NU;
    data[v * NU + u] = 10 * Math.log10(pw[vs * NU + us] / F + 1e-300);
  }
  return { data, rows: NV, cols: NU };
}

function antFreq(r) {
  const d = frameData(r); if (!d) return null;
  const { H, F, K, M, off, j } = d;
  const data = new Float32Array(M * F);
  for (let m = 0; m < M; m++) for (let f = 0; f < F; f++) { const b = ((j * F + f) * K + off + m) * 2; data[m * F + f] = 10 * Math.log10(H[b] * H[b] + H[b + 1] * H[b + 1] + 1e-300); }
  return { data, rows: M, cols: F };
}

function walkTimeFreq(det) {
  const w = det && det.walk_H; if (!w) return null;
  if (!w._H) w._H = decode(w.H);
  const [, G, K] = w.H.shape, m = S.settings.port.m % K, n = S.walk.links.length;
  const data = new Float32Array(n * G);
  S.walk.links.forEach((id, t) => { const j = w.ids.indexOf(id); for (let g = 0; g < G; g++) { const b = ((j * G + g) * K + m) * 2; data[g * n + t] = j < 0 ? NaN : 10 * Math.log10(w._H[b] ** 2 + w._H[b + 1] ** 2 + 1e-300); } });
  return { data, rows: G, cols: n };
}

function timeFreq(r) {
  const tf = r._tf; if (!tf) return null;
  const [T, F] = r.channel.tf.shape;
  const data = new Float32Array(T * F);
  for (let t = 0; t < T; t++) for (let f = 0; f < F; f++) { const b = (t * F + f) * 2; data[f * T + t] = 10 * Math.log10(tf[b] * tf[b] + tf[b + 1] * tf[b + 1] + 1e-300); }
  return { data, rows: F, cols: T };
}

function spectrumSeries(r, key, dash, rawOnly = false) {
  const sp = r.spectra[key], arr = sp['_' + S.view.basis];
  const nb = sp.bins, x0 = sp.edges[0], dx = (sp.edges[1] - sp.edges[0]) / nb;
  const out = [];
  const tot = new Float32Array(nb);
  CLASSES.forEach((c, ci) => {
    const y = new Float32Array(nb); let any = false;
    for (let i = 0; i < nb; i++) { const v = arr[ci * nb + i]; tot[i] += v; y[i] = v > 0 ? db10(v) : -Infinity; if (v > 0) any = true; }
    if (any) out.push({ y, x0, dx, color: CLASS_COLOR[c], name: CLASS_SHORT[c] + (dash ? ' ref' : ''), dash: dash ? [4, 3] : null, width: 1.4 });
  });
  const ty = Float32Array.from(tot, v => v > 0 ? db10(v) : -Infinity);
  out.unshift(dash ? { y: ty, x0, dx, color: '#191919', dash: [4, 3], width: 1, name: 'total ref' } : { y: ty, x0, dx, fill: 'rgba(25,25,25,0.07)', color: '#191919', name: 'total' });
  let mx = -Infinity; for (const v of ty) if (isFinite(v) && v > mx) mx = v;
  return { series: out, x: [x0, x0 + nb * dx], label: sp.label, max: mx };
}

function drawChart(id, plot, sub, big = false) {
  const R = runs(), A = S.resp.A;
  const t = A.resolved.times_s[curFrame()] * 1e3;
  const mhz = A.resolved.freqs_prb_hz.map(f => f / 1e6);
  const shared = (fn) => { const ds = R.map(([, r]) => fn(r)); let mx = -Infinity; for (const d of ds) if (d) for (const v of d.data) if (isFinite(v) && v > mx) mx = v; return [ds, mx]; };
  const pair = R.length > 1;
  const cmpOpt = (i, o) => pair ? { ...o, title: R[i][0] === 'Ref' ? 'Reference' : 'Current', cbar: i === R.length - 1, ylabel: i === 0 ? o.ylabel : '', ml: i === 0 ? 42 : 24, yticks: i === 0 ? o.yticks : [] } : o;
  const tag = () => {};                                       // run labels are drawn by the heatmap itself (title)
  plot.querySelectorAll('.ab').forEach(e => e.remove());
  if (id === 'ant') {
    const [ds, mx] = shared(r => antennaGrid(r, S.view.ant));
    const cvs = canvasesFor(plot, R.length);
    const d0 = ds[0];
    sub.textContent = d0 ? `${d0.rows} × ${d0.cols} · PRB ${d0.fPrb} · ${fmt(t, 1)} ms${S.view.ant === 'phase' ? ' · rel. element 1' : ''}` : '';
    ds.forEach((d, i) => { if (!d) return; heatmap(cvs[i], d, cmpOpt(i, S.view.ant === 'phase' ? { cmap: 'cyc', vmin: -Math.PI, vmax: Math.PI, unit: 'rad', x: [0.5, d.cols + 0.5], y: [d.rows + 0.5, 0.5], xlabel: 'column', ylabel: 'row', xticks: [1, d.cols], yticks: [1, d.rows], hover: (rr, c, v) => `row ${rr + 1}, column ${c + 1} (element ${c * d.rows + rr + 1}): ${fmt(v, 2)} rad` }
      : { vmax: mx, range: 30, x: [0.5, d.cols + 0.5], y: [d.rows + 0.5, 0.5], xlabel: 'column', ylabel: 'row', xticks: [1, d.cols], yticks: [1, d.rows], hover: (rr, c, v) => `row ${rr + 1}, column ${c + 1} (element ${c * d.rows + rr + 1}): ${fmt(v, 1)} dB` })); tag(cvs[i], R[i][0]); });
  } else if (id === 'beam') {
    const [ds, mx] = shared(r => beamDomain(r, S.view.beamO));
    const cvs = canvasesFor(plot, R.length);
    sub.textContent = `2D DFT ×${S.view.beamO} · mean of ${A.resolved.freqs_prb_hz.length} PRBs · ${fmt(t, 1)} ms`;
    ds.forEach((d, i) => { if (!d) return; heatmap(cvs[i], d, cmpOpt(i, { vmax: mx, range: 30, originLower: true, x: [-0.5, 0.5], y: [-0.5, 0.5], xlabel: 'horizontal (cycles/element)', ylabel: 'vertical', hover: (rr, c, v) => `u ${fmt(c / d.cols - 0.5, 3)}, v ${fmt(rr / d.rows - 0.5, 3)}: ${fmt(v, 1)} dB` })); tag(cvs[i], R[i][0]); });
  } else if (id === 'af') {
    const [ds, mx] = shared(r => antFreq(r));
    const cvs = canvasesFor(plot, R.length);
    sub.textContent = `${ds[0] ? ds[0].rows : ''} elements × ${mhz.length} PRBs · ${fmt(t, 1)} ms`;
    ds.forEach((d, i) => { if (!d) return; heatmap(cvs[i], d, cmpOpt(i, { vmax: mx, range: 30, x: [mhz[0], mhz[mhz.length - 1]], y: [d.rows + 0.5, 0.5], xlabel: 'frequency (MHz)', ylabel: 'element', yticks: [1, 8, 16, 24, 32].filter(v => v <= d.rows), hover: (rr, c, v) => `element ${rr + 1}, ${fmt(mhz[c], 2)} MHz: ${fmt(v, 1)} dB` })); tag(cvs[i], R[i][0]); });
  } else if (id === 'tf' && S.walk) {
    const dets = R.map(([k]) => k === 'Ref' ? S.det.B : S.det.A);
    const ds = dets.map(walkTimeFreq); let mx = -Infinity; for (const d of ds) if (d) for (const v of d.data) if (isFinite(v) && v > mx) mx = v;
    const cvs = canvasesFor(plot, R.length), rbg = A.resolved.freqs_rbg_hz.map(f => f / 1e6), n = S.walk.links.length;
    sub.textContent = `stored channel (run settings) · element ${S.settings.port.m + 1} · ${n} steps × ${rbg.length} RBGs`;
    ds.forEach((d, i) => { if (!d) return; heatmap(cvs[i], d, cmpOpt(i, { vmax: mx, range: 30, originLower: true, x: [0, walkDist(n - 1)], y: [rbg[0], rbg[rbg.length - 1]], xlabel: 'distance (m)', ylabel: 'MHz', vline: walkDist(S.frame), hover: (rr, c, v) => `step ${c}, ${fmt(rbg[rr], 2)} MHz: ${fmt(v, 1)} dB` })); tag(cvs[i], R[i][0]); });
  } else if (id === 'tf') {
    const [ds, mx] = shared(r => timeFreq(r));
    const cvs = canvasesFor(plot, R.length);
    const T = A.resolved.times_s;
    sub.textContent = `element ${A.channel ? (A.channel.element % (A.channel.rows * A.channel.cols)) + 1 : ''} · ${T.length} frames × ${mhz.length} PRBs`;
    ds.forEach((d, i) => { if (!d) return; heatmap(cvs[i], d, cmpOpt(i, { vmax: mx, range: 30, originLower: true, x: [0, T[T.length - 1] * 1e3], y: [mhz[0], mhz[mhz.length - 1]], xlabel: 'time (ms)', ylabel: 'MHz', vline: t, hover: (rr, c, v) => `${fmt(T[c] * 1e3, 1)} ms, ${fmt(mhz[rr], 2)} MHz: ${fmt(v, 1)} dB` })); tag(cvs[i], R[i][0]); });
  } else if (['pdp', 'ang', 'dop'].includes(id)) {
    const key = id === 'pdp' ? 'delay' : id === 'dop' ? 'doppler' : S.view.angle;
    const cvs = canvasesFor(plot, R.length);
    const per = R.map(([k, r]) => spectrumSeries(r, key, false));
    let xr = null, label = '', mx = -Infinity;
    for (const s of per) { xr = xr ? [Math.min(xr[0], s.x[0]), Math.max(xr[1], s.x[1])] : s.x; label = s.label; mx = Math.max(mx, s.max); }
    const ylim = isFinite(mx) ? [mx - 50, mx + 3] : undefined;
    const vl = [];
    if (key === 'aod_az') { const az = A.resolved.bs_orientation_deg[0]; vl.push({ x: ((az + 540) % 360) - 180, label: 'boresight' }, { x: ((az + 32.5 + 540) % 360) - 180, dash: [1, 3] }, { x: ((az - 32.5 + 540) % 360) - 180, dash: [1, 3] }); }
    if (key === 'aod_el') { vl.push({ x: -A.resolved.bs_orientation_deg[1], label: 'boresight' }); }
    if (key === 'doppler' && A.resolved.fd_max_hz) { vl.push({ x: A.resolved.fd_max_hz, dash: [1, 3] }, { x: -A.resolved.fd_max_hz, dash: [1, 3] }); }
    sub.textContent = id === 'pdp' ? `${S.view.basis} · ${fmt((xr[1] - xr[0]) / A.spectra.delay.bins, 1)} ns bins · first ${fmt(A.spectra.delay.tau0_ns, 0)} ns`
      : id === 'dop' ? (A.resolved.speed_mps > 0 ? `${S.view.basis} · ${fmt(A.resolved.speed_mps * 3.6, 1)} km/h · ±${fmt(A.resolved.fd_max_hz, 1)} Hz` : 'user at rest: all power at 0 Hz')
        : `${S.view.basis} · 2° bins · world frame`;
    per.forEach((s, i) => lines(cvs[i], s.series, { x: xr, ylim, floorGaps: true, xlabel: label, ylabel: i === 0 ? 'dB' : '', ml: i === 0 ? 42 : 30, vlines: vl,
      title: R.length > 1 ? (R[i][0] === 'Ref' ? 'Reference' : 'Current') : null,
      xname: id === 'pdp' ? 'τ' : id === 'dop' ? 'f' : 'angle', xunit: id === 'pdp' ? 'ns' : id === 'dop' ? 'Hz' : '°' }));
  } else if (id === 'ser' && S.walk) {
    const [cv] = canvasesFor(plot, 1);
    const key = S.view.series, n = S.walk.links.length, nz = S.settings.noise;
    const bw = (S.settings.freq.num_prb || S.det.A.system.num_prb) * 12 * (S.settings.freq.scs_khz ? S.settings.freq.scs_khz * 1e3 : S.det.A.system.scs_hz);
    const val = (l, k) => { const m = l.stored || {}; if (k === 'snr_db') return m.panel_power_db == null ? NaN : nz.p_tot_dbm + m.panel_power_db + 10 * Math.log10(32) - (nz.noise_dbm_hz + nz.nf_db + nz.iot_db + 10 * Math.log10(bw)); return m[k] ?? NaN; };
    const xs = Array.from({ length: n }, (_, i) => walkDist(i));
    const series = runs().map(([k, r]) => { const isRef = k === 'Ref', det = isRef ? S.det.B : S.det.A; return { x: xs, y: Float32Array.from(S.walk.links, id => { const l = det.links.find(q => q.id === id); return l ? val(l, key) : NaN; }), color: isRef ? '#191919' : '#6a4ce2', dash: isRef ? [4, 3] : null, width: 1.6, name: k }; });
    let lo = Infinity, hi = -Infinity; for (const sr of series) for (const v of sr.y) if (isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const pad = Math.max(0.5, (hi - lo) * 0.15);
    sub.textContent = 'stored metrics along the walk (run settings)';
    if (isFinite(lo)) lines(cv, series, { x: [0, Math.max(xs[n - 1], 1e-3)], ylim: [lo - pad, hi + pad], xlabel: 'distance along the walk (m)', vlines: [{ x: walkDist(S.frame), dash: [], color: '#191919' }], xname: 'd', xunit: 'm', xdigits: 3 });
  } else if (id === 'ser') {
    const [cv] = canvasesFor(plot, 1);
    const key = S.view.series, T = A.resolved.times_s.map(x => x * 1e3);
    const series = R.map(([k, r]) => ({ x: r.resolved.times_s.map(x => x * 1e3), y: Float32Array.from(r.metrics.panel[key] || [], v => v ?? NaN), color: k === 'Ref' ? '#191919' : '#6a4ce2', dash: k === 'Ref' ? [4, 3] : null, width: 1.6, name: k === 'Ref' ? 'reference' : 'current' }));
    const unit = { panel_power_db: 'dB', snr_db: 'dB', et2_loss_db: 'dB', spatial_pr: '' }[key];
    let lo = Infinity, hi = -Infinity; for (const s of series) for (const v of s.y) if (isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const pad = Math.max(0.5, (hi - lo) * 0.15);
    const bands = A.resolved.t_valid_s && A.resolved.t_valid_s * 1e3 < T[T.length - 1] ? [{ x0: A.resolved.t_valid_s * 1e3, x1: T[T.length - 1], color: 'rgba(246,196,143,0.25)' }] : [];
    sub.textContent = `per frame · RBG centres${R.length > 1 ? ' · reference dashed' : ''}`;
    if (isFinite(lo)) lines(cv, series, { x: [T[0], Math.max(T[T.length - 1], 1e-3)], ylim: [lo - pad, hi + pad], xlabel: 'time (ms)', ylabel: unit, vlines: [{ x: t, dash: [], color: '#191919' }], bands, xname: 't', xunit: 'ms' });
    else { const ctx = cv.getContext('2d'); ctx.clearRect(0, 0, cv.width, cv.height); }
  }
}

function renderCharts() {
  if (!S.resp.A) return;
  for (const c of CHARTS) drawChart(c.id, chartEls[c.id].plot, chartEls[c.id].sub);
}
const renderFrameViews = () => { for (const id of ['ant', 'beam', 'af', 'tf', 'ser']) drawChart(id, chartEls[id].plot, chartEls[id].sub); if (!$('modal').hidden && S.modal) drawChart(S.modal.id, $('modalBody'), { textContent: '' }); };

function openModal(c) {
  S.modal = c;
  $('modalTitle').textContent = c.title;
  $('modal').hidden = false;
  $('modalBody').innerHTML = '';
  requestAnimationFrame(() => drawChart(c.id, $('modalBody'), { textContent: '' }, true));
}

// ------------------------------------------------------------------------------------------- layers
function buildLayers() {
  const box = $('layers');
  const opt = (label, key, def) => h('div', { class: 'trow' }, label, toggle(def, v => { scene.setOpts({ [key]: v }); if (key === 'showBeam' || key === 'showOther') { const l = currentLink(); scene.setStations(S.det.A.stations, l.bs, S.resp.A && S.resp.A.resolved); } }));
  box.append(h('div', { class: 'label', style: { marginBottom: '4px' } }, 'Layers'), opt('All users', 'showUsers', true), opt('3 dB beam (element)', 'showBeam', true), opt('Other stations', 'showOther', true));
}

// ------------------------------------------------------------------------------------------- export
const stem = () => `${(S.runA || 'run').split('/').pop()}_link${S.linkId}${S.resp.B ? '_vs_ref_' + S.ref.run.split('/').pop() : ''}`;
function exportScene() { download(stem() + '_scene.png', scene.screenshot()); }
function exportCharts() {
  const cards = [...document.querySelectorAll('#charts .chart')];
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
  for (const [k, sp] of Object.entries(r.spectra)) o.spectra[k] = { label: sp.label, edges: sp.edges, bins: sp.bins, classes: CLASSES, panel: Array.from(sp._panel), omni: Array.from(sp._omni) };
  o.note = 'Arrays in {dtype, shape, b64}: little-endian float32, complex values as trailing [re, im]. channel.H [frames, PRBs, ports]; channel.tf [times, PRBs]; H0 [RBGs, ports] at t = 0.';
  return o;
}
function exportJson() {
  const data = { exported: new Date().toISOString(), current: strip(S.resp.A), reference: strip(S.resp.B) };
  download(stem() + '.json', new Blob([JSON.stringify(data)], { type: 'application/json' }));
}
function exportCsv() {
  const A = S.resp.A; if (!A) return;
  const rows = [['run', 'pass', 'index', 'class', 'interactions', 'sequence', 'tau_ns', 'p_panel_db', 'p_omni_db', 'rel_db', 'aod_az_deg', 'aod_el_deg', 'aoa_az_deg', 'aoa_el_deg', 'doppler_hz']];
  for (const [k, r] of runs()) for (const p of r.paths.rays) rows.push([k === 'Ref' ? 'reference:' + r.run : r.run, p.pass, p.i, CLASSES[p.cls], p.depth, '"' + seqText(p) + '"', p.tau_ns, p.p_panel_db, p.p_omni_db, p.rel_db, ...p.aod, ...p.aoa, p.fd_hz]);
  const fr = [['run', 't_ms', 'panel_power_db', 'snr_db', 'et2_loss_db', 'spatial_pr']];
  for (const [k, r] of runs()) r.resolved.times_s.forEach((t, i) => fr.push([r.run, t * 1e3, ...['panel_power_db', 'snr_db', 'et2_loss_db', 'spatial_pr'].map(m => (r.metrics.panel[m] || [])[i] ?? '')]));
  const om = [['run', 'metric', 'value']];
  for (const [k, r] of runs()) for (const [m, v] of Object.entries(r.metrics.omni || {})) om.push([r.run, m, v]);
  const csv = ['# drawn paths', ...rows.map(r => r.join(',')), '', '# panel metrics per frame', ...fr.map(r => r.join(',')), '', '# omni metrics of the selection', ...om.map(r => r.join(','))].join('\n');
  download(stem() + '.csv', new Blob([csv], { type: 'text/csv' }));
}

init().catch(e => { console.error(e); showWarn([{ text: 'Start failed: ' + e.message }]); });
