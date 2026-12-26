// Polarisation: the field an antenna radiates and takes, the field a path arrives with, and how the two match.
//
// Everything is a vector in the world frame (x east, y north, z up), so no frame has to be followed along a path. antenna.js says
// which field every port of an antenna has in a direction k, a complex vector {re, im}: the sum over its elements, each with its
// pattern, polarisation, weight and phase. A path was traced with V and H ports, so its 2 x 2 matrix a[r][t] holds the components of
// the arriving field along the user's traced ports for each of the station's. The field for a real station port is their sum with that
// port's share in each traced port, and a port of the user receives f . E, without a conjugate, as in the engine's synth.py. This runs
// in the page, so a new antenna shows at once; tests/test_polar.py checks it against the engine.
import { mismatched, model, portFields, rotation, spherical, VERTICAL } from './antenna.js';

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const norm = a => Math.sqrt(dot(a, a));
const db = x => 10 * Math.log10(Math.max(x, 1e-30));

const complex = f => f.re ? f : { re: f, im: [0, 0, 0] };
const power = f => dot(f.re, f.re) + dot(f.im, f.im);

// ------------------------------------------------------------------------------------------- antennas
// The field of every port of an antenna in the world direction k. lam: the wavelength; ports: only these, the others are null.
export const fieldsOf = (antenna, orientation, k, lam, ports = null) => portFields(model(antenna, lam), rotation(orientation), k, ports);

// ------------------------------------------------------------------------------------------- the field of a path
// Whether a path's traced matrix says anything about this station antenna. Reflections, diffraction and transmission are
// linear in the field, so their matrix holds for any antenna. Diffuse scattering depends on the polarisation it was traced
// with: such a path holds only if every element of the station has the traced polarisation and orientation.
export function holdsFor(traced, station, orientation) {
  if (!traced.diffuse) return true;
  const off = mismatched(model(station, 1), rotation(orientation), { polarization: traced.tx.polarization, orientation: traced.txOrientation });
  return !off.polarization.length && !off.orientation.length;
}

// The field {re, im} a path arrives with, for each port of the station. `path`: m, the traced matrix as [re, im] pairs
// m[r][t], and the unit directions kt (from the station) and kr (from the user towards the arriving wave); `traced`: the
// ports it was traced with, {tx: {polarization}, txOrientation}, isotropic. The user's traced ports are V and H, upright.
export function arrivingFields(path, traced, station, orientation, lam, ports = null) {
  const s = spherical(path.kr), rx = [s.thetaHat, s.phiHat];
  const sent = fieldsOf({ elements: [{ pattern: 'iso', polarization: traced.tx.polarization }] }, traced.txOrientation, path.kt, lam);
  return fieldsOf(station, orientation, path.kt, lam, ports).map(f => {
    if (!f) return null;
    const E = { re: [0, 0, 0], im: [0, 0, 0] };
    sent.forEach((p, t) => {
      const a = dot(f.re, p.re), b = dot(f.im, p.re);                // the traced ports are real unit vectors at right angles
      path.m.forEach((row, r) => { const [x, y] = row[t]; E.re = add(E.re, scale(rx[r], a * x - b * y)); E.im = add(E.im, scale(rx[r], a * y + b * x)); });
    });
    return E;
  });
}

export const fieldPower = power;

// What a port with the field f takes of an arriving field, as power in the unit of the engine's path gains; f is complex, or a plain vector.
export function received(f, E) {
  const { re, im } = complex(f);
  return (dot(re, E.re) - dot(im, E.im)) ** 2 + (dot(re, E.im) + dot(im, E.re)) ** 2;
}
// The share (0 to 1) of an arriving field that it takes: 1 when f lies along the field, or turns with it.
export function match(f, E) {
  const p = power(E), g = power(complex(f));
  return p > 0 && g > 0 ? received(f, E) / (g * p) : 0;
}

// What the user sees who looks into a wave from the direction k: the unit vectors that point up and to the right on the picture.
// A wave along the vertical has no up; `vertical` says so, and the picture then follows the rule for the azimuth above.
export function lookingInto(k) {
  const s = spherical(k);
  return { up: scale(s.thetaHat, -1), right: scale(s.phiHat, -1), vertical: Math.hypot(k[0], k[1]) < VERTICAL };
}

