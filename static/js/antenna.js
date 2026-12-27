// What an antenna is, for the page: the elements of an array or of a list, the ports they feed, how they radiate. No DOM and no drawing.
//
// The rules are the engine's (sim/data/antenna.py), so that the designer and the scene follow a drag without a request; tests/test_antennas.py
// compares both. An antenna is what a request holds: {num_rows, num_cols, vertical_spacing, horizontal_spacing, pattern, polarization}
// with spacings in wavelengths, or {elements: [{position, orientation_deg, pattern, polarization, port, gain_db, phase_deg}], unit}. It looks
// along +x, y is to its left, z is up. Ports count the first feeds of all elements, then the second ones; elements with the same `port`
// share theirs.

const D = Math.SQRT1_2, RAD = Math.PI / 180, Q = Math.PI / 2;
// The slants of the linear modes of an element, in rad from the vertical, and what each feed excites of them, as [re, im].
const SLANTS = { V: [0], H: [Q], VH: [0, Q], cross: [-Q / 2, Q / 2], R: [0, Q], L: [0, Q], RL: [0, Q] };
const ONE = [1, 0], NONE = [0, 0];
export const FEEDS = { V: [[ONE]], H: [[ONE]], VH: [[ONE, NONE], [NONE, ONE]], cross: [[ONE, NONE], [NONE, ONE]], R: [[[D, 0], [0, -D]]], L: [[[D, 0], [0, D]]], RL: [[[D, 0], [0, -D]], [[D, 0], [0, D]]] };
export const ARRAY = ['num_rows', 'num_cols', 'vertical_spacing', 'horizontal_spacing', 'pattern', 'polarization'];
export const slants = p => (FEEDS[p] || [0]).length;
export const circular = p => p === 'R' || p === 'L' || p === 'RL';
export const isArray = a => !a.elements;
// Whether every element is the station element of TR 38.901 and looks straight ahead, so that the antenna has one sector.
export const sector = a => isArray(a) ? a.pattern === 'tr38901' : a.elements.every(e => e.pattern === 'tr38901' && !(e.orientation_deg || []).some(x => x));
// Whether an element of this kind has a front, which it radiates to.
export const faces = pattern => !['iso', 'dipole', 'hw_dipole', 'monopole'].includes(pattern);

// ------------------------------------------------------------------------------------------- words
export const POL_TEXT = { V: 'V', H: 'H', VH: 'V + H', cross: '±45°', R: 'right circular', L: 'left circular', RL: 'R + L circular' };
const PATTERN_TEXT = { tr38901: '38.901 element', iso: 'isotropic', dipole: 'short dipole', hw_dipole: 'λ/2 dipole', monopole: 'λ/4 monopole', patch: 'patch', handheld: 'phone element' };
export const patternText = p => PATTERN_TEXT[p] || (/^cos\d+$/.test(p) ? `cosine lobe, n = ${p.slice(3)}` : p);
const FEED_NAMES = { V: ['V'], H: ['H'], VH: ['V', 'H'], cross: ['−45°', '+45°'], R: ['R'], L: ['L'], RL: ['R', 'L'] };
const plural = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
// What all elements have in common, or null.
const common = (elements, key) => elements.every(e => e[key] === elements[0][key]) ? elements[0][key] : null;
// The names of the ports' feeds: the polarisations where all elements have the same ones.
export function feedNames(antenna) {
  const p = isArray(antenna) ? antenna.polarization : common(elementsOf(antenna, 1), 'polarization');
  return p ? FEED_NAMES[p] : ['first feeds', 'second feeds'];
}
// "4 × 8, ±45°, 64 ports, 38.901 element", or "8 elements, V, 8 ports, phone element".
export function antennaText(a) {
  const m = model(a, 1), n = m.elements.length, pol = common(m.elements, 'polarization'), pat = common(m.elements, 'pattern');
  return [n > 1 ? (isArray(a) ? `${a.num_rows} × ${a.num_cols}` : `${n} elements`) : null, pol ? POL_TEXT[pol] : 'mixed polarisations', plural(m.numPorts, 'port'), pat ? patternText(pat) : 'mixed elements'].filter(Boolean).join(', ');
}

