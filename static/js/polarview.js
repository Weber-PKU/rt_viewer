// The Polarisation card and its signs in the 3D scene: the directions of the station's and the user's elements, the
// ellipse in which the selected path arrives, how well it fits the user's antenna, and the power of every pair of ports.
//
// The antennas are those of the Parameters as they stand now, also while a slider moves; the ellipse is computed here
// (polar.js) from the traced matrix of the path, so it follows at once. The power per pair of ports is a sum over all
// paths and comes with the server's answer.
import { $, fmt, h, POL_TEXT, slants } from './util.js';
import { color, paint, rgbStr, seq } from './theme.js';
import { pillsEl } from './controls.js';
import { currentLink, curStation, frameIdx, S, scene } from './state.js';
import { arrival, CROSS_LIMIT, ellipsePoints, lookingInto, slantAxes } from './polar.js';
import { buildParams } from './params.js';
import { refresh } from './request.js';

const PORT = ['port-1', 'port-2'];                                  // colour of each polarisation of an antenna
const rad = a => a.map(x => x * Math.PI / 180);
const LINE_DB = 30;                                                  // an ellipse this thin is called a line
const pct = x => `${Math.round(x * 100)} %`;

// The antennas of a side: the current one as the Parameters say now, the reference as the server resolved it.
export function antennasNow(which = 'A') {
  if (which === 'B') {
    const r = S.resp.B.resolved;
    return { station: r.bs_array, stationAngles: rad(r.bs_orientation_deg), user: r.ue_element, userAngles: rad(r.ue_orientation_deg) };
  }
  const d = S.det.A, st = curStation(), s = S.settings, link = (S.resp.A && S.resp.A.link.id === S.linkId && S.resp.A.link) || currentLink();
  const over = (base, own) => ({ ...base, ...Object.fromEntries(Object.entries(own).filter(([k, v]) => k in base && v !== null)) });
  return { station: over(st.panel || d.system.panel, s.bs), stationAngles: s.bs.orientation_deg ? rad(s.bs.orientation_deg) : st.orientation,
    user: over(d.system.ue, s.ue), userAngles: s.ue.orientation_deg ? rad(s.ue.orientation_deg) : link.ue_orientation || [0, 0, 0] };
}

// What the selected path does with the wave of station port s, for the antennas as they stand now (polar.js, arrival).
function arrivalNow(ray, which, s) {
  const t = S.resp[which].resolved.traced[ray.pass], a = antennasNow(which);
  return { ...arrival(ray, { tx: t.tx, txOrientation: t.tx_orientation, diffuse: t.diffuse }, a, Math.min(s, slants(a.station.polarization) - 1)), sent: t.tx.polarization };
}
const WHY = { antenna: sent => `Unavailable: this diffuse path was traced for a station polarised ${POL_TEXT[sent]} that points as in the run. Diffuse scattering depends on both, so it says nothing about the antenna set here.`,
  empty: () => 'Unavailable: no field arrives from this port of the station.' };

// ------------------------------------------------------------------------------------------- the scene
// Draws the antennas' directions and, for a selected path, its ellipse. Called for every change, also while a slider moves.
export function drawPolarScene() {
  if (!S.det.A || S.mode !== 'explore') return;
  for (const which of S.resp.B ? ['A', 'B'] : ['A']) {
    const a = antennasNow(which);
    scene.setSlants(which, { station: slantAxes(a.station, [0, 0, 0]), user: slantAxes(a.user, [0, 0, 0]), stationAngles: a.stationAngles, userAngles: a.userAngles });
  }
  const p = S.pinned;
  if (!p || !S.resp[p.which]) { scene.setEllipse(null); return; }
  const got = arrivalNow(p.ray, p.which, S.settings.port.s), at = scene.ellipsePlace(p.ray);
  if (!got.shape) { scene.setEllipse(null); return; }
  scene.setEllipse({ which: p.which, points: ellipsePoints(got.shape, at, 1.5), color: PORT[S.settings.port.s] });
}

