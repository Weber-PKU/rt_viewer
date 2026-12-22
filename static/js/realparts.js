// Realistic view: reading the models and giving their materials what all of them share.
//
// Models are glTF files, y up. They are turned to the scene's axes (z up, metres) once when read, so that everything after
// works in the coordinates of the run.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const loader = new GLTFLoader();

// The parts of a model: [{geometry, material, name}], in scene axes. toScene: Matrix4 from the axes of the files.
export async function readModel(url, toScene) {
  const gltf = await loader.loadAsync(url), parts = [];
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse(o => {
    if (!o.isMesh) return;
    parts.push({ geometry: plain(o.geometry, toScene.clone().multiply(o.matrixWorld)), material: o.material, name: o.name, node: o.parent && o.parent.name });
  });
  return parts;
}
// A copy with ordinary float positions and normals: the files hold small integers, which cannot be merged or turned.
function plain(g, m) {
  const out = new THREE.BufferGeometry(), n = new THREE.Matrix3().getNormalMatrix(m), v = new THREE.Vector3();
  const take = (name, size, each) => {
    const a = g.getAttribute(name); if (!a) return;
    const x = new Float32Array(a.count * size);
    for (let i = 0; i < a.count; i++) { v.set(a.getX(i), a.getY(i), size > 2 ? a.getZ(i) : 0); if (each) each(v); x[size * i] = v.x; x[size * i + 1] = v.y; if (size > 2) x[size * i + 2] = v.z; }
    out.setAttribute(name, new THREE.BufferAttribute(x, size));
  };
  take('position', 3, p => p.applyMatrix4(m)); take('normal', 3, p => p.applyMatrix3(n).normalize()); take('uv', 2);
  if (g.index) out.setIndex(new THREE.BufferAttribute(new Uint32Array(g.index.array), 1));
  if (!out.getAttribute('normal')) out.computeVertexNormals();
  return out;
}

// Parts without a texture that shine alike become one mesh with a colour per corner: a few draw calls instead of one for
// each material.
export function merged(parts) {
  const groups = new Map(), out = [];
  for (const p of parts) {
    const m = p.material;
    if (m.map || m.normalMap || m.transparent || m.alphaTest > 0) { out.push(p); continue; }
    const key = `${Math.round(m.roughness * 5)}|${m.metalness > 0.5}|${m.side}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  for (const list of groups.values()) {
    const geometry = mergeGeometries(list.map(({ geometry: g, material: m }) => {
      const c = new Float32Array(g.getAttribute('position').count * 3), one = new THREE.BufferGeometry();
      for (let i = 0; i < c.length; i += 3) { c[i] = m.color.r; c[i + 1] = m.color.g; c[i + 2] = m.color.b; }
      one.setAttribute('position', g.getAttribute('position')); one.setAttribute('normal', g.getAttribute('normal')); one.setAttribute('color', new THREE.BufferAttribute(c, 3)); one.setIndex(g.index);
      return one;
    }));
    const m = list[0].material;
    out.push({ geometry, name: 'merged', material: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: m.roughness, metalness: m.metalness, side: m.side }) });
  }
  return out;
}

// The sun has two shadow maps: one of what stands, drawn once, and one of what moves, which belongs to a second light that
// itself gives no light. Every material takes both for the first light. `vertex`: code that moves a vertex (transformed),
// `head`: its declarations; uniforms are shared objects, so one change reaches every material.
const BOTH_SHADOWS = THREE.ShaderChunk.lights_fragment_begin.replace('RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );\n\t}\n\t#pragma unroll_loop_end\n#endif\n#if ( NUM_RECT_AREA_LIGHTS', `
\t\t#if defined( USE_SHADOWMAP ) && UNROLLED_LOOP_INDEX == 0 && NUM_DIR_LIGHT_SHADOWS > 1
\t\tdirectLight.color *= receiveShadow ? getShadow( directionalShadowMap[ 1 ], directionalLightShadows[ 1 ].shadowMapSize, directionalLightShadows[ 1 ].shadowBias, directionalLightShadows[ 1 ].shadowRadius, vDirectionalShadowCoord[ 1 ] ) : 1.0;
\t\t#endif
\t\tRE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );\n\t}\n\t#pragma unroll_loop_end\n#endif\n#if ( NUM_RECT_AREA_LIGHTS`);

const AROUND = 1.6;                                                // strength of the light that comes from all of the sky and the ground
export function dress(material, { head = '', vertex = '', light = '', uniforms = {}, key = '' } = {}) {
  material.onBeforeCompile = s => {
    Object.assign(s.uniforms, uniforms);
    s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>\n${head}`).replace('#include <begin_vertex>', `#include <begin_vertex>\n${vertex}`);
    s.fragmentShader = s.fragmentShader.replace('#include <lights_fragment_begin>', BOTH_SHADOWS + light);
  };
  material.envMapIntensity = AROUND;
  material.customProgramCacheKey = () => key + material.type;
  return material;
}
// The same movement for the shadow of a part.
export function shadowOf(part, { head, vertex, uniforms }) {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: part.material.map || null, alphaTest: part.material.alphaTest || 0, side: THREE.DoubleSide });
  m.onBeforeCompile = s => { Object.assign(s.uniforms, uniforms); s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>\n${head}`).replace('#include <begin_vertex>', `#include <begin_vertex>\n${vertex}`); };
  return m;
}
