// Step "Users and movement": who takes part, where they are, and the buildings that hold some of them. In a still scene users come from
// a file or are placed: in the street by a click on the map, inside a building on the plan of a floor. In a moving scene they belong to
// a world; whoever is to be added, on a floor or in a car, is collected here and the engine makes a new world with them.
import { fmt, fmtInt, h } from './util.js';
import { numInput, pillsEl, selectEl, slider, toggle } from './controls.js';
import { advancedSettings, fieldRows, mini, note, row } from './benchrows.js';
import { B, changed, drawScene, hint, loadWorld, redraw, startAdding } from './bench.js';
import { floorPlan } from './floorplan.js';
import { baseOf, buildingAt, carLabel, carSays, carWords, floorsIn, isInside, kindName, nth, placeWords, ROOMS, wingsOn } from './indoors.js';
import { setAt } from './jobfields.js';
import { sameUsers } from './motion.js';
import { S } from './state.js';

const DEVICE_M = 1.5, MPS = 1 / 3.6;                                       // a device above its floor, as the engine has it without a body; km/h in m/s
// How somebody new is to be: whether a person walks, which car, how fast and where to. They stay for the next one.
const next = { walks: false, heading: 0, walk_kmh: 3, car: null, drive_kmh: null, course: 90 };
let naming = '', making = false, said = '', glassOn = false, drop = { count: 40, indoor: 80, seed: 0, last: '' };

export const users = {
  id: 'users', title: '3  Users and movement',
  sum: ({ draft: d, told }) => d.kind === 'tracked' ? `${d.world.id}, ${fmt((d.window[1] - d.window[0]) / 1000, 1)} s, ${d.users.size} of ${d.world.users.length} users` : d.points ? `${d.points.length} placed by hand` : `${told && told.users ? fmtInt(told.users.length) : ''} from ${d.file.file.split('/').pop()}`,
  // The kinds of the walls come with the engine's answer: what names them is drawn again when they have changed.
  told: () => { if (B.current() && kinds() !== drawnKinds) redraw(); },
  body: ({ draft: d }) => (drawnKinds = kinds()) && [...(d.kind === 'tracked' ? movingBody(d) : stillBody(d)), ...buildingsPart(d), ...(d.kind === 'tracked' ? newPeople(d) : []), ...advancedSettings('users')],
};
let drawnKinds = '';
const kinds = () => JSON.stringify([B.told && B.told.wall_db, ((B.told && B.told.buildings) || []).map(b => b.walls), B.draft.kind === 'static' && B.told && B.told.indoors]);
const act = f => () => { f(); changed(); redraw(); };
const button = (text, onclick, o = {}) => h('button', { class: 'btn-text sm', onclick, ...o }, text);
// A row that takes the engine's messages about a field.
const placed = (path, el) => { el.dataset.path = path; el.append(h('div', { class: 'fd-wrong' })); return el; };
const buildings = () => B.draft.buildings(B.told);
const named = name => buildings().find(b => b.name === name);

// ------------------------------------------------------------------------------------------- where somebody is
// The body of a user of the world, and in words where it is: on a floor, in a car of the engine's list, or nothing for the street.
const bodyOf = u => { const m = B.motion, user = m && m.users.find(x => x.id === u); return user ? m.agents[user.row] || null : null; };
const placeAt = (u, t = B.draft.window[0]) => { const m = B.motion; m.at(t); return m.usersNow().find(x => x.id === u).position; };
export function whereUser(u, t) {
  const a = bodyOf(u); if (!a) return '';
  if (a.building) { const b = named(a.building); return b ? placeWords(b, a.floor, placeAt(u, t)) : `${nth(a.floor)} of ${a.building}`; }
  return (B.options.cars || []).some(c => c.id === a.asset) ? carWords(a.asset) : '';
}
const wherePoint = p => Array.isArray(p) ? '' : placeWords(named(p.building) || { name: p.building, boxes: [], storey_m: 3 }, p.floor, p.at);
// The building and the floor of a user as {name, floor}, or null: of the world, or the i-th of a still scene.
export function houseOf(u) {
  const d = B.draft, p = d.kind === 'tracked' ? bodyOf(u) : d.points ? d.points[u] : ((B.told && B.told.indoors) || []).find(x => x.user === u);
  return p && p.building ? { name: p.building, floor: p.floor } : null;
}
export const inCars = d => d.kind === 'tracked' && B.motion ? [...d.users].filter(u => { const a = bodyOf(u); return a && !a.building && a.class === 'car'; }).length : 0;

