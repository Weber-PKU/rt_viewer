// The window behind "Details and checks" of the Run card: what the open run is, how it was made and whether it is sound.
// Plain words first; the raw records and the versions are folded away below.
import { $, h, fmt, fmtInt, pct, matName, more, hz } from './util.js';
import { antennaText } from './antenna.js';
import { bySite, sitesInWords } from './sites.js';
import { color } from './theme.js';

let ctx = null, alive = 0;          // {getRun, getJson, open(link, tick)}
export function initOverview(c) {
  ctx = c;
  $('ovClose').onclick = closeOverview;
  $('overview').onclick = e => { if (e.target === $('overview')) closeOverview(); };
}
export const overviewOpen = () => !$('overview').hidden;
export function closeOverview() { $('overview').hidden = true; alive++; }

export function openOverview() {
  const r = ctx.getRun(), page = $('ovBody'); if (!r) return;
  $('ovTitle').textContent = r.det.summary.name; $('overview').hidden = false; page.scrollTop = 0;
  const me = ++alive, box = title => { const b = h('div', { class: 'card-body rp-body' }); return [h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('span', { class: 'label' }, title)), b), b]; };
  const [c1, what] = box('What it is'), [c2, setup] = box('Set-up'), [c3, checks] = box('Checks'), [c4, where] = box('Stations and users'), [c5, tech] = box('Records and versions');
  page.replaceChildren(h('div', { class: 'ov-col' }, c1, c2, c3), h('div', { class: 'ov-col' }, c4, c5));
  const det = r.det, linked = new Set(det.links.map(l => l.ue));
  what.append(kv(run(det, linked)));
  setup.append(kv(setUp(det)));
  where.append(topView(det.track ? det : { ...det, track: { ue_tracks: Object.fromEntries(det.links.map(l => [l.ue, [l.position]])) } }, linked));
  records(checks, tech, det, () => me === alive);
}

const kv = rows => h('table', { class: 'rp-kv' }, ...rows.filter(Boolean).map(([k, v, tip]) => h('tr', { title: tip || null }, h('th', {}, k), h('td', {}, v ?? '—'))));
const gb = b => b === null || b === undefined ? '—' : (b >= 2 ** 30 ? (b / 2 ** 30).toFixed(2) + ' GB' : (b / 2 ** 20).toFixed(1) + ' MB');
const hours = s => s === null || s === undefined ? '—' : (s >= 3600 ? (s / 3600).toFixed(1) + ' h' : s >= 120 ? Math.round(s / 60) + ' min' : Math.round(s) + ' s');

// ------------------------------------------------------------------------------------------------ what it is, how it was made
function run(det, linked) {
  const s = det.summary, i = det.info || {}, tr = det.track;
  return [s.note && ['Note', s.note], ['Kind', tr ? `tracking: a moving world, every path stored every ${tr.time.step_ms || 1} ms` : 'static: fixed positions, one snapshot'],
    tr && ['Time', `${fmt((tr.time.stop_ms - tr.time.start_ms) / 1000, 1)} s (${tr.time.start_ms}–${tr.time.stop_ms} ms)${tr.complete ? '' : ', not complete: ticks beyond the last block have no paths'}`],
    ['Links', `${fmtInt(s.links)}: ${s.stations.length} stations (${sitesInWords(det.stations)}) × ${linked.size} users`],
    tr && ['World', `${(i.world && i.world.spec && i.world.spec.id) || (i.world && i.world.kind) || ''}: ${count(tr, 'pedestrian')} walking, ${count(tr, 'standing')} standing, ${count(tr, 'cyclist')} cyclists, ${count(tr, 'car')} cars; ${tr.ues.length} of them carry a user`],
    ['Made', `${s.created || '—'} on ${i.host || '—'}`], det.visual && det.visual.attribution && ['Realistic view', det.visual.attribution]];
}
const count = (tr, c) => tr.agents.filter(a => a.class === c).length;

