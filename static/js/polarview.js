// The Polarisation card and its signs in the 3D scene: the directions of the station's and the user's elements, the
// ellipse in which the selected path arrives, how well it fits the user's antenna, and the power of every pair of ports.
//
// The antennas are those of the Parameters as they stand now, also while a slider moves; the ellipse is computed here
// (polar.js) from the traced matrix of the path, so it follows at once. The power per pair of ports is a sum over all
// paths and comes with the server's answer.
import { $, decode, fmt, h, more } from './util.js';
import { feedNames, feedOf, model, POL_TEXT, siblings } from './antenna.js';
import { heatmap } from './charts.js';
import { color, paint, rgbStr, seq } from './theme.js';
import { pillsEl } from './controls.js';
import { currentLink, curStation, frameIdx, S, scene, stationAntenna, stationTurn, userAntenna, wavelengthOf } from './state.js';
import { arrival, CROSS_LIMIT, ellipse, ellipsePoints, lookingInto } from './polar.js';
import { nearest } from './dsp.js';
import { buildParams } from './params.js';
import { refresh } from './request.js';
import { antennaInReal } from './shape.js';

const PORT = ['port-1', 'port-2'];                                  // colour of each polarisation of an antenna
const rad = a => a.map(x => x * Math.PI / 180);
const LINE_DB = 30;                                                  // an ellipse this thin is called a line
const pct = x => `${Math.round(x * 100)} %`;

// The antennas of a side: the current one as the Parameters say now, the reference as the server resolved it.
export function antennasNow(which = 'A') {
  if (which === 'B') {
    const r = S.resp.B.resolved;
    return { station: r.bs_array, stationAngles: rad(r.bs_orientation_deg), user: r.ue_array, userAngles: rad(r.ue_orientation_deg), lam: r.wavelength_m };
  }
  const d = S.det.A, st = curStation(), s = S.settings, link = (S.resp.A && S.resp.A.link.id === S.linkId && S.resp.A.link) || currentLink();
  return { station: stationAntenna(s, d, st.name), stationAngles: stationTurn(s, st), user: userAntenna(s, d),
    userAngles: s.ue.orientation_deg ? rad(s.ue.orientation_deg) : link.ue_orientation || [0, 0, 0], lam: wavelengthOf(d) };
}
// The two ports that are shown, as far as these antennas have them: {station, user, feed: which feed the station's belongs to, users: the ports of the
// user's element, one for each of its polarisations}.
function portsNow(a) {
  const station = model(a.station, a.lam), user = model(a.user, a.lam), port = { station: Math.min(S.settings.port.station, station.numPorts - 1), user: Math.min(S.settings.port.user, user.numPorts - 1) };
  return { ...port, feed: feedOf(station, port.station), users: siblings(user, port.user) };
}

// What the selected path does with the wave of the station port, for the antennas as they stand now (polar.js, arrival).
function arrivalNow(ray, which) {
  const t = S.resp[which].resolved.traced[ray.pass], a = antennasNow(which), p = portsNow(a);
  return { ...arrival(ray, { tx: t.tx, txOrientation: t.tx_orientation, diffuse: t.diffuse }, a, p.station, p.users), sent: t.tx.polarization, port: p };
}
const WHY = { antenna: sent => `Unavailable: this diffuse path was traced for a station polarised ${POL_TEXT[sent]} that points as in the run. Diffuse scattering depends on both, so it says nothing about the antenna set here.`,
  empty: () => 'Unavailable: no field arrives from this port of the station.' };

// ------------------------------------------------------------------------------------------- the scene
// Draws the antennas' directions and, for a selected path, its ellipse. Called for every change, also while a slider moves.
export function drawPolarScene() {
  if (!S.det.A || S.mode !== 'explore') return;
  for (const which of S.resp.B ? ['A', 'B'] : ['A']) scene.setAntennas(which, antennasNow(which));
  const p = S.pinned;
  if (!p || !S.resp[p.which]) { scene.setEllipse(null); return; }
  const got = arrivalNow(p.ray, p.which), at = scene.ellipsePlace(p.ray);
  if (!got.shape) { scene.setEllipse(null); return; }
  scene.setEllipse({ which: p.which, points: ellipsePoints(got.shape, at, 1.5), color: PORT[got.port.feed] });
}

// ------------------------------------------------------------------------------------------- the card
export function renderPolar() {
  const box = $('polar'), A = S.resp.A;
  if (!A) { box.replaceChildren(); return; }
  const a = antennasNow();
  $('polarHead').textContent = [a.station, a.user].map(x => feedNames(x).join(' ')).join(' → ');
  box.replaceChildren(...pairTable(A, a), ...(S.pinned && S.resp[S.pinned.which] ? pathPart(S.pinned)
    : [h('div', { class: 'note' }, 'Select a path in the scene (Path mode) to see the ellipse it arrives in.')]));
}
// While a slider moves: what follows from the antennas alone.
export function polarNow() { renderPolar(); drawPolarScene(); antennaInReal(); }

