// Realistic view: people, cyclists and cars moving along the run's own trajectories. A body has the shape of its
// own kind (an SUV) if the project brings it, else that of its class. All bodies of one shape are drawn together. People walk without a skeleton: the vertex shader swings the legs about the hip and the arms about the shoulder,
// in step with the way covered, so feet do not slide. Parts named wheel_* turn. Materials named tint_* get a colour for each
// body.
import * as THREE from 'three';
import { dress, merged, readModel, shadowOf } from './realparts.js';

const STRIDE = 1.45;                                              // metres of two steps at walking speed
const JACKETS = ['#2f3b52', '#7a2e2e', '#3d5a45', '#c9c2b4', '#1f1f22', '#8a6d4b', '#4f6d8f', '#b7b9bd', '#5a4a6b', '#d9d3c7', '#33475b', '#93423c'], TROUSERS = ['#23262d', '#2c3e57', '#4b4a45', '#1b1b1d', '#6b6455', '#38424f'];
const PAINT = ['#e9eaec', '#1c1d20', '#8d9196', '#4a5059', '#7b1f24', '#24406b', '#d5d6d8'], FRAMES = ['#2b6cb0', '#1f1f22', '#a33a2c', '#3f7a52', '#d8d9db'];
const TINT = [[/^tint_jacket/, JACKETS, 7], [/^tint_trousers/, TROUSERS, 5], [/^tint_paint/, PAINT, 3], [/^tint_frame/, FRAMES, 3], [/^tint_/, JACKETS, 11]];     // material, colours, stride through them by agent

// aWalk: phase of the step in radians, and how far limbs swing (0 standing, 1 walking). A limb is turned by `a` about a joint
// at height z0 so that its lower end moves forward (+x) for a > 0; the knee of the leg that comes forward is bent.
const WALK = {
  head: `attribute vec2 aWalk;
    void swing( inout vec3 p, float z0, float a, float soft ) { float z = p.z - z0; p.x -= z * sin( a ) * soft; p.z = z0 + z * mix( 1.0, cos( a ), soft ); }`,
  vertex: `{ float side = transformed.y > 0.0 ? 1.0 : - 1.0, s = side * sin( aWalk.x ) * aWalk.y, z = transformed.z;
      if ( abs( transformed.y ) > 0.17 && z > 0.62 && z < 1.42 ) swing( transformed, 1.42, - 0.42 * s, smoothstep( 1.42, 1.22, z ) );
      else if ( z < 0.92 ) {
        if ( z < 0.5 ) swing( transformed, 0.5, - 0.7 * aWalk.y * max( 0.0, side * cos( aWalk.x ) ), 1.0 );
        swing( transformed, 0.92, 0.46 * s, smoothstep( 0.92, 0.67, z ) );
      }
      transformed.z += 0.02 * aWalk.y * abs( cos( aWalk.x ) ); }`,
};

export class Actors {
  constructor(motion, file, toScene) {
    this.motion = motion; this.file = file; this.toScene = toScene; this.group = new THREE.Group(); this.sets = []; this.m = new THREE.Matrix4();
    this.way = covered(motion);
  }
  async load(available, one) {
    const fileOf = a => [a.asset, a.class, 'pedestrian'].map(c => `agents/${c}.glb`).find(f => available.has(f)), kinds = new Map();
    this.motion.agents.forEach((a, k) => { const key = `${a.class}|${fileOf(a)}`; if (!kinds.has(key)) kinds.set(key, { cls: a.class, file: fileOf(a), rows: [] }); kinds.get(key).rows.push(k); });
    await Promise.all([...kinds.values()].map(async ({ cls, file, rows }) => {
      if (!file) return;
      const walks = cls === 'pedestrian', step = new THREE.InstancedBufferAttribute(new Float32Array(rows.length * 2), 2).setUsage(THREE.DynamicDrawUsage);
      const read = await readModel(this.file(file), this.toScene); one();
      for (const p of read) p.moves = [p.node, p.name].find(n => /^wheel/.test(n)) || '';                         // a wheel keeps a mesh of its own
      merged(read, { alone: p => /^tint_/.test(p.material.name), steps: 2 }).forEach((p, i) => {
        const tint = TINT.find(([name]) => name.test(p.material.name)), wheel = p.moves ? hub(p.geometry) : null;
        if (walks) p.geometry.setAttribute('aWalk', step);
        const mesh = new THREE.InstancedMesh(p.geometry, dress(p.material, walks ? { ...WALK, key: 'walk' } : {}), rows.length);
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); mesh.frustumCulled = false; mesh.receiveShadow = true;
        if (walks) mesh.customDepthMaterial = shadowOf(p, { ...WALK, uniforms: {} });
        if (tint) { p.material.color.set(0xffffff); rows.forEach((k, n) => mesh.setColorAt(n, new THREE.Color(tint[1][(this.motion.agents[k].id * tint[2]) % tint[1].length]))); }
        this.group.add(mesh); this.sets.push({ rows, mesh, wheel, step: walks && i === 0 ? step : null });
      });
    }));
  }
  move(t) {
    const poses = this.motion.at(t), gone = new THREE.Matrix4().makeScale(0, 0, 0), turn = new THREE.Matrix4();
    for (const { rows, mesh, wheel, step } of this.sets) {
      rows.forEach((k, i) => {
        const p = poses[k];
        if (!p.on) { mesh.setMatrixAt(i, gone); return; }
        this.m.makeRotationZ(p.yaw).setPosition(p.x, p.y, p.z);
        if (wheel) this.m.multiply(turn.makeTranslation(wheel.at)).multiply(new THREE.Matrix4().makeRotationY(this.way.at(k, t) / wheel.radius)).multiply(new THREE.Matrix4().makeTranslation(wheel.at.clone().negate()));
        mesh.setMatrixAt(i, this.m);
        if (step) step.setXY(i, this.way.at(k, t) / STRIDE * 2 * Math.PI, Math.min(1, p.speed / 1.2));
      });
      mesh.instanceMatrix.needsUpdate = true; if (step) step.needsUpdate = true;
    }
  }
}
// The middle and the radius of a wheel, from its own shape.
function hub(g) { g.computeBoundingBox(); const b = g.boundingBox; return { at: b.getCenter(new THREE.Vector3()), radius: (b.max.z - b.min.z) / 2 || 0.3 }; }

// The way each agent has covered since the start, in metres: at(agent, t).
function covered(motion) {
  const { n, steps, step, start, state } = motion, sum = new Float32Array(n * steps);
  for (let i = 1; i < steps; i++) for (let k = 0; k < n; k++) { const a = (i * n + k) * 8, b = a - n * 8; sum[i * n + k] = sum[(i - 1) * n + k] + Math.hypot(state[a] - state[b], state[a + 1] - state[b + 1]); }
  return { at(k, t) { const s = (motion.clamp(t) - start) / step, i = Math.min(Math.floor(s), steps - 2), a = sum[i * n + k]; return a + (s - i) * (sum[(i + 1) * n + k] - a); } };
}
