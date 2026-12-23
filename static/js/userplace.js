// Where the user of the present link is, for Explore and Export: on a floor of a building, behind which wall, or in which car. The run says it
// (run.json, `modifiers`; links.json; world/agents.json). The building of such a user is opened in the scene (house.js) while the switch is on.
import { $, fmt, h, more } from './util.js';
import { carWords, depthOf, isInside, kindName, nth, placeWords, ROOMS, wingsOn } from './indoors.js';
import { insideButton } from './inside.js';
import { currentLink, S, scene } from './state.js';
import { realOn, realView } from './shape.js';

const walls = det => ((det.info || {}).modifiers || []).find(m => m.name === 'buildings') || null;
const agentOf = (det, ue) => { const u = det.track && det.track.ues.find(x => x.id === ue); return u && u.agent !== null ? det.track.agents.find(a => a.id === u.agent) : null; };

// {house, wall} of a user inside, with house: {name, boxes, storey_m, walls, floor, piece} and wall: the run's record of all walls; {car: name} of one in a
// car; null for the street.
export function placeOf(det, ue) {
  const body = agentOf(det, ue), at = det.track ? body || {} : det.links.find(l => l.ue === ue) || {}, wall = walls(det);
  if (at.building) { const piece = wall ? wall.buildings.findIndex(b => b.name === at.building) : -1; return piece < 0 ? null : { wall, house: { ...wall.buildings[piece], floor: at.floor, piece } }; }
  return body && body.class === 'car' ? { car: body.asset } : null;
}
const positionOf = (det, ue) => { const w = det.track && S.worldNow, k = w ? w.ues.id.indexOf(ue) : -1; return k >= 0 ? w.ues.pos[k] : (det.links.find(l => l.ue === ue) || {}).position; };
// The same in one line, "" for the street.
export function whereWords(det, ue) { const p = placeOf(det, ue); return !p ? '' : p.house ? placeWords(p.house, p.house.floor, positionOf(det, ue)) : carWords(p.car); }

// ------------------------------------------------------------------------------------------- the card of Explore
let button = null;
export function initUserPlace() { button = insideButton(() => openHouse()); button.classList.add('on'); $('frameBtn').before(button); }
// Called whenever another user is chosen, the time or the view of the page changes. The card says one line for every user, so that the cards below
// it stay where they are.
export function placeNow() {
  const l = S.mode === 'explore' ? currentLink() : null, p = l && placeOf(S.det.A, l.ue), upper = t => t[0].toUpperCase() + t.slice(1);
  $('userCard').hidden = !l; openHouse(); if (!l) return;
  const line = !p ? 'In the street' : p.car ? upper(carWords(p.car)) : `${upper(nth(p.house.floor))} of ${p.house.name}`;
  $('userHead').textContent = `UE ${l.ue}`;
  $('userBody').replaceChildren(p && p.house ? more('walls', line, wallsOf(p, positionOf(S.det.A, l.ue)), h('div', { class: 'note' }, ROOMS)) : h('div', { class: 'us-place' }, line)); $('userBody').firstChild.title = p && p.house ? `${line}: its walls and how deep the user is behind them` : line;
}
function wallsOf({ house: b, wall: w }, at) {
  const kv = rows => h('div', { class: 'kv' }, ...rows.flatMap(([k, v, tip]) => [h('span', { class: 'k' }, k), h('span', { class: 'v', title: tip || null }, v)]));
  const wings = wingsOn(b, b.floor), inside = at && isInside(wings, at[0], at[1]), spread = w.spread_db && w.spread_db[b.walls], depth = inside ? depthOf(b, b.floor, at[0], at[1]) : null;
  return kv([['Walls', `${kindName(b.walls)}, ${fmt(w.wall_db[b.walls], 1)} dB`, w.model], ['Depth', depth === null ? '—' : `${fmt(depth, 1)} m behind the wall, ${fmt(depth * w.inside_db_per_m, 1)} dB`, 'To the nearest outer wall of this floor. It counts for every path, also for one that comes through another wall'],
    spread ? ['Room', `differs from place to place, spread ${spread} dB`] : null].filter(Boolean));
}
// The building of the user is opened where the scene shows it: of the present link, or in Export of the first chosen user who is inside.
let chosen = [];
export function exportUsers(ues) { chosen = ues; openHouse(); }
function openHouse() {
  const det = S.det.A; if (!det) return;
  const now = currentLink(), of = ue => (placeOf(det, ue) || {}).house, b = S.mode === 'simulation' ? null : S.mode === 'export' ? (now && chosen.includes(now.ue) && of(now.ue)) || chosen.map(of).find(Boolean) || null : now ? of(now.ue) || null : null;
  button.hidden = !b; button.classList.toggle('on', S.view.inside);
  scene.setHouse(S.view.inside ? b : null); if (realOn()) realView().setHouse(S.view.inside ? b : null);
}
