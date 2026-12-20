// Run panel: overview, health and export of the open run (a tracked world run is one simulation, one project).
// Overview: what the run is (window, stations, UEs, engine, code) and a top view of stations and UE tracks.
// Health: the run's own records (sizes, time per stage, monitor) and, if present, its acceptance check (check/check.json).
// Export: channels H[tick, freq, port] and per-ms path tables of chosen links and ticks, synthesised by this viewer's
// local Python with the current Parameters (panel, UE antenna, polarisation, frequency grid); written to the project's
// exports/ folder.
import { $, h, esc, fmt, fmtInt, pct } from './util.js';

let ctx = null;          // {getRun, getSettings, getJson, postJson}
let tab = 'overview', pollTimer = null;

export function initRunPanel(c) {
  ctx = c;
  const panel = h('div', { id: 'runPanel', hidden: true },
    h('div', { class: 'rp-card card' },
      h('div', { class: 'card-head' },
        h('span', { class: 'label', id: 'rpTitle' }, 'Run'),
        h('div', { class: 'pills', id: 'rpTabs' }),
        h('button', { class: 'btn-round sm', id: 'rpClose', title: 'Close (Esc)' }, '×')),
      h('div', { id: 'rpBody', class: 'rp-body' })));
  document.body.appendChild(panel);
  $('rpClose').onclick = close;
  panel.addEventListener('click', e => { if (e.target === panel) close(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.hidden) close(); });
}

export function openRunPanel(which = 'overview') {
  const r = ctx.getRun();
  if (!r || !r.det) return;
  tab = which;
  $('runPanel').hidden = false;
  $('rpTitle').textContent = r.det.summary.name;
  renderTabs();
  render();
}

function close() { $('runPanel').hidden = true; clearTimeout(pollTimer); }

function renderTabs() {
  const t = $('rpTabs'); t.innerHTML = '';
  for (const [k, name] of [['overview', 'Overview'], ['health', 'Health'], ['export', 'Export']]) {
    const b = h('button', { class: 'pill' + (k === tab ? ' on' : '') }, name);
    b.onclick = () => { tab = k; renderTabs(); render(); };
    t.appendChild(b);
  }
}

function render() {
  clearTimeout(pollTimer);
  const body = $('rpBody'); body.innerHTML = '';
  ({ overview, health, export: exportTab })[tab](body);
}

const kv = rows => h('table', { class: 'rp-kv' }, ...rows.filter(Boolean).map(([k, v]) =>
  h('tr', {}, h('th', {}, k), h('td', {}, v ?? '—'))));
const gb = b => b === null || b === undefined ? '—' : (b >= 2 ** 30 ? (b / 2 ** 30).toFixed(2) + ' GB' : (b / 2 ** 20).toFixed(1) + ' MB');
const hours = s => s === null || s === undefined ? '—' : (s >= 3600 ? (s / 3600).toFixed(2) + ' h' : Math.round(s) + ' s');

// ------------------------------------------------------------------------------------------------ overview
function overview(body) {
  const { det } = ctx.getRun();
  const i = det.info || {}, s = det.summary, tr = det.track;
  const linked = new Set(det.links.map(l => l.ue));
  body.appendChild(kv([
    ['Name', esc(s.name)], ['Note', esc(s.note || '')], ['Format', esc(s.format)],
    ['Project', esc(det.project ? det.project.path || det.project.name : '')],
    tr && ['World', `${esc((i.world && i.world.spec && i.world.spec.id) || i.world?.kind || '')}, ${tr.time.start_ms}–${tr.time.stop_ms} ms, UE orientation ${esc(tr.orientation_policy)}`],
    ['Stations', esc(s.stations.join(', '))],
    tr && ['UEs', `${linked.size} linked (${[...linked].sort((a, b) => a - b).join(', ')}) of ${tr.ues.length} in the world; ${tr.agents.length} agents`],
    ['Links', fmtInt(s.links)],
    ['Engine', esc(s.sionna_rt || '')], ['Code', esc(i.code_version || '')], ['Host', esc(i.host || '')],
    ['Created', esc(s.created || '')],
    tr && ['Complete', tr.complete ? 'yes' : 'no (ticks beyond the last block have no paths)'],
  ].map(x => x && [x[0], h('span', { html: String(x[1]) })])));
  if (tr) body.appendChild(topView(det, linked));
}

