// The simulation being prepared in Simulation, and the job file it stands for. No drawing here.
//
// A draft starts from the engine's production settings. The job holds what differs from "everything the site offers": all
// stations as they stand need no entry, a moved station names only what changed, and so on. What a job may hold, what is
// wrong with it and what it takes is the engine's to say (sim/cli.py describe).
import { baseOf } from './indoors.js';
import { Fields, getAt, setAt } from './jobfields.js';

const clone = o => o === undefined ? undefined : JSON.parse(JSON.stringify(o));
const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;
const gcd = (a, b) => b ? gcd(b, a % b) : a, up = (v, step) => Math.ceil(v / step) * step;
const KEY = 'rtv.draft';
// Ways for waves to travel that every pass has as a flag, and the two that are passes of their own.
const FLAGS = ['los', 'specular_reflection', 'diffraction'], PASS_OF = { diffuse_reflection: 'pass2', refraction: 'pass3' }, PASSES = ['pass1', 'pass2', 'pass3'];
// Time steps that are offered; which of them fit depends on the time between launches.
const STEPS_MS = [0.05, 0.1, 0.125, 0.2, 0.25, 0.5, 1, 2, 2.5, 4, 5, 10, 20, 50];
// Parts of a job that need not be there, and the field that decides: they come and go with it.
const SWITCH_OF = { pass2: 'pass2.diffuse_reflection', pass3: 'pass3.refraction', foliage: 'foliage.model', buildings: 'buildings.high_loss_share' };
const OWN = { stations: ['stations'], users: ['users', 'points', 'every', 'more'] };        // what a step holds beside fields of the job

export class Draft {
  // options: the engine's answer to `options`; kind: 'tracked' (a moving world) or 'static' (a still scene); world: the one to
  // begin with, if the site has it
  constructor(options, kind, { name = '', note = '', world = null } = {}) {
    this.options = options; this.kind = kind; this.name = name; this.note = note; this.fields = new Fields(options.fields);
    this.settings = clone(options[kind]);                                  // every production setting, as a job holds it
    this.stations = options.station_list.map(s => ({ name: s.name, on: true, home: place(s), ...place(s) }));
    this.points = null;                                                     // still scene: users placed by hand, [x, y, z] or {building, floor, at, height_m}, or null for a file
    this.more = [];                                                         // moving world: people and cars that a new world is to have besides, as the engine takes them
    this.every = 1;                                                         // still scene: one in so many users of the file
    if (kind === 'tracked') this.setWorld((options.worlds.find(w => w.id === world) || options.worlds[0] || {}).id);
    else this.setFile((options.users_files[0] || {}).file || '');
  }

  // ---------------------------------------------------------------- moving world
  // The chosen world, an empty one while there is none; a still scene never has one.
  get world() { const id = (this.settings.world || {}).id; return this.options.worlds.find(w => w.id === id) || { id: '', users: [], bodies: {}, duration_ms: 0 }; }
  setWorld(id) {
    if (!id) return;
    this.settings.world.id = id;
    this.users = new Set(this.world.users);
    this.window = [0, Math.min(this.world.duration_ms || 1000, 1000)];
    if ((this.world.inside || []).length) this.openBuildings(true);         // who is inside or in a car gets no paths unless waves are let in
    if ((this.world.in_cars || []).length) this.openCars();
  }
  get window() { return [this.settings.window.start_ms, this.settings.window.stop_ms]; }
  // The stretch nearest to the one asked for that the launches fit: a preview is made at its start, and it holds whole launches.
  set window([a, b]) { this.setWindow(a, b); }
  setWindow(a, b, step = 1) {
    const s = this.settings, T = this.world.duration_ms || Infinity, every = up(step, s.discovery_ms), grid = up(s.preview_ms, up(s.diffuse_discovery_ms, s.discovery_ms));
    const whole = (v, unit, least, most) => Math.max(least, Math.min(Math.round(v / unit), Math.floor(most / unit))) * unit;
    const start = whole(a, grid, 0, T - every);
    s.window = { start_ms: start, stop_ms: start + whole(b - start, every, 1, T - start) };
  }
  // The times between launches that divide the times of everything that follows them.
  launchTimes() {
    const s = this.settings, n = [s.diffuse_discovery_ms, s.preview_ms, s.block_ms, s.lookahead_ms].reduce(gcd);
    return [...Array(n).keys()].map(k => k + 1).filter(k => n % k === 0);
  }
  // The time steps that divide the time between launches.
  timeSteps() { const every = this.settings.discovery_ms; return STEPS_MS.filter(s => s <= every && near(every / s, Math.round(every / s))); }

