// New simulation: choose what to simulate, see at once what it takes and what is risky, save the job file, and get the
// commands that run it on a server. The settings, their limits, the advice and the estimate all come from rtflow
// (tools/job.py, through /api/new/*): this page only shows them. It starts from the production settings.
import { h, fmt, fmtInt, debounce, copyText, more, antennaText } from './util.js';

let C = null, O = null, J = null, F = null, el = {}, alive = 0, ask = 0;      // context, options, the job, form state
export function initNewRun(c) { C = c; }

const hours = s => s >= 5400 ? `${fmt(s / 3600, 1)} h` : `${Math.max(1, Math.round(s / 60))} min`;
const size = b => b >= 2 ** 30 ? `${fmt(b / 2 ** 30, 1)} GB` : `${Math.max(1, Math.round(b / 2 ** 20))} MB`;
const clone = o => JSON.parse(JSON.stringify(o));
const card = (title, ...kids) => h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('span', { class: 'label' }, title)), h('div', { class: 'card-body' }, ...kids));
const row = (label, ...els) => h('div', { class: 'nr-row' }, h('span', { class: 'nr-l' }, label), h('div', { class: 'xp-c' }, ...els));
const mini = t => h('span', { class: 'mini' }, t);
const note = (...t) => h('div', { class: 'nr-note' }, ...t);
const pills = (opts, value, set) => {
  const box = h('div', { class: 'pills sm' });
  for (const [v, text, tip] of opts) {
    const b = h('button', { class: v === value ? 'on' : '', title: tip || null }, text);
    b.onclick = () => { for (const o of box.children) o.classList.toggle('on', o === b); set(v); };
    box.append(b);
  }
  return box;
};
const num = (value, set, o = {}) => {
  const i = h('input', { class: 'input sm num', type: 'number', value, step: o.step ?? 'any', min: o.min ?? 0, style: { width: (o.w || 70) + 'px' }, title: o.tip || null });
  i.oninput = () => { if (i.value !== '' && isFinite(+i.value)) { set(+i.value); changed(); } };
  return i;
};
const select = (opts, value, set) => { const s = h('select', { class: 'select sm' }, ...opts.map(([v, t]) => h('option', { value: v }, t))); s.value = value; s.onchange = () => set(s.value); return s; };

export async function showNewRun(page) {
  const me = ++alive;
  if (!O) page.replaceChildren(h('div', { class: 'note', style: { padding: '14px' } }, 'reading what the site offers…'));
  try { O = await C.getJson('/api/new/options'); } catch (e) { if (me === alive) { O = null; page.replaceChildren(card('New simulation', h('div', { class: 'note warn' }, e.message))); } return; }
  if (me !== alive) return;
  if (!J) begin('tracked');
  build(page);
}

function begin(kind) {
  J = clone(O[kind]);
  const old = F || { name: '', note: '' };
  F = { kind, name: old.name, note: old.note, world: null, saved: null, gpu: old.gpu || 0, server: old.server || clone(O.server) };
  if (kind === 'tracked') { const w = O.worlds.find(x => x.id === 'pilot') || O.worlds[0]; if (w) setWorld(w.id); F.stations = [...O.stations]; }
  else { const u = O.users_files[0]; J.probes = u ? u.file : ''; F.every = 1; F.stations = u ? [...u.stations] : []; }
}
const world = () => O.worlds.find(w => w.id === J.world.id) || { users: [], bodies: {}, duration_ms: 0 };
function setWorld(id) { J.world.id = id; const w = world(); F.ues = [...w.users]; J.window = { start_ms: 0, stop_ms: Math.min(w.duration_ms || 1000, 1000) }; }

