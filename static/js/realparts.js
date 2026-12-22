// Realistic view: reading the models and giving their materials what all of them share.
//
// Models are glTF files, y up. They are turned to the scene's axes (z up, metres) once when read, so that everything after
// works in the coordinates of the run.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { coverageChain } from './cutout.js';

THREE.Cache.enabled = true;                                        // files that several models share are decoded once
const loader = new GLTFLoader(), shared = new Map();              // image and its use -> the one texture of it on the card

// The parts of a model: [{geometry, material, name, node}], in scene axes. toScene: Matrix4 from the axes of the files.
export async function readModel(url, toScene) {
  const gltf = await loader.loadAsync(url), parts = [], done = new Set();
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse(o => {
    if (!o.isMesh) return;
    const m = o.material, flat = m.flatShading;                    // the file gives no normals: every triangle is flat
    m.flatShading = false;
    if (!done.has(m)) for (const k of ['map', 'normalMap', 'roughnessMap', 'aoMap']) if (m[k]) m[k] = once(m[k], gltf.parser, url, k === 'map' && m.alphaTest > 0);
    done.add(m);                                                    // several parts may share a material
    parts.push({ geometry: plain(o.geometry, toScene.clone().multiply(o.matrixWorld), flat), material: m, name: o.name, node: o.parent ? o.parent.name : '' });
  });
  return parts;
}
// Models may name a common image file; the card then holds it once, whatever part of it each of them uses. Pictures inside a
// model stay its own. cut: the alpha cuts out shapes, so its smaller versions are made to keep them (cutout.js).
function once(texture, parser, url, cut) {
  texture.anisotropy = 8;
  const at = parser.associations.get(texture), image = at && parser.json.images[parser.json.textures[at.textures].source];
  if (!image || !image.uri) return cut ? cutOut(texture) : texture;
  const key = new URL(image.uri, new URL(url, location.href)).href + texture.colorSpace;
  if (!shared.has(key)) shared.set(key, cut ? cutOut(texture) : texture);
  const mine = shared.get(key).clone();                              // the same picture on the card, placed as this material places it
  for (const k of ['offset', 'repeat', 'center']) mine[k].copy(texture[k]);
  mine.rotation = texture.rotation; mine.channel = texture.channel; mine.needsUpdate = true;
  return mine;
}
function cutOut(texture) {
  const { width, height } = texture.image, x = new OffscreenCanvas(width, height).getContext('2d'); x.drawImage(texture.image, 0, 0);
  const chain = coverageChain(x.getImageData(0, 0, width, height).data, width, height), out = new THREE.DataTexture(chain[0].data, width, height, THREE.RGBAFormat);
  Object.assign(out, { mipmaps: chain, generateMipmaps: false, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, wrapS: texture.wrapS, wrapT: texture.wrapT, colorSpace: texture.colorSpace, anisotropy: 8, needsUpdate: true });
  return out;
}

// A copy in the scene's axes with attributes of one kind for all models, so that parts can be merged: positions as floats,
// normals and colours as bytes. The files hold small integers that cannot be turned.
function plain(g, m, flat) {
  if (flat && g.index) g = g.toNonIndexed();
  const out = new THREE.BufferGeometry(), n = g.getAttribute('position').count, p = new Float32Array(n * 3), v = new THREE.Vector3(), from = g.getAttribute('position');
  for (let i = 0; i < n; i++) v.fromBufferAttribute(from, i).applyMatrix4(m).toArray(p, i * 3);
  out.setAttribute('position', new THREE.BufferAttribute(p, 3));
  const given = flat ? null : g.getAttribute('normal'), turn = new THREE.Matrix3().getNormalMatrix(m), normals = new Int8Array(n * 4);
  if (!given) { if (g.index && !flat) out.setIndex(g.index); out.computeVertexNormals(); }
  const have = given || out.getAttribute('normal');
  for (let i = 0; i < n; i++) { v.fromBufferAttribute(have, i); if (given) v.applyMatrix3(turn); v.normalize().multiplyScalar(127); normals.set([v.x, v.y, v.z], i * 4); }
  out.setAttribute('normal', new THREE.BufferAttribute(normals, 4, true));
  const uv = g.getAttribute('uv'), c = g.getAttribute('color');
  if (uv) { const x = new Float32Array(n * 2); for (let i = 0; i < n; i++) { x[2 * i] = uv.getX(i); x[2 * i + 1] = uv.getY(i); } out.setAttribute('uv', new THREE.BufferAttribute(x, 2)); }
  if (c) { const x = new Uint8Array(n * 4).fill(255); for (let i = 0; i < n; i++) x.set([c.getX(i) * 255, c.getY(i) * 255, c.getZ(i) * 255], i * 4); out.setAttribute('color', new THREE.BufferAttribute(x, 4, true)); }
  out.setIndex(flat || !g.index ? Array.from({ length: n }, (_, i) => i) : new THREE.BufferAttribute(new Uint32Array(g.index.array), 1));
  return out;
}

