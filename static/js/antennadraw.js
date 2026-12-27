// How antennas are drawn in three.js, alike in the scene and in the designer: the thing they stand on, their elements, and the field direction of
// every feed, one colour for each of two polarisations. A circular feed is a ring with an arrow head that turns as its field does.
import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { ARRAY, elementsOf, feedSigns, isArray, lobeOf, model } from './antenna.js';
import { color } from './theme.js';

const vec = a => new THREE.Vector3().fromArray(a);
export const FEED_COLOR = ['port-1', 'port-2'];
export const LOBE_DB = 40;                                               // how far below its peak a lobe is drawn: what a station element sends backwards is 30 dB down

// Line segments of a width in pixels: [[from, to, colour], ...].
export function segments(list, width, o = {}) {
  const geo = new LineSegmentsGeometry(), rgb = list.flatMap(([, , c]) => { const k = new THREE.Color(c); return [k.r, k.g, k.b, k.r, k.g, k.b]; });
  geo.setPositions(list.flatMap(([a, b]) => [a.x, a.y, a.z, b.x, b.y, b.z])); geo.setColors(rgb);
  return new LineSegments2(geo, new LineMaterial({ linewidth: width, vertexColors: true, worldUnits: false, ...o }));
}
// Remove the children of a group and free their GPU buffers; geometries that are kept (lobeFor) stay.
export function clearGroup(g) {
  for (const c of [...g.children]) {
    c.traverse(o => {
      if (o.geometry && !o.geometry.userData.kept) o.geometry.dispose();
      if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => m.dispose());
    });
  }
  g.clear();
}

// How far apart the elements of an antenna are, in metres: the room there is to draw one.
export function roomOf(antenna, m) {
  if (isArray(antenna)) return Math.min(antenna.vertical_spacing, antenna.horizontal_spacing) * m.lam;
  const p = m.elements.map(e => e.position); let least = m.lam / 2;
  for (let i = 0; i < p.length; i++) for (let j = 0; j < i; j++) { const d = Math.hypot(p[i][0] - p[j][0], p[i][1] - p[j][1], p[i][2] - p[j][2]); if (d > 1e-6 && d < least) least = d; }
  return least;
}
// The rotation that a 3 x 3 list of rows stands for.
export const quaternion = R => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().set(...R[0], 0, ...R[1], 0, ...R[2], 0, 0, 0, 0, 1));
// Where element i is drawn: at `scale` times its place, `front` ahead of the board.
export const placeOf = (m, i, scale, front) => vec(m.elements[i].position).multiplyScalar(scale).add(new THREE.Vector3(front, 0, 0).applyQuaternion(quaternion(m.turns[i])));

// The front of every element of a model, as discs.
export function elementDiscs(m, { scale, front, radius, colour = 0xffffff, opacity = 1, side = THREE.DoubleSide }) {
  const discs = new THREE.InstancedMesh(new THREE.CircleGeometry(radius, m.elements.length > 200 ? 10 : 24), new THREE.MeshBasicMaterial({ color: colour, transparent: opacity < 1, opacity, side }), m.elements.length);
  const m4 = new THREE.Matrix4(), ahead = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.PI / 2, 0)), one = new THREE.Vector3(1, 1, 1);
  m.elements.forEach((_, i) => discs.setMatrixAt(i, m4.compose(placeOf(m, i, scale, front), quaternion(m.turns[i]).multiply(ahead), one)));
  return discs;
}
// The field direction of every feed as segments [[from, to, colour]]: half as long as `half` to either side.
export function signLines(m, { scale, front, half }) {
  const out = [];
  m.elements.forEach((e, i) => {
    const p = placeOf(m, i, scale, front), signs = feedSigns(e, m.turns[i]);
    signs.forEach((s, f) => {
      const c = color[FEED_COLOR[f]];
      if (s.axis) { const a = vec(s.axis); out.push([p.clone().addScaledVector(a, -half), p.clone().addScaledVector(a, half), c]); return; }
      const N = 20, r = half * (signs.length > 1 && f ? 0.6 : 0.92), up = vec(s.up), side = vec(s.side);
      const at = (t, k = 1) => p.clone().addScaledVector(up, r * k * Math.cos(t)).addScaledVector(side, r * k * Math.sin(t)), end = 1.75 * Math.PI;
      for (let k = 0; k < N; k++) out.push([at(k / N * end), at((k + 1) / N * end), c]);
      for (const k of [0.68, 1.32]) out.push([at(end), at(end - 0.42, k), c]);                     // the arrow head
    });
  });
  return out;
}
// Boxes [{center, size}] in metres behind the elements, as meshes; none is thinner than `least`.
export const outlineBoxes = (boxes, scale, least, material) => boxes.map(b => { const x = new THREE.Mesh(new THREE.BoxGeometry(...b.size.map(v => Math.max(v * scale, least))), material()); x.position.set(...b.center.map(v => v * scale)); return x; });

