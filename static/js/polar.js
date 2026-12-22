// Polarisation: the field direction of antenna elements, the field a path arrives with, and how the two match.
//
// Everything is a vector in the world frame (x east, y north, z up), so no frame has to be followed along a path. An
// element at orientation (yaw, pitch, roll) radiates and receives, in direction k, the field direction
//     f(k) = gain(k) * R (cos(slant) theta + sin(slant) phi)
// with theta and phi the spherical unit vectors of k in the element's own frame, as Sionna RT defines it (TR 38.901,
// polarization model 2). A path was traced with V and H ports, so its 2 x 2 matrix a[r][t] holds the components of the
// arriving field along the user's traced ports for each of the station's. The field for a real station element is their
// sum with that element's share in each traced port, and the user's element receives f . E. This runs in the page, so a
// new polarisation or orientation shows at once; tests/test_polar.py checks it against the engine.

// Slant angles of the elements of each polarisation; two slants make two ports.
export const SLANTS = { V: [0], H: [Math.PI / 2], VH: [0, Math.PI / 2], cross: [-Math.PI / 4, Math.PI / 4] };

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const norm = a => Math.sqrt(dot(a, a));
const db = x => 10 * Math.log10(Math.max(x, 1e-30));

// ------------------------------------------------------------------------------------------- antennas
// Rows of R = Rz(yaw) Ry(pitch) Rx(roll), angles in radians.
export function rotation([yaw, pitch, roll]) {
  const [sa, ca, sb, cb, sc, cc] = [Math.sin(yaw), Math.cos(yaw), Math.sin(pitch), Math.cos(pitch), Math.sin(roll), Math.cos(roll)];
  return [[ca * cb, ca * sb * sc - sa * cc, ca * sb * cc + sa * sc], [sa * cb, sa * sb * sc + ca * cc, sa * sb * cc - ca * sc], [-sb, cb * sc, cb * cc]];
}
export const toWorld = (R, v) => R.map(row => dot(row, v));
const toLocal = (R, v) => [0, 1, 2].map(i => R[0][i] * v[0] + R[1][i] * v[1] + R[2][i] * v[2]);

// The angles and the unit vectors theta (down along the meridian) and phi (along the parallel) of a direction.
const VERTICAL = 1e-7;                                                 // a direction this close to the z axis has no azimuth: it counts as 0
function spherical(k) {
  const rho = Math.hypot(k[0], k[1]), theta = Math.atan2(rho, k[2]), phi = rho < VERTICAL ? 0 : Math.atan2(k[1], k[0]);
  const [st, ct, sp, cp] = [Math.sin(theta), Math.cos(theta), Math.sin(phi), Math.cos(phi)];
  return { theta, phi, thetaHat: [ct * cp, ct * sp, -st], phiHat: [-sp, cp, 0] };
}

// Field amplitude of an element pattern, vertically polarised, at zenith and azimuth angles in its own frame.
const PATTERN = {
  iso: () => 1,
  dipole: t => Math.sqrt(1.5) * Math.abs(Math.sin(t)),
  hw_dipole: t => { const s = Math.sin(t); return Math.sqrt(1.643) * Math.abs(Math.cos(Math.PI / 2 * Math.cos(t)) / (Math.abs(s) < 1e-5 ? 1 : s)); },
  tr38901: (t, p) => {                                            // TR 38.901 Table 7.3-1
    const w = 65 * Math.PI / 180, down = Math.min(12 * ((t - Math.PI / 2) / w) ** 2, 30), side = Math.min(12 * (p / w) ** 2, 30);
    return Math.sqrt(10 ** ((8 - Math.min(down + side, 30)) / 10));
  },
};

// Field directions of an antenna {pattern, polarization} in the world direction k, one per slant.
export function elementFields(antenna, orientation, k) {
  const R = rotation(orientation), s = spherical(toLocal(R, k)), gain = PATTERN[antenna.pattern](s.theta, s.phi);
  return SLANTS[antenna.polarization].map(a => scale(toWorld(R, add(scale(s.thetaHat, Math.cos(a)), scale(s.phiHat, Math.sin(a)))), gain));
}

