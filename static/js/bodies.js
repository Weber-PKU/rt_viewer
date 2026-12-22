// Plain shapes for the people and vehicles of a world, one per class, for views that have no model of them: origin on the
// ground, facing +x, z up. Instances of one shape are drawn together.
import * as THREE from 'three';
import { color } from './theme.js';

const person = height => {                                          // turned round the vertical axis
  const g = new THREE.LatheGeometry([[0, 0], [0.13, 0], [0.17, 0.5], [0.22, 0.95], [0.23, 1.3], [0.09, 1.44], [0.11, 1.52], [0.1, 1.66], [0, 1.7]].map(([r, z]) => new THREE.Vector2(r, z * height / 1.7)), 12);
  return g.rotateX(Math.PI / 2);
};
const outline = (points, width) => {                                 // a side view given in x and z, made `width` wide
  const g = new THREE.ExtrudeGeometry(new THREE.Shape(points.map(p => new THREE.Vector2(...p))), { depth: width, bevelEnabled: false });
  return g.translate(0, 0, -width / 2).rotateX(Math.PI / 2);
};
const SHAPE = {
  pedestrian: () => person(1.7), standing: () => person(1.7),
  cyclist: () => outline([[-0.85, 0], [-0.5, 0], [-0.1, 0.35], [0.5, 0], [0.85, 0], [0.75, 0.6], [0.45, 1.05], [0.2, 1.4], [0.18, 1.63], [-0.02, 1.63], [-0.05, 1.42], [-0.3, 0.95], [-0.8, 0.6]], 0.42),
  car: () => outline([[-2.2, 0.25], [2.2, 0.25], [2.2, 0.75], [1.2, 0.9], [0.55, 1.42], [-1.3, 1.42], [-2.1, 0.95]], 1.78),
};
const COLOR = { pedestrian: 'body', standing: 'body', cyclist: 'body-3', car: 'body-2' };

export class Bodies {
  // agents: [{class, asset}]; poses are given in the same order. cars: the engine's list of cars with their size, [length, width, height].
  constructor(agents, cars = []) {
    this.group = new THREE.Group(); this.m = new THREE.Matrix4(); this.sets = [];
    const size = a => a.class === 'car' && cars.find(c => c.id === a.asset), kind = a => size(a) ? a.asset : a.class;
    for (const one of new Set(agents.map(kind))) {
      const rows = agents.flatMap((a, k) => kind(a) === one ? [k] : []), { class: cls } = agents[rows[0]], shape = (SHAPE[cls] || SHAPE.pedestrian)(), s = size(agents[rows[0]]);
      if (s) shape.scale(s.size[0] / 4.4, s.size[1] / 1.78, s.size[2] / 1.42);
      const mesh = new THREE.InstancedMesh(shape, new THREE.MeshLambertMaterial({ color: 0xffffff }), rows.length);
      mesh.frustumCulled = false; this.sets.push({ cls, rows, mesh }); this.group.add(mesh);
    }
    this.paint(new Set());
  }
  // The bodies that carry a chosen user stand out.
  paint(carriers) {
    for (const { cls, rows, mesh } of this.sets) { rows.forEach((k, i) => mesh.setColorAt(i, new THREE.Color(carriers.has(k) ? color.accent : color[COLOR[cls] || 'body']))); mesh.instanceColor.needsUpdate = true; }
  }
  move(poses) {
    for (const { rows, mesh } of this.sets) {
      rows.forEach((k, i) => { const p = poses[k]; if (p.on) this.m.makeRotationZ(p.yaw).setPosition(p.x, p.y, p.z); else this.m.makeScale(0, 0, 0); mesh.setMatrixAt(i, this.m); });
      mesh.instanceMatrix.needsUpdate = true;
    }
  }
  dispose() { for (const { mesh } of this.sets) { mesh.geometry.dispose(); mesh.material.dispose(); mesh.dispose(); } this.group.removeFromParent(); }
}