  // ---------------------------------------------------------------- ways for waves to travel
  has(way) { return PASS_OF[way] ? !!this.settings[PASS_OF[way]] : !!getAt(this.settings, `pass1.${way}`); }
  // Switch one on or off. What is off is nowhere in the run: a flag is set in every pass that has it.
  turn(way, on) {
    const pass = PASS_OF[way], s = this.settings;
    if (!pass) { for (const p of PASSES) if (s[p]) this.flag(p, way, on); return; }
    if (!on) { delete s[pass]; return; }
    s[pass] = this.recommendedPass(pass);
    for (const f of FLAGS) if (!this.has(f)) this.flag(pass, f, false);
  }
  flag(pass, way, on) {
    const put = name => { this.settings[pass][name] = on && this.recommended(`${pass}.${name}`); };
    put(way);
    if (pass !== 'pass2' || way !== 'specular_reflection') return;
    put('specular_suffixes');                                                              // they go on over mirrors
    // A wall that cannot reflect scatters every ray, so the same rays find over ten times as many paths: take the fewest that are not risky.
    this.settings.pass2.samples_per_src = on ? this.recommended('pass2.samples_per_src') : this.fields.get('pass2.samples_per_src').risky_below;
  }
  recommended(path) { return clone(getAt(this.options[this.kind], path) ?? this.fields.get(path)?.default ?? null); }
  // All settings of a pass; one that new jobs do not make has them in the table only, and takes every pane there is.
  recommendedPass(pass) {
    const own = this.fields.of(this.kind).filter(f => f.path.startsWith(`${pass}.`));
    return clone(this.options[this.kind][pass]) || Object.fromEntries(own.map(f => [f.path.slice(pass.length + 1), clone(f.default ?? (f.kind === 'list' ? f.choices : null))]).filter(([, v]) => v !== null));
  }

  // ---------------------------------------------------------------- still scene
  get file() { return this.options.users_files.find(u => u.file === this.settings.probes) || { file: '', users: 0, stations: [] }; }
  setFile(file) {
    this.settings.probes = file;
    for (const s of this.stations) s.on = this.file.stations.includes(s.name);
  }

  // ---------------------------------------------------------------- buildings
  get open() { return !!this.settings.buildings; }                          // whether waves enter the buildings
  // A user inside needs the buildings open.
  openBuildings(on) { if (!on) delete this.settings.buildings; else this.settings.buildings ??= { high_loss_share: this.recommended('buildings.high_loss_share') }; }
  // A user in a car needs transmission, through every pane there is.
  openCars() { if (!this.has('refraction')) this.turn('refraction', true); else setAt(this.settings, 'pass3.transmit_entries', [...this.fields.get('pass3.transmit_entries').choices]); }
  // The buildings of the site as this job has them; walls, the kind of each, is the engine's last answer (told.buildings).
  buildings(told) {
    const kinds = new Map(((told && told.buildings) || []).map(b => [b.name, b.walls])), storey_m = this.open ? this.value('buildings.storey_m') : null;
    return (this.options.buildings || []).map(b => ({ name: b.name, boxes: b.boxes, storey_m: storey_m ?? b.storey_m, walls: this.open ? kinds.get(b.name) || null : null }));
  }
  // The walls of one building: a kind, or null for what the share and the draw give it.
  setWalls(name, kind) {
    const walls = { ...this.settings.buildings.walls }; if (kind) walls[name] = kind; else delete walls[name];
    if (Object.keys(walls).length) this.settings.buildings.walls = walls; else delete this.settings.buildings.walls;
  }
  // Where a user placed by hand is, [x, y, z].
  positionOf(p) { return Array.isArray(p) ? p : [...p.at, baseOf(this.buildings().find(b => b.name === p.building) || { storey_m: 3 }, p.floor) + p.height_m]; }

  // ---------------------------------------------------------------- stations
  station(name) { return this.stations.find(s => s.name === name); }
  changed(s) { return !s.home || !s.position.every((v, i) => near(v, s.home.position[i])) || !near(s.azimuth_deg, s.home.azimuth_deg) || !near(s.downtilt_deg, s.home.downtilt_deg); }
  // Whether a name can be given to a station, or to a site, whose sectors take it with a number: no other one may have it by then, nor one that differs in
  // upper and lower case alone, since files are named after stations.
  free(name, sectors = 1, but = null) { const names = s => [s, ...sectorsOf(s)].map(x => x.name.toLowerCase()), taken = new Set(this.stations.filter(s => s !== but).flatMap(names)); return !names({ name, sectors, azimuth_deg: 0 }).some(n => taken.has(n)); }
  // A station at [x, y], or [x, y, z] in place of the usual height, or a site with sectors; preset: one of the engine's (site_presets), as which it stands until somebody changes it.
  addStation([x, y, z], { sectors = 1, height_m = 10, azimuth_deg = 0, downtilt_deg = 10 } = {}) {
    let k = 1; while (!this.free(`X${k}`, sectors)) k++;
    const s = { name: `X${k}`, on: true, home: null, position: [x, y, z ?? height_m], azimuth_deg, downtilt_deg, ...(sectors > 1 ? { sectors } : {}) };
    this.stations.push(s);
    return s;
  }
  removeStation(name) { this.stations = this.stations.filter(s => s.name !== name || s.home); }
  resetStation(s) { Object.assign(s, clone(s.home)); }