// ------------------------------------------------------------------------------------------- a building is opened
// house: {name, floor} of the building that is looked into, kept in B; null: none.
export function openHouse(name, floor = null, look = false) {
  const b = name && named(name), was = B.house;
  B.house = b ? { name, floor: Math.min(floor ?? (was && was.name === name ? was.floor : 1), floorsIn(b)) } : null;
  if (B.house && B.scene.adding) { B.scene.setAdding(null); hint(''); }
  redraw(); if (look && b) B.scene.lookAt(b);
  const card = B.house && document.querySelector('.us-house'); if (card) card.scrollIntoView({ block: 'nearest' });
}
// The opened building with its floor, for the scene, if one is open and the switch is on.
export const opened = () => { const b = B.house && ['users', 'try'].includes(B.step) && named(B.house.name); return b && S.view.inside ? { ...b, floor: B.house.floor } : null; };
// A click on the map where nothing is being placed: on the open floor somebody is put there, on another building that one is opened.
export function clickMap(clientX, clientY) {
  const view = B.scene.view, inside = opened();
  if (inside && mayPlace(B.draft)) { const p = view.toPlane(clientX, clientY, baseOf(inside, inside.floor)); if (p && isInside(wingsOn(inside, inside.floor), p[0], p[1])) return putInside([+p[0].toFixed(1), +p[1].toFixed(1)]); }
  const b = B.scene.buildingAt(clientX, clientY, buildings(), inside); if (b || B.house) openHouse(b && b.name);
}
// A click in the street that hits a building opens it; true if it did.
export function streetClick([x, y, z]) {
  const wide = buildings().map(b => ({ name: b.name, boxes: b.boxes.map(([x0, x1, y0, y1, height]) => [x0 - 0.3, x1 + 0.3, y0 - 0.3, y1 + 0.3, height]) })), b = buildingAt(wide, x, y);
  if (!b || z > Math.min(...b.boxes.filter(w => isInside([w], x, y)).map(w => w[4])) - 0.5) return false;                    // on its roof somebody may stand
  openHouse(b.name); return true;
}
const mayPlace = d => d.kind === 'tracked' || !!d.points;
function putInside(at) {
  const d = B.draft, { name: building, floor } = B.house;
  if (d.kind === 'static') d.points.push({ building, floor, at, height_m: DEVICE_M });
  else d.more.push({ class: next.walks ? 'pedestrian' : 'standing', asset_id: 'adult', carries_ue: true, building, floor, at, heading_deg: next.heading, speed_mps: next.walks ? next.walk_kmh * MPS : 0 });
  d.openBuildings(true); said = ''; changed(); redraw();
}

// ------------------------------------------------------------------------------------------- moving
function movingBody(d) {
  const w = d.world, sec = k => numInput(d.window[k] / 1000, { min: 0, max: w.duration_ms / 1000, step: 'any', onChange: v => { const x = [...d.window]; x[k] = v * 1000; if (x[1] > x[0]) d.window = x; changed(); redraw(); } });
  const chip = u => h('button', { class: 'chip-b' + (d.users.has(u) ? ' on' : ''), title: whereUser(u) || null, onclick: () => pickUser(u) }, String(u));
  const all = on => act(() => { d.users = new Set(on ? w.users : []); });
  return [placed('world.id', row('World', selectEl(B.options.worlds.map(x => [x.id, `${x.id} · ${fmt((x.duration_ms || 0) / 1000, 0)} s`]), w.id, async id => { d.setWorld(id); B.house = null; changed(); await loadWorld(); if (B.draft === d && d.world.id === id && letInside(d)) { changed(); redraw(); } }))),
    note(Object.entries(w.bodies || {}).map(([k, n]) => `${n} ${k}`).join(', ') || 'no bodies'),
    placed('window.stop_ms', row('Time', sec(0), mini('to'), sec(1), mini('s'), button('Whole world', act(() => { d.window = [0, w.duration_ms]; })))),
    placed('ues', row('Users', h('div', { class: 'chips-b' }, ...w.users.map(chip), button('All', all(true)), button('None', all(false))))),
    note('Click users on the map to take them or leave them out. The violet line is the way they go in the chosen time.'), whereList(d)];
}
// Waves have to enter the buildings for whoever is inside; true if that was switched on now.
function letInside(d) { if (d.open || ![...d.users].some(u => (bodyOf(u) || {}).building)) return false; d.openBuildings(true); return true; }
// Takes a user or leaves them out. The building of one who is taken is opened.
export function pickUser(u) {
  const d = B.draft, on = !d.users.delete(u), a = bodyOf(u); if (on) d.users.add(u);
  if (on) letInside(d);
  if (on && a && a.building && B.step === 'users') B.house = { name: a.building, floor: a.floor };
  changed(); redraw();
}
// Who of the chosen users is inside or in a car, each with a way to look there.
function whereList(d) {
  const at = [...d.users].sort((a, b) => a - b).map(u => [u, whereUser(u), bodyOf(u)]).filter(([, text]) => text);
  return at.length ? h('div', { class: 'us-list' }, ...at.map(([u, text, a]) => line(u, text, a.building && (() => openHouse(a.building, a.floor, true))))) : null;
}
const line = (name, text, look, drop, fresh = false) => h('div', { class: 'us-row' }, h('i', { class: 'us-no' + (fresh ? ' fresh' : '') }, String(name)), look ? h('button', { class: 'us-say', onclick: look, title: 'Look inside' }, text) : h('span', { class: 'us-say' }, text), drop ? h('button', { class: 'us-x', onclick: drop, title: 'Remove' }, '×') : null);

