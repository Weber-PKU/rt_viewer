// Realistic view: the antenna of the selected user, as the thing it is: a phone, a panel with its patches, or a small ball with its field directions for
// a single element without a front. It is drawn larger than it is, so that it is seen, and never smaller than LEAST_PX in the picture. The person or the car
// that carries it would hide it, so it is drawn as if it were a little nearer to the camera; walls and trees still hide it.
import * as THREE from 'three';
import { faces, isPhone, model, outlineOf } from './antenna.js';
import { clearGroup, placeOf, quaternion, roomOf, signLines } from './antennadraw.js';
import { dress } from './realparts.js';
import { color } from './theme.js';

const SIZE = 0.8, LEAST_PX = 34, CARRIED = 1.5;                         // metres; pixels; metres to whatever may hide it, and how high a device is held
const THICK = 0.055;                                                  // of what has no thickness of its own, as a share of the size

export class UserAntenna {
  // nearer: the share of its distance at which its depth is taken.
  constructor() { this.group = new THREE.Group(); this.body = new THREE.Group(); this.group.add(this.body); this.group.visible = false; this.nearer = { value: 1 }; this.key = ''; }

  // antenna: as antenna.js takes it; lam: the wavelength in metres.
  show(antenna, lam) {
    const key = JSON.stringify([antenna, lam, color.accent]); if (key === this.key) return;
    this.key = key; clearGroup(this.body);
    const m = model(antenna, lam), boxes = outlineOf(antenna, lam), whole = Math.max(...boxes.flatMap(b => b.size.map((v, i) => 2 * Math.abs(b.center[i]) + v))), k = 1 / whole;       // drawn with the size 1
    if (m.elements.length === 1 && !faces(m.elements[0].pattern)) this._ball(m); else if (isPhone(antenna)) this._phone(boxes[0], k); else this._panel(antenna, m, boxes, k);
    this.body.traverse(o => { if (o.isMesh || o.isLineSegments) { o.frustumCulled = false; o.renderOrder = 6; } });
  }
  _paint(material) {                                                   // transparent: the shade in corners is not looked for on it (realistic.js, solidOnly)
    if (material.isMeshStandardMaterial) dress(material); const own = material.onBeforeCompile; material.fog = false; material.transparent = true;
    material.onBeforeCompile = s => {
      own(s); s.uniforms.uNearer = this.nearer;
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform float uNearer;').replace('#include <project_vertex>', `#include <project_vertex>
        { vec4 q = projectionMatrix * vec4( mvPosition.xyz * uNearer, 1.0 ); gl_Position.z = q.z / q.w * gl_Position.w; }`);
    };
    material.customProgramCacheKey = () => 'antenna' + material.type; return material;
  }
  _solid(geometry, colour, more = {}) { const m = new THREE.Mesh(geometry, this._paint(new THREE.MeshStandardMaterial({ color: colour, roughness: 0.5, ...more }))); this.body.add(m); return m; }
  _edges(geometry, at) { const l = new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 40), this._paint(new THREE.LineBasicMaterial({ color: color.accent, toneMapped: false }))); if (at) l.position.copy(at); this.body.add(l); }

  // It lies flat with its length along x and looks up.
  _phone(box, k) {
    const [l, w] = box.size.map(v => v * k), t = 0.055, slab = (x, y, r, d) => {
      const s = new THREE.Shape(), a = x / 2 - r, b = y / 2 - r; for (const [cx, cy, from] of [[a, b, 0], [-a, b, 1], [-a, -b, 2], [a, -b, 3]]) s.absarc(cx, cy, r, from * Math.PI / 2, (from + 1) * Math.PI / 2);
      return new THREE.ExtrudeGeometry(s, { depth: d, bevelEnabled: false, curveSegments: 6 });
    };
    const case_ = slab(l, w, 0.07, t).translate(0, 0, -t / 2);
    this._solid(case_, 0x2b2e33, { roughness: 0.35, metalness: 0.4 }); this._edges(case_);
    this._solid(slab(l - 0.05, w - 0.05, 0.05, 0.004).translate(0, 0, t / 2), 0x9cc4ea, { roughness: 0.15, emissive: 0x4a78a8, emissiveIntensity: 0.6 });
    for (const y of [0.02, 0.09]) this._solid(new THREE.CylinderGeometry(0.03, 0.03, 0.02, 16).rotateX(Math.PI / 2), 0x0d0e10, { roughness: 0.2 }).position.set(l / 2 - 0.09, w / 2 - 0.05 - y, -t / 2 - 0.008);
  }
  // Boards that are light in front and dark behind, with a patch for each element.
  _panel(antenna, m, boxes, k) {
    for (const b of boxes) {
      const size = b.size.map(v => Math.max(v * k, THICK)), at = new THREE.Vector3(...b.center.map(v => v * k)), deep = b.size[0] * k > THICK, board = new THREE.BoxGeometry(...size);
      this._solid(board, 0x3a3e44).position.copy(at); this._edges(board, at);
      if (!deep) this._solid(new THREE.BoxGeometry(0.012, size[1] - 0.02, size[2] - 0.02), 0xe9eae8).position.set(at.x + THICK / 2, at.y, at.z);
    }
    const s = Math.min(0.62 * roomOf(antenna, m) * k, 0.5), turned = new THREE.Vector3(1, 1, 1), patches = this._instances(new THREE.BoxGeometry(0.02, s, s), 0xc08a3e, m.elements.length), m4 = new THREE.Matrix4();
    m.elements.forEach((_, i) => patches.setMatrixAt(i, m4.compose(placeOf(m, i, k, THICK / 2 + 0.012), quaternion(m.turns[i]), turned)));
  }
  _instances(geometry, colour, n) { const x = new THREE.InstancedMesh(geometry, this._paint(new THREE.MeshStandardMaterial({ color: colour, roughness: 0.4, metalness: 0.5 })), n); this.body.add(x); return x; }
  _ball(m) {
    this._solid(new THREE.SphereGeometry(0.13, 20, 14), color.accent);
    for (const [a, b, c] of signLines(m, { scale: 0, front: 0, half: 0.5 })) {
      const d = b.clone().sub(a), rod = this._solid(new THREE.CylinderGeometry(0.03, 0.03, d.length(), 8), c, { emissive: c, emissiveIntensity: 0.4 }); rod.position.copy(a).addScaledVector(d, 0.5); rod.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
    }
  }

  // Where its user is, [x, y, z], and how it is turned, yaw, pitch and roll in rad; null: nowhere.
  place(at, turn) { this.group.visible = !!at; if (!at) return; this.at = at; this.group.position.set(...at); this.body.rotation.set(turn[2], turn[1], turn[0], 'ZYX'); }
  // Its size for a camera in a picture so many pixels high, from the place of its user alone, so that a second frame is like the first. A large one is lifted, so that it does not sink into the ground.
  // However near the camera is, no part comes before the nearest distance that is drawn.
  fit(camera, height) {
    if (!this.group.visible) return;
    const far = Math.max(0.1, Math.hypot(...camera.position.toArray().map((v, i) => v - this.at[i]))), metre = height / (2 * Math.tan(camera.fov * Math.PI / 360) * far), size = Math.max(SIZE, LEAST_PX / metre);
    this.body.scale.setScalar(size); this.nearer.value = Math.min(1, Math.max(1 - Math.max(CARRIED, size) / far, 1.1 * camera.near / Math.max(camera.near, far - 0.6 * size))); this.group.position.z = this.at[2] + Math.max(0, 0.55 * size - Math.min(this.at[2], CARRIED));
  }
}