// The job as it goes into the file: what is not a choice stays out.
function job() {
  const j = { ...clone(J), name: F.name.trim(), note: F.note.trim() }, some = (a, all) => a.length && a.length < all.length;
  if (F.kind === 'tracked') {
    if (some(F.ues, world().users)) j.ues = [...F.ues].sort((a, b) => a - b); else delete j.ues;
    if (some(F.stations, O.stations)) j.stations = F.stations; else delete j.stations;
  } else {
    const u = O.users_files.find(x => x.file === J.probes);
    if (F.every > 1) j.part = [0, F.every]; else delete j.part;
    if (u && some(F.stations, u.stations)) j.bs = F.stations; else delete j.bs;
  }
  if (F.server.alias) j.server_alias = F.server.alias;
  return j;
}

// ------------------------------------------------------------------------------------------------ the form
function build(page) {
  const tr = F.kind === 'tracked', redo = () => { build(page); };
  const name = h('input', { class: 'input', value: F.name, placeholder: 'e.g. crowd_10s', style: { width: '210px' }, title: 'Letters, digits, - and _: it names the project folder' });
  name.oninput = () => { F.name = name.value; changed(); };
  const text = h('input', { class: 'input', value: F.note, placeholder: 'what it is for (optional)', style: { flex: 1 } }); text.oninput = () => { F.note = text.value; changed(); };
  el = { side: h('div', { class: 'nr-side' }), cost: h('div', { class: 'nr-cost' }), say: h('div', {}), done: h('div', {}), go: h('button', { class: 'xp-go' }, 'Save the job') };
  el.go.onclick = save;
  const left = h('div', { class: 'ov-col' },
    card('What', row('Kind', pills([['tracked', 'Tracking', 'A moving world: users and bodies move, every path is followed'], ['static', 'Static', 'Users at fixed positions, one snapshot']], F.kind, v => { begin(v); redo(); })),
      row('Name', name), row('Note', text)),
    tr ? card('World and users', ...worldRows(redo)) : card('Users', ...staticRows(redo)),
    ...(tr ? [card('Time steps', ...stepRows()), card('Moving bodies', ...bodyRows())] : []),
    card('Antennas and carrier', ...systemRows(redo), more('nrRays', 'Rays', ...rayRows())));
  const right = h('div', { class: 'ov-col nr-right' }, card('What it takes', el.cost, el.say, h('div', { class: 'xp-act', style: { marginTop: '10px' } }, el.go), el.done), ...runningCard());
  page.replaceChildren(left, right);
  changed(true);
}

const chips = (all, chosen, label, after) => {
  const box = h('div', { class: 'nr-chips' });
  const draw = () => box.replaceChildren(...all.map(u => h('button', { class: 'nr-chip' + (chosen().includes(u) ? ' on' : ''), onclick: () => { const s = chosen(), i = s.indexOf(u); if (i >= 0) s.splice(i, 1); else s.push(u); draw(); after(); } }, label(u))));
  draw();
  return h('div', {}, box, all.length > 4 ? h('div', { class: 'xp-tools', style: { marginTop: '4px' } }, h('button', { class: 'btn-text sm', onclick: () => { chosen().splice(0, Infinity, ...all); draw(); after(); } }, 'All'),
    h('button', { class: 'btn-text sm', onclick: () => { chosen().length = 0; draw(); after(); } }, 'None')) : '');
};