  // ---------------------------------------------------------------- back to the recommended settings
  value(path) { const whole = path.split('.')[0]; return SWITCH_OF[whole] && !this.settings[whole] ? null : this.fields.value(this.settings, path); }
  // What a step holds, as text that can be compared: its fields, and what is chosen on the map.
  part(step, paths) { return JSON.stringify([paths.map(p => this.value(p)), (OWN[step] || []).map(k => this[k] instanceof Set ? [...this[k]].sort((a, b) => a - b) : this[k])]); }
  // Whether a field can be compared with a fresh draft: it is of this kind of simulation, and both have the part of the job it is in, or
  // it decides on that part.
  shared(path, fresh) {
    const whole = path.split('.')[0], f = this.fields.get(path);
    return (f.for === 'both' || f.for === this.kind) && (!SWITCH_OF[whole] || SWITCH_OF[whole] === path || !!(this.settings[whole] && fresh.settings[whole]));
  }
  differs(step, paths, fresh) { const both = paths.filter(p => this.shared(p, fresh)); return this.part(step, both) !== fresh.part(step, both); }
  // Set a step back to a fresh draft of the same kind.
  setBack(step, paths, fresh) {
    for (const path of paths) {
      const whole = path.split('.')[0], theirs = fresh.settings[whole];
      if (!this.shared(path, fresh)) continue;
      if (SWITCH_OF[whole] === path && !theirs) delete this.settings[whole];
      else if (SWITCH_OF[whole] === path && !this.settings[whole]) this.settings[whole] = clone(theirs);
      else setAt(this.settings, path, clone(getAt(fresh.settings, path)));
    }
    for (const k of OWN[step] || []) this[k] = fresh[k] instanceof Set ? new Set(fresh[k]) : clone(fresh[k]);
  }

  // ---------------------------------------------------------------- the job
  job() {
    const j = clone(this.settings), on = this.stations.filter(s => s.on);
    j.name = this.name.trim(); j.note = this.note.trim();
    if (!FLAGS.some(f => this.has(f))) delete j.pass1;                      // its launches would find nothing
    if (on.length === this.stations.length && on.every(s => !this.changed(s))) delete j.stations; else j.stations = on.map(s => this.entry(s));
    if (this.kind === 'tracked') {
      if (this.users.size === this.world.users.length) delete j.ues; else j.ues = [...this.users].sort((a, b) => a - b);
    } else if (this.points) { delete j.probes; delete j.part; j.points = this.points.map(p => Array.isArray(p) ? p.map(v => +v.toFixed(3)) : p); }
    else if (this.every > 1) j.part = [0, this.every];
    return j;
  }
  // A station in the job: its name if it stands as in the layout, else an object with what differs.
  entry(s) {
    if (!this.changed(s)) return s.name;
    const e = { name: s.name }, h = s.home;
    if (!h || !s.position.every((v, i) => near(v, h.position[i]))) e.position = s.position.map(v => +v.toFixed(3));
    for (const k of ['azimuth_deg', 'downtilt_deg']) if (!h || !near(s[k], h[k])) e[k] = +s[k].toFixed(2);
    if (s.sectors > 1) e.sectors = s.sectors;
    return e;
  }
  // What stands in the way before the engine is asked, as the engine writes its messages.
  missing() {
    if (!this.stations.some(s => s.on)) return 'Choose at least one station. [stations]';
    if (this.kind === 'tracked') return !this.world.id ? 'This site has no moving world. Choose a still scene, or make a world first. [world.id]' : this.users.size ? '' : 'Choose at least one user. [ues]';
    return this.points && !this.points.length ? 'Place at least one user on the map. [points]' : '';
  }

