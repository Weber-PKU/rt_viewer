// Realistic view: the trees. Every model comes in three levels of detail, and all trees of one model and level are drawn
// together. Which tree gets which level is decided anew when the camera has moved: near trees in full, far ones simplified,
// those outside the view not at all.
import * as THREE from 'three';
import { dress, readModel } from './realparts.js';

const STEP = 1.5, KEEP = 1.12;                                    // metres of camera movement between two choices; a level is left only this much later, so it does not flicker

export class Trees {
  // list: `trees` of scene.json; file(name): address of a file of the view; toScene: Matrix4 to the axes of the scene
  constructor(list, file, toScene, time) {
    this.list = list; this.file = file; this.toScene = toScene; this.group = new THREE.Group(); this.sets = new Map(); this.level = new Int8Array(list.length).fill(-1); this.last = null;
    this.wind = { uTime: time, uWind: { value: 0 } };
    const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 0, 1);
    this.places = list.map(t => new THREE.Matrix4().compose(new THREE.Vector3(t.x, t.y, t.z), q.setFromAxisAngle(up, t.yaw), new THREE.Vector3(...t.scale)));
    this.balls = list.map(t => new THREE.Sphere(new THREE.Vector3(t.x, t.y, (t.z + t.crown.center[2] + t.crown.radii[2]) / 2), (t.crown.center[2] + t.crown.radii[2]) / 2 + Math.max(t.crown.radii[0], t.crown.radii[1])));
  }
  async load(models, lods, one) {
    await Promise.all(models.flatMap(name => Array.from({ length: lods }, async (_, lod) => {
      const parts = await readModel(this.file(`trees/${name}_${lod}.glb`), this.toScene), n = this.list.filter(t => t.model === name).length; one();
      if (!n) return;
      const meshes = parts.map(p => { const m = new THREE.InstancedMesh(p.geometry, this._material(p.material), n); m.frustumCulled = false; m.receiveShadow = true; m.castShadow = true; m.count = 0; this.group.add(m); return m; });
      this.sets.set(`${name}|${lod}`, meshes);
    })));
    this.lods = lods;
  }
  // Leaves let light through: a leaf lit from behind glows. In the wind the crown sways, more towards the top.
  _material(m) {
    const leaf = /leaf|leaves|foliage/i.test(m.name);
    if (leaf) { m.side = THREE.DoubleSide; m.roughness = Math.max(m.roughness, 0.75); }
    return dress(m, { key: leaf ? 'leaf' : 'bark', uniforms: this.wind, head: 'uniform float uTime; uniform float uWind;',
      vertex: `vec3 at = ( instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz; float bend = uWind * smoothstep( 2.0, 12.0, transformed.z ) ;
        transformed.x += bend * ( 0.10 * sin( 1.1 * uTime + 0.13 * at.x + 0.2 * transformed.z ) + 0.025 * sin( 5.3 * uTime + 2.1 * transformed.y + at.y ) );
        transformed.y += bend * ( 0.07 * sin( 0.9 * uTime + 0.17 * at.y ) + 0.025 * sin( 4.7 * uTime + 1.9 * transformed.x + at.x ) );`,
      light: leaf ? `
#if NUM_DIR_LIGHTS > 0
  { IncidentLight through; getDirectionalLightInfo( directionalLights[ 0 ], through );
    #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
      through.color *= 0.25 + 0.75 * getShadow( directionalShadowMap[ 0 ], directionalLightShadows[ 0 ].shadowMapSize, directionalLightShadows[ 0 ].shadowBias, directionalLightShadows[ 0 ].shadowRadius, vDirectionalShadowCoord[ 0 ] );
    #endif
    reflectedLight.directDiffuse += through.color * material.diffuseColor * vec3( 0.9, 1.0, 0.45 ) * 0.22 * saturate( dot( - geometryNormal, through.direction ) ); }
#endif` : '' });
  }
  // Puts every tree at one level, for the shadows that are drawn once.
  all(level) { this._fill(() => level); this.last = null; }
  // Chooses levels for a camera; true if anything changed.
  choose(camera, quality) {
    const p = camera.position, d = camera.getWorldDirection(new THREE.Vector3());
    if (this.last && this.quality === quality && this.last.p.distanceTo(p) < STEP && this.last.d.dot(d) > 0.9995) return;
    this.last = { p: p.clone(), d }; this.quality = quality;
    const view = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)), wide = new THREE.Sphere();
    this._fill(i => {
      const b = this.balls[i]; wide.copy(b).radius += 3;                                              // the camera may turn a little before the next choice
      if (!view.intersectsSphere(wide)) return -1;
      const s = b.center.distanceTo(p) - b.radius * 0.5, was = this.level[i], limit = (x, l) => x * (was >= 0 && was <= l ? KEEP : 1);
      return s > quality.view * 1.5 ? -1 : s < limit(quality.near, 0) ? 0 : s < limit(quality.mid, 1) ? 1 : Math.min(2, this.lods - 1);
    });
  }
  _fill(levelOf) {
    for (const meshes of this.sets.values()) for (const m of meshes) m.count = 0;
    this.shown = [0, 0, 0];
    this.list.forEach((t, i) => {
      const l = levelOf(i); this.level[i] = l; if (l < 0) return;
      this.shown[l]++;
      for (const m of this.sets.get(`${t.model}|${l}`)) m.setMatrixAt(m.count++, this.places[i]);
    });
    for (const meshes of this.sets.values()) for (const m of meshes) m.instanceMatrix.needsUpdate = true;
  }
}