const million = x => typeof x === 'number' ? (x >= 1e6 ? `${+(x / 1e6).toFixed(1)} million` : fmtInt(x)) : '—';
function mechanisms(c) {
  return [c.los && 'line of sight', c.specular_reflection && 'reflection', c.diffraction && 'diffraction', c.diffuse_reflection && 'diffuse scattering', c.refraction && 'transmission'].filter(Boolean).join(', ');
}
const holds = i => { const w = (i.modifiers || []).find(m => m.name === 'buildings'); return w && `waves enter; those with users: ${w.buildings.map(b => `${b.name} (${b.walls.replace('_', ' ')} walls, ${w.wall_db[b.walls]} dB)`).join(', ')}`; };
const pass = c => c && `${mechanisms(c)}; up to ${c.max_depth} interactions, ${million(c.samples_per_src)} rays per station`;
function setUp(det) {
  const i = det.info || {}, sc = i.scene || {}, sy = det.system || {}, over = Object.keys(i.material_overrides || {});
  const tr = det.track, st = det.stations[0] || {};
  return [['Scene', `${i.site || ''} ${sc.version ?? '—'}, ${sc.detail ?? 'simple'} mesh (${sc.rt_dir || 'rt'})${sc.clutter ? ', with street clutter' : ''}`],
    ['Materials', `library v${i.library_version ?? '—'}, ${det.materials.length} in use${over.length ? `; changed: ${over.map(matName).join(', ')}` : ''}`],
    ['Carrier', `${hz(det.summary.frequency_hz)}, ${sy.num_prb} PRB at ${sy.scs_hz / 1e3} kHz (${hz(sy.num_prb * 12 * sy.scs_hz)}), RBG ${sy.rbg_size}`],
    ['Station', `${antennaText(st.panel || sy.panel)}; ${fmt((st.position || [])[2], 0)} m high, ${fmt(st.downtilt_deg, 1)}° down`],
    ['User', antennaText({ num_rows: 1, num_cols: 1, ...sy.ue }) + (tr ? (tr.orientation_policy === 'heading' ? ', turned along its way' : ', one random orientation each') : ', one random orientation each')],
    ['Main paths', pass(i.pass1)], ['Diffuse paths', i.pass2 ? pass(i.pass2) : 'not traced'], i.pass3 && ['Transmission', pass(i.pass3)], holds(i) && ['Buildings', holds(i), 'Rooms are not modelled: the paths are weakened by the wall and by how deep inside the user is'],
    tr && ['Tracking', `rays look for new paths every ${i.time.discovery_ms} ms; every known path is solved every ${tr.time.step_ms || 1} ms${i.blockage === 'knife_edge' ? ', shaded by the bodies near it' : ''}; diffuse paths are kept as a preview every ${tr.time.preview_ms} ms`]];
}

// ------------------------------------------------------------------------------------------------ checks and records
const CHECKS = {              // name in check.json -> [what it asks, the answer in words]
  complete: ['Every file is there', v => v.n_missing ? `${v.n_missing} files missing` : 'none missing'],
  integrity: ['No file changed since the run', v => `${v.blocks_recorded - v.mismatched.length} of ${v.blocks_expected} blocks unchanged`],
  decode: ['Every stored path can be read', v => `${million(v.rows)} path solutions, ${v.n_errors} errors`],
  continuity: ['Power changes smoothly', v => `${fmtInt(v.steps_over_3db)} of ${fmtInt(v.steps)} steps of ${v.step_ms || 1} ms exceed 3 dB; the largest is ${fmt(v.worst_db, 1)} dB`],
  monitor: ['Paths were found in time', v => `${pct(v.store_gap_alarm_share_of_link_checks)} of the checks found one late (at most 10% allowed)`],
  resolve: ['Stored paths equal a fresh solution', v => differ(v, 45)],
  diffuse: ['Diffuse previews equal a fresh solution', v => v ? differ(v, 45) : 'no diffuse pass'],
  'files, geometry, objects': ['Files agree, path lengths match the delays', v => v.problems.length ? v.problems.join('; ') : `${Object.keys(v.passes).length} files, no problem`],
  channel: ['Stored channel equals its paths', v => v.worst_link_nmse_db === null ? 'no stored channel' : `differs by ${fmt(v.worst_link_nmse_db, 0)} dB (limit −40 dB)`],
};
function differ(v, limit) {
  const n = Array.isArray(v.samples) ? v.samples.length : v.samples, e = v.worst_nmse_db;
  return e === null || e === undefined ? 'nothing to compare' : `${n} samples, ${e < -200 ? 'identical' : `differ by ${fmt(e, 0)} dB at most (limit −${limit} dB)`}`;
}
const STAGES = { discover_total: 'finding paths', solve_total: 'solving them', gapcheck: 'checking', flush_total: 'writing', wait_for_disk: 'waiting for the disk' };

