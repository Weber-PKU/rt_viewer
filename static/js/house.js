// Looking into a building: what lies above the chosen floor is taken off, and the floors are drawn. The boxes and the storeys are the
// engine's (indoors.js); the walls are those of the scene, cut where they are drawn. Used by the plain scene and by the realistic view.
import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { baseOf, outerWalls, wingsOn } from './indoors.js';
import { color } from './theme.js';

const MOST = 48;                                                  // boxes of a building that the cut knows; the engine's buildings have a dozen at most
const REACH = 1.0;                                                // what sticks out of the outline by less belongs to the building, as in the engine (REACH_M)
const SLAB = 0.03;                                                // the drawn floor lies this far above the engine's, so that a roof or the ground at its height does not shine through
export const kindColor = kind => color[kind === 'high_loss' ? 'wall-high' : 'wall-low'];

const VERTEX_HEAD = 'varying vec3 vPlace;', VERTEX = `vec4 place = vec4( transformed, 1.0 );
  #ifdef USE_INSTANCING
    place = instanceMatrix * place;
  #endif
  vPlace = ( modelMatrix * place ).xyz;`;
const PIXEL_HEAD = `varying vec3 vPlace; uniform vec4 uHouse[ ${MOST} ]; uniform int uBoxes; uniform int uWhich; uniform float uCut; uniform float uClip;
  bool ofTheHouse() {
    #ifdef HOUSE
      return uBoxes > 0 && ( HOUSE < 0 ? false : uWhich == HOUSE );
    #else
      for ( int i = 0; i < ${MOST}; i ++ ) { if ( i >= uBoxes ) break; vec4 b = uHouse[ i ]; if ( vPlace.x > b.x && vPlace.x < b.y && vPlace.y > b.z && vPlace.y < b.w ) return true; }
      return false;
    #endif
  }`, PIXEL = 'if ( vPlace.z > ( ofTheHouse() ? uCut : uClip ) ) discard;';

export class House {
  constructor() {
    this.uniforms = { uHouse: { value: Array.from({ length: MOST }, () => new THREE.Vector4()) }, uBoxes: { value: 0 }, uWhich: { value: -1 }, uCut: { value: 0 }, uClip: { value: 1e6 } };
    this.group = new THREE.Group(); this.at = null;
  }
  set clip(z) { this.uniforms.uClip.value = z; }
  // Pieces of code for a material that is cut. piece: which building the mesh belongs to, -1 none, where the engine made the buildings that hold users
  // meshes of their own; undefined: found by the place.
  code(piece) { return { head: VERTEX_HEAD, vertex: VERTEX, pixelHead: `${piece === undefined ? '' : `#define HOUSE ${piece}\n`}${PIXEL_HEAD}`, pixel: PIXEL, uniforms: this.uniforms, key: `house${piece ?? ''}` }; }
  // The same for a material that has no other code of its own.
  cut(material, piece) {
    const c = this.code(piece);
    material.onBeforeCompile = s => {
      Object.assign(s.uniforms, c.uniforms);
      s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>\n${c.head}`).replace('#include <begin_vertex>', `#include <begin_vertex>\n${c.vertex}`);
      s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\n${c.pixelHead}`).replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n${c.pixel}`);
    };
    material.customProgramCacheKey = () => c.key;
    return material;
  }

  // Look into a building, or null: {name, boxes, storey_m, walls: kind, floor, piece}. floorMaterial(): of what its floor is drawn. Returns whether
  // anything changed.
  open(b, floorMaterial) {
    const key = b && JSON.stringify([b.name, b.boxes, b.storey_m, b.walls, b.floor, b.piece]); if (key === this.key) return false;
    this.key = key; this.at = b; this.clear(); const u = this.uniforms;
    u.uBoxes.value = b ? Math.min(MOST, b.boxes.length) : 0; if (!b) return true;
    b.boxes.slice(0, MOST).forEach(([x0, x1, y0, y1], i) => u.uHouse.value[i].set(x0 - REACH, x1 + REACH, y0 - REACH, y1 + REACH));
    u.uWhich.value = b.piece ?? -1; u.uCut.value = baseOf(b, b.floor + 1) - 0.05;
    const wings = wingsOn(b, b.floor), z = baseOf(b, b.floor) + SLAB;
    for (const [x0, x1, y0, y1] of wings) { const m = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0 - 0.1, y1 - y0 - 0.1), floorMaterial()); m.position.set((x0 + x1) / 2, (y0 + y1) / 2, z); m.receiveShadow = true; m.renderOrder = 1.5; this.group.add(m); }
    return true;
  }
  // Lines round the floors: the chosen one and the edge of the cut in the colour of the kind of wall, those below faintly.
  lines() {
    const b = this.at; if (!b) return;
    const at = (floor, z) => outerWalls(wingsOn(b, floor)).flatMap(([xa, ya, xb, yb]) => [xa, ya, z, xb, yb, z]);
    const line = (pos, width, c, opacity) => { if (!pos.length) return; const g = new LineSegmentsGeometry(); g.setPositions(pos); const l = new LineSegments2(g, new LineMaterial({ linewidth: width, color: new THREE.Color(c), transparent: true, opacity, depthWrite: false })); l.renderOrder = 3; this.group.add(l); };
    const c = b.walls ? kindColor(b.walls) : color['ink-2'], top = this.uniforms.uCut.value;
    line([...at(b.floor, baseOf(b, b.floor) + SLAB), ...at(b.floor, top)], 2, c, 0.95);
    line(Array.from({ length: b.floor - 1 }, (_, k) => at(k + 1, baseOf(b, k + 1) + SLAB)).flat(), 1, c, 0.35);
  }
  // Whether the cut takes off what is at this point.
  hides({ x, y, z }) { return !!this.at && z > this.uniforms.uCut.value && this.at.boxes.some(([x0, x1, y0, y1]) => x > x0 - REACH && x < x1 + REACH && y > y0 - REACH && y < y1 + REACH); }
  clear() { for (const m of [...this.group.children]) { m.geometry.dispose(); m.material.dispose(); this.group.remove(m); } }
}

// The kinds of all buildings at once: a thin coloured cover over each box, as high as the buildings are drawn.
export function kindCovers(buildings, clip) {
  const boxes = buildings.flatMap(b => b.boxes.map(x => [x, b.walls])); if (!boxes.length) return null;
  const m = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.24, depthWrite: false }), boxes.length), M = new THREE.Matrix4(), q = new THREE.Quaternion();
  boxes.forEach(([[x0, x1, y0, y1, height], kind], i) => { const z = Math.min(height, clip); m.setMatrixAt(i, M.compose(new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, z / 2), q, new THREE.Vector3(x1 - x0 + 0.3, y1 - y0 + 0.3, z + 0.3))); m.setColorAt(i, new THREE.Color(kindColor(kind))); });
  m.renderOrder = 2.5; m.frustumCulled = false;
  return m;
}
