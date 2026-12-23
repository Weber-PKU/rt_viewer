// Step "Save and run": the job in plain words, its file, and three ways to run it on the computer that is chosen here
// (placeview.js): from this page, with commands, one block for each thing to do, or by an AI agent, who gets a page that says all.
import { copyText, h } from './util.js';
import { pillsEl } from './controls.js';
import { note, row } from './benchrows.js';
import { inCars } from './benchusers.js';
import { inWords } from './draft.js';
import { B, changed, hours, redraw, size, whileOpen } from './bench.js';
import { computer, named, place, placeWords, where } from './placeview.js';
import { follow, stepsOf } from './taskview.js';
import { lookAgain, showRun } from './runsview.js';
import { S } from './state.js';

let saved = null, way = 'page', asked = 0, starting = null;                     // saved: {name, path, job}; starting: {name, task} of the start that was asked for last

export const saveStep = {
  id: 'run', title: '7  Save and run', sum: ({ draft: d }) => d.name || 'not named yet',
  told: b => { const old = document.querySelector('.bn-words'); if (old) old.replaceWith(words(b)); for (const go of document.querySelectorAll('.bn-save')) go.disabled = !savable(); },
  body: ({ draft: d }) => {
    const text = (get, set, o) => { const i = h('input', { class: 'input', value: get, ...o }); i.oninput = () => { set(i.value); changed(); }; return i; };
    const go = h('button', { class: 'btn-text bn-save', disabled: !savable() }, 'Save the job'), said = h('div', { class: 'rn-saved' }), below = h('div', { class: 'rn-done' });
    const tell = () => said.replaceChildren(...(isSaved() ? [h('div', { class: 'note good' }, `Saved as ${saved.path}`)] : S.readOnly ? [note(`Saving and running is off: ${S.readOnly}.`)] : []));
    go.onclick = async () => { go.disabled = true; try { await save(); tell(); show(below); } catch (e) { said.replaceChildren(h('div', { class: 'note warn' }, e.message)); go.disabled = false; } };
    tell(); if (!S.readOnly) show(below);
    return [row('Name', text(d.name, v => { d.name = v; }, { placeholder: 'e.g. crowd_2s', title: 'Names the project folder: letters, digits, - and _', onchange: () => { tell(); if (!S.readOnly) show(below); } })), row('Note', text(d.note, v => { d.note = v; }, { placeholder: 'what it is for' })), words(B),
      go, said, ...(S.readOnly ? [] : [h('div', { class: 'rn-line' }), ...where(() => show(below)), h('div', { class: 'rn-tabs' }, pillsEl([['page', 'Run it here'], ['commands', 'Commands'], ['agent', 'For an AI agent']], way, v => { way = v; show(below); })), below])];
  },
};
const isSaved = () => !!saved && saved.name === B.draft.name.trim();
const taken = name => B.options.names.includes(name.trim());
const savable = () => { const n = B.draft.name.trim(); return !S.readOnly && !!n && !taken(n) && !!B.current() && !B.told.problems.length; };
async function save() {
  const name = B.draft.name.trim();
  saved = { name, ...await B.ctx.postJson('/api/new/save', { job: B.draft.job() }) }; B.options.names.push(name);
}
function words({ draft: d }) {
  const other = taken(d.name) && !isSaved();
  return h('div', { class: 'bn-words kv' }, ...inWords(d, B.current(), hours, size, inCars(d)).flatMap(([k, v]) => [h('span', { class: 'k' }, k), h('span', { class: 'v' }, v)]), ...(other ? [h('span', { class: 'k' }, 'Name'), h('span', { class: 'v bad' }, 'There is a job of this name; choose another.')] : []));
}

// ------------------------------------------------------------------------------------------- the three ways
async function show(into) {
  const me = ++asked;
  if (!named()) return into.replaceChildren(h('div', { class: 'note warn' }, 'Which server is to run it? Enter the name that you use after ssh in the field Server above.'));
  if (way === 'page') return into.replaceChildren(...fromPage(into));
  if (!isSaved()) return into.replaceChildren(note('Save the job first. The text for it appears here.'));
  const ask = { job: saved.job, server: { ...computer(), cards: place().cards } };
  let parts;
  try { parts = way === 'commands' ? blocks((await B.ctx.postJson('/api/new/commands', ask)).blocks) : agent((await B.ctx.postJson('/api/new/brief', ask)).text); } catch (e) { parts = [h('div', { class: 'note warn' }, e.message)]; }
  if (me === asked) into.replaceChildren(...parts);
}