// People and cars that are not in the world yet. The place of a person comes from the plan of a floor, that of a car from the map.
function newPeople(d) {
  const cars = B.options.cars || [], w = d.world; if (!w.id) return [];
  next.car ??= (cars[0] || {}).id;
  const chosen = cars.find(c => c.id === next.car), usual = chosen && chosen.speed_limit_kmh, most = chosen && chosen.max_speed_limit_kmh; if (chosen) next.drive_kmh = Math.min(next.drive_kmh ?? usual, most);
  const text = b => b.building ? `${wherePoint(b)}, ${b.speed_mps ? `walks ${fmt(b.speed_mps * 3.6, 0)} km/h` : 'stands'}` : `${carWords(b.asset_id)}, ${fmt(b.speed_mps * 3.6, 0)} km/h, from ${fmt(b.at[0], 0)}, ${fmt(b.at[1], 0)}`;
  const taken = n => B.options.worlds.some(x => x.id === n); let k = 2; while (taken(`${w.id}_${k}`)) k++;
  const name = h('input', { class: 'input sm us-name', value: naming || `${w.id}_${k}`, onchange: e => { naming = e.target.value.trim(); } });
  const go = h('button', { class: 'btn-text', disabled: making || !!S.readOnly, onclick: () => makeWorld(d, name.value.trim()) }, making ? 'Making it…' : 'Make this world');
  return [h('div', { class: 'label fd-group' }, 'More users'), note(`Whoever is added comes into a world of its own, with everything that ${w.id} has. A person inside is placed on the plan of a building, a car here.`),
    ...(cars.length ? [row('In a car', selectEl(cars.map(c => [c.id, carLabel(c)]), next.car, v => { next.car = v; redraw(); }), numInput(next.drive_kmh, { min: 0, max: most, onChange: v => { next.drive_kmh = v; redraw(); } }), mini(`km/h, up to ${fmt(most, 0)}`)),
      row('Direction', numInput(next.course, { min: -180, max: 360, onChange: v => { next.course = v; } }), mini('°, 90 is north'), button('Place it on the map', () => startAdding('car'))), note(carSays(chosen), next.drive_kmh > usual ? ` Cars of a world drive at most ${fmt(usual, 0)} km/h, and this one gets a limit of its own. The recommended settings were tried up to that speed. For a faster car, launch rays every 5 ms or more often (step 6).` : '')] : []),
    d.more.length ? h('div', { class: 'us-list' }, ...d.more.map((b, i) => line('+', text(b), b.building && (() => openHouse(b.building, b.floor, true)), act(() => { d.more.splice(i, 1); said = ''; }), true))) : null,
    d.more.length ? row('New world', name, go) : null, glassOn && d.has('refraction') ? note('Transmission through glass was switched on (step 4), because waves reach a user in a car through its windows.') : null, said ? h('div', { class: 'note warn' }, said) : null];
}
export function placeCar(p) {
  const usual = B.options.cars.find(c => c.id === next.car).speed_limit_kmh;
  B.draft.more.push({ class: 'car', asset_id: next.car, carries_ue: true, at: [+p[0].toFixed(1), +p[1].toFixed(1)], heading_deg: next.course, speed_mps: next.drive_kmh * MPS, ...(next.drive_kmh > usual ? { speed_limit_kmh: next.drive_kmh } : {}) });
  said = ''; changed(); redraw();
}
// The engine makes the world. It then takes the place of the old one, with the same time, the users that were chosen and all new ones.
async function makeWorld(d, name) {
  const before = { motion: B.motion, users: d.users, window: d.window, all: d.users.size === d.world.users.length }, more = d.more, glass = more.some(b => b.class === 'car');
  making = true; said = ''; redraw();
  try {
    const { id } = await B.ctx.postJson('/api/new/more', { name, from: d.world.id, add: more });
    d.options = B.options = await B.ctx.getJson('/api/new/options');
    if (B.draft === d) {
      d.setWorld(id); d.window = before.window; d.more = []; naming = '';
      if (glass) letIntoCars(d);
      await loadWorld(); if (!before.all && B.motion) d.users = sameUsers(before, B.motion, more);
    }
  } catch (e) { said = e.message; }
  making = false; changed(); redraw();
}
// Waves reach a user in a car through its windows: transmission is switched on, with every pane there is.
function letIntoCars(d) {
  if (!d.has('refraction')) d.turn('refraction', true); else setAt(d.settings, 'pass3.transmit_entries', [...d.fields.get('pass3.transmit_entries').choices]);
  glassOn = true;
}