// The direction in which each slant of an antenna is drawn: its field in the boresight direction, as a unit vector.
export const slantAxes = (antenna, orientation) => elementFields({ ...antenna, pattern: 'iso' }, orientation, toWorld(rotation(orientation), [1, 0, 0]));

// ------------------------------------------------------------------------------------------- the field of a path
// Whether a path's traced matrix says anything about this station antenna. Reflections, diffraction and transmission are
// linear in the field, so their matrix holds for any antenna. Diffuse scattering depends on the polarisation it was traced
// with: such a path holds only for the station's traced polarisation and orientation (the rule of engine.diffuse_validity).
export function holdsFor(traced, station, orientation) {
  const turn = (a, b) => { const d = (a - b) % (2 * Math.PI); return Math.abs(d > Math.PI ? d - 2 * Math.PI : d < -Math.PI ? d + 2 * Math.PI : d); };
  return !traced.diffuse || (traced.tx.polarization === station.polarization && orientation.every((v, i) => turn(v, traced.txOrientation[i]) <= 1e-6));
}

// The field {re, im} a path arrives with, for each slant of the station. `path`: m, the traced matrix as [re, im] pairs
// m[r][t], and the unit directions kt (from the station) and kr (from the user towards the arriving wave); `traced`: the
// ports it was traced with, {tx: {polarization}, txOrientation}, isotropic. The user's traced ports are V and H, upright.
export function arrivingFields(path, traced, station, orientation) {
  const s = spherical(path.kr), rx = [s.thetaHat, s.phiHat];
  const ports = elementFields({ pattern: 'iso', polarization: traced.tx.polarization }, traced.txOrientation, path.kt);
  return elementFields(station, orientation, path.kt).map(f => {
    const E = { re: [0, 0, 0], im: [0, 0, 0] };
    ports.forEach((p, t) => {
      const w = dot(f, p);                                          // the traced ports are unit vectors at right angles
      path.m.forEach((row, r) => { E.re = add(E.re, scale(rx[r], w * row[t][0])); E.im = add(E.im, scale(rx[r], w * row[t][1])); });
    });
    return E;
  });
}

export const fieldPower = E => dot(E.re, E.re) + dot(E.im, E.im);

// Share (0 to 1) of an arriving field that an element with field direction f takes: 1 when it lies along f.
export function match(f, E) {
  const p = fieldPower(E), g = dot(f, f);
  return p > 0 && g > 0 ? (dot(f, E.re) ** 2 + dot(f, E.im) ** 2) / (g * p) : 0;
}

// What an element receives, as power in the unit of the engine's path gains.
export const received = (f, E) => dot(f, E.re) ** 2 + dot(f, E.im) ** 2;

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

// What a path does with the wave of slant s of a station: {shape, axes, shares}, its ellipse and, for each element of the
// user, the field direction and the share it takes. `ratios` are always there, as traced. For antennas the path was not
// traced for ('antenna'), or where nothing arrives ('empty'), shape is null and `why` names the reason.
// antennas: {station, stationAngles, user, userAngles}
export function arrival(path, traced, antennas, s) {
  const { station, stationAngles, user, userAngles } = antennas, out = { ratios: crossPolarRatios(path, traced), shape: null, why: null };
  if (!holdsFor(traced, station, stationAngles)) return { ...out, why: 'antenna' };
  const E = arrivingFields(path, traced, station, stationAngles)[s];
  const strongest = path.m.flat().reduce((sum, [re, im]) => sum + re * re + im * im, 0);
  if (!(fieldPower(E) > EMPTY * strongest)) return { ...out, why: 'empty' };
  const axes = elementFields(user, userAngles, path.kr);
  return { ...out, shape: ellipse(E, path.kr), axes, shares: axes.map(f => match(f, E)) };
}
