// The channel views below the scene: heatmaps, spectra, curves over frames, and the enlarged chart.
import { $, CLASS_SHORT, CLASSES, db10, decode, fmt, h, pct } from './util.js';
import { CLASS_COLOR } from './theme.js';
import { pillsEl, selectEl } from './controls.js';
import { empty as emptyChart, heatmap, lines } from './charts.js';
import { antennaGrid, antFreq, beamDomain, binFreq, binRange, isEmpty, nearest } from './dsp.js';
import { curTime, frameIdx, runs, S, sideName, walkDist } from './state.js';
import { CURVES, drawPot, drawPotChart, plotClick } from './overtime.js';

export const CHARTS = [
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

export const chartEls = {};
export function buildCharts() {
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

export function canvasesFor(plot, n) {
  if (plot.children.length !== n || [...plot.children].some(c => c.tagName !== 'CANVAS')) {
    plot.innerHTML = '';
    for (let i = 0; i < n; i++) plot.append(h('canvas'));
  }
  return [...plot.children];
}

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
  out.unshift({ y: ty, x0, dx, fill: 'line', color: 'ink', name: 'total' });
  let mx = -Infinity; for (const v of ty) if (isFinite(v) && v > mx) mx = v;
  return { series: out, x: [x0, x0 + nb * dx], label: sp.label, max: mx, dx };
}

// What the Doppler spectrum holds: in a still run the motion set in Parameters, in a moving run the solved shift of every
// path, with the bodies it touches in motion; the dotted lines are what the user's own speed can cause.
function dopplerNote(r) {
  const v = r.resolved, own = v.speed_mps > 0 ? `user ${fmt(v.speed_mps * 3.6, 1)} km/h, ±${fmt(v.fd_max_hz, 1)} Hz` : 'user at rest', none = r.spectra.doppler.unknown[S.view.basis];
  if (!r.track) return v.speed_mps > 0 ? `${fmt(v.speed_mps * 3.6, 1)} km/h · ±${fmt(v.fd_max_hz, 1)} Hz` : 'user at rest: all power at 0 Hz';
  return `${own}, bodies moving too${none > 0 ? ` · ${pct(none, 1)} of the power without a stored shift (diffuse)` : ''}`;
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

export function drawChart(id, plot, sub) {
  if (id === 'pot') return drawPotChart(plot, sub);
  const R = runs(), pair = R.length > 1;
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
      if (id === 'dop') return dopplerNote(r);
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
      return { x: xs, y: Float32Array.from(S.walk.links, id => { const l = det.links.find(q => q.id === id); return l ? val(l, key, det, nz) : NaN; }), color: isRef ? 'ink' : 'accent', dash: isRef ? [4, 3] : null, width: 1.6, name: isRef ? 'reference' : 'current' };
    });
    let lo = Infinity, hi = -Infinity; for (const sr of series) for (const v of sr.y) if (isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const pad = Math.max(0.5, (hi - lo) * 0.15);
    sub.textContent = `stored metrics along the walk (run settings${key === 'snr_db' ? '; SNR with each side\'s noise model' : ''})`;
    if (isFinite(lo)) lines(cv, series, { x: [0, Math.max(xs[n - 1], 1e-3)], ylim: [lo - pad, hi + pad], xlabel: 'distance walked (m)', vlines: [{ x: walkDist(S.frame), dash: [], color: 'ink' }], xname: 'd', xunit: 'm', xdigits: 3 });
    else emptyChart(cv, 'no stored metrics for this walk');
  } else if (id === 'ser') {
    const [cv] = canvasesFor(plot, 1);
    const key = S.view.series;
    const series = R.map(([k, r]) => ({ x: r.resolved.times_s.map(x => x * 1e3), y: Float32Array.from(r.metrics.panel[key] || [], v => v ?? NaN), color: k === 'Ref' ? 'ink' : 'accent', dash: k === 'Ref' ? [4, 3] : null, width: 1.6, name: k === 'Ref' ? 'reference' : 'current' }));
    const unit = { panel_power_db: 'dB', snr_db: 'dB', et2_loss_db: 'dB', spatial_pr: '' }[key];
    let lo = Infinity, hi = -Infinity; for (const s of series) for (const v of s.y) if (isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const pad = Math.max(0.5, (hi - lo) * 0.15);
    const tEnd = Math.max(...R.map(([, r]) => r.resolved.times_s[r.resolved.times_s.length - 1] * 1e3), 1e-3);
    const bands = [];                                          // beyond 0.25 m, for each side's own speed
    for (const [k, r] of R) { const tv = r.resolved.t_valid_s; if (tv && tv * 1e3 < tEnd && !bands.some(b => Math.abs(b.x0 - tv * 1e3) < 1e-6)) bands.push({ x0: tv * 1e3, x1: tEnd, color: k === 'Ref' ? 'rgba(25,25,25,0.06)' : 'rgba(246,196,143,0.25)' }); }
    sub.textContent = `per frame · RBG centres${pair ? ' · reference dashed' : ''}`;
    if (isFinite(lo)) lines(cv, series, { x: [0, tEnd], ylim: [lo - pad, hi + pad], xlabel: 'time (ms)', ylabel: unit, vlines: [{ x: curTime() * 1e3, dash: [], color: 'ink' }], bands, xname: 't', xunit: 'ms' });
    else emptyChart(cv, key === 'et2_loss_db' || key === 'spatial_pr' ? 'needs a 4 × 8 panel with power' : 'no power in the selection');
  }
}

export function renderCharts() {
  if (!S.resp.A) return;
  for (const c of CHARTS) if (!chartEls[c.id].card.hidden) drawChart(c.id, chartEls[c.id].plot, chartEls[c.id].sub);
}

export const renderFrameViews = () => { for (const id of ['ant', 'beam', 'af', 'tf', 'ser']) if (!chartEls[id].card.hidden) drawChart(id, chartEls[id].plot, chartEls[id].sub); if (!$('modal').hidden) drawModal(); };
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

export function drawModal() { if (S.modal && S.resp.A && !$('modal').hidden) drawChart(S.modal.id, $('modalPlot'), $('modalSub')); }
export function closeModal() {
  if ($('modal').hidden) return;
  $('modal').hidden = true; S.modal = null;
  for (const c of CHARTS) if (c.ctl) { const el = chartEls[c.id].ctl; el.firstChild.replaceWith(c.ctl()); }   // controls in step with the modal's
}
