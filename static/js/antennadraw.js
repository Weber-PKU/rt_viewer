// How antennas are drawn in three.js, alike in the scene and in the designer: the thing they stand on, their elements, and the field direction of
// every feed, one colour for each of two polarisations. A circular feed is a ring with an arrow head that turns as its field does.
import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { feedSigns, isArray } from './antenna.js';
import { color } from './theme.js';

const vec = a => new THREE.Vector3().fromArray(a);
export const FEED_COLOR = ['port-1', 'port-2'];

// Line segments of a width in pixels: [[from, to, colour], ...].
export function segments(list, width, o = {}) {
  const geo = new LineSegmentsGeometry(), rgb = list.flatMap(([, , c]) => { const k = new THREE.Color(c); return [k.r, k.g, k.b, k.r, k.g, k.b]; });
  geo.setPositions(list.flatMap(([a, b]) => [a.x, a.y, a.z, b.x, b.y, b.z])); geo.setColors(rgb);
  return new LineSegments2(geo, new LineMaterial({ linewidth: width, vertexColors: true, worldUnits: false, ...o }));
}
// Remove the children of a group and free their GPU buffers.
export function clearGroup(g) {
  for (const c of [...g.children]) {
    c.traverse(o => {
      if (o.geometry) o.geometry.dispose();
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
export function elementDiscs(m, { scale, front, radius, colour = 0xffffff, opacity = 1 }) {
  const discs = new THREE.InstancedMesh(new THREE.CircleGeometry(radius, m.elements.length > 200 ? 10 : 24), new THREE.MeshBasicMaterial({ color: colour, transparent: opacity < 1, opacity, side: THREE.DoubleSide }), m.elements.length);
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
