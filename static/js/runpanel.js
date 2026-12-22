// Run panel: overview, health and export of the open run.
// Overview: what the run is (window, stations, users, engine) and a top view of stations and user tracks.
// Health: the run's own records (sizes, time per stage, monitor) and, if present, its acceptance check.
// Export: exportpanel.js.
import { $, h, esc, fmt, fmtInt, pct } from './util.js';
import { exportTab, stopExportTab } from './exportpanel.js';

let ctx = null;          // {getRun, getSettings, getJson, postJson}
let tab = 'overview';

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

function close() { $('runPanel').hidden = true; stopExportTab(); }

function renderTabs() {
  const t = $('rpTabs'); t.innerHTML = '';
  for (const [k, name] of [['overview', 'Overview'], ['health', 'Health'], ['export', 'Export']]) {
    const b = h('button', { class: 'pill' + (k === tab ? ' on' : '') }, name);
    b.onclick = () => { tab = k; renderTabs(); render(); };
    t.appendChild(b);
  }
}

function render() {
  stopExportTab();
  const body = $('rpBody'); body.innerHTML = '';
  if (tab === 'export') exportTab(body, ctx, topView); else ({ overview, health })[tab](body);
}

export const kv = rows => h('table', { class: 'rp-kv' }, ...rows.filter(Boolean).map(([k, v]) =>
  h('tr', {}, h('th', {}, k), h('td', {}, v ?? '—'))));
export const gb = b => b === null || b === undefined ? '—' : (b >= 2 ** 30 ? (b / 2 ** 30).toFixed(2) + ' GB' : (b / 2 ** 20).toFixed(1) + ' MB');
const hours = s => s === null || s === undefined ? '—' : (s >= 3600 ? (s / 3600).toFixed(2) + ' h' : Math.round(s) + ' s');

// ------------------------------------------------------------------------------------------------ overview
function overview(body) {
  const { det } = ctx.getRun();
  const i = det.info || {}, s = det.summary, tr = det.track;
  const linked = new Set(det.links.map(l => l.ue));
  body.appendChild(kv([
    ['Name', esc(s.name)], ['Note', esc(s.note || '')], ['Type', tr ? 'tracking: a moving world, every path stored each millisecond' : 'static: fixed positions, one snapshot'],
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

// Stations and user tracks from above. linked: users drawn in full colour; onUser(id): a click on a track.
function topView(det, linked, onUser = null, H = 400, minW = 520) {
  const pad = 28;
  const pts = [];
  det.stations.forEach(b => pts.push(b.position));
  Object.values(det.track.ue_tracks).forEach(t => t.forEach(p => pts.push(p)));
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const sc = (H - 2 * pad) / Math.max(y1 - y0, 1), W = Math.max(minW, 2 * pad + (x1 - x0) * sc);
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
    if (onUser) {                                // a wide transparent stroke is easier to hit than the track
      const hit = add('polyline', { points: t.map(p => `${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(' '), fill: 'none', stroke: 'transparent', 'stroke-width': 12, 'pointer-events': 'stroke', style: 'cursor:pointer' });
      const tip = document.createElementNS(ns, 'title'); tip.textContent = `UE ${id}: click to ${on ? 'leave out' : 'add'}`; hit.appendChild(tip);
      hit.addEventListener('click', () => onUser(+id));
    }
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
    onUser ? `${Math.round(x1 - x0)} × ${Math.round(y1 - y0)} m; click a user` : `top view, ${Math.round((x1 - x0))} × ${Math.round(y1 - y0)} m; purple: linked UEs (dot = end), grey: other UEs`);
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
