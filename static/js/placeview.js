// Where a job is to run: this computer or a server, the folders there, and its graphics cards with what is free on them. The
// browser remembers the choice for the next job.
import { h, more } from './util.js';
import { pillsEl } from './controls.js';
import { mini, note, row } from './benchrows.js';
import { B, changed, openStep, whileOpen } from './bench.js';
import { S } from './state.js';
import { stepsOf, follow } from './taskview.js';

const KEY = 'rtv.runs_on', EVERY_MS = 4000, SOON_MS = 500;
let on = null, bringing = null;                                                // on: {here, alias, remote, cards: [0], projects: {server, here}}; bringing: {id, to} of the task that takes engine and site to a server

export function place() {
  if (!on) {
    const { last, here } = B.options.servers, first = { here: false, alias: last.alias, remote: last.remote, cards: [0], projects: { server: last.projects, here } };
    let kept = null; try { kept = JSON.parse(localStorage.getItem(KEY)); } catch { /* not readable: start anew */ }
    on = { ...first, ...kept, projects: { ...first.projects, ...(kept || {}).projects } };
  }
  return on;
}
// The computer as the viewer wants it told.
export const computer = () => { const p = place(); return { here: p.here, alias: p.alias, remote: p.remote, projects: p.projects[p.here ? 'here' : 'server'] }; };
export const named = () => place().here || !!place().alias;
export const placeWords = () => { const p = place(), n = p.cards.length; return `${p.here ? 'this computer' : p.alias}, card${n > 1 ? 's' : ''} ${[...p.cards].sort((a, b) => a - b).join(' and ')}`; };
function put(change) { Object.assign(place(), change); localStorage.setItem(KEY, JSON.stringify(on)); }

// The rows. again(): called after a choice that changes what stands below them.
export function where(again) {
  const p = place(), side = p.here ? 'here' : 'server', anew = change => { put(change); openStep('run'); }, text = (value, set, o = {}) => h('input', { class: 'input rn-folder', value, onchange: e => { set(e.target.value.trim()); }, ...o });
  const names = h('datalist', { id: 'sshNames' }, ...B.options.servers.names.map(n => h('option', { value: n })));
  const folders = [row('Projects in', text(p.projects[side], v => anew({ projects: { ...p.projects, [side]: v } }))), p.here ? null : row('Engine and site in', text(p.remote, v => anew({ remote: v }), { placeholder: '~, the home' }))];
  const box = h('div', { class: 'pc-cards' });
  if (!S.readOnly && named()) watchCards(box, again);
  return [row('Runs on', pillsEl([['server', 'A server'], ['here', 'This computer']], side, v => anew({ here: v === 'here' }))),
    p.here ? null : row('Server', text(p.alias, v => anew({ alias: v }), { list: 'sshNames', placeholder: 'its name after ssh' }), names), more('rn-folders', 'Folders', ...folders.filter(Boolean)), box].filter(Boolean);
}

// ------------------------------------------------------------------------------------------- the cards
function watchCards(box, again) {
  let timer = null, over = false, shown = null;
  const draw = (key, ...els) => { if (key !== shown) { shown = key; box.replaceChildren(...els.filter(Boolean)); } };
  const look = async () => {
    let r, wait = EVERY_MS;
    try { r = document.hidden ? null : await B.ctx.postJson('/api/sim/cards', { computer: computer() }); } catch (e) { r = { cards: null, error: e.message, ready: true }; }
    if (over) return;
    if (r && r.ready && !r.cards && !r.error && !r.problem) wait = SOON_MS;                          // nothing was heard yet
    else if (r) draw(JSON.stringify([r.cards, r.error, r.ready, r.problem]), ...content(r, again));
    timer = setTimeout(look, wait);
  };
  draw('', note(`Asking ${place().here ? 'this computer' : place().alias} for its graphics cards…`)); look();
  whileOpen(() => { over = true; clearTimeout(timer); });
}
function content(r, again) {
  if (r.problem) return [h('div', { class: 'note warn' }, `A run cannot be started here: ${r.problem}.`)];
  if (!r.ready) return [h('div', { class: 'note' }, `${place().alias} has ${r.engine ? 'an older engine' : 'no engine'} in ${place().remote ? `~/${place().remote}` : 'its home'}. Copy it there to see the graphics cards, or start the job, which does it as well.`), bring()];
  const there = r.cards || [], kept = place().cards.filter(k => there.some(c => c.index === k));
  if (there.length && kept.length < place().cards.length) { put({ cards: kept.length ? kept : [[...there].sort((a, b) => b.free - a.free)[0].index] }); changed(); again(); }      // chosen on another computer
  const rows = there.map(c => card(c, again));
  return [r.error ? h('div', { class: 'note warn' }, r.error) : null, ...(rows.length ? rows : [r.error || !r.cards ? null : h('div', { class: 'note warn' }, 'It has no NVIDIA graphics card, or no driver for one.')]), rows.length ? null : byNumber(again)];
}
function bring() {
  const b = h('button', { class: 'btn-text' }, 'Copy engine and site'), steps = h('div', {}), to = JSON.stringify(computer());
  let over = false; whileOpen(() => { over = true; });
  const show = t => { steps.replaceChildren(...stepsOf(t)); b.disabled = t.state === 'running'; if (t.state !== 'running') bringing = null; };
  const look = () => { b.disabled = true; follow(bringing.id, show, () => !over && steps.isConnected); };                       // these rows are also made anew while the step stays open
  b.onclick = async () => { b.disabled = true; try { bringing = { id: (await B.ctx.postJson('/api/sim/prepare', { computer: computer() })).id, to }; if (!over) look(); } catch (e) { steps.replaceChildren(h('div', { class: 'note warn' }, e.message)); b.disabled = false; } };
  if (bringing && bringing.to === to) look();
  return h('div', {}, b, steps);
}
const gb = b => (b / 1e9).toFixed(1);
function card(c, again) {
  const on_ = place().cards.includes(c.index), tick = h('input', { type: 'checkbox', class: 'ck', title: 'Use this card' }); tick.checked = on_;
  tick.onchange = () => {
    const rest = place().cards.filter(k => k !== c.index), next = tick.checked ? [...rest, c.index] : rest;
    if (!next.length) { tick.checked = true; return; }
    put({ cards: next.sort((a, b) => a - b) }); changed(); again();
  };
  const free = c.free / c.total, runs = c.runs.map(r => r.name).join(', ');
  return h('label', { class: 'pc-card' }, tick, h('span', { class: 'mono' }, String(c.index)), h('span', { class: 'pc-name' }, c.name.replace(/^NVIDIA (GeForce )?/, ''), runs ? h('span', { class: 'mini' }, ` · ${runs}`) : null),
    h('span', { class: 'pc-free', title: `${gb(c.free)} of ${gb(c.total)} GB free` }, h('i', {}, h('u', { style: { width: `${(1 - free) * 100}%` } })), `${gb(c.free)} GB free`), h('span', { class: 'pc-busy' }, `${Math.round(c.busy * 100)} % busy`));
}
// While the cards cannot be seen, their numbers can be typed: the commands need them too.
function byNumber(again) {
  const i = h('input', { class: 'input', value: place().cards.join(','), style: { width: '74px' } });
  i.onchange = () => { const n = [...new Set(i.value.split(/[ ,]+/).filter(Boolean).map(Number))]; if (n.length && n.every(k => Number.isInteger(k) && k >= 0 && k < 64)) { put({ cards: n }); changed(); again(); } else i.value = place().cards.join(','); };
  return row('Cards', i, mini('as nvidia-smi counts, for example 0 or 0,1'));
}