// Start it from here. On a server the page takes the same steps as the commands do.
function fromPage(into) {
  const steps = h('div', { class: 'tk-list' }), mine = starting && starting.name === B.draft.name.trim() ? starting.task : null;
  const go = h('button', { class: 'xp-go' + (isSaved() ? '' : ' bn-save'), disabled: !isSaved() && !savable() || !!mine && mine.state !== 'failed' }, isSaved() ? 'Start' : 'Save and start');
  const start = async anyway => {
    go.disabled = true; steps.replaceChildren();
    try { if (!isSaved()) await save(); starting = { name: saved.name, task: await B.ctx.postJson('/api/sim/start', { job: saved.job, computer: computer(), cards: place().cards, anyway }) }; lookAgain(); redraw(); } catch (e) { steps.replaceChildren(h('div', { class: 'note warn' }, e.message)); go.disabled = false; }
  };
  go.onclick = () => start(false);
  if (mine) {
    let over = false; whileOpen(() => { over = true; });
    const draw = t => { starting.task = t; steps.replaceChildren(...stepsOf(t), ...after(t, () => start(true))); if (t.state === 'failed') go.disabled = false; };
    draw(mine); if (mine.state === 'running') follow(mine.id, draw, () => !over);
  }
  return [h('div', { class: 'xp-act' }, go, h('span', { class: 'mini' }, `on ${placeWords()}`)), mine ? null : note(place().here ? 'The engine’s doctor looks at the job first. The run then goes on by itself, also when this page and the viewer are closed.'
    : 'Engine, site and job are copied there, and the engine’s doctor looks at the job. The run then goes on by itself, also when this page and the viewer are closed.'), steps].filter(Boolean);
}
function after(t, anyway) {
  if (t.state === 'done') return [h('div', { class: 'xp-tools' }, h('button', { class: 'btn-text', onclick: () => showRun(t.name, t.computer.alias) }, 'See how it runs →'))];
  const open = t.state === 'failed' && t.doctor ? t.doctor.points.filter(p => p.state !== 'ok').slice(1) : [];         // the first one is in the answer, with what to do
  return [...open.map(p => h('div', { class: 'fo-point' }, h('b', {}, `${p.what}: `), p.says, p.do ? h('div', {}, `→ ${p.do}`) : null)), t.anyway ? h('div', { class: 'xp-tools' }, h('button', { class: 'btn-text', onclick: anyway }, 'Start anyway')) : null].filter(Boolean);
}

// One block: what it does, a line on where, how long and what one sees, the command, and its own Copy.
function block(title, says, text) {
  const cmd = h('pre', { class: 'rn-cmd' }, text), copy = h('button', { class: 'btn-text sm' }, 'Copy');
  copy.onclick = () => copyText(text).then(() => { copy.textContent = 'Copied'; }, () => getSelection().selectAllChildren(cmd));
  return h('div', { class: 'rn-block' }, h('div', { class: 'rn-head' }, h('b', {}, title), copy), h('div', { class: 'fd-say' }, says), cmd);
}
const LOOK = 'Again and again, as often as you like; it takes a few seconds. The first word is RUNNING while all is well and SOUND when the project is done, and it says what to do if something is not. Step 8 shows the same.';
function blocks(b) {
  const { shell, fetched_to: folder } = B.options.servers, e = B.current() && B.told.estimate, time = e ? `about ${hours(e.seconds)}` : 'some time', much = e ? `about ${size(e.bytes)}` : 'the project';
  if (b.run) return [note(`Next: copy the first block into ${shell}.`), block('1  Start it', `On this computer, in ${shell}. The doctor looks at the job, and it runs for ${time}, also when you close the window.`, b.run), block('2  See how it stands', LOOK, b.look)];
  return [note(`Next: copy the first block into ${shell}.`),
    block('1  Copy engine, site and job to the server', `In ${shell} on this computer. It takes as long as your connection needs for the site; it is done when a line says “synced site” and the job file has been copied.`, b.copy),
    block('2  Start it', `In the same window. The doctor looks at the job, and it runs on ${placeWords()}, for ${time}, also when you close the window. If it cannot start, a line says why.`, b.start),
    block('3  See how it stands', LOOK, b.look),
    block('4  Bring the project here', `Once block 3 says SOUND. It copies ${much} to ${folder} and ends with the same word, once every file is checked here as well. Then open the project from there.`, b.fetch)];
}
function agent(text) {
  return [note('Next: give this page to an AI agent as its task. It starts the job, watches it and brings back the project.'), block('Page for the agent', 'It holds every command, what may go wrong, and what to do then.', text)];
}