// ------------------------------------------------------------------------------------------- the gain over all directions
// How long a lobe is where the gain is g: 1 at the peak, 0 from LOBE_DB below it on.
const reachOf = (g, top) => Math.max(0, 1 + 10 * Math.log10(g / top) / LOBE_DB) || 0;
const along = (t, p, l) => [l * Math.sin(t) * Math.cos(p), l * Math.sin(t) * Math.sin(p), l * Math.cos(t)];
// The surface of a lobe (lobeOf) with the length 1 at its peak. paint(length): its colour there, [r, g, b] from 0 to 255; without it the surface has none.
export function lobeSurface({ theta, phi, gain, top }, paint = null) {
  const n = gain.length, w = phi.length, pos = new Float32Array(3 * n), col = paint && new Float32Array(3 * n), index = [], geo = new THREE.BufferGeometry();
  theta.forEach((t, r) => phi.forEach((p, c) => {
    const k = r * w + c, l = reachOf(gain[k], top); pos.set(along(t, p, l), 3 * k);
    if (col) col.set(paint(l).map(v => (v / 255) ** 2.2), 3 * k);
    if (r && c) index.push(k - w - 1, k - 1, k - w, k - 1, k, k - w);
  }));
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); if (col) geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); geo.setIndex(index);
  return geo;
}
// Its outline in the upright and in the level cut through the peak, as pairs of points.
function lobeCuts({ theta, phi, gain, top, k }) {
  const w = phi.length, near = (list, v) => list.reduce((a, x, i) => Math.abs(x - v) < Math.abs(list[a] - v) ? i : a, 0), at = (r, c) => along(theta[r], phi[c], reachOf(gain[r * w + c], top));
  const r = near(theta, Math.acos(Math.max(-1, Math.min(1, k[2])))), az = Math.atan2(k[1], k[0]), front = near(phi, az), back = near(phi, az > 0 ? az - Math.PI : az + Math.PI);
  const level = phi.map((_, c) => at(r, c)), upright = [...theta.map((_, i) => at(i, front)), ...theta.map((_, i) => at(theta.length - 1 - i, back))];
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute([level, [...upright, upright[0]]].flatMap(line => line.slice(1).flatMap((p, i) => [...line[i], ...p])), 3)); return geo;
}
// The lobe of an antenna for the scene: {surface, cuts}, worked out once for every antenna and wavelength, whichever way it is turned. The latest ones are kept.
const LOBES = new Map(), MOST_LOBES = 24, SUMS = 4e5;                  // sums over the elements that one lobe may take: a tenth of the designer's, so that a large array holds nobody up
export function lobeFor(antenna, lam) {
  const key = JSON.stringify([lam, isArray(antenna) ? ARRAY.map(k => antenna[k]) : elementsOf(antenna, lam).map(e => Object.values(e))]); let l = LOBES.get(key);
  if (l) LOBES.delete(key);
  else { const found = lobeOf(model(antenna, lam), isArray(antenna), SUMS); l = { surface: lobeSurface(found), cuts: lobeCuts(found) }; for (const g of Object.values(l)) g.userData.kept = true; }
  LOBES.set(key, l);
  if (LOBES.size > MOST_LOBES) { const [old, { surface, cuts }] = LOBES.entries().next().value; LOBES.delete(old); surface.dispose(); cuts.dispose(); }
  return l;
}