// ------------------------------------------------------------------------------------------- the card
export function renderPolar() {
  const box = $('polar'), A = S.resp.A;
  if (!A) { box.replaceChildren(); return; }
  const a = antennasNow();
  $('polarHead').textContent = `${POL_TEXT[a.station.polarization]} → ${POL_TEXT[a.user.polarization]}`;
  box.replaceChildren(...pairTable(A, a), ...(S.pinned && S.resp[S.pinned.which] ? pathPart(S.pinned)
    : [h('div', { class: 'note' }, 'Select a path in the scene (Path mode) to see the ellipse it arrives in.')]));
}
// While a slider moves: what follows from the antennas alone.
export function polarNow() { renderPolar(); drawPolarScene(); }

// Power between every pair of ports, as a small table; a click shows that pair in the other cards.
function pairTable(A, a) {
  const pair = (A.metrics.panel.port_pair_db || [])[frameIdx(A)], Q = slants(a.user.polarization), N = slants(a.station.polarization);
  if (!pair || pair.length !== Q || pair[0].length !== N) return [];                       // the answer for these antennas is on its way
  const top = Math.max(...pair.flat().filter(v => v !== null)), port = S.settings.port;
  const pick = (q, s) => { port.q = q; port.s = s; buildParams(); refresh(); };
  const cell = (v, q, s) => {
    const x = v === null ? 0 : Math.max(0, 1 + (v - top) / 30), bg = seq(0.08 + 0.72 * x), dark = bg[0] * 0.3 + bg[1] * 0.59 + bg[2] * 0.11 < 130;
    return h('button', { class: 'pp-cell' + (port.q === q && port.s === s ? ' on' : ''), title: 'Show this pair in the antenna views and in the path powers', style: { background: rgbStr(bg), color: dark ? '#fff' : '#191919' }, onclick: () => pick(q, s) }, fmt(v, 1));
  };
  const name = (pol, i) => pol === 'cross' ? (i ? '+45°' : '−45°') : pol === 'VH' ? 'VH'[i] : pol;
  return [h('div', { class: 'sub' }, h('span', { class: 'label' }, 'Power per pair of ports'), h('span', { class: 'r mini' }, 'dB, mean over elements')),
    h('div', { class: 'pp', style: { gridTemplateColumns: `auto repeat(${N}, 1fr)` } }, h('span', { class: 'mini' }, 'user \\ station'),
      ...Array.from({ length: N }, (_, s) => h('span', { class: 'mini pp-h', style: { color: paint(PORT[s]) } }, name(a.station.polarization, s))),
      ...pair.flatMap((row, q) => [h('span', { class: 'mini', style: { color: paint(PORT[q]) } }, name(a.user.polarization, q)), ...row.map((v, s) => cell(v, q, s))]))];
}

const CROSS_TIP = 'As traced: a wave sent vertical (V) or horizontal (H) at the station, power that arrives in the same over the other polarisation';
function crossPolarText({ ratios: { vertical: v, horizontal: x }, sent }) {
  const text = r => r >= CROSS_LIMIT ? `over ${CROSS_LIMIT}` : r <= -CROSS_LIMIT ? `under −${CROSS_LIMIT}` : fmt(r, 1);
  const said = [v === null ? null : `V ${text(v)}`, x === null ? null : `H ${text(x)}`].filter(Boolean);
  return said.length ? `${said.join(', ')} dB` : `unavailable: traced with ${POL_TEXT[sent]} ports`;
}
function pathPart({ ray, which }) {
  const N = slants(antennasNow(which).station.polarization), s = Math.min(S.settings.port.s, N - 1), g = arrivalNow(ray, which, s), e = g.shape;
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
  return [head, h('div', { class: 'pe' }, ellipseSvg(g, ray.kr, PORT[s]), h('div', {}, N > 1 && which === 'A' ? h('div', { class: 'pe-port' }, h('span', { class: 'mini' }, 'Station port'), pillsEl([[0, '1'], [1, '2']], s, v => { S.settings.port.s = +v; buildParams(); polarNow(); refresh(); })) : null,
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
  g.axes.forEach((f, q) => {
    const [x, y] = at(f), n = Math.max(Math.hypot(...f), 1e-9);
    out.append(svg('line', { x1: -x / n * R, y1: -y / n * R, x2: x / n * R, y2: y / n * R, stroke: paint(PORT[q]), 'stroke-width': 1.6, 'stroke-dasharray': '4 3' }));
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
