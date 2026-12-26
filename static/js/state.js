// The state of the page and what is read from it: run, link, time, settings, responses. No drawing here.
import { clone, fmt, matName, TYPE_NAME } from './util.js';
export { clone };
import { nearest } from './dsp.js';
import { ARRAY, model } from './antenna.js';

export const S = {
  runs: [], projects: [], runA: null, ref: null, cmp: 'off', det: {}, detCache: {}, linkId: null,
  settings: null, defaults: null,
  resp: { A: null, B: null }, refState: null,
  readOnly: null,                                      // why this page may only look (the server's words), null where it may start and save
  view: { beamO: 1, thickness: 1, colorBy: 'class', widthByPower: true, basis: 'panel', ant: 'mag', angle: 'aod_az', series: 'panel_power_db', plan: false, pot: 'cls', inside: true },
  filt: { station: 'all', los: 'all', road: 'all', id: '', dmin: 0, dmax: 1000, sort: 'id' },
  frame: 0, playing: false, rate: 50, fps: 5, pinned: null, pending: false, runGen: 0,
  mode: 'explore', shape: '3d', tick: 0, trackRate: 100, realRate: 1000, series: new Map(),      // moving scenes: the world time, power-over-time jobs
};

// A run of a moving scene reads in the same layout: its timeline is the world time of one window, and a
// response holds one instant (the link at the current tick).
export const isTrack = () => !!(S.det.A && S.det.A.track);
export const TR = () => S.det.A.track;
export async function getJson(url, opts) {
  const r = await fetch(url, opts);
  const j = await r.json().catch(() => ({ error: `${r.status} ${r.statusText}` }));
  if (!r.ok || j.error) { const e = new Error(j.error || `${r.status}`); e.status = r.status; throw e; }
  return j;
}

export const get = url => getJson(url);
export const postJson = (url, body, signal) => getJson(url, { method: 'POST', body: JSON.stringify(body), signal, headers: { 'Content-Type': 'application/json' } });
// The 3D scene, made once at the start (main.js).
export let scene;
export function setScene(s) { scene = s; }
// Whether the reference run has the current link at the same place: {ok, why}.
export function refPairing(id = S.linkId) {
  if (!S.ref || !S.det.B) return { ok: false, why: null };
  const a = S.det.A.links.find(l => l.id === id), b = S.det.B.links.find(l => l.id === id);
  if (!b) return { ok: false, why: `Link ${id} is not in the reference run.` };
  const d = Math.hypot(...a.position.map((v, i) => v - b.position[i]));
  if (b.station !== a.station || d > 0.05) return { ok: false, why: `Link ${id} of the reference run is another link (station ${b.station}, ${fmt(d, 2)} m away); not compared.` };
  return { ok: true, why: null };
}

// The antenna that settings {bs, ue, stations} give to a station or to the users, as antenna.js takes it: what they leave out is as in the run.
const merged = (own, over) => over.elements ? { elements: over.elements, unit: over.unit || 'm' }
  : Object.fromEntries(ARRAY.map(k => [k, over[k] ?? own[k] ?? { num_rows: 1, num_cols: 1, vertical_spacing: 0.5, horizontal_spacing: 0.5 }[k]]));
export const stationAntenna = (s, det, name) => merged(det.system.panel, (s.stations || {})[name] || s.bs);
export const userAntenna = (s, det) => merged(det.system.ue, s.ue);
// Yaw, pitch and roll of a station in rad.
export const stationTurn = (s, st) => { const o = ((s.stations || {})[st.name] || s.bs).orientation_deg; return o ? o.map(v => v * Math.PI / 180) : st.orientation; };
// The stations of a run as they stand with these settings, for the scene.
export const stationsWith = (s, det) => det.stations.map(st => ({ ...st, antenna: stationAntenna(s, det, st.name), orientation: stationTurn(s, st) }));
export const wavelengthOf = det => 299792458 / det.summary.frequency_hz;