// ------------------------------------------------------------------------------------------- still
function stillBody(d) {
  const hand = !!d.points;
  return [row('Users', pillsEl([['file', 'From a file'], ['hand', 'Placed by hand']], hand ? 'hand' : 'file', v => { d.points = v === 'hand' ? [] : null; if (v === 'hand') { for (const s of d.stations) s.on = true; startAdding('user'); } changed(); redraw(); })),
    ...(hand ? [note('In the street by a click on the map; inside, click a building and then the place in the plan of a floor.'), row('Height', numInput(B.height, { min: 0.1, max: 100, step: 0.1, onChange: v => { B.height = v; } }), mini('m above the ground or roof')),
      placed('points', row('Placed', mini(`${d.points.length} users`), button('Place more', () => startAdding('user')), button('Remove the last', act(() => d.points.pop()), { disabled: !d.points.length }))), pointList(d)]
      : [placed('probes', row('File', selectEl(B.options.users_files.map(u => [u.file, `${u.file.split('/').pop()} · ${fmtInt(u.users)}`]), d.file.file, f => { d.setFile(f); changed(); redraw(); }))), row('Take one in', numInput(d.every, { min: 1, max: 10000, onChange: v => { d.every = Math.round(v); changed(); } }), mini('users of each station')), ...dropRows(d)])];
}
function pointList(d) {
  const at = d.points.map((p, i) => [p, i]).filter(([p]) => !Array.isArray(p));
  return at.length ? h('div', { class: 'us-list' }, ...at.map(([p, i]) => line(i + 1, wherePoint(p), () => openHouse(p.building, p.floor, true), act(() => d.points.splice(i, 1))))) : null;
}
// A file of users that the engine draws by the rule of 3GPP TR 38.901.
function dropRows(d) {
  const num = (k, max) => numInput(drop[k], { min: k === 'count' ? 1 : 0, max, onChange: v => { drop[k] = Math.round(v); } });
  const go = button('Draw them', async e => {
    e.target.disabled = true; said = ''; const wanted = `${drop.count}|${drop.indoor}`; drop.seed = wanted === drop.last ? drop.seed + 1 : 0;                    // the same wish again means other users
    try { const { file } = await B.ctx.postJson('/api/new/drop', { count: drop.count, indoor: drop.indoor / 100, seed: drop.seed }); d.options = B.options = await B.ctx.getJson('/api/new/options'); d.setFile(file); drop.last = wanted; if (drop.indoor > 0) d.openBuildings(true); } catch (err) { said = err.message; }
    changed(); redraw();
  }, { disabled: !!S.readOnly });
  return [row('Or draw', num('count', 2000), mini('users,'), num('indoor', 100), mini('% inside'), go), note('Users at random by the rule of 3GPP TR 38.901, inside mostly near a wall. They become a file of their own; press again for others.'), said ? h('div', { class: 'note warn' }, said) : null];
}