// Power between the user's and the station's ports, by polarisation, as a small table; a click shows that pair in the other cards. Folded below:
// every single pair.
function pairTable(A, a) {
  const pair = (A.metrics.panel.port_pair_db || [])[frameIdx(A)], station = model(a.station, a.lam), user = model(a.user, a.lam), Q = user.feeds.length, N = station.feeds.length;
  if (!pair || pair.length !== Q || pair[0].length !== N) return [];                       // the answer for these antennas is on its way
  const top = Math.max(...pair.flat().filter(v => v !== null)), port = S.settings.port, now = portsNow(a), at = [feedOf(user, now.user), now.feed];
  const show = (u, s) => { port.user = u; port.station = s; buildParams(); refresh(); };
  // The port of the same element in the other feed, where there is one.
  const moved = (m, p, feed) => feed === feedOf(m, p) ? p : m.ports.find(x => x.includes(p))[feed] >= 0 ? m.ports.find(x => x.includes(p))[feed] : feed ? m.feeds[0] : 0;
  const cell = (v, q, s) => {
    const x = v === null ? 0 : Math.max(0, 1 + (v - top) / 30), bg = seq(0.08 + 0.72 * x), dark = bg[0] * 0.3 + bg[1] * 0.59 + bg[2] * 0.11 < 130;
    return h('button', { class: 'pp-cell' + (at[0] === q && at[1] === s ? ' on' : ''), title: 'Show this pair in the antenna views and in the path powers', style: { background: rgbStr(bg), color: dark ? '#fff' : '#191919' }, onclick: () => show(moved(user, now.user, q), moved(station, now.station, s)) }, fmt(v, 1));
  };
  const names = [feedNames(a.user), feedNames(a.station)];
  return [h('div', { class: 'sub' }, h('span', { class: 'label' }, 'Power per pair of ports'), h('span', { class: 'r mini' }, 'dB, mean over elements')),
    h('div', { class: 'pp', style: { gridTemplateColumns: `auto repeat(${N}, 1fr)` } }, h('span', { class: 'mini' }, 'user \\ station'),
      ...Array.from({ length: N }, (_, s) => h('span', { class: 'mini pp-h', style: { color: paint(PORT[s]) } }, names[1][s])),
      ...pair.flatMap((row, q) => [h('span', { class: 'mini', style: { color: paint(PORT[q]) } }, names[0][q]), ...row.map((v, s) => cell(v, q, s))])),
    ...(user.numPorts * station.numPorts > Q * N && A.channel ? [everyPair(A, user.numPorts, station.numPorts, now, show)] : [])];
}
function everyPair(A, R, N, now, show) {
  const all = A._pairs = A._pairs || decode(A.channel.port_power_db); if (all.shape[1] !== R || all.shape[2] !== N) return '';
  const j = nearest(A.channel.frame_times_s, A.resolved.times_s[Math.max(0, frameIdx(A))]), data = all.subarray(j * R * N, (j + 1) * R * N);
  const cv = h('canvas', { class: 'pp-map', style: { height: `${32 + Math.min(150, Math.max(48, 14 * R))}px` } });
  const draw = () => heatmap(cv, { data, rows: R, cols: N }, { x: [0.5, N + 0.5], y: [R + 0.5, 0.5], ml: 26, xticks: [1, N], yticks: R > 1 ? [1, R] : [1], xlabel: 'station port', marks: [{ x: now.station + 1, y: now.user + 1 }],
    hover: (r, c, v) => `user port ${r + 1}, station port ${c + 1}: ${fmt(v, 1)} dB` });
  cv.onclick = e => { const b = cv.getBoundingClientRect(), at = cv._cell && cv._cell(e.clientX - b.left, e.clientY - b.top); if (at) show(...at); };
  const box = more('pairs', `Each of ${R} × ${N} ports`, cv); box.addEventListener('toggle', () => { if (box.open) draw(); });
  requestAnimationFrame(() => { if (box.open) draw(); });
  return box;
}