const wrapRad = x => ((x + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
// The settings as they act on a link of a run: null ("as in the run") replaced by the run's value, ports clamped,
// lists sorted. Two settings that act the same compare equal.
export function effective(s, det, link) {
  if (!s || !det) return null;
  const st = (link && det.stations.find(x => x.name === link.station)) || det.stations[0] || {};
  const sy = det.system, tr = st.orientation || [0, 0, 0], turned = ((s.stations || {})[st.name] || s.bs).orientation_deg;
  const ort = turned && turned.some((v, i) => Math.abs(wrapRad(v * Math.PI / 180 - tr[i])) > 1e-6) ? turned.map(v => +(+v).toFixed(4)) : null;
  const station = stationAntenna(s, det, st.name), user = userAntenna(s, det), ports = [user, station].map(a => model(a, 1).numPorts);
  return {
    bs: [station, ort],
    ue: [user, s.ue.orientation_deg],
    stations: Object.entries(s.stations || {}).filter(([n]) => n !== st.name).sort(([x], [y]) => x < y ? -1 : 1),
    motion: [s.motion.speed_kmh, s.motion.heading_deg],
    freq: [s.freq.num_prb ?? sy.num_prb, s.freq.scs_khz ?? sy.scs_hz / 1e3, s.freq.rbg_size ?? sy.rbg_size],
    time: [s.time.span_ms, s.time.step_ms, s.tau_ref],
    noise: [s.noise.p_tot_dbm, s.noise.nf_db, s.noise.iot_db, s.noise.noise_dbm_hz],
    port: [Math.min(s.port.user, ports[0] - 1), Math.min(s.port.station, ports[1] - 1)],
    filters: [[...s.filters.classes].sort(), s.filters.depths ? [...s.filters.depths].sort((x, y) => x - y) : null, [...s.filters.materials_off].sort(), !!s.filters.prune_channel],
    draw: [s.draw.n, s.draw.rel_db, s.draw.basis, !!s.draw.diffuse_points],
  };
}

export const same = (a, c) => JSON.stringify(a) === JSON.stringify(c);
export const SETTING_GROUPS = [['bs', 'station'], ['ue', 'user'], ['stations', 'other stations'], ['motion', 'motion'], ['freq', 'grid'], ['time', 'frames'], ['noise', 'noise'], ['port', 'ports'], ['filters', 'paths'], ['draw', 'drawing']];
export function currentLink() { return S.det.A && S.det.A.links.find(l => l.id === S.linkId); }
export function curStation() { const d = S.det.A, l = currentLink() || d.links[0]; return d.stations.find(x => x.name === l.station) || d.stations[0]; }
export const PARAM_KEYS = ['bs', 'ue', 'stations', 'motion', 'freq', 'time', 'tau_ref', 'noise', 'port'];
export function curTime() { return isTrack() || !S.resp.A ? 0 : (S.resp.A.resolved.times_s[S.frame] ?? 0); }
// Index of the frame of response r at the current time, or -1 when r has no frame there (beyond its span).
export function frameIdx(r) {
  if (!r) return -1;
  if (r.track) return 0;
  const ts = r.resolved.times_s, t = curTime(), j = nearest(ts, t);
  const half = (r.resolved.step_ms || 0) * 1e-3 / 2 + 1e-9;
  return j >= 0 && Math.abs(ts[j] - t) <= half ? j : -1;
}

export const seqText = r => ['BS', ...r.types.map((t, i) => `${TYPE_NAME[t] || t}${r.materials[i] ? ' (' + matName(r.materials[i]) + ')' : ''}`), 'UE'].join(' → ');
// Time in a tracked world is ms, whole or not: solutions are step_ms apart, and every time shown is one of theirs.
export const stepMs = () => (TR().time.step_ms || 1);
export const snap = t => { const T = TR().time, s = stepMs(), k = Math.round((clamp(t, T.start_ms, T.stop_ms) - T.start_ms) / s); return Math.round((T.start_ms + k * s) * 1000) / 1000; };
export function frameCount() { if (isTrack()) { const T = TR().time; return Math.round((T.stop_ms - T.start_ms) / stepMs()) + 1; } return S.resp.A ? S.resp.A.resolved.times_s.length : 1; }
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export function runs() { return S.resp.B ? [['Ref', S.resp.B], ['Current', S.resp.A]] : [['Current', S.resp.A]]; }   // reference first (left)
export const sideName = k => k === 'Ref' ? 'Reference' : 'Current';

// The address of the page names what is shown, so that it can be sent to someone or kept.
export function updateUrl() {
  history.replaceState(null, '', `?run=${encodeURIComponent(S.runA)}${S.mode === 'explore' ? '' : '&view=' + S.mode}&link=${S.linkId}${isTrack() ? '&tick=' + S.tick : ''}${S.ref && !isTrack() ? '&ref=' + encodeURIComponent(S.ref.run) + '&mode=' + S.cmp : ''}`);
}