function worldRows(redo) {
  const w = world(), b = w.bodies || {}, people = Object.entries(b).map(([k, n]) => `${n} ${k}`).join(', ');
  const t0 = num(J.window.start_ms / 1000, v => { J.window.start_ms = Math.round(v * 1000); }, { step: 0.1, w: 64 }), t1 = num(J.window.stop_ms / 1000, v => { J.window.stop_ms = Math.round(v * 1000); }, { step: 0.1, w: 64 });
  const whole = h('button', { class: 'btn-text sm', onclick: () => { J.window = { start_ms: 0, stop_ms: w.duration_ms }; t0.value = 0; t1.value = w.duration_ms / 1000; changed(); } }, 'Whole world');
  return [row('World', select(O.worlds.map(x => [x.id, `${x.id} · ${fmt((x.duration_ms || 0) / 1000, 1)} s`]), J.world.id, v => { setWorld(v); redo(); })), note(people),
    row('Time', t0, mini('to'), t1, mini('s'), whole),
    row('Users', chips(w.users, () => F.ues, u => `UE ${u}`, changed)), row('Stations', chips(O.stations, () => F.stations, s => s, changed)),
    row('Facing', pills([['random', 'random', 'One random orientation per user, as in pre-training'], ['heading', 'along the way', 'The user faces where it goes']], J.world.ue_orientation, v => { J.world.ue_orientation = v; changed(); }))];
}
function staticRows(redo) {
  const u = O.users_files.find(x => x.file === J.probes) || { users: 0, stations: [] };
  return [row('Users', select(O.users_files.map(x => [x.file, `${x.file.split('/').pop()} · ${fmtInt(x.users)}`]), J.probes, v => { J.probes = v; F.stations = [...O.users_files.find(x => x.file === v).stations]; redo(); })),
    row('Take', mini('one in'), num(F.every, v => { F.every = Math.max(1, Math.round(v)); }, { step: 1, min: 1, w: 56 }), mini('users of each station')),
    row('Stations', chips(u.stations, () => F.stations, s => s, changed))];
}

