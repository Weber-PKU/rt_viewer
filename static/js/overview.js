// Overview: what the open run is, whether it is sound, and where its stations and users are, on one page.
import { h, esc, fmtInt, pct } from './util.js';

let ctx = null, alive = 0;          // {getRun, getJson}
export function initOverview(c) { ctx = c; }

export function showOverview(page) {
  const r = ctx.getRun(); if (!r) return;
  const me = ++alive, box = (title, el) => h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('span', { class: 'label' }, title)), el);
  const what = h('div', { class: 'card-body rp-body' }), records = h('div', { class: 'card-body rp-body' }), where = h('div', { class: 'card-body' });
  page.replaceChildren(h('div', { class: 'ov-col' }, box('Run', what), box('Records and checks', records)), h('div', { class: 'ov-col' }, box('Stations and users', where)));
  overview(what, r.det);
  if (r.det.track) where.append(topView(r.det, new Set(r.det.links.map(l => l.ue))));
  else where.append(topView({ ...r.det, track: { ue_tracks: Object.fromEntries(r.det.links.map(l => [l.point ?? l.id, [l.position]])) } }, new Set(r.det.links.map(l => l.point ?? l.id))));
  health(records, r.det, () => me === alive);
}

const kv = rows => h('table', { class: 'rp-kv' }, ...rows.filter(Boolean).map(([k, v]) =>
  h('tr', {}, h('th', {}, k), h('td', {}, v ?? '—'))));
const gb = b => b === null || b === undefined ? '—' : (b >= 2 ** 30 ? (b / 2 ** 30).toFixed(2) + ' GB' : (b / 2 ** 20).toFixed(1) + ' MB');
const hours = s => s === null || s === undefined ? '—' : (s >= 3600 ? (s / 3600).toFixed(2) + ' h' : Math.round(s) + ' s');

// ------------------------------------------------------------------------------------------------ overview
function overview(body, det) {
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
}

// Stations and user tracks from above.
function topView(det, linked) {
  const H = 560, minW = 420;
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
    const p = t[t.length - 1];
    add('circle', { cx: X(p[0]), cy: Y(p[1]), r: on ? 3.2 : 2, fill: on ? '#6a4ce2' : '#c9c4dd' });
    if (on) {                                    // one label per 14 px cell: crowded UEs share it
      const key = `${Math.round(X(t[0][0]) / 40)},${Math.round(Y(t[0][1]) / 14)}`;
      (labels[key] = labels[key] || { x: X(t[0][0]), y: Y(t[0][1]), ids: [] }).ids.push(id);
    }
  }
  for (const L of Object.values(labels)) add('text', { x: L.x + 5, y: L.y - 5, 'font-size': 11, fill: '#3b2f78' }, `${det.track.time ? 'UE ' : ''}${L.ids.join(', ')}`);
  for (const b of det.stations) {
    add('rect', { x: X(b.position[0]) - 4, y: Y(b.position[1]) - 4, width: 8, height: 8, fill: '#ec4647' });
    add('text', { x: X(b.position[0]) + 6, y: Y(b.position[1]) + 4, 'font-size': 12, 'font-weight': 600, fill: '#a32223' }, b.name);
  }
  add('text', { x: W - pad, y: H - 6, 'font-size': 10, fill: '#888', 'text-anchor': 'end' },
    `top view, ${Math.round((x1 - x0))} × ${Math.round(y1 - y0)} m; purple: linked users (dot: the end of the way), grey: others`);
  return h('div', { class: 'rp-topwrap' }, svg);
}

// ------------------------------------------------------------------------------------------------ health
async function health(body, det, wanted) {
  body.appendChild(h('div', { class: 'note' }, 'reading the run\'s records…'));
  let r;
  try { r = await ctx.getJson(`/api/run/health?id=${encodeURIComponent(det.summary.id)}`); }
  catch (e) { body.replaceChildren(h('div', { class: 'note warn' }, `Cannot read: ${e.message}`)); return; }
  if (!wanted()) return;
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
