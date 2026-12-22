// The simulation being prepared in Simulation, and the job file it stands for. No drawing here.
//
// A draft starts from the engine's production settings. The job holds what differs from "everything the site offers": all
// stations as they stand need no entry, a moved station names only what changed, and so on. What a job may hold, what is
// wrong with it and what it takes is the engine's to say (sim/cli.py describe).
const clone = o => JSON.parse(JSON.stringify(o));
const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;
const KEY = 'rtv.draft';

export class Draft {
  // options: the engine's answer to `options`; kind: 'tracked' (a moving world) or 'static' (a still scene); world: the one to
  // begin with, if the site has it
  constructor(options, kind, { name = '', note = '', world = null } = {}) {
    this.options = options; this.kind = kind; this.name = name; this.note = note;
    this.settings = clone(options[kind]);                                  // every production setting, as a job holds it
    this.stations = options.station_list.map(s => ({ name: s.name, on: true, home: place(s), ...place(s) }));
    this.points = null;                                                     // still scene: users placed by hand, or null for a file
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
    this.settings.window = { start_ms: 0, stop_ms: Math.min(this.world.duration_ms || 1000, 1000) };
  }
  get window() { return [this.settings.window.start_ms, this.settings.window.stop_ms]; }
  set window([a, b]) { this.settings.window = { start_ms: Math.round(a), stop_ms: Math.round(b) }; }

  // ---------------------------------------------------------------- still scene
  get file() { return this.options.users_files.find(u => u.file === this.settings.probes) || { file: '', users: 0, stations: [] }; }
  setFile(file) {
    this.settings.probes = file;
    for (const s of this.stations) s.on = this.file.stations.includes(s.name);
  }

  // ---------------------------------------------------------------- stations
  station(name) { return this.stations.find(s => s.name === name); }
  changed(s) { return !s.home || !s.position.every((v, i) => near(v, s.home.position[i])) || !near(s.azimuth_deg, s.home.azimuth_deg) || !near(s.downtilt_deg, s.home.downtilt_deg); }
  addStation(position) {
    const taken = new Set(this.stations.map(s => s.name));
    let k = 1; while (taken.has(`X${k}`)) k++;
    const s = { name: `X${k}`, on: true, home: null, position, azimuth_deg: 0, downtilt_deg: 10 };
    this.stations.push(s);
    return s;
  }
  removeStation(name) { this.stations = this.stations.filter(s => s.name !== name || s.home); }
  resetStation(s) { Object.assign(s, clone(s.home)); }

  // ---------------------------------------------------------------- the job
  job() {
    const j = clone(this.settings), on = this.stations.filter(s => s.on);
    j.name = this.name.trim(); j.note = this.note.trim();
    if (on.length === this.stations.length && on.every(s => !this.changed(s))) delete j.stations; else j.stations = on.map(s => this.entry(s));
    if (this.kind === 'tracked') {
      if (this.users.size === this.world.users.length) delete j.ues; else j.ues = [...this.users].sort((a, b) => a - b);
    } else if (this.points) { delete j.probes; delete j.part; j.points = this.points.map(p => p.map(v => +v.toFixed(3))); }
    else if (this.every > 1) j.part = [0, this.every];
    return j;
  }
  // A station in the job: its name if it stands as in the layout, else an object with what differs.
  entry(s) {
    if (!this.changed(s)) return s.name;
    const e = { name: s.name }, h = s.home;
    if (!h || !s.position.every((v, i) => near(v, h.position[i]))) e.position = s.position.map(v => +v.toFixed(3));
    for (const k of ['azimuth_deg', 'downtilt_deg']) if (!h || !near(s[k], h[k])) e[k] = +s[k].toFixed(2);
    return e;
  }
  // What stands in the way before the engine is asked.
  missing() {
    if (!this.stations.some(s => s.on)) return 'Choose at least one station.';
    if (this.kind === 'tracked') return this.users.size ? '' : 'Choose at least one user.';
    return this.points && !this.points.length ? 'Place at least one user on the map.' : '';
  }

  // ---------------------------------------------------------------- kept while the browser tab is open
  keep(server) {
    const { kind, name, note, settings, stations, points, every } = this;
    sessionStorage.setItem(KEY, JSON.stringify({ site: this.options.site, kind, name, note, settings, stations, points, every, users: this.users && [...this.users], server }));
  }
  static restore(options) {
    try {
      const k = JSON.parse(sessionStorage.getItem(KEY));
      if (!k || k.site !== options.site) return null;
      const d = new Draft(options, k.kind, k);
      Object.assign(d, { settings: k.settings, stations: k.stations, points: k.points, every: k.every, users: k.users && new Set(k.users) });
      return { draft: d, server: k.server };
    } catch { return null; }
  }
}

const place = s => ({ position: [...s.position], azimuth_deg: s.azimuth_deg ?? s.orientation[0] * 180 / Math.PI, downtilt_deg: s.downtilt_deg ?? s.orientation[1] * 180 / Math.PI });

// The draft in plain words, for the last step. `told`: the engine's answer to describe.
export function inWords(d, told, hours, size) {
  const s = d.settings, moved = d.stations.filter(x => x.on && d.changed(x)), on = d.stations.filter(x => x.on), out = [];
  const named = a => a.length > 8 ? '' : ` (${a.join(', ')})`;
  if (d.kind === 'tracked') {
    const [a, b] = d.window, n = Math.round((b - a) / s.solve_ms) + 1;
    out.push(['What', `World ${d.world.id} from ${a / 1000} to ${b / 1000} s, ${n.toLocaleString('en-US')} instants, one every ${s.solve_ms} ms`]);
    out.push(['Users', `${d.users.size} moving${named([...d.users].sort((x, y) => x - y))}`]);
  } else out.push(['What', 'A still scene, one instant'], ['Users', d.points ? `${d.points.length} placed by hand` : `from ${d.file.file.split('/').pop()}${d.every > 1 ? `, one in ${d.every}` : ''}`]);
  out.push(['Stations', `${on.map(x => x.name).join(', ')}${moved.length ? ` (moved or new: ${moved.map(x => x.name).join(', ')})` : ''}`]);
  if (told && told.links) out.push(['Links', told.links.toLocaleString('en-US')]);
  if (told && told.estimate) out.push(['Time', `about ${hours(told.estimate.seconds)} on ${told.estimate.on || 'one GPU'}`], ['Disk', `about ${size(told.estimate.bytes)}`]);
  out.push(['Risks', told && told.advice && told.advice.length ? told.advice.join(' ') : 'none known']);
  return out;
}