// The two intervals. How often rays look for paths has a recommended range and a risky one; the CSI step is simply what the
// user needs, exact at every step.
function stepRows() {
  const one = (key, title, values, tip) => {
    const a = O.intervals[key] || null, say = h('div', { class: 'nr-note' }), other = num(J[key], v => { J[key] = v; draw(); }, { w: 58, tip: 'Any other value' });
    const box = h('div', { class: 'pills sm' });
    const draw = () => {
      const v = J[key], bad = a && v > a.risky, good = a && v >= a.good[0] && v <= a.good[1], mark = x => !a ? '' : x > a.risky ? 'nr-risky' : x >= a.good[0] && x <= a.good[1] ? 'nr-good' : '';
      box.replaceChildren(...values.map(x => h('button', { class: (x === v ? 'on ' : '') + mark(x), onclick: () => { J[key] = x; other.value = x; draw(); changed(); } }, `${x}`)));
      say.className = 'nr-note' + (bad ? ' nr-bad' : '');
      if (a) say.replaceChildren(h('b', {}, bad ? 'Risky: ' : good ? 'Good. ' : v < a.good[0] ? 'Finer than needed. ' : 'Coarse. '), bad ? `${a.risk}. ` : '', `Recommended ${a.good[0]}–${a.good[1]} ms, risky above ${a.risky} ms.`);
      else say.replaceChildren(`The channel is computed exactly every ${v} ms. Take the finest step you will need: an export can use a coarser one, not a finer one. A slot lasts 1 ms at 15 kHz, 0.5 ms at 30 kHz, 0.25 ms at 60 kHz.`);
    };
    draw();
    return [h('div', { class: 'nr-row', title: tip }, h('span', { class: 'nr-l' }, title), h('div', { class: 'xp-c' }, box, other, mini('ms'))), say];
  };
  const again = note(), tell = () => { again.textContent = J.launch_max > 1 ? `Up to ${J.launch_max} times, while a launch still finds more than ${J.launch_new_share * 100}% of a link's power anew. Misses about half as much, for about a third more launches (twice as many in a run shorter than a second).` : 'One launch each time.'; };
  tell();
  return [...one('discovery_ms', 'Find paths', [5, 10, 20, 40], 'How often rays are sent out to look for paths that are not known yet'),
    row('Send rays', pills([[1, 'once'], [4, 'again when needed']], J.launch_max > 1 ? 4 : 1, v => { J.launch_max = v; tell(); changed(); })), again, ...one('solve_ms', 'CSI step', [0.125, 0.25, 0.5, 1, 2, 5], 'How often every known path is solved for the positions of that moment: the time step of the channel')];
}
function bodyRows() {
  const say = note(), text = { cut: 'A path ends the moment a body touches it.', knife_edge: 'A body near a path weakens it gradually (3GPP TR 38.901, blockage model B). Reflections off a body still end abruptly.' };
  say.textContent = text[J.blockage];
  return [row('Blocking', pills([['cut', 'cut'], ['knife_edge', 'shade']], J.blockage, v => { J.blockage = v; say.textContent = text[v]; changed(); })), say];
}
const PANEL = { num_rows: 4, num_cols: 8, vertical_spacing: 0.5, horizontal_spacing: 0.5, pattern: 'tr38901', polarization: 'cross' }, USER = { num_rows: 1, num_cols: 1, pattern: 'iso', polarization: 'cross' };
const POL = [['V', 'V'], ['VH', 'V + H'], ['cross', '±45°']];
function systemRows() {
  const s = J.system, p = { ...PANEL, ...(s.panel || {}) }, u = { ...USER, ...(s.ue || {}) }, say = note();
  const put = () => {                                           // the current system is the default: name an antenna only when it differs
    const diff = (a, b) => Object.fromEntries(Object.entries(a).filter(([k, v]) => v !== b[k]));
    const dp = diff(p, PANEL), du = diff(u, USER);
    if (Object.keys(dp).length) s.panel = dp; else delete s.panel;
    if (Object.keys(du).length) s.ue = du; else delete s.ue;
    say.textContent = `Station ${antennaText(p)}; user ${antennaText(u)}; ${fmt(s.num_prb * 12 * s.scs_hz / 1e6, 2)} MHz wide. Antennas and grid can be changed again at export; the diffuse preview keeps this polarization.`;
  };
  put();
  const set = (o, k) => v => { o[k] = v; put(); };
  return [row('Station', num(p.num_rows, set(p, 'num_rows'), { step: 1, min: 1, w: 46 }), mini('×'), num(p.num_cols, set(p, 'num_cols'), { step: 1, min: 1, w: 46 }), pills(POL, p.polarization, v => { p.polarization = v; put(); changed(); })),
    row('User', pills(POL, u.polarization, v => { u.polarization = v; put(); changed(); })),
    row('Carrier', num(s.carrier_hz / 1e9, v => { s.carrier_hz = v * 1e9; put(); }, { step: 0.05, w: 62 }), mini('GHz,'), num(s.num_prb, v => { s.num_prb = v; put(); }, { step: 1, w: 56 }), mini('PRB of'), select([[15e3, '15 kHz'], [30e3, '30 kHz'], [60e3, '60 kHz'], [120e3, '120 kHz']], s.scs_hz, v => { s.scs_hz = +v; put(); changed(); })), say];
}
function rayRows() {
  const p = J.pass1, d = J.pass2;
  return [row('Main', num(p.samples_per_src / 1e6, v => { p.samples_per_src = Math.round(v * 1e6); }, { w: 64 }), mini('million rays, up to'), num(p.max_depth, v => { p.max_depth = v; }, { step: 1, min: 1, w: 46 }), mini('interactions')),
    row('Diffuse', num(d.samples_per_src / 1e6, v => { d.samples_per_src = Math.round(v * 1e6); }, { w: 64 }), mini('million rays, up to'), num(d.max_depth, v => { d.max_depth = v; }, { step: 1, min: 1, w: 46 }), mini('interactions')),
    note('The production settings. Fewer main rays miss much more and save little time.')];
}