function topView(det, linked) {
  const pad = 28;
  const pts = [];
  det.stations.forEach(b => pts.push(b.position));
  Object.values(det.track.ue_tracks).forEach(t => t.forEach(p => pts.push(p)));
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const H = 400, sc = (H - 2 * pad) / Math.max(y1 - y0, 1), W = Math.max(520, 2 * pad + (x1 - x0) * sc);
  const X = x => pad + (x - x0) * sc, Y = y => H - pad - (y - y0) * sc;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('class', 'rp-top');
  const add = (tag, at, text) => { const e = document.createElementNS(ns, tag); for (const k in at) e.setAttribute(k, at[k]); if (text) e.textContent = text; svg.appendChild(e); return e; };
  const labels = {};
  for (const [id, t] of Object.entries(det.track.ue_tracks)) {
    if (!t.length) continue;
    const on = linked.has(+id);
    add('polyline', { points: t.map(p => `${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(' '), fill: 'none',
      stroke: on ? '#6a4ce2' : '#c9c4dd', 'stroke-width': on ? 2.2 : 1.2 });
    const p = t[t.length - 1];
    add('circle', { cx: X(p[0]), cy: Y(p[1]), r: on ? 3.2 : 2, fill: on ? '#6a4ce2' : '#c9c4dd' });
    if (on) {                                    // one label per 14 px cell: crowded UEs share it
      const key = `${Math.round(X(t[0][0]) / 40)},${Math.round(Y(t[0][1]) / 14)}`;
      (labels[key] = labels[key] || { x: X(t[0][0]), y: Y(t[0][1]), ids: [] }).ids.push(id);
    }
  }
  for (const L of Object.values(labels)) add('text', { x: L.x + 5, y: L.y - 5, 'font-size': 11, fill: '#3b2f78' }, `UE ${L.ids.join(', ')}`);
  for (const b of det.stations) {
    add('rect', { x: X(b.position[0]) - 4, y: Y(b.position[1]) - 4, width: 8, height: 8, fill: '#ec4647' });
    add('text', { x: X(b.position[0]) + 6, y: Y(b.position[1]) + 4, 'font-size': 12, 'font-weight': 600, fill: '#a32223' }, b.name);
  }
  add('text', { x: W - pad, y: H - 6, 'font-size': 10, fill: '#888', 'text-anchor': 'end' },
    `top view, ${Math.round((x1 - x0))} × ${Math.round(y1 - y0)} m; purple: linked UEs (dot = end), grey: other UEs`);
  return h('div', { class: 'rp-topwrap' }, svg);
}

// ------------------------------------------------------------------------------------------------ health
async function health(body) {
  const { det } = ctx.getRun();
  body.appendChild(h('div', { class: 'note' }, 'reading the run\'s records…'));
  let r;
  try { r = await ctx.getJson(`/api/run/health?id=${encodeURIComponent(det.summary.id)}`); }
  catch (e) { body.innerHTML = ''; body.appendChild(h('div', { class: 'note warn' }, `Cannot read: ${esc(e.message)}`)); return; }
  if (tab !== 'health') return;
  body.innerHTML = '';
  const total = Object.values(r.sizes || {}).reduce((a, b) => a + b, 0);
  body.appendChild(kv([
    ['Complete', r.complete === false ? 'no' : 'yes'],
    r.progress && ['Progress', `${fmtInt(r.progress.ticks_done)} of ${fmtInt(r.progress.ticks_total)} ms, ${hours(r.progress.seconds)} so far, about ${hours(r.progress.eta_seconds)} left (${esc(r.progress.updated)})`],
    ['Time', `${hours(r.seconds_total)}${r.sessions ? `, ${r.sessions} session(s)` : ''}; GPU peak ${r.gpu_peak_mib ? fmtInt(r.gpu_peak_mib) + ' MiB' : '—'}`],
    r.seconds && ['Per stage', Object.entries(r.seconds).map(([k, v]) => `${k} ${hours(v)}`).join(', ')],
    ['Size', `${gb(total)}: ` + Object.entries(r.sizes || {}).map(([k, v]) => `${k} ${gb(v)}`).join(', ')],
    r.monitor && ['Store gap', `${fmtInt(r.monitor.store_gap.alarms)} alarms in ${fmtInt(r.monitor.store_gap.checks)} checks (threshold ${pct(r.monitor.miss_alarm)} of a link's power); worst ${pct(r.monitor.store_gap.worst, 2)}`],
    r.monitor && ['Launch vs solved', `worst ${pct(r.monitor.launch_vs_solved.worst, 2)}, median of per-check worst ${pct(r.monitor.launch_vs_solved.median_of_max, 3)}`],
  ].map(x => x && [x[0], String(x[1])])));
  if (r.check) {
    const c = r.check;
    body.appendChild(h('div', { class: 'rp-sub' }, `Acceptance check: `, h('b', { class: c.verdict === 'pass' ? 'ok' : 'bad' }, c.verdict), ` (${esc(c.checked)})`));
    const t = h('table', { class: 'rp-grid' }, h('tr', {}, h('th', {}, 'Check'), h('th', {}, 'Verdict'), h('th', {}, 'Criterion'), h('th', {}, 'Value')));
    for (const [k, v] of Object.entries(c.checks)) {
      let val = v.value;
      if (val && val.samples) val = { ...val, samples: val.samples.length };
      t.appendChild(h('tr', {}, h('td', {}, k), h('td', { class: v.verdict === 'FAIL' ? 'bad' : '' }, v.verdict), h('td', {}, v.criterion),
        h('td', { class: 'mono' }, JSON.stringify(val).slice(0, 260))));
    }
    body.appendChild(t);
  } else body.appendChild(h('div', { class: 'note' }, 'No acceptance check in this run (check/check.json); tools/track_check.py writes it.'));
}

// ------------------------------------------------------------------------------------------------ export
function exportTab(body) {
  const { det } = ctx.getRun();
  const tr = det.track;
  const st = ctx.getSettings() || {};
  const form = {
    name: h('input', { class: 'input', value: `${det.summary.name}_H` }),
    links: h('input', { class: 'input', value: 'all', title: 'all, or ids and ranges: 0-7, 12' }),
    t0: h('input', { class: 'input num', type: 'number', value: tr ? tr.time.start_ms : 0 }),
    t1: h('input', { class: 'input num', type: 'number', value: tr ? tr.time.stop_ms : 0 }),
    step: h('input', { class: 'input num', type: 'number', value: 1, min: 1 }),
    freq: h('select', { class: 'select' }, h('option', { value: 'rbg' }, 'RBG centres'), h('option', { value: 'prb' }, 'PRB centres')),
    diffuse: h('select', { class: 'select' }, h('option', { value: 'none' }, 'leave out'),
      h('option', { value: 'preview' }, 'preview paths (nearest 100 ms preview)'),
      tr ? h('option', { value: 'full' }, 'full: re-solved from the scatterer set (GPU, weber.3)') : ''),
    paths: h('input', { type: 'checkbox' }),
    settings: h('select', { class: 'select' }, h('option', { value: 'current' }, 'current Parameters'), h('option', { value: 'run' }, 'the run\'s system (as stored)')),
  };
  const sy = det.system || {};                     // null in Parameters means "as in the run"
  const pick = (o, d) => Object.fromEntries(Object.keys({ ...d, ...o }).map(k => [k, o && o[k] !== null && o[k] !== undefined ? o[k] : d[k]]));
  const b = pick(st.bs || {}, sy.panel || {}), u = pick(st.ue || {}, sy.ue || {}), f = pick(st.freq || {}, sy);
  const row = (label, el, note) => h('div', { class: 'rp-row' }, h('span', { class: 'rp-l' }, label), el, note ? h('span', { class: 'note' }, note) : '');
  body.append(
    row('Name', form.name),
    row('Links', form.links, `${det.links.length} links; ids from the Links list`),
    tr ? row('Ticks', h('span', {}, form.t0, ' to ', form.t1, ' ms, every ', form.step, ' ms')) : '',
    row('Frequency', form.freq),
    row('Antennas', form.settings, `current: panel ${b.num_rows}×${b.num_cols} ${esc(b.pattern)} ${esc(b.polarization)}, UE ${esc(u.pattern)} ${esc(u.polarization)}, ${f.num_prb} PRB in RBGs of ${f.rbg_size}; change them in Parameters`),
    row('Diffuse', form.diffuse, 'full runs campus_rt\'s tools/track_export.py on this computer\'s GPU; "Server commands" gives the same export for a server'),
    tr ? row('Path tables', h('label', {}, form.paths, ' also save the stored per-ms paths of each link')) : '');
  const est = h('div', { class: 'note' });
  const go = h('button', { class: 'btn-text' }, 'Start export');
  const chk = h('button', { class: 'btn-text' }, 'Estimate');
  const srvBtn = h('button', { class: 'btn-text' }, 'Server commands');
  const srvTxt = h('textarea', { class: 'rp-cmd', readonly: true, hidden: true, rows: 9 });
  body.append(h('div', { class: 'rp-row' }, chk, go, tr ? srvBtn : '', est), srvTxt);
  srvBtn.onclick = async () => {
    try { const r = await ctx.postJson('/api/export/server', { spec: spec() }); srvTxt.value = r.text; srvTxt.hidden = false; srvTxt.select(); }
    catch (e) { est.textContent = e.message; }
  };
  const jobs = h('div', { class: 'rp-jobs' }); body.appendChild(jobs);
  const spec = () => {
    const s = { run: det.summary.id, name: form.name.value, freq: form.freq.value, diffuse: form.diffuse.value,
      paths: form.paths.checked, links: parseIds(form.links.value) };
    if (tr) Object.assign(s, { t0_ms: +form.t0.value, t1_ms: +form.t1.value, step_ms: +form.step.value });
    if (form.settings.value === 'current') s.settings = st;
    return s;
  };
  chk.onclick = async () => {
    try { const e = await ctx.postJson('/api/export/estimate', { spec: spec() });
      est.textContent = `${fmtInt(e.links)} links × ${fmtInt(e.ticks)} ticks × ${e.F} freqs × ${e.K} ports: H ${gb(e.bytes_H)}` +
        (form.diffuse.value === 'full' ? (e.full.ok ? `; full diffuse here: about ${Math.round(e.ticks * e.links * 0.2)}–${Math.round(e.ticks * e.links * 0.6)} s on the GPU`
          : `; full diffuse not available here: ${e.full.reason}`) : ''); }
    catch (e) { est.textContent = e.message; }
  };
  go.onclick = async () => {
    try { await ctx.postJson('/api/export/start', { spec: spec() }); est.textContent = 'started'; pollJobs(jobs); }
    catch (e) { est.textContent = e.message; }
  };
  pollJobs(jobs);
}

function parseIds(txt) {
  txt = (txt || '').trim();
  if (!txt || txt === 'all') return 'all';
  const out = [];
  for (const part of txt.split(/[,\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)-(\d+)$/);
    if (m) for (let k = +m[1]; k <= +m[2]; k++) out.push(k); else out.push(+part);
  }
  return out;
}

async function pollJobs(el) {
  clearTimeout(pollTimer);
  let j;
  try { j = await ctx.getJson('/api/exports'); } catch (e) { return; }
  if (tab !== 'export') return;
  el.innerHTML = '';
  if (!j.jobs.length) { el.appendChild(h('div', { class: 'note' }, 'No exports in this viewer session yet.')); return; }
  for (const x of j.jobs) {
    const pr = x.total ? x.done / x.total : 0;
    const cancel = h('button', { class: 'btn-text sm' }, 'Cancel');
    cancel.onclick = () => ctx.postJson('/api/export/cancel', { id: x.id }).then(() => pollJobs(el));
    el.appendChild(h('div', { class: 'rp-job' },
      h('span', { class: 'mono' }, x.id), h('span', {}, ` ${x.status} ${fmtInt(x.done)}/${fmtInt(x.total)} (${(pr * 100).toFixed(0)} %), ${Math.round(x.elapsed_s)} s`),
      x.status === 'running' ? cancel : '',
      h('div', { class: 'note' }, x.error ? `error: ${x.error}` : `→ ${x.out}`)));
  }
  if (j.jobs.some(x => x.status === 'running' || x.status === 'queued')) pollTimer = setTimeout(() => pollJobs(el), 1000);
}
