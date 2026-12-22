// Export tab: choose links on a station x user table or on the map, a time range on the power curves, and what to
// write; the size and any problem are shown while choosing. All rules live in the export tool (rtflow
// rtlib/exportspec.py): the page only builds a request and shows what /api/export/plan says about it.
import { $, h, fmtInt, debounce, CLASSES, CLASS_NAME, ACCENT } from './util.js';

let timer = null, alive = 0;
const FORMS = new Map();                      // run id -> form, kept while the page is open

export function stopExportTab() { clearTimeout(timer); alive++; }

const size = b => b >= 2 ** 30 ? (b / 2 ** 30).toFixed(1) + ' GB' : b >= 2 ** 20 ? (b / 2 ** 20).toFixed(1) + ' MB' : Math.ceil(b / 1024) + ' KB';
const span = s => s >= 5400 ? (s / 3600).toFixed(1) + ' h' : s >= 90 ? Math.round(s / 60) + ' min' : Math.max(1, Math.round(s)) + ' s';
const POL = [['V', 'V'], ['H', 'H'], ['VH', 'V + H'], ['cross', '±45°']];

function newForm(det, st) {
  const tr = det.track, sy = det.system || {}, val = (o, d, k) => (o && o[k] !== null && o[k] !== undefined ? o[k] : (d || {})[k]);
  const T = tr && tr.time;
  return { name: det.summary.name, links: new Set(det.links.map(l => l.id)), t0: T ? T.start_ms : 0, t1: T ? T.stop_ms : 0, step: 1,
    channels: true, paths: false, freq: 'rbg', diffuse: tr ? 'none' : 'full', filtered: false, layout: 'links', episode: 1000, split: 'test',
    rows: val(st.bs, sy.panel, 'num_rows'), cols: val(st.bs, sy.panel, 'num_cols'),
    bsPol: val(st.bs, sy.panel, 'polarization'), uePol: val(st.ue, sy.ue, 'polarization') };
}

// The path selection of the page as filters, or null when it keeps every path.
function pageFilters(st) {
  const f = st.filters || {}, some = (f.classes || CLASSES).length < CLASSES.length;
  return some || f.depths || (f.materials_off || []).length ? { classes: f.classes, depths: f.depths, materials_off: f.materials_off } : null;
}

function filterText(f) {
  return [f.classes.length < CLASSES.length ? 'only ' + f.classes.map(c => CLASS_NAME[c].toLowerCase()).join(', ') : '',
    f.depths ? `${f.depths.join(', ')} interactions` : '', (f.materials_off || []).length ? `without ${f.materials_off.join(', ')}` : ''].filter(Boolean).join('; ');
}