async function records(checks, tech, det, wanted) {
  checks.append(h('div', { class: 'note' }, 'reading the run\'s records…'));
  let r, about = null;
  try { [r, about] = await Promise.all([ctx.getJson(`/api/run/health?id=${encodeURIComponent(det.summary.id)}`), ctx.getJson('/api/about').catch(() => null)]); }
  catch (e) { checks.replaceChildren(h('div', { class: 'note warn' }, `Cannot read: ${e.message}`)); return; }
  if (!wanted()) return;
  checks.replaceChildren();
  const c = r.check;
  if (!c) checks.append(h('div', { class: 'note' }, 'This run was not checked (the engine does it: sim/cli.py check <run>).'));
  else {
    checks.append(h('div', { class: 'rp-sub' }, h('b', { class: c.verdict === 'pass' ? 'ok' : 'bad' }, c.verdict === 'pass' ? 'Passed' : 'Failed'), ` on ${c.checked}`));
    checks.append(h('table', { class: 'rp-grid' }, ...Object.entries(c.checks).map(([k, v]) => {
      const [ask, say] = CHECKS[k] || [k, x => JSON.stringify(x).slice(0, 200)];
      let text; try { text = say(v.value); } catch { text = JSON.stringify(v.value).slice(0, 200); }
      const at = k === 'continuity' && v.value && v.value.worst_at;
      return h('tr', { title: v.criterion }, h('td', { class: v.verdict === 'pass' ? 'ok' : v.verdict === 'FAIL' ? 'bad' : 'dim' }, { pass: '✓', FAIL: '✗' }[v.verdict] || '·'), h('td', {}, ask),
        h('td', {}, text, at && det.track ? h('button', { class: 'btn-text sm', title: `Link ${at.link} at ${at.tick} ms in Explore`, onclick: () => { closeOverview(); ctx.open(at.link, at.tick); } }, 'Show it') : ''));
    })));
  }
  const total = Object.values(r.sizes || {}).reduce((a, b) => a + b, 0), sec = r.seconds, m = r.monitor;
  const time = r.seconds_total ?? (typeof sec === 'number' ? sec : null);
  tech.append(kv([
    r.progress && ['Progress', `${fmtInt(r.progress.ticks_done)} of ${fmtInt(r.progress.ticks_total)} ms, about ${hours(r.progress.eta_seconds)} left (${r.progress.updated})`],
    ['Run time', hours(time) + (sec && typeof sec === 'object' ? `: ${Object.entries(STAGES).filter(([k]) => sec[k]).map(([k, t]) => `${t} ${hours(sec[k])}`).join(', ')}` : '')],
    ['On disk', gb(total)], ['Engine', `sionna-rt ${r.sionna_rt || '—'}`],
    about && ['This viewer', `v${about.version}${about.tools.problem ? '' : ', its engine fits'}`]]));
  if (about && about.tools.problem) tech.append(h('div', { class: 'note warn' }, about.tools.problem));
  const i = det.info || {};
  tech.append(more('ovTech', 'Versions and paths', kv([
    ['Project', det.project ? det.project.path || det.project.name : ''], ['Made with', `engine ${i.code_version || '—'}${i.site_version ? `, site ${i.site_version}` : ''}`],
    about && ['Reads runs with', `${about.tools.path}${about.tools.commit ? ` (${about.tools.commit})` : ''}`],
    ['Here', Object.entries((about && about.environment) || {}).map(([k, v]) => `${k} ${v || '—'}`).join(', ')],
    ['GPU memory', r.gpu_peak_mib ? `${fmtInt(r.gpu_peak_mib)} MiB at most` : '—'], ['Files', Object.entries(r.sizes || {}).map(([k, v]) => `${k} ${gb(v)}`).join(', ')]])));
  if (m) tech.append(more('ovMonitor', 'How paths were found', kv([
    ['Found late', `${fmtInt(m.store_gap.alarms)} times, a path carried more than ${pct(m.miss_alarm, 0)} of a link's power before it was found; at worst ${pct(m.store_gap.worst, 0)}`, 'Mostly brief reflections off moving people. The check above allows this in at most 10% of the link checks.'],
    ['Ray launch against solution', `typically ${pct(m.launch_vs_solved.median_of_max, 2)} of the power differs`, `At worst ${pct(m.launch_vs_solved.worst, 0)} at one moment: a ray launch can accept a reflection point just outside its triangle, which the exact solution rejects. It is not a loss.`]]),
    h('div', { class: 'note' }, 'The exact solution is what is stored. Single moments can differ much more than the typical value, because a ray launch can accept a reflection point just outside its triangle.')));
  if (c) tech.append(more('ovRaw', 'Raw check record', h('pre', { class: 'rp-raw' }, JSON.stringify(c.checks, (k, v) => k === 'samples' && Array.isArray(v) ? `${v.length} samples` : v, 1))));
}

