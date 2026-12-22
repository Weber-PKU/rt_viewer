// Users inside buildings and in cars: which building and floor somebody is on, how far behind the wall, and how the page says it.
// What a building is comes from the engine: its boxes [x0, x1, y0, y1, height], the height of its storeys and the kind of its walls
// (world/houses.py there). Floor 1 is the ground floor. No drawing here.

export const kindName = kind => kind.replace(/_/g, ' ');                             // low_loss -> low loss
export const nth = n => n === 1 ? 'ground floor' : `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'} floor`;
// The engine's rule for the storeys of a box.
export const floorsOf = (height, storey) => Math.max(1, Math.floor(height / storey + 1e-9));
// The parts of a building that have this floor.
export const wingsOn = (b, floor) => b.boxes.filter(x => floorsOf(x[4], b.storey_m) >= floor);
export const floorsIn = b => Math.max(...b.boxes.map(x => floorsOf(x[4], b.storey_m)));
export const baseOf = (b, floor) => (floor - 1) * b.storey_m;
const within = ([x0, x1, y0, y1], x, y) => x > x0 && x < x1 && y > y0 && y < y1;
export const isInside = (boxes, x, y) => boxes.some(b => within(b, x, y));
export const buildingAt = (buildings, x, y) => buildings.find(b => isInside(b.boxes, x, y)) || null;

// The outer walls of boxes that touch or overlap, as seen from above: [[xa, ya, xb, yb], ...]. A side, or a part of one, that has another box
// half a metre beyond it is not a wall: the engine counts such boxes as one room. For a floor, give the parts that have it (wingsOn): what looks out
// over the roof of a lower part is an outer wall there (House.outer_walls there).
export function outerWalls(boxes) {
  const out = [];
  for (const b of boxes) for (const [axis, side] of [[0, 0], [0, 1], [2, 2], [2, 3]]) {
    const at = b[side], low = side % 2 === 0, [from, to] = axis ? [b[0], b[1]] : [b[2], b[3]], along = axis ? [0, 1] : [2, 3];
    const beyond = at + (low ? -0.5 : 0.5); let left = [[from, to]];
    for (const c of boxes) {
      if (c === b || !(c[axis] < beyond && beyond < c[axis + 1])) continue;
      left = left.flatMap(([p, q]) => [[p, Math.min(q, c[along[0]])], [Math.max(p, c[along[1]]), q]].filter(([u, v]) => v - u > 1e-6));
    }
    for (const [p, q] of left) out.push(axis ? [p, at, q, at] : [at, p, at, q]);
  }
  return out;
}
// How far a place on a floor is from the nearest outer wall of that floor, in metres: the depth by which the engine weakens the paths of a user
// (House.depth there).
export function depthOf(b, floor, x, y) {
  return Math.min(...outerWalls(wingsOn(b, floor)).map(([xa, ya, xb, yb]) => Math.hypot(x - Math.max(xa, Math.min(xb, x)), y - Math.max(ya, Math.min(yb, y)))));
}

// "3rd floor of North / teaching, 6 m behind the wall, high-loss walls"; without a place the depth is left out, and without a kind the walls.
export function placeWords(b, floor, at = null) {
  const depth = at && isInside(wingsOn(b, floor), at[0], at[1]) ? depthOf(b, floor, at[0], at[1]) : null;
  return [`${nth(floor)} of ${b.name}`, depth === null ? '' : `${depth < 1 ? 'less than 1' : Math.round(depth)} m behind the wall`, b.walls ? `${kindName(b.walls).replace(' ', '-')} walls` : ''].filter(Boolean).join(', ');
}
export const ROOMS = 'Rooms are not modelled. The paths come from the street as if the building were not there, and are weakened by the wall and by how deep inside the user is.';

// ------------------------------------------------------------------------------------------- cars
const CAPITALS = { suv: 'SUV' };
export const carName = id => CAPITALS[id] || id.replace(/_/g, ' ');
export const carWords = id => /^car/.test(id) ? 'in a car' : `in ${/^[aeiou]|^suv/.test(id) ? 'an' : 'a'} ${carName(id)}`;                   // car_glass and the like are plain shapes
// "saloon, 9.0 dB": a car of the engine's list with its measured loss.
export const carLabel = c => `${carName(c.id)}${c.loss_db === null ? '' : ` · ${c.loss_db.toFixed(1)} dB`}`;
export const carSays = c => c.loss_db === null ? 'Its loss was not measured.' : `From outside to the phone of the front passenger ${c.loss_db.toFixed(1)} dB are lost in the mean over all directions, with a spread of ${c.spread_db.toFixed(1)} dB.`;
