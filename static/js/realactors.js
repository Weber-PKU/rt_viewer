// Realistic view: people, cyclists and cars moving along the run's own trajectories. All bodies of a class are drawn
// together. People walk without a skeleton: the vertex shader swings the legs about the hip and the arms about the shoulder,
// in step with the way covered, so feet do not slide. Parts named wheel_* turn. Materials named tint_* get a colour for each
// body; where a model has none, its first material does.
import * as THREE from 'three';
import { dress, readModel, shadowOf } from './realparts.js';

const STRIDE = 1.45;                                              // metres of two steps at walking speed
const CLOTHES = ['#2f3b52', '#7a2e2e', '#3d5a45', '#c9c2b4', '#1f1f22', '#8a6d4b', '#4f6d8f', '#b7b9bd', '#5a4a6b', '#d9d3c7', '#33475b', '#93423c'], PAINT = ['#e9eaec', '#1c1d20', '#8d9196', '#4a5059', '#7b1f24', '#24406b', '#d5d6d8'];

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
    const classes = [...new Set(this.motion.agents.map(a => a.class))];
    await Promise.all(classes.map(async cls => {
      const file = [cls, 'pedestrian'].map(c => `agents/${c}.glb`).find(f => available.has(f)); if (!file) return;
      const parts = await readModel(this.file(file), this.toScene), rows = this.motion.agents.flatMap((a, k) => a.class === cls ? [k] : []), walks = cls === 'pedestrian', palette = cls === 'car' ? PAINT : CLOTHES; one();
      const named = parts.some(p => /^tint_/.test(p.material.name)), step = new THREE.InstancedBufferAttribute(new Float32Array(rows.length * 2), 2).setUsage(THREE.DynamicDrawUsage);
      parts.forEach((p, i) => {
        const tint = named ? /^tint_/.test(p.material.name) : i === 0 && cls !== 'cyclist', more = walks ? { ...WALK, key: 'walk' } : {};
        if (walks) p.geometry.setAttribute('aWalk', step);
        if (tint) p.material.color.set(0xffffff);
        const mesh = new THREE.InstancedMesh(p.geometry, dress(p.material, more), rows.length), wheel = /^wheel/.test(p.node || p.name) ? hub(p.geometry) : null;
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); mesh.frustumCulled = false; mesh.receiveShadow = true;
        if (walks) mesh.customDepthMaterial = shadowOf(p, { ...WALK, uniforms: {} });
        if (tint) rows.forEach((k, n) => mesh.setColorAt(n, new THREE.Color(palette[(this.motion.agents[k].id * 7) % palette.length])));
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