// ------------------------------------------------------------------------------------------------ stations and user tracks from above
function topView(det, linked) {
  const H = 560, minW = 420, pad = 28, pts = [...det.stations.map(b => b.position), ...Object.values(det.track.ue_tracks).flat()];
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const sc = (H - 2 * pad) / Math.max(y1 - y0, 1), W = Math.max(minW, 2 * pad + (x1 - x0) * sc);
  const X = x => pad + (x - x0) * sc, Y = y => H - pad - (y - y0) * sc, ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('class', 'rp-top');
  const add = (tag, at, text) => { const e = document.createElementNS(ns, tag); for (const k in at) e.setAttribute(k, at[k]); if (text) e.textContent = text; svg.appendChild(e); return e; };
  const labels = {};
  for (const [id, t] of Object.entries(det.track.ue_tracks)) {
    if (!t.length) continue;
    const on = linked.has(+id), p = t[t.length - 1];
    add('polyline', { points: t.map(q => `${X(q[0]).toFixed(1)},${Y(q[1]).toFixed(1)}`).join(' '), fill: 'none', stroke: on ? color.accent : color.axis, 'stroke-width': on ? 2.2 : 1.2 });
    add('circle', { cx: X(p[0]), cy: Y(p[1]), r: on ? 3.2 : 2, fill: on ? color.accent : color.axis });
    if (on) {                                    // one label per cell: crowded users share it
      const key = `${Math.round(X(t[0][0]) / 40)},${Math.round(Y(t[0][1]) / 14)}`;
      (labels[key] = labels[key] || { x: X(t[0][0]), y: Y(t[0][1]), ids: [] }).ids.push(id);
    }
  }
  for (const L of Object.values(labels)) add('text', { x: L.x + 5, y: L.y - 5, 'font-size': 11, fill: color.ink }, `${det.track.time ? 'UE ' : ''}${L.ids.join(', ')}`);
  for (const { name, stations: [b] } of bySite(det.stations)) {
    add('rect', { x: X(b.position[0]) - 4, y: Y(b.position[1]) - 4, width: 8, height: 8, fill: color['c-los'] });
    add('text', { x: X(b.position[0]) + 6, y: Y(b.position[1]) + 4, 'font-size': 12, 'font-weight': 600, fill: color['c-los'] }, name);
  }
  return h('div', {}, h('div', { class: 'rp-topwrap' }, svg), h('div', { class: 'note' }, `${Math.round(x1 - x0)} × ${Math.round(y1 - y0)} m. Red: stations. Purple: users with links${det.track.time ? ', the dot where they end; grey: other users' : ''}.`));
}