export async function exportTab(body, ctx, topView) {
  const me = ++alive, { det } = ctx.getRun(), tr = det.track, st = ctx.getSettings() || {}, run = det.summary.id;
  if (!FORMS.has(run)) FORMS.set(run, newForm(det, st));
  const X = FORMS.get(run), filters = pageFilters(st);
  if (!filters) X.filtered = false;
  let ov = { links: {} };
  try { if (tr) ov = await ctx.getJson(`/api/run/overview?id=${encodeURIComponent(run)}`); } catch { /* the table works without power */ }
  if (me !== alive) return;

  const request = () => ({ run, name: X.name, links: [...X.links].sort((a, b) => a - b), channels: X.channels, freq: X.freq, diffuse: X.diffuse,
    ...(X.filtered && filters ? { filters } : {}),
    settings: { bs: { ...st.bs, num_rows: X.rows, num_cols: X.cols, polarization: X.bsPol }, ue: { ...st.ue, polarization: X.uePol }, freq: st.freq, tau_ref: st.tau_ref },
    ...(tr ? { t0_ms: X.t0, t1_ms: X.t1, step_ms: X.step, paths: X.paths, layout: X.layout } : {}),
    ...(X.layout === 'dataset' ? { episode_ms: X.episode, split: X.split } : {}) });

  // ------------------------------------------------------------------ small controls
  const pills = (opts, key, after) => {
    const box = h('div', { class: 'pills sm' });
    for (const [v, text, tip] of opts) {
      const b = h('button', { class: 'pill' + (X[key] === v ? ' on' : ''), title: tip || null }, text);
      b.onclick = () => { X[key] = v; for (const o of box.children) o.classList.toggle('on', o === b); (after || changed)(); };
      box.append(b);
    }
    return box;
  };
  const num = (key, min, max, w = 64) => {
    const i = h('input', { class: 'input sm num', type: 'number', value: X[key], min, max, style: { width: w + 'px' } });
    i.oninput = () => { const v = Math.round(+i.value); if (i.value !== '' && isFinite(v)) { X[key] = v; changed(); } };
    return i;
  };
  const check = (key, text, tip) => {
    const i = h('input', { type: 'checkbox' }); i.checked = X[key];
    i.onchange = () => { X[key] = i.checked; changed(); };
    return h('label', { class: 'xp-check', title: tip || null }, i, text);
  };
  const row = (label, ...els) => h('div', { class: 'xp-row' }, h('span', { class: 'xp-l' }, label), h('div', { class: 'xp-c' }, ...els));
  const section = (title, head, ...kids) => h('section', { class: 'xp-sec' }, h('div', { class: 'xp-head' }, h('span', { class: 'label' }, title), head || ''), ...kids);
  const link = (text, fn, tip) => h('button', { class: 'btn-text sm', onclick: fn, title: tip || null }, text);

  // ------------------------------------------------------------------ links: table of users x stations, and the map
  const names = det.stations.map(s => s.name), userOf = l => tr ? l.ue : l.point;
  const grouped = det.links.every(l => userOf(l) !== undefined && userOf(l) !== null);
  const users = grouped ? [...new Set(det.links.map(userOf))].sort((a, b) => a - b) : det.links.map(l => l.id);
  const at = new Map(det.links.map(l => [`${grouped ? userOf(l) : l.id}|${l.bs}`, l]));
  const cls = tr ? new Map(tr.ues.map(u => [u.id, (tr.agents.find(a => a.id === u.agent) || {}).class])) : new Map();
  const table = h('div', { class: 'xp-table' }), map = h('div', { class: 'xp-map' }), count = h('span', { class: 'head-val' });
  const all = det.links.map(l => l.id), byUser = u => names.map(n => at.get(`${u}|${n}`)).filter(Boolean).map(l => l.id);
  const flip = ids => { const on = ids.every(i => X.links.has(i)); ids.forEach(i => on ? X.links.delete(i) : X.links.add(i)); drawLinks(); };
  const set = ids => { X.links = new Set(ids); drawLinks(); };
  const power = l => (ov.links[l.id] ? ov.links[l.id].mean_db : l.stored ? l.stored.path_gain_db : null);
  const strongest = () => set(users.map(u => byUser(u).map(i => det.links.find(l => l.id === i)).filter(l => isFinite(power(l) ?? NaN)).sort((a, b) => power(b) - power(a))[0]).filter(Boolean).map(l => l.id));
  function drawLinks() {
    const top = table.scrollTop;
    const box = (ids, text, cl, tip) => {
      const n = ids.filter(i => X.links.has(i)).length;
      const i = h('input', { type: 'checkbox', tabindex: cl === 'cell' ? -1 : 0 }); i.checked = ids.length > 0 && n === ids.length; i.indeterminate = n > 0 && n < ids.length;
      i.onchange = () => flip(ids);
      return h('label', { class: `xp-${cl}` + (n ? ' on' : ''), title: tip }, i, h('span', {}, text));
    };
    table.replaceChildren(h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, box(all, 'All', 'hd', 'Every link')),
        ...names.map(n => h('th', {}, box(det.links.filter(l => l.bs === n).map(l => l.id), `Station ${n}`, 'hd', `Every link of station ${n}`))))),
      h('tbody', {}, ...users.map(u => h('tr', {},
        h('th', {}, box(byUser(u), grouped ? (tr ? `UE ${u}` : `Point ${u}`) : `Link ${u}`, 'hd', 'Every station of this user'), cls.get(u) ? h('span', { class: 'xp-cls' }, cls.get(u)) : ''),
        ...names.map(n => { const l = at.get(`${u}|${n}`); return h('td', {}, l ? box([l.id], power(l) === null || power(l) === undefined ? `${l.id}` : power(l).toFixed(0).replace('-', '−') + ' dB', 'cell', `Link ${l.id}`) : ''); }))))));
    table.scrollTop = top;
    count.textContent = `${X.links.size} of ${all.length} links`;
    if (tr) map.replaceChildren(topView(det, new Set(det.links.filter(l => X.links.has(l.id)).map(l => l.ue)), u => { if (byUser(u).length) flip(byUser(u)); }, 380, 260));
    drawTime(); changed();
  }

  // ------------------------------------------------------------------ time: power of the chosen links, drag a range
  const chart = h('div', { class: 'xp-time' }), T = tr && tr.time;
  const t0In = num('t0', T && T.start_ms, T && T.stop_ms, 70), t1In = num('t1', T && T.start_ms, T && T.stop_ms, 70);
  const range = (a, b) => { X.t0 = Math.max(T.start_ms, Math.min(a, b)); X.t1 = Math.min(T.stop_ms, Math.max(a, b)); t0In.value = X.t0; t1In.value = X.t1; drawTime(); changed(); };
  t0In.addEventListener('change', drawTime); t1In.addEventListener('change', drawTime);
  function drawTime() {
    if (!tr) return;
    const W = 1000, H = 110, NS = 'http://www.w3.org/2000/svg', L = T.stop_ms - T.start_ms || 1;
    const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('preserveAspectRatio', 'none');
    const add = (tag, a) => { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, a[k]); svg.append(e); return e; };
    const x = t => (t - T.start_ms) / L * W, cur = Object.entries(ov.links).filter(([i]) => X.links.has(+i));
    const v = cur.flatMap(([, s]) => s.db.filter(d => d !== null)), lo = Math.min(...v), hi = Math.max(...v);
    add('rect', { x: x(X.t0), y: 0, width: Math.max(2, x(X.t1) - x(X.t0)), height: H, fill: 'rgba(106,76,226,0.10)' });
    for (const [, s] of cur) {
      let d = '', pen = false;
      s.db.forEach((p, i) => { if (p === null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${x(ov.t_ms[i]).toFixed(1)} ${(6 + (hi - p) / Math.max(hi - lo, 1) * (H - 12)).toFixed(1)}`; pen = true; });
      add('path', { d, fill: 'none', stroke: ACCENT, 'stroke-width': 1, 'stroke-opacity': cur.length > 8 ? 0.35 : 0.7, 'vector-effect': 'non-scaling-stroke' });
    }
    for (const t of [X.t0, X.t1]) add('line', { x1: x(t), x2: x(t), y1: 0, y2: H, stroke: ACCENT, 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke' });
    chart.replaceChildren(svg, h('div', { class: 'xp-axis mono dim' }, h('span', {}, `${T.start_ms} ms`), h('span', {}, v.length ? `mean power of the chosen links, ${lo.toFixed(0)} to ${hi.toFixed(0)} dB; drag to choose a range` : 'drag to choose a range'), h('span', {}, `${T.stop_ms} ms`)));
    svg.onpointerdown = e => {
      const r = svg.getBoundingClientRect(), ms = ev => Math.round((T.start_ms + Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)) * L) / 10) * 10, a = ms(e);
      const move = ev => { if (Math.abs(ev.clientX - e.clientX) > 3) range(a, ms(ev)); };
      const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
      addEventListener('pointermove', move); addEventListener('pointerup', up);
    };
  }

  // ------------------------------------------------------------------ what to write
  const note = h('div', { class: 'xp-note' }), dsRow = row('Episode', num('episode', 1, 1e6, 70), h('span', { class: 'mini' }, 'ms, file'),
    (() => { const i = h('input', { class: 'input sm', value: X.split, style: { width: '64px' } }); i.oninput = () => { X.split = i.value.trim(); changed(); }; return i; })(), h('span', { class: 'mini' }, '.pt'));
  const NOTES = { none: 'Without the diffuse paths.', preview: 'The strongest diffuse paths, kept every 100 ms. Quick; only for the antenna polarization of the run.',
    full: 'All diffuse paths, solved again at every tick for these antennas. Needs a GPU.' };
  const fileNote = h('div', { class: 'xp-note' });
  const what = section('What to write', null,
    tr ? row('Content', check('channels', 'Channel H'), check('paths', 'Path tables', 'Every path of every tick: coefficient, delay, Doppler, directions, interactions')) : '',
    row('Frequency', pills([['rbg', 'per RBG'], ['prb', 'per PRB']], 'freq')),
    row('Diffuse', pills(tr ? [['none', 'none'], ['preview', 'preview'], ['full', 'full']] : [['none', 'none'], ['full', 'as traced']], 'diffuse')), tr ? note : '',
    filters ? row('Paths', pills([[false, 'all'], [true, 'page selection', filterText(filters)]], 'filtered')) : '',
    filters ? h('div', { class: 'xp-note' }, `Page selection: ${filterText(filters)}.`) : '',
    row('Station', num('rows', 1, 64, 44), h('span', { class: 'mini' }, '×'), num('cols', 1, 64, 44), pills(POL, 'bsPol')),
    row('User', pills(POL, 'uePol')),
    tr ? row('Files', pills([['links', 'one per link'], ['dataset', 'training dataset']], 'layout')) : '', tr ? dsRow : '', tr ? fileNote : '');

  // ------------------------------------------------------------------ summary, start, list
  const nameIn = h('input', { class: 'input', value: X.name, title: 'Name of the export folder' }); nameIn.oninput = () => { X.name = nameIn.value; };
  const sum = h('div', { class: 'xp-sum' }), go = h('button', { class: 'xp-go' }, 'Export'), cmd = tr ? link('Commands for the server', () => server()) : '';
  const txt = h('textarea', { class: 'rp-cmd', readonly: true, hidden: true, rows: 9 }), list = h('div', { class: 'xp-list' });
  let seq = 0;
  const changed = debounce(async () => {
    note.textContent = NOTES[X.diffuse]; dsRow.hidden = X.layout !== 'dataset';
    fileNote.textContent = X.layout === 'dataset' ? 'One file [episode, tick, user, RBG, port] for eiw_mac; an episode is one station. Physical path gain, no noise or interference folded in.' : 'One array [tick, frequency, port] per link.';
    const n = ++seq;
    let p; try { p = await ctx.postJson('/api/export/plan', { spec: request() }); } catch (e) { p = { problem: e.message }; }
    if (me !== alive || n !== seq) return;
    go.disabled = !!(p.problem || p.blocked); if (cmd) cmd.disabled = !!p.problem;
    sum.classList.toggle('bad', !!(p.problem || p.blocked));
    const facts = p.problem ? '' : `${fmtInt(p.links)} links ×${tr ? ` ${fmtInt(p.ticks)} ticks ×` : ''} ${p.F} frequencies × ${p.K} ports` + (p.bytes_H ? ` · H ${size(p.bytes_H)}` : '') + ` · about ${span(p.seconds)}`;
    sum.textContent = p.problem ? p.problem : p.blocked ? `${facts}. Not here: ${p.blocked}.` + (tr ? ' Use the commands for the server.' : '') : facts;
  }, 150);
  async function server() {
    try { txt.value = (await ctx.postJson('/api/export/server', { spec: request() })).text; } catch (e) { txt.value = e.message; }
    txt.hidden = false; txt.select();
  }
  go.onclick = async () => {
    go.disabled = true;
    try { await ctx.postJson('/api/export/start', { spec: request() }); } catch (e) { sum.textContent = e.message; sum.classList.add('bad'); }
    go.disabled = false; poll();
  };
  async function poll() {
    clearTimeout(timer);
    let r; try { r = (await ctx.getJson(`/api/exports?run=${encodeURIComponent(run)}`)).exports; } catch { return; }
    if (me !== alive) return;
    list.replaceChildren(h('div', { class: 'xp-head' }, h('span', { class: 'label' }, 'Exports of this project'), h('span', { class: 'head-val' }, r.length ? `${r.length}` : 'none yet')), ...r.map(item));
    if (r.some(x => x.status === 'running')) timer = setTimeout(poll, 1000);
  }
  function item(x) {
    const run_ = x.status === 'running', part = run_ && x.total ? x.done / x.total : 0;
    const facts = [x.links ? `${x.links} links` : '', x.ticks > 1 ? `${fmtInt(x.ticks)} ticks` + (x.start_ms !== null && x.start_ms !== undefined ? ` (${x.start_ms}–${x.stop_ms} ms)` : '') : '',
      x.diffuse && x.diffuse !== 'none' ? `diffuse ${x.diffuse}` : '', x.layout === 'dataset' ? 'dataset' : '', size(x.bytes)].filter(Boolean).join(' · ');
    return h('div', { class: 'xp-item', title: x.path },
      h('span', { class: `xp-state ${x.status}` }, run_ ? `${Math.round(part * 100)} %` : x.status), h('span', { class: 'mono xp-id' }, x.id), h('span', { class: 'dim' }, facts),
      h('span', { class: 'spacer' }),
      run_ ? link('Cancel', () => ctx.postJson('/api/export/cancel', { id: x.id }).then(poll)) : '',
      x.request ? link('Same settings', () => reuse(x), 'Fill the form with the settings of this export') : '',
      link('Copy path', e => { navigator.clipboard.writeText(x.path); e.target.textContent = 'Copied'; }),
      x.error || x.warnings.length ? h('div', { class: 'xp-err' }, x.error || x.warnings.join('; ')) : '',
      run_ ? h('div', { class: 'xp-bar' }, h('i', { style: { width: part * 100 + '%' } })) : '');
  }
  function reuse(x) {
    const q = x.request, b = (q.settings || {}).bs || {}, u = (q.settings || {}).ue || {}, d = newForm(det, {});
    FORMS.set(run, { ...d, name: x.id.replace(/^\d{8}-\d{6}_/, ''), links: new Set(Array.isArray(q.links) ? q.links : all), t0: q.t0_ms ?? d.t0, t1: q.t1_ms ?? d.t1, step: q.step_ms ?? 1,
      channels: q.channels ?? true, paths: !!q.paths, freq: q.freq || 'rbg', diffuse: q.diffuse || 'none', filtered: !!q.filters, layout: q.layout || 'links', episode: q.episode_ms || 1000, split: q.split || 'test',
      rows: b.num_rows ?? d.rows, cols: b.num_cols ?? d.cols, bsPol: b.polarization ?? d.bsPol, uePol: u.polarization ?? d.uePol });
    stopExportTab(); body.replaceChildren(); exportTab(body, ctx, topView);
  }

  const now = ctx.getTick ? ctx.getTick() : 0;
  body.replaceChildren(h('div', { class: 'xp' },
    h('div', { class: 'xp-left' },
      section('Links', count, h('div', { class: 'xp-tools' }, link('All', () => set(all)), link('None', () => set([])),
        grouped && names.length > 1 ? link('Strongest station per user', strongest) : '', link('Link on the page', () => set([ctx.getLink()]))),
        h('div', { class: 'xp-links' }, table, tr ? map : '')),
      tr ? section('Time', null, h('div', { class: 'xp-tools' }, t0In, h('span', { class: 'mini' }, 'to'), t1In, h('span', { class: 'mini' }, 'ms, every'), num('step', 1, 1e5, 52), h('span', { class: 'mini' }, 'ms'),
        link('Whole run', () => range(T.start_ms, T.stop_ms)), link('1 s from here', () => range(now, now + 999), 'One second from the tick shown on the page')), chart) : ''),
    h('div', { class: 'xp-right' }, what)),
    h('div', { class: 'xp-foot' }, nameIn, sum, cmd, go), txt, list);
  drawLinks(); poll();
}
