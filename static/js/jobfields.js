// The fields of a job: the engine's table (sim/cli.py options, `fields`), a value and how it is rated, and where each field
// stands in Simulation. No drawing here.
//
// A step shows some fields by hand, beside what else belongs to it, and lists others under "Advanced settings", grouped by what
// they concern. LEFT_OUT names the rest, and why. A field that the engine adds is in none of them until somebody decides;
// tests/test_bench.py tells.
export const BY_HAND = {
  scene: ['scene.detail', 'scene.clutter'],
  stations: ['stations', 'system.carrier_hz'],
  users: ['world.id', 'window.start_ms', 'window.stop_ms', 'ues', 'probes', 'points', 'part', 'buildings.high_loss_share', 'buildings.walls', 'buildings.seed'],
  ways: ['pass1.los', 'pass1.specular_reflection', 'pass1.diffraction', 'pass2.diffuse_reflection', 'system.panel.polarization', 'pass3.refraction', 'pass3.transmit_entries',
    'foliage.model', 'foliage.season', 'blockage'],
  cost: ['discovery_ms', 'launch_max', 'user_launches', 'solve_ms', 'pass1.samples_per_src', 'pass1.max_depth', 'pass2.samples_per_src', 'pass2.max_depth', 'pass3.samples_per_src', 'pass3.max_depth'],
  run: ['name', 'note', 'server_alias'],
};
const edges = pass => [`${pass}.edge_diffraction`, `${pass}.diffraction_lit_region`];
export const ADVANCED = {
  scene: { '': ['scene.version', 'scene.rt_dir', 'library_version', 'material_overrides'] },
  users: { '': ['world.ue_orientation', 'max_users'], Buildings: ['buildings.storey_m', 'buildings.spread'] },
  ways: {
    'Main paths': edges('pass1'),
    'Diffuse paths': ['pass2.specular_suffixes', 'pass2.specular_reflection', 'pass2.diffraction', ...edges('pass2')],
    'Paths through glass': ['pass3.specular_reflection', 'pass3.diffraction', ...edges('pass3')],
    'Tree crowns': ['foliage.db_per_m', 'foliage.max_db', 'foliage.crowns'],
  },
  cost: {
    'Looking for new paths': ['vary_seed', 'launch_new_share', 'lookahead_ms', 'keep_ms', 'diffuse_discovery_ms', 'miss_alarm'],
    Rays: ['diffraction_sampling_probability', 'pass1.seeds', 'pass1.seed', 'pass2.seed', 'pass3.seed'],
    'Memory of the graphics card': ['guard.batch', 'diffuse_batch', 'guard.max_paths', ...['pass1', 'pass2', 'pass3'].map(p => `${p}.max_num_paths_per_src`)],
    'What is stored, and when': ['block_ms', 'preview_ms', 'preview_top', 'preview_diffuse_share', 'preview_diffuse_min', 'preview_diffuse_max', 'vertex_top.pass1', 'vertex_top.pass2', 'vertex_top.pass3',
      'pack.pass2', 'checkpoint_s', 'progress_s'],
  },
};
const AFTER = 'changes no path; chosen after the run, in Explore and Export', OWN = 'has launches of its own, switched on under Mechanisms';
export const LEFT_OUT = {                                                     // the path of a field, or of an object with all its fields
  site: 'the page prepares runs of the site that this viewer is at',
  sionna_rt: 'filled in with the engine that is here',
  'scene.file': 'a scene of Sionna has neither stations nor a world to choose from; its job is written by hand or in Python',
  stations_file: 'the stations of the site are moved, turned and added on the map',
  'world.kind': 'straight tracks serve tests; their job is written by hand',
  'system.num_prb': AFTER, 'system.scs_hz': AFTER, 'system.rbg_size': AFTER, 'system.ue': AFTER,
  ...Object.fromEntries(['num_rows', 'num_cols', 'vertical_spacing', 'horizontal_spacing', 'pattern'].map(k => [`system.panel.${k}`, AFTER])),
  'pass1.diffuse_reflection': OWN, 'pass1.refraction': OWN, 'pass3.diffuse_reflection': OWN,
  'pass2.los': 'the straight path belongs to the main paths', 'pass3.los': 'the straight path belongs to the main paths',
  'pass2.refraction': 'the engine has no paths that scatter and go through glass as well',
};

const within = (path, whole) => path === whole || path.startsWith(`${whole}.`);
const advanced = step => Object.values(ADVANCED[step] || {}).flat();
export const fieldsOf = step => [...BY_HAND[step] || [], ...advanced(step)];
export const reasonLeftOut = path => (Object.entries(LEFT_OUT).find(([whole]) => within(path, whole)) || [])[1] || null;
// The step in which a field, or an object of fields that a message names, is chosen; null for one that is nowhere on the page.
export function stepOf(path) {
  const steps = Object.keys(BY_HAND);
  return steps.find(s => fieldsOf(s).includes(path)) || (reasonLeftOut(path) ? null : steps.find(s => fieldsOf(s).some(p => within(p, path) || within(path, p)))) || null;
}

// A message of the engine: a sentence, and at its end the fields it is about in square brackets.
export function message(text) {
  const m = / \[([\w.]+(?:, [\w.]+)*)\]$/.exec(text);
  return m ? { text: text.slice(0, m.index), fields: m[1].split(', ') } : { text, fields: [] };
}

// A value inside a nested object by its dotted path, e.g. 'pass1.max_depth'.
export const getAt = (o, path) => path.split('.').reduce((x, k) => (x === undefined || x === null ? undefined : x[k]), o);
export function setAt(o, path, v) {
  const keys = path.split('.'), last = keys.pop();
  let x = o;
  for (const k of keys) { if (v === undefined && !x[k]) return; x = x[k] ??= {}; }
  if (v === undefined) delete x[last]; else x[last] = v;
}

export class Fields {
  constructor(table) { this.table = table; this.by = new Map(table.map(f => [f.path, f])); }
  get(path) { return this.by.get(path); }
  value(job, path) { return getAt(job, path) ?? this.get(path)?.default ?? null; }
  of(kind) { return this.table.filter(f => f.for === 'both' || f.for === kind); }
}

// 'good' inside the recommended range, 'risky' beyond a limit, else ''. For a switch, off counts as 0.
export function rate(f, v) {
  if (typeof v !== 'number' && typeof v !== 'boolean') return '';
  if ((f.risky_above !== null && v > f.risky_above) || (f.risky_below !== null && v < f.risky_below)) return 'risky';
  return f.good && v >= f.good[0] && v <= f.good[1] ? 'good' : '';
}