// Parts without a texture that shine alike become one mesh with a colour per corner: a few draw calls instead of one for
// each material. alone(part): parts that keep a mesh of their own; steps: how finely roughness is told apart.
export function merged(parts, { alone = () => false, steps = 5 } = {}) {
  const groups = new Map(), out = [];
  for (const p of parts) {
    const m = p.material;
    if (m.map || m.normalMap || m.transparent || m.alphaTest > 0 || alone(p)) { out.push(p); continue; }
    const key = `${p.moves || ''}|${Math.round(m.roughness * steps)}|${m.metalness > 0.5}|${m.side}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  for (const list of groups.values()) {
    const geometry = mergeGeometries(list.map(({ geometry: g, material: m }) => {
      const n = g.getAttribute('position').count, own = g.getAttribute('color'), c = new Uint8Array(n * 4).fill(255), one = new THREE.BufferGeometry();
      for (let i = 0; i < n; i++) c.set([m.color.r, m.color.g, m.color.b].map((v, k) => v * (own ? own.getComponent(i, k) : 1) * 255), i * 4);
      one.setAttribute('position', g.getAttribute('position')); one.setAttribute('normal', g.getAttribute('normal')); one.setAttribute('color', new THREE.BufferAttribute(c, 4, true)); one.setIndex(g.index);
      return one;
    }));
    const m = list[0].material;
    out.push({ geometry, name: 'merged', node: list[0].node, moves: list[0].moves, material: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: m.roughness, metalness: m.metalness, side: m.side }) });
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
// Leaves are cut out by alpha. With several samples in a pixel (SOFT_EDGE) the edge takes as many of them as it covers,
// so it is soft; three.js r160 would set the alpha back to one before the card can use it.
const CUT = `#ifdef USE_ALPHATEST
  #ifdef SOFT_EDGE
    diffuseColor.a = ( diffuseColor.a - alphaTest ) / max( fwidth( diffuseColor.a ), 1e-4 ) + 0.5; if ( diffuseColor.a <= 0.0 ) discard;
  #else
    if ( diffuseColor.a < alphaTest ) discard;
  #endif
#endif`, KEEP_ALPHA = `#if defined( USE_ALPHATEST ) && defined( SOFT_EDGE )
  gl_FragColor = vec4( outgoingLight, min( diffuseColor.a, 1.0 ) );
#else
  #include <opaque_fragment>
#endif`;
export function softEdges(material, on) {
  if (!(material.alphaTest > 0) || material.alphaToCoverage === on) return;
  material.alphaToCoverage = on; material.defines ??= {}; if (on) material.defines.SOFT_EDGE = ''; else delete material.defines.SOFT_EDGE;
  material.needsUpdate = true;
}

export function dress(material, { head = '', vertex = '', pixelHead = '', pixel = '', light = '', uniforms = {}, key = '' } = {}) {
  material.onBeforeCompile = s => {
    Object.assign(s.uniforms, uniforms);
    s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>\n${head}`).replace('#include <begin_vertex>', `#include <begin_vertex>\n${vertex}`);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\n${pixelHead}`).replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n${pixel}`)
      .replace('#include <alphatest_fragment>', CUT).replace('#include <opaque_fragment>', KEEP_ALPHA).replace('#include <lights_fragment_begin>', BOTH_SHADOWS + light);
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