// ------------------------------------------------------------------------------------------------ what it takes
const describe = debounce(async () => {
  const me = ++ask, j = job(), unnamed = !j.name;
  let d;
  try { d = await C.postJson('/api/new/describe', { job: { ...j, name: j.name || 'unnamed' } }); } catch (e) { d = { problems: [e.message], advice: [], estimate: null }; }
  if (me !== ask || !el.cost) return;
  const e = d.estimate, empty = F.kind === 'tracked' && !F.ues.length ? 'Choose at least one user.' : !F.stations.length ? 'Choose at least one station.' : '';
  el.cost.replaceChildren(...(e && !empty ? [h('div', { class: 'xp-cost' }, h('div', {}, h('b', {}, hours(e.seconds)), h('span', {}, 'about, on one GPU')), h('div', {}, h('b', {}, size(e.bytes)), h('span', {}, 'on disk'))),
    h('div', { class: 'nr-parts' }, ...Object.entries(e.parts).filter(([, s]) => s > 0).flatMap(([k, s]) => [h('span', {}, k), h('i', {}, h('u', { style: { width: `${s / e.seconds * 100}%` } })), h('span', { class: 'mono' }, hours(s))])),
    note(`Counted from the settings with speeds measured on ${e.on}; good to about a third.`)] : []));
  const bad = [...(empty ? [empty] : []), ...d.problems.map(p => p)];
  el.say.replaceChildren(...bad.map(p => h('div', { class: 'nr-say nr-bad' }, p)), ...d.advice.map(p => h('div', { class: 'nr-say' }, h('b', {}, 'Careful: '), p)), ...(unnamed && !bad.length ? [note('Give it a name to save it.')] : []));
  el.go.disabled = unnamed || !!bad.length || O.names.includes(j.name);
  if (O.names.includes(j.name)) el.say.append(h('div', { class: 'nr-say nr-bad' }, `There is a job ${j.name} already; choose another name.`));
}, 180);
function changed(first) { if (!first && el.done) el.done.replaceChildren(); describe(); }

async function save() {
  const j = job(); el.go.disabled = true;
  let r;
  try { r = await C.postJson('/api/new/save', { job: j, server: { ...F.server, gpu: F.gpu } }); } catch (e) { el.say.replaceChildren(h('div', { class: 'nr-say nr-bad' }, e.message)); return; }
  O.names.push(j.name);
  const cmd = h('textarea', { class: 'rp-cmd', readonly: true, rows: 13 }), copy = h('button', { class: 'btn-text sm' }, 'Copy');
  cmd.value = r.commands; copy.onclick = () => copyText(cmd.value).then(() => { copy.textContent = 'Copied'; }, () => { cmd.select(); });
  el.done.replaceChildren(h('div', { class: 'nr-say nr-ok' }, `Saved: ${r.path}`), note('It has not started. Run these lines (Git Bash) to run it on the server and bring the result back:'), cmd, copy);
}

function runningCard() {
  const s = F.server, host = h('input', { class: 'input sm', value: s.alias, placeholder: 'ssh name', style: { width: '120px' } }), root = h('input', { class: 'input sm', value: s.projects, style: { width: '190px' }, title: 'Folder on the server that holds the projects' });
  host.oninput = () => { s.alias = host.value.trim(); changed(); }; root.oninput = () => { s.projects = root.value.trim(); };
  const out = [card('Where it runs', row('Server', host, mini('GPU'), num(F.gpu, v => { F.gpu = Math.round(v); }, { step: 1, w: 44 })), row('Projects', root), note('Only written into the commands; nothing starts from this page.'))];
  if (O.running.length) out.push(card('Running now', ...O.running.map(r => h('div', { class: 'xp-item' }, h('div', { class: 'xp-line' }, h('span', { class: 'xp-id mono' }, r.name), h('span', { class: 'xp-state running', style: { marginLeft: 'auto' } }, r.status.split(' ')[0].toLowerCase())),
    r.total ? h('div', { class: 'xp-bar' }, h('i', { style: { width: `${r.done / r.total * 100}%` } })) : '', h('div', { class: 'xp-note', style: { margin: 0 } }, r.total ? `${fmtInt(r.done)} of ${fmtInt(r.total)} ms, about ${hours(r.left_s || 0)} left (${r.updated})` : r.status)))));
  return out;
}