// The ellipse that the tip of the field runs along. `towards`: unit vector from the user to the arriving wave, that is,
// against its propagation. major and minor are world vectors of the half axes; axialRatioDb is 0 for a circle and large
// for a line; tiltDeg is the angle of the major axis from the vertical, clockwise for the user who looks into the wave, and
// null for a wave along the vertical;
// sense: 'right' or 'left' by the IEEE definition (seen along the propagation, clockwise is right), or 'linear'.
export function ellipse(E, towards) {
  const a = dot(E.re, E.re), b = dot(E.im, E.im), c = dot(E.re, E.im);
  const psi = 0.5 * Math.atan2(2 * c, a - b);                       // turning the phase by psi makes the two parts the half axes
  let major = add(scale(E.re, Math.cos(psi)), scale(E.im, Math.sin(psi))), minor = add(scale(E.im, Math.cos(psi)), scale(E.re, -Math.sin(psi)));
  if (norm(minor) > norm(major)) [major, minor] = [minor, scale(major, -1)];
  const { up, right, vertical } = lookingInto(towards);
  const flat = norm(minor) < 1e-3 * norm(major);
  // the field is Re((major + j minor) exp(j w t)) = major cos(wt) - minor sin(wt): it starts at major and turns to -minor
  const turn = dot(major, up) * dot(minor, right) - dot(major, right) * dot(minor, up);        // > 0: anticlockwise for the user
  let tilt = Math.atan2(dot(major, right), dot(major, up)) * 180 / Math.PI;
  if (tilt > 90) tilt -= 180; else if (tilt <= -90) tilt += 180;
  return { major, minor, axialRatioDb: flat ? Infinity : 20 * Math.log10(norm(major) / norm(minor)), tiltDeg: vertical ? null : tilt, sense: flat ? 'linear' : turn > 0 ? 'right' : 'left' };
}

// Points of the ellipse in the world frame, the major half axis scaled to `size` and the centre at `at`.
export function ellipsePoints(el, at, size, n = 72) {
  const k = size / (norm(el.major) || 1);
  return Array.from({ length: n + 1 }, (_, i) => { const t = i / n * 2 * Math.PI; return add(at, add(scale(el.major, k * Math.cos(t)), scale(el.minor, -k * Math.sin(t)))); });
}

// Cross-polar ratios of a path in dB: how much of a wave sent vertical (horizontal) arrives as such, over the rest. They are
// read from the traced matrix, so there is one for each of the ports V and H that it was traced with; null for the others,
// and for both where the station was traced with slanted ports. Beyond CROSS_LIMIT either way it is the limit: the smaller part is
// then rounding, and the true ratio is at least that far.
export const CROSS_LIMIT = 99;
export function crossPolarRatios(path, traced) {
  const sent = { V: ['V'], H: ['H'], VH: ['V', 'H'] }[traced.tx.polarization] || [], p = (r, t) => path.m[r][t][0] ** 2 + path.m[r][t][1] ** 2;
  const ratio = (name, own) => { const t = sent.indexOf(name); return t < 0 || p(0, t) + p(1, t) === 0 ? null : Math.max(-CROSS_LIMIT, Math.min(CROSS_LIMIT, db(p(own, t)) - db(p(1 - own, t)))); };
  return { vertical: ratio('V', 0), horizontal: ratio('H', 1) };
}

const EMPTY = 1e-12;                                                  // 120 dB under what the path can carry is rounding, not a field

// What a path does with the wave of port s of a station: {shape, axes, shares}, its ellipse and, for each of the user's `ports`, its
// field and the share it takes. `ratios` are always there, as traced. For antennas the path was not
// traced for ('antenna'), or where nothing arrives ('empty'), shape is null and `why` names the reason.
// antennas: {station, stationAngles, user, userAngles, lam}
export function arrival(path, traced, antennas, s, ports = null) {
  const { station, stationAngles, user, userAngles, lam } = antennas, out = { ratios: crossPolarRatios(path, traced), shape: null, why: null };
  if (!holdsFor(traced, station, stationAngles)) return { ...out, why: 'antenna' };
  const E = arrivingFields(path, traced, station, stationAngles, lam, [s])[s];
  const strongest = path.m.flat().reduce((sum, [re, im]) => sum + re * re + im * im, 0);
  if (!(power(E) > EMPTY * strongest)) return { ...out, why: 'empty' };
  const axes = fieldsOf(user, userAngles, path.kr, lam, ports).filter(Boolean);
  return { ...out, shape: ellipse(E, path.kr), axes, shares: axes.map(f => match(f, E)) };
}