const CROSS_TIP = 'As traced: a wave sent vertical (V) or horizontal (H) at the station, power that arrives in the same over the other polarisation';
function crossPolarText({ ratios: { vertical: v, horizontal: x }, sent }) {
  const text = r => r >= CROSS_LIMIT ? `over ${CROSS_LIMIT}` : r <= -CROSS_LIMIT ? `under −${CROSS_LIMIT}` : fmt(r, 1);
  const said = [v === null ? null : `V ${text(v)}`, x === null ? null : `H ${text(x)}`].filter(Boolean);
  return said.length ? `${said.join(', ')} dB` : `unavailable: traced with ${POL_TEXT[sent]} ports`;
}
function pathPart({ ray, which }) {
  const g = arrivalNow(ray, which), e = g.shape, names = feedNames(antennasNow(which).station), swap = which === 'A' && names.length > 1 && model(antennasNow().station, 1);
  const ratios = ['Cross-polar', crossPolarText(g)], head = h('div', { class: 'sub' }, h('span', { class: 'label' }, `Selected path${which === 'B' ? ' · reference' : ''}`), h('span', { class: 'r mini' }, 'as the user sees it'));
  if (!e) return [head, h('div', { class: 'note' }, WHY[g.why](g.sent)), h('div', { class: 'kv' }, h('span', { class: 'k', title: CROSS_TIP }, ratios[0]), h('span', { class: 'v', title: CROSS_TIP }, ratios[1]))];
  const sum = g.shares.reduce((x, y) => x + y, 0), ports = g.shares.length > 1;
  const rows = [['Shape', e.axialRatioDb > LINE_DB ? 'linear' : e.axialRatioDb < 1 ? `circular, ${e.sense}-handed` : `elliptic, ${e.sense}-handed`],
    ['Tilt', e.tiltDeg === null ? 'none: the wave comes along the vertical' : e.axialRatioDb < 1 ? '—' : `${fmt(Math.round(e.tiltDeg) || 0, 0)}° from vertical`], ['Axial ratio', e.axialRatioDb > LINE_DB ? `over ${LINE_DB} dB` : `${fmt(e.axialRatioDb, 1)} dB`],
    ratios,
    ['User takes', ports ? `${g.shares.map(pct).join(' + ')} = ${pct(sum)}` : `${pct(sum)} (${fmt(10 * Math.log10(Math.max(sum, 1e-6)), 1)} dB)`]];
  const tips = { Shape: 'The curve that the tip of the electric field runs along, as the user sees it looking into the wave', Tilt: 'Of the long axis; positive to the right, seen by the user',
    'Axial ratio': 'Long over short axis: 0 dB is a circle, large is a line', 'Cross-polar': CROSS_TIP,
    'User takes': 'Share of the arriving power that lies along the field direction of each element of the user' };
  const other = swap && swap.ports.find(x => x.includes(g.port.station)), choose = v => { if (+v !== g.port.feed) { S.settings.port.station = other[+v]; buildParams(); polarNow(); refresh(); } };
  return [head, h('div', { class: 'pe' }, ellipseSvg(g, ray.kr, PORT[g.port.feed]), h('div', {}, swap && other.every(p => p >= 0) ? h('div', { class: 'pe-port' }, h('span', { class: 'mini' }, 'Station port'), pillsEl(names.slice(0, 2).map((n, i) => [i, n]), g.port.feed, choose)) : null,
      h('div', { class: 'kv' }, ...rows.flatMap(([k, v]) => [h('span', { class: 'k', title: tips[k] }, k), h('span', { class: 'v', title: tips[k] }, v)]))))];
}

// The ellipse in the plane across the wave, seen by the user who looks into it: up is up, right is the user's right. The
// field directions of the user's elements are the coloured lines.
function ellipseSvg(g, kr, stroke) {
  const R = 46, { up, right } = lookingInto(kr), along = (v, u) => v[0] * u[0] + v[1] * u[1] + v[2] * u[2];
  const at = v => [along(v, right), -along(v, up)];
  const svg = (tag, attrs) => { const el = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
  const out = svg('svg', { viewBox: '-60 -60 120 120', class: 'pe-svg' });
  out.append(svg('circle', { r: R, fill: 'none', stroke: color.grid }), svg('line', { x1: 0, x2: 0, y1: -R, y2: R, stroke: color.grid }), svg('line', { x1: -R, x2: R, y1: 0, y2: 0, stroke: color.grid }));
  g.axes.forEach((f, q) => {                                              // a line for a linear element, a circle for a circular one
    if (!(f.re.some(Boolean) || f.im.some(Boolean))) return;
    const line = ellipsePoints(ellipse(f, kr), [0, 0, 0], R).map(at);
    out.append(svg('polyline', { points: line.map(p => p.map(v => v.toFixed(2)).join(',')).join(' '), fill: 'none', stroke: paint(PORT[q]), 'stroke-width': 1.6, 'stroke-dasharray': '4 3' }));
  });
  const pts = ellipsePoints(g.shape, [0, 0, 0], R).map(at);
  out.append(svg('polyline', { points: pts.map(p => p.map(v => v.toFixed(2)).join(',')).join(' '), fill: 'none', stroke: color.ink, 'stroke-width': 2, 'stroke-linejoin': 'round' }));
  if (g.shape.axialRatioDb < LINE_DB) {                                   // an arrow head: which way it is run through
    const [p, q] = [pts[9], pts[10]], a = Math.atan2(q[1] - p[1], q[0] - p[0]) * 180 / Math.PI;
    out.append(svg('path', { d: 'M-4,-4 L4,0 L-4,4 z', fill: color.ink, transform: `translate(${q[0]},${q[1]}) rotate(${a})` }));
  }
  out.append(svg('circle', { cx: 0, cy: -55, r: 2.4, fill: paint(stroke) }));                 // the station port this is for
  return out;
}
