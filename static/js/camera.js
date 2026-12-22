// What the cameras of the scene have in common, so that Rays, Plan and Realistic show the same place: one field of view, one way to
// walk, and the point of the ground that the middle of the picture shows.
import * as THREE from 'three';

export const FOV = 45, MAX_POLAR = Math.PI * 0.497;                         // degrees from top to bottom; how flat a camera may look
export const TAN = Math.tan(FOV * Math.PI / 360);                           // half the height of the picture over the distance
const LOWEST = 1;                                                           // metres above the ground, for walking

// Walk with a camera and the point it looks at: metres to the right, ahead and up. Ahead lies in the plane of the ground.
export function walk(camera, controls, right, ahead, up) {
  const f = controls.target.clone().sub(camera.position).setZ(0);
  if (f.lengthSq() < 1e-6) f.set(0, 1, 0).applyQuaternion(camera.quaternion).setZ(0);          // it looks straight down
  f.normalize();
  const step = new THREE.Vector3(f.x * ahead + f.y * right, f.y * ahead - f.x * right, up < 0 ? Math.min(0, Math.max(up, LOWEST - camera.position.z)) : up);
  camera.position.add(step); controls.target.add(step); controls.update();
}

// What the middle of the picture shows: the ground, unless it lies far behind the point the camera turns about.
export function middleOf(position, target) {
  const d = target.clone().sub(position), k = d.z < 0 ? -position.z / d.z : Infinity;
  return k > 0 && k < 2 ? position.clone().addScaledVector(d, k) : target.clone();
}