// ------------------------------------------------------------------------------------------- turning
// Rows of R = Rz(yaw) Ry(pitch) Rx(roll), angles in radians.
export function rotation([yaw, pitch, roll]) {
  const [sa, ca, sb, cb, sc, cc] = [Math.sin(yaw), Math.cos(yaw), Math.sin(pitch), Math.cos(pitch), Math.sin(roll), Math.cos(roll)];
  return [[ca * cb, ca * sb * sc - sa * cc, ca * sb * cc + sa * sc], [sa * cb, sa * sb * sc + ca * cc, sa * sb * cc - ca * sc], [-sb, cb * sc, cb * cc]];
}
export const toWorld = (R, v) => R.map(row => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
export const toLocal = (R, v) => [0, 1, 2].map(i => R[0][i] * v[0] + R[1][i] * v[1] + R[2][i] * v[2]);
export const times = (A, B) => A.map(row => [0, 1, 2].map(j => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
export const turnOf = e => rotation(e.orientation_deg.map(x => x * RAD));
const sameTurn = (A, B) => A.every((row, i) => row.every((x, j) => Math.abs(x - B[i][j]) <= 1e-6));

// ------------------------------------------------------------------------------------------- elements and ports
const FRESH = { position: [0, 0, 0], orientation_deg: [0, 0, 0], pattern: 'iso', polarization: 'V', port: null, gain_db: 0, phase_deg: 0 };
export const element = (e = {}) => ({ ...FRESH, ...Object.fromEntries(Object.entries(e).filter(([, v]) => v !== null && v !== undefined)), position: [...(e.position || FRESH.position)], orientation_deg: [...(e.orientation_deg || FRESH.orientation_deg)] });
// Every element with every field, in metres. An array is numbered column by column from the top left.
export function elementsOf(a, lam) {
  if (!isArray(a)) { const k = a.unit === 'wavelength' ? lam : 1; return a.elements.map(e => { const x = element(e); x.position = x.position.map(v => v * k); return x; }); }
  const out = [];
  for (let c = 0; c < a.num_cols; c++) for (let r = 0; r < a.num_rows; r++)
    out.push(element({ position: [0, a.horizontal_spacing * (c - (a.num_cols - 1) / 2) * lam, -a.vertical_spacing * (r - (a.num_rows - 1) / 2) * lam], pattern: a.pattern, polarization: a.polarization }));
  return out;
}
export const asList = (a, lam) => ({ elements: elementsOf(a, lam), unit: 'm' });

// {elements, turns, ports: [first, second or -1] of every element, numPorts, feeds: [ports of the first feeds, of the second], weights: [re, im] of
// every element, problem: why the ports cannot be wired so, or null}.
export function model(antenna, lam) {
  const elements = elementsOf(antenna, lam), groups = new Map(), ports = elements.map(() => [-1, -1]);
  elements.forEach((e, i) => { const k = e.port === null ? `own ${i}` : e.port; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); });
  let n = 0, problem = null; const feeds = [];
  for (const g of groups.values()) if (new Set(g.map(i => slants(elements[i].polarization))).size > 1) problem = `The elements of port ${elements[g[0]].port} must all have one feed, or all two.`;
  for (const f of [0, 1]) { const from = n; for (const g of groups.values()) if (slants(elements[g[0]].polarization) > f) { for (const i of g) ports[i][f] = n; n++; } if (n > from) feeds.push(n - from); }
  const size = new Map([...groups.values()].flatMap(g => g.map(i => [i, g.length])));
  const weights = elements.map((e, i) => { const a = 10 ** (e.gain_db / 20) / Math.sqrt(size.get(i)), p = e.phase_deg * RAD; return [a * Math.cos(p), a * Math.sin(p)]; });
  return { elements, turns: elements.map(turnOf), ports, numPorts: n, feeds, weights, lam, problem };
}
// Which feed a port belongs to, and the ports of the element that feeds a port: its own and that of the other polarisation.
export const feedOf = (m, port) => port < m.feeds[0] ? 0 : 1;
export const siblings = (m, port) => (m.ports.find(p => p.includes(port)) || [port, -1]).filter(p => p >= 0);

// ------------------------------------------------------------------------------------------- how elements radiate
export const VERTICAL = 100 * 2 ** -23;                                // a direction this close to the z axis has the azimuth 0, as in Sionna (synth.POLE)
// The angles and the unit vectors theta (down along the meridian) and phi (along the parallel) of a direction.
export function spherical(k) {
  const rho = Math.hypot(k[0], k[1]), theta = Math.atan2(rho, k[2]), phi = rho < VERTICAL ? 0 : Math.atan2(k[1], k[0]);
  const [st, ct, sp, cp] = [Math.sin(theta), Math.cos(theta), Math.sin(phi), Math.cos(phi)];
  return { theta, phi, thetaHat: [ct * cp, ct * sp, -st], phiHat: [-sp, cp, 0] };
}
const lobe = (t, p, width, floor, peak) => {                            // TR 38.901, Tables 7.3-1 and 7.3-2
  const w = width * RAD, down = Math.min(12 * ((t - Math.PI / 2) / w) ** 2, floor) + Math.min(12 * (p / w) ** 2, floor);
  return 10 ** ((peak - Math.min(down, floor)) / 20);
};
const halfWave = t => { const s = Math.sin(t); return Math.sqrt(1.643) * Math.abs(Math.cos(Math.PI / 2 * Math.cos(t)) / (Math.abs(s) < 1e-5 ? 1 : s)); };
const SIDE = Math.PI / (2 * Math.sqrt(2.2)), sinc = x => Math.abs(x) < 1e-9 ? 1 : Math.sin(x) / x;
// A square patch on a wide metal sheet (Balanis, Antenna Theory, 14.2); direction cosines along its radiating edges and along its current.
const patch = (across, along) => Math.sqrt(Math.max(0, 1 - across * across)) * sinc(SIDE * across) * Math.cos(SIDE * along);
let patchGain = null;                                                   // with which the patch radiates all the power it is given
function patchFactor() {
  if (patchGain) return patchGain;
  let sum = 0; const N = 400;
  for (let i = 0; i < N; i++) { const z = -1 + (2 * i + 1) / N, r = Math.sqrt(1 - z * z); for (let j = 0; j < N; j++) { const p = -Math.PI / 2 + (j + 0.5) * Math.PI / N; sum += patch(r * Math.sin(p), z) ** 2; } }
  return patchGain = Math.sqrt(4 * Math.PI / (sum * (2 / N) * (Math.PI / N)));
}
// Field amplitude of an element towards theta, phi in its own frame; the field has the direction of the slant. The current of a patch runs along it.
export function amplitude(pattern, t, p, slant = 0) {
  if (pattern === 'iso') return 1;
  if (pattern === 'dipole') return Math.sqrt(1.5) * Math.abs(Math.sin(t));
  if (pattern === 'hw_dipole') return halfWave(t);
  if (pattern === 'monopole') return t <= Math.PI / 2 + 1e-9 ? Math.SQRT2 * halfWave(t) : 0;
  if (pattern === 'tr38901') return lobe(t, p, 65, 30, 8);
  if (pattern === 'handheld') return lobe(t, p, 125, 22.5, 5.3);
  const x = Math.sin(t) * Math.cos(p), y = Math.sin(t) * Math.sin(p), z = Math.cos(t), c = Math.cos(slant), s = Math.sin(slant);
  if (pattern === 'patch') return x > 0 ? patchFactor() * patch(c * y + s * z, s * y - c * z) : 0;
  const n = /^cos(\d+)$/.exec(pattern); if (!n) throw new Error(`no pattern ${pattern}`);
  return Math.sqrt(2 * (+n[1] + 1)) * Math.max(0, x) ** (+n[1] / 2);
}

// The fields of the modes of an element turned by R towards k, as vectors in the frame of R and k.
function modes(pattern, polarization, R, k) {
  const s = spherical(toLocal(R, k)), v = toWorld(R, s.thetaHat), u = toWorld(R, s.phiHat);
  return SLANTS[polarization].map(a => { const g = amplitude(pattern, s.theta, s.phi, a), c = g * Math.cos(a), d = g * Math.sin(a); return [c * v[0] + d * u[0], c * v[1] + d * u[1], c * v[2] + d * u[2]]; });
}
// The field {re, im} of every port of a model turned by R towards k: a complex vector in the frame of k. ports: only these, the others are null.
export function portFields(m, R, k, only = null) {
  const out = Array.from({ length: m.numPorts }, (_, p) => !only || only.includes(p) ? { re: [0, 0, 0], im: [0, 0, 0] } : null), own = toLocal(R, k);
  m.elements.forEach((e, i) => {
    if (m.ports[i].every(p => p < 0 || !out[p])) return;
    const M = modes(e.pattern, e.polarization, times(R, m.turns[i]), k), w = weightAt(m, i, own);
    FEEDS[e.polarization].forEach((f, n) => { const F = out[m.ports[i][n]]; if (F) for (const j of f.keys()) { const re = w[0] * f[j][0] - w[1] * f[j][1], im = w[0] * f[j][1] + w[1] * f[j][0]; for (const c of [0, 1, 2]) { F.re[c] += re * M[j][c]; F.im[c] += im * M[j][c]; } } });
  });
  return out;
}
// Weight and phase of element i for a wave along k in the antenna's own frame.
function weightAt(m, i, k) {
  const r = m.elements[i].position, x = 2 * Math.PI / m.lam * (r[0] * k[0] + r[1] * k[1] + r[2] * k[2]), [a, b] = m.weights[i], c = Math.cos(x), s = Math.sin(x);
  return [a * c - b * s, a * s + b * c];
}

// Power gain (linear) of all ports sent together with equal shares, towards directions [x, y, z, ...] in the antenna's frame: Float64Array.
export function gainTogether(m, dirs) {
  const n = dirs.length / 3, out = new Float64Array(n), kinds = new Map(), even = 1 / m.numPorts;
  m.elements.forEach((e, i) => { const k = `${e.pattern}|${e.polarization}|${e.orientation_deg}`; if (!kinds.has(k)) kinds.set(k, []); kinds.get(k).push(i); });
  const sets = [...kinds.values()].map(rows => ({ rows, e: m.elements[rows[0]], R: m.turns[rows[0]] }));
  for (let d = 0; d < n; d++) {
    const k = [dirs[3 * d], dirs[3 * d + 1], dirs[3 * d + 2]], re = [0, 0, 0], im = [0, 0, 0];
    for (const { rows, e, R } of sets) {
      let a = 0, b = 0; for (const i of rows) { const w = weightAt(m, i, k); a += w[0]; b += w[1]; }
      const M = modes(e.pattern, e.polarization, R, k);
      for (const f of FEEDS[e.polarization]) for (const j of f.keys()) { const x = a * f[j][0] - b * f[j][1], y = a * f[j][1] + b * f[j][0]; for (const c of [0, 1, 2]) { re[c] += x * M[j][c]; im[c] += y * M[j][c]; } }
    }
    out[d] = even * (re[0] ** 2 + re[1] ** 2 + re[2] ** 2 + im[0] ** 2 + im[1] ** 2 + im[2] ** 2);
  }
  return out;
}
// One element of a model on its own, with its gain, at the place where it stands.
export const alone = (m, i) => model({ elements: [{ ...m.elements[i], port: null, phase_deg: 0 }], unit: 'm' }, m.lam);

// ------------------------------------------------------------------------------------------- the lobe of all ports together
// Directions into which the elements add up: the phase from one element to the next along y and along z, as most neighbours have it, is that of a wave.
function steering(m) {
  const phase = m.weights.map(([a, b]) => Math.atan2(b, a)), turn = 2 * Math.PI, along = a => {
    const lines = new Map(), steps = new Map();
    m.elements.forEach((e, i) => { const k = e.position.map((v, j) => j === a ? 0 : Math.round(v * 1e6)).join(); if (!lines.has(k)) lines.set(k, []); lines.get(k).push(i); });
    for (const line of lines.values()) {
      line.sort((i, j) => m.elements[i].position[a] - m.elements[j].position[a]);
      for (let n = 1; n < line.length; n++) {
        const d = m.elements[line[n]].position[a] - m.elements[line[n - 1]].position[a]; if (d < 1e-6) continue;
        const p = ((phase[line[n]] - phase[line[n - 1]]) % turn + turn) % turn, k = `${Math.round(d * 1e6)} ${Math.round(p * 1e3) % Math.round(turn * 1e3)}`, s = steps.get(k) || { d, p, n: 0 }; s.n++; steps.set(k, s);
      }
    }
    const best = [...steps.values()].sort((x, y) => y.n - x.n).slice(0, 3);
    return best.length ? best.flatMap(({ d, p }) => [-2, -1, 0, 1].map(n => -(p + n * turn) * m.lam / (turn * d))).filter(u => Math.abs(u) <= 1) : [0];
  };
  const out = [];
  for (const y of along(1)) for (const z of along(2)) { const x = 1 - y * y - z * z; if (x >= 0) out.push([Math.sqrt(x), y, z], [-Math.sqrt(x), y, z]); }
  return out;
}
const toward = (t, p) => [Math.sin(t) * Math.cos(p), Math.sin(t) * Math.sin(p), Math.cos(t)];
// Climbs from a direction to the top of its lobe: [gain, direction].
function climb(m, k, step) {
  let top = gainTogether(m, k)[0];
  for (let d = step; d > 5e-5; d /= 2) {
    const t = Math.acos(Math.max(-1, Math.min(1, k[2]))), p = Math.atan2(k[1], k[0]), near = [-1, 0, 1].flatMap(a => [-1, 0, 1].flatMap(b => toward(t + a * d, p + b * d / Math.max(0.05, Math.sin(t)))));
    gainTogether(m, near).forEach((g, i) => { if (g > top) { top = g; k = near.slice(3 * i, 3 * i + 3); } });
  }
  return [top, k];
}
// The gain of all ports together over a grid of directions that is finer around its peak: {theta, phi: rad, gain: [theta, phi], top, k: the direction of the peak,
// sure: whether no narrower beam can have been missed}. The grid follows the aperture as far as `most` sums over the elements allow. regular: the places
// and phases are those of an array, whose beam is known.
export function lobeOf(m, regular = false, most = 4e6) {
  const wide = apertureM(m), beam = wide > 0 ? m.lam / wide : Math.PI, n = m.elements.length;                         // about as wide as a beam of this aperture can be narrow, in rad
  const step = Math.max(Math.min(Math.PI / 60, Math.max(Math.PI / 250, beam / 3)), Math.PI * Math.sqrt(2 * n / most)), rows = 2 * Math.ceil(Math.PI / 2 / step - 1e-9), cols = 2 * rows;
  let theta = Array.from({ length: rows + 1 }, (_, i) => Math.PI * i / rows), phi = Array.from({ length: cols + 1 }, (_, i) => Math.PI * (2 * i / cols - 1));
  const over = () => gainTogether(m, Float64Array.from(theta.flatMap(t => phi.flatMap(p => toward(t, p)))));
  let gain = over(), best = 0; gain.forEach((g, i) => { if (g > gain[best]) best = i; });
  const starts = [toward(theta[Math.floor(best / phi.length)], phi[best % phi.length])];
  if (n > 1) { const s = steering(m), g = gainTogether(m, s.flat()); starts.push(...s.map((k, i) => [g[i], k]).sort((a, b) => b[0] - a[0]).slice(0, 3).map(x => x[1])); }
  const [top, k] = starts.map(s => climb(m, s, Math.min(step, beam) / 2)).reduce((a, b) => b[0] > a[0] ? b : a);
  if (step > beam / 3) {                                                 // lines through the peak and close by, so that the picture has its beam
    const t = Math.acos(Math.max(-1, Math.min(1, k[2]))), p = Math.atan2(k[1], k[0]), near = Array.from({ length: 17 }, (_, i) => (i - 8) * beam / 6), add = (a, b, lo, hi) => [...new Set([...a, ...b.filter(x => x > lo && x < hi)])].sort((x, y) => x - y);
    theta = add(theta, near.map(d => t + d), 0, Math.PI); phi = add(phi, near.map(d => p + d / Math.max(0.05, Math.sin(t))), -Math.PI, Math.PI); gain = over();
  }
  return { theta, phi, gain, top, k, sure: regular || step <= beam / 2 };
}

// The directions of an element's feeds, for drawing, in the antenna's frame: {axis} the field of a linear feed straight ahead as a unit vector, or
// {turn, up, side}: a circular one, whose field runs from `up` to `side` and on; turn is 'R' or 'L'.
export function feedSigns(e, R = turnOf(e)) {
  if (!circular(e.polarization)) return SLANTS[e.polarization].map(a => ({ axis: toWorld(R, [0, Math.sin(a), -Math.cos(a)]) }));
  return FEEDS[e.polarization].map(f => {
    const right = f[1][1] < 0;                                          // clockwise as seen from the antenna, which looks along +x with y to its left
    return { turn: right ? 'R' : 'L', up: toWorld(R, [0, 0, 1]), side: toWorld(R, [0, right ? -1 : 1, 0]) };
  });
}

// ------------------------------------------------------------------------------------------- what the antenna asks of the paths
// The elements for which diffuse paths do not hold that were traced for a station {polarization, orientation in rad}, by polarisation and by
// orientation (channel.mismatched of the engine).
export function mismatched(m, R, traced) {
  const own = rotation(traced.orientation), rows = f => m.elements.map((_, i) => i).filter(f);
  return { polarization: rows(i => m.elements[i].polarization !== traced.polarization), orientation: rows(i => !sameTurn(times(R, m.turns[i]), own)) };
}
export const apertureM = m => 2 * Math.max(...m.elements.map(e => Math.hypot(...e.position)));
export const farFieldM = (aperture, lam) => 2 * aperture ** 2 / lam;
export const phaseErrorDeg = (aperture, lam, distance) => distance > 0 ? 180 * aperture ** 2 / (4 * lam * distance) : Infinity;

// ------------------------------------------------------------------------------------------- the thing an antenna stands on
const OUTLINES = new Map(), placesKey = a => JSON.stringify(a.elements.map(e => (e.position || [0, 0, 0]).map(x => +x.toFixed(6))));
// The phone of 3GPP, which lies flat with its length along x, is told by its elements, so that it is one also in a run or after the page was loaded again.
const PHONE = [{ center: [0, 0, 0], size: [0.15, 0.07, 0] }];
export const isPhone = a => !isArray(a) && a.unit !== 'wavelength' && a.elements.every(e => { const [x, y, z] = e.position || [0, 0, 0]; return e.pattern === 'handheld' && !z && Math.abs(x) < 0.0751 && Math.abs(y) < 0.0351 && Math.max(Math.abs(x) / 0.075, Math.abs(y) / 0.035) > 0.999; });
// Boxes [{center, size}] in metres behind the elements. Those of a preset are remembered with its places; any other antenna gets a board, a quarter wave
// larger than its elements on every side.
export function rememberOutline(a, boxes) { if (!isArray(a) && boxes) OUTLINES.set(placesKey(a), boxes); }
export function outlineOf(a, lam) {
  const known = !isArray(a) && OUTLINES.get(placesKey(a)) || isPhone(a) && PHONE; if (known) return known;
  const p = elementsOf(a, lam).map(e => e.position), low = [0, 1, 2].map(i => Math.min(...p.map(x => x[i]))), high = [0, 1, 2].map(i => Math.max(...p.map(x => x[i])));
  return [{ center: low.map((x, i) => (x + high[i]) / 2), size: low.map((x, i) => high[i] - x + (i ? lam / 2 : 0)) }];
}