// ------------------------------------------------------------------------------------------- buildings
function buildingsPart(d) {
  const all = buildings(), head = h('div', { class: 'label fd-group' }, 'Buildings');
  if (!all.length) return [head, note('This site has no outlines of its buildings, so nobody can be placed inside.')];
  const loss = B.told && B.told.wall_db, share = change => { const [bar, now] = slider({ min: 0, max: 100, step: 5, value: Math.round(100 * d.value('buildings.high_loss_share')), fmt: v => `${v} %`, onChange: v => change(v / 100) }); return [bar, now, button('Draw again', act(() => setAt(d.settings, 'buildings.seed', d.value('buildings.seed') + 1)), { title: 'Other buildings get high-loss walls, and the rooms other differences' })]; };
  const key = kind => h('span', { class: `us-kind ${kind}` }, h('i', {}), `${kindName(kind)}${loss ? `, ${fmt(loss[kind], 1)} dB` : ''}`), b = B.house && all.find(x => x.name === B.house.name);
  return [head, placed('buildings', row('Waves enter', toggle(d.open, on => { d.openBuildings(on); changed(); redraw(); }), mini(d.open ? 'users inside are reached' : 'closed; needed for users inside'))),
    ...(d.open ? [...fieldRows(['buildings.high_loss_share'], { 'buildings.high_loss_share': { between: share } }), h('div', { class: 'us-kinds' }, key('low_loss'), key('high_loss')), h('div', { 'data-path': 'buildings.walls' }, h('div', { class: 'fd-wrong' }))] : []),
    row('Building', selectEl([['', 'click one on the map'], ...all.map(x => [x.name, x.name])], b ? b.name : '', v => openHouse(v || null, null, true))), ...(b ? houseCard(d, b) : [])].filter(Boolean);
}
function houseCard(d, b) {
  const { floor } = B.house, last = floorsIn(b), own = (d.open && d.settings.buildings.walls || {})[b.name] || '', here = usersOn(d, b.name, floor), may = mayPlace(d);
  return [h('div', { class: 'us-house' },
    d.open ? row('Walls', pillsEl([['', own || !b.walls ? 'as drawn' : `as drawn: ${kindName(b.walls)}`, 'As the share and the draw have it'], ['low_loss', 'low loss'], ['high_loss', 'high loss']], own, v => { d.setWalls(b.name, v || null); changed(); redraw(); })) : null,
    row('Floor', selectEl(Array.from({ length: last }, (_, k) => [k + 1, nth(k + 1)]), floor, v => openHouse(b.name, +v)), mini(`of ${last}, ${fmt(b.storey_m, 1)} m each`), button('Close', () => openHouse(null))),
    d.kind === 'tracked' ? row('Who', pillsEl([['', 'stands'], ['1', 'walks']], next.walks ? '1' : '', v => { next.walks = !!v; redraw(); }), ...(next.walks ? [numInput(next.walk_kmh, { min: 0.5, max: 10, step: 0.5, onChange: v => { next.walk_kmh = v; } }), mini('km/h to')] : [mini('facing')]), numInput(next.heading, { min: -180, max: 360, onChange: v => { next.heading = v; } }), mini('°')) : null,
    floorPlan({ b, floor, users: here, pick: may ? putInside : null }),
    note(may ? 'Click the place of a user, here or on the floor in the map. ' : 'The users come from a file. Choose “Placed by hand” above to put one here. ', ROOMS))];
}
// Who is on a floor: of the world and of those to be added, or of the points placed by hand; from a file, those that the engine told of.
function usersOn(d, name, floor) {
  const on = p => !Array.isArray(p) && p.building === name && p.floor === floor;
  if (d.points && d.kind === 'static') return d.points.map((p, i) => ({ p, i })).filter(({ p }) => on(p)).map(({ p, i }) => ({ at: p.at, name: String(i + 1) }));
  if (d.kind === 'static') return ((B.told && B.told.indoors) || []).filter(on).map((x, i) => ({ at: B.told.users[x.user], name: String(x.user) }));
  const here = (B.motion ? B.motion.users : []).filter(u => { const a = B.motion.agents[u.row]; return a && on(a); }).map(u => ({ at: placeAt(u.id), name: String(u.id) }));
  return [...here, ...d.more.filter(b => b.building && on(b)).map(b => ({ at: b.at, name: '+', fresh: true }))];
}
