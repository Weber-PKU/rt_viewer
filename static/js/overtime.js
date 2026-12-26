// The chart Over time of a tracking run: curves stored with the run, and those computed on request.
import { $, CLASS_NAME, clone, decode, h } from './util.js';
import { CLASS_COLOR, isDark, paint } from './theme.js';
import { empty as emptyChart, lines } from './charts.js';
import { clamp, frameCount, isTrack, postJson, S, stepMs, TR } from './state.js';
import { canvasesFor, chartEls, drawChart, drawModal } from './channelviews.js';
import { setTick } from './timeline.js';

// Curves stored with the run (sim/data/curves.py of the engine): [array, colour, name, factor].
export const CURVES = {
  delay: { name: 'delay spread', unit: 'ns', note: 'RMS delay spread', lines: [['delay_ns', 'ink', 'delay spread']] },
  angle: { name: 'angular spread', unit: 'deg', note: 'circular angular spreads (3GPP TR 38.901)', lines: [['asd_deg', '#e4572e', 'azimuth, station'], ['asa_deg', 'accent', 'azimuth, user'], ['zsd_deg', '#c9a227', 'zenith, station'], ['zsa_deg', '#17a398', 'zenith, user']] },
  k: { name: 'K factor', unit: 'dB', signed: true, note: 'line of sight over all other paths; empty without line of sight', lines: [['k_db', 'ink', 'K factor']] },
  doppler: { name: 'largest Doppler', unit: 'Hz', note: 'largest Doppler shift among the paths within 20 dB of the strongest', lines: [['doppler_hz', 'ink', 'Doppler']] },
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
  const st = { key, kind, keys, settings: settings && clone(settings), n,            // a copy: the page goes on changing its own
    step: stepMs(), t0: T.start_ms, arrays: {}, names: [], meta: [], done: 0, status: 'running', phase: '', error: null, link: S.linkId, run: S.runA };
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
export function drawPot() {
  if (!isTrack() || potRaf) return;
  potRaf = requestAnimationFrame(() => { potRaf = 0; drawChart('pot', chartEls.pot.plot, chartEls.pot.sub); if (S.modal && S.modal.id === 'pot') drawModal(); });
}
// The present time is a line of its own over the chart: moving it does not draw the thousands of samples again.
export function moveCursor(plots = [chartEls.pot.plot, $('modalPlot')]) {
  const T = TR().time, x = (S.tick - T.start_ms) / Math.max(1, T.stop_ms - T.start_ms);
  for (const plot of plots) {
    const box = plot.parentElement, line = box.querySelector('.pot-now') || box.appendChild(h('i', { class: 'pot-now' }));
    line.hidden = plot !== chartEls.pot.plot && !(S.modal && S.modal.id === 'pot'); if (line.hidden) continue;
    Object.assign(line.style, { left: `${plot.offsetLeft + POT_ML + x * (plot.clientWidth - POT_ML - POT_MR)}px`, top: `${plot.offsetTop + 8}px`, height: `${plot.clientHeight - 34}px` });
  }
}
// The curves are drawn when something about them changed: what is shown, how much of it has arrived, the size, the theme.
const drawn = new WeakMap();
export function drawPotChart(plot, sub) {
  if (!isTrack()) return;
  moveCursor([plot]);
  const A = S.resp.A, p = S.pinned && S.pinned.ray, key = [S.runA, S.linkId, S.view.pot, isDark(), plot.clientWidth, plot.clientHeight, A && A.track && A.track.preview_tick, p && p.chain, S.view.pot === 'snr' && JSON.stringify(S.settings), [...S.series.values()].map(s => `${s.key}${s.status}${s.done}${s.names.length}`)].join('|');
  if (drawn.get(plot) === key && plot.querySelector('canvas')) return;
  drawPotCurves(plot, sub); drawn.set(plot, key);
}
function drawPotCurves(plot, sub) {
  const T = TR().time, [cv] = canvasesFor(plot, 1);
  const tot = ensureSeries('total', null);
  if (!tot.names.length) { sub.textContent = ''; return emptyChart(cv, tot.error ? tot.error : 'reading the blocks of this link …'); }
  const x0 = tot.t0 - tot.step / 2, ser = [];
  const add = (st, nm, o) => ser.push({ y: st.arrays[nm], x0, dx: st.step, ...o });
  let note = '';
  if (S.view.pot === 'snr') {                                  // the Metrics card's SNR, exact, every 10 ms, with the current Parameters
    const set = S.settings;
    const sn = ensureSeries('snr', JSON.stringify(set), set);
    if (!sn.names.length) { sub.textContent = ''; return emptyChart(cv, sn.error ? sn.error : 'computing the SNR …'); }
    sub.textContent = (sn.status === 'running' ? `computing ${Math.round(sn.done / sn.n * 100)}% · ` : '') + (sn.error ? sn.error + ' · ' : '')
      + `link ${S.linkId} · SNR of the Metrics card (panel, current Parameters), every ${sn.step} ms · click to move the time`;
    return lines(cv, [{ y: sn.arrays.snr, x0: sn.t0 - sn.step / 2, dx: sn.step, color: 'ink', width: 2, name: 'SNR' }],
      { x: [T.start_ms, T.stop_ms], pad: 4, xlabel: 'tick (ms)', ylabel: 'SNR (dB)', xname: 'tick', xunit: 'ms', xdigits: 0, ml: POT_ML });
  }
  if (CURVES[S.view.pot]) {                                     // stored with the run
    const c = CURVES[S.view.pot], cu = ensureSeries('curves', null), what = `link ${S.linkId} · ${c.note}`;
    if (!cu.names.length || cu.error) { sub.textContent = ''; return emptyChart(cv, cu.error || 'reading …'); }
    c.lines.forEach(([nm, color, name, k]) => add(cu, nm, { y: k ? cu.arrays[nm].map(v => v * k) : cu.arrays[nm], color, width: 1.6, name }));
    const all = ser.flatMap(s => [...s.y]).filter(isFinite), lo = Math.min(0, ...[Math.min(...sample(all))]), hi = Math.max(...sample(all));
    sub.replaceChildren(what, ...(c.lines.length > 1 ? c.lines.flatMap(([, color, name]) => [' · ', h('span', { style: { color: paint(color), fontWeight: 600 } }, name)]) : []), ' · click to move the time');
    return lines(cv, ser, { x: [T.start_ms, T.stop_ms], ylim: all.length ? [c.signed ? lo - 2 : 0, hi * 1.08 + 1e-6] : [0, 1], xlabel: 'time (ms)', ylabel: c.unit, xname: 't', xunit: 'ms', xdigits: stepMs() < 1 ? 3 : 0, ml: POT_ML });
  }
  if (S.view.pot === 'cls') {
    ['los', 'specular', 'diffraction', 'transmission'].forEach(c => add(tot, c, { color: { los: CLASS_COLOR.los, specular: CLASS_COLOR.specular, diffraction: CLASS_COLOR.diffraction, transmission: CLASS_COLOR.transmission }[c], width: 1.2, name: c === 'transmission' ? 'Transmission' : CLASS_NAME[c] }));
  } else {
    const ps = ensureSeries('paths', null);
    ps.names.forEach((nm, i) => { const m = ps.meta[i]; add(ps, nm, { color: PATH_COLORS[i % PATH_COLORS.length], width: 1.3, name: `${m.seq || 'LOS'} ${(m.objs || []).map(o => o.replace(/^campus-/, '')).join(' → ')}`.trim() }); });
    if (ps.status === 'running') note = ` · ranking paths (${ps.phase})`;
    if (ps.error) note = ' · ' + ps.error;
  }
  add(tot, 'strongest', { color: 'ink-3', width: 1.2, dash: [4, 3], name: 'strongest path' });
  add(tot, 'total', { color: 'ink', width: 2, name: 'total' });
  const p = S.pinned && S.pinned.ray && S.pinned.ray.chain != null ? S.pinned.ray : null;
  if (p) { const ss = ensureSeries('paths', [[p.pass, p.chain]]); if (ss.names.length) add(ss, ss.names[0], { color: 'accent', width: 2.4, name: 'pinned path' }); }
  const vl = [];
  const pt = S.resp.A && S.resp.A.track && S.resp.A.track.preview_tick;
  if (pt != null) vl.push({ x: pt, color: 'axis', dash: [2, 3] });
  sub.textContent = (tot.status === 'running' ? `reading blocks ${Math.round(tot.done / tot.n * 100)}% · ` : '') + `link ${S.linkId} · path gain, without diffuse · click to move the time${note}`;
  lines(cv, ser, { x: [T.start_ms, T.stop_ms], vlines: vl, range: 70, pad: 4, floorGaps: true, xlabel: 'tick (ms)', ylabel: 'dB', xname: 'tick', xunit: 'ms', xdigits: 0, ml: POT_ML });
}

export function plotClick(plot) {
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