  // ---------------------------------------------------------------- kept while the browser tab is open
  keep() {
    const { kind, name, note, settings, stations, points, every, more } = this;
    sessionStorage.setItem(KEY, JSON.stringify({ site: this.options.site, kind, name, note, settings, stations, points, every, more, users: this.users && [...this.users] }));
  }
  static restore(options) {
    try {
      const k = JSON.parse(sessionStorage.getItem(KEY));
      if (!k || k.site !== options.site) return null;
      const d = new Draft(options, k.kind, k);
      return Object.assign(d, { settings: k.settings, stations: k.stations, points: k.points, every: k.every, more: k.more || [], users: k.users && new Set(k.users) });
    } catch { return null; }
  }
}

// The stations that one entry of the draft stands for in the run, as the engine names them: itself, or one for each sector, the first at the azimuth of the site.
export const sectorsOf = s => s.sectors > 1 ? Array.from({ length: s.sectors }, (_, k) => ({ ...s, name: `${s.name}-${k + 1}`, site: s.name, sector: k + 1, azimuth_deg: (s.azimuth_deg + 360 * k / s.sectors + 360) % 360 })) : [s];
const place = s => ({ position: [...s.position], azimuth_deg: s.azimuth_deg ?? s.orientation[0] * 180 / Math.PI, downtilt_deg: s.downtilt_deg ?? s.orientation[1] * 180 / Math.PI });

// The draft in plain words, for the step that saves it. `told`: the engine's answer to describe, its messages taken apart, or null while it counts
// anew; `cars`: how many of the chosen users sit in a car.
export function inWords(d, told, hours, size, cars = 0) {
  const s = d.settings, moved = d.stations.filter(x => x.on && d.changed(x)), on = d.stations.filter(x => x.on), out = [];
  const named = a => a.length > 8 ? '' : ` (${a.join(', ')})`;
  if (d.kind === 'tracked') {
    const [a, b] = d.window, n = Math.round((b - a) / s.solve_ms) + 1;
    out.push(['What', `World ${d.world.id} from ${a / 1000} to ${b / 1000} s, ${n.toLocaleString('en-US')} instants, one every ${s.solve_ms} ms`]);
    out.push(['Users', `${d.users.size} moving${named([...d.users].sort((x, y) => x - y))}`]);
    const inside = ((told && told.indoors) || []).filter(x => d.users.has(x.user)).length; if (inside || cars) out.push(['', [inside ? `${inside} inside buildings` : '', cars ? `${cars} in cars` : ''].filter(Boolean).join(', ')]);
  } else out.push(['What', 'A still scene, one instant'], ['Users', d.points ? `${d.points.length} placed by hand` : `from ${d.file.file.split('/').pop()}${d.every > 1 ? `, one in ${d.every}` : ''}`], ...(told && told.indoors && told.indoors.length ? [['', `${told.indoors.length} inside buildings`]] : []));
  out.push(['Stations', `${on.map(x => x.name + (x.sectors > 1 ? ` with ${x.sectors} sectors` : '')).join(', ')}${moved.length ? ` (moved or new: ${moved.map(x => x.name).join(', ')})` : ''}`]);
  out.push(['Mechanisms', waysInWords(d)]);
  if (d.open) out.push(['Buildings', buildingsInWords(d)]);
  if (!told) return [...out, ...['Links', 'Time', 'Disk', 'Risks'].map(k => [k, 'counting…'])];
  if (told.links) out.push(['Links', told.links.toLocaleString('en-US')]);
  if (told.estimate) out.push(['Time', `about ${hours(told.estimate.seconds)} on ${told.estimate.on || 'one GPU'}`], ['Disk', `about ${size(told.estimate.bytes)}`]);
  out.push(['Risks', told.advice && told.advice.length ? told.advice.map(a => a.text).join(' ') : 'none known']);
  return out;
}
// "open, 50 % with high-loss walls, one chosen by hand"
function buildingsInWords(d) {
  const n = Object.keys(d.settings.buildings.walls || {}).length, seed = d.value('buildings.seed');
  return `waves enter; ${Math.round(100 * d.value('buildings.high_loss_share'))} % have high-loss walls${seed ? ` (draw ${seed})` : ''}${n ? `, ${n} chosen by hand` : ''}`;
}
// "line of sight, specular reflection, diffraction, diffuse scattering; crowns in leaf"
export function waysInWords(d) {
  const label = path => d.fields.get(path).label.toLowerCase(), ways = [...FLAGS.map(f => [f, `pass1.${f}`]), ...Object.entries(PASS_OF).map(([f, p]) => [f, `${p}.${f}`])];
  const on = ways.filter(([way]) => d.has(way)).map(([, path]) => label(path)).join(', ') || 'none', season = d.fields.get('foliage.season');
  return `${on}${d.settings.foliage ? `; tree crowns ${season.words[season.choices.indexOf(d.value('foliage.season'))]}` : ''}`;
}
