// Step "Save and run": the job in plain words, its file, and what to do with it. The page starts nothing. It gives the commands,
// one block for each thing to do, or a page for an AI agent that does them; both for the computer that is named here, which the
// browser remembers for the next job.
import { copyText, h } from './util.js';
import { numInput, pillsEl } from './controls.js';
import { mini, note, row } from './benchrows.js';
import { inWords } from './draft.js';
import { B, changed, hours, openStep, size } from './bench.js';
import { S } from './state.js';

const KEY = 'rtv.runs_on';
let saved = null, on = null, tab = 'you', asked = 0;                            // saved: {name, path, job}; on: {here, alias, gpu, projects}

export const saveStep = {
  id: 'run', title: '7  Save and run', sum: ({ draft: d }) => d.name || 'not named yet',
  told: b => { const old = document.querySelector('.bn-words'); if (old) old.replaceWith(words(b)); const go = document.querySelector('.bn-save'); if (go) go.disabled = !savable(); },
  body: ({ draft: d }) => {
    const text = (get, set, o) => { const i = h('input', { class: 'input', value: get, ...o }); i.oninput = () => { set(i.value); changed(); }; return i; };
    const go = h('button', { class: 'xp-go bn-save', disabled: !savable() }, 'Save the job'), done = h('div', { class: 'rn-done' });
    go.onclick = async () => {
      go.disabled = true;
      try { saved = { name: d.name.trim(), ...await B.ctx.postJson('/api/new/save', { job: d.job() }) }; B.options.names.push(saved.name); showCommands(done); } catch (e) { done.replaceChildren(h('div', { class: 'note warn' }, e.message)); go.disabled = false; }
    };
    showCommands(done);
    return [row('Name', text(d.name, v => { d.name = v; }, { placeholder: 'e.g. crowd_2s', title: 'Names the project folder: letters, digits, - and _' })), row('Note', text(d.note, v => { d.note = v; }, { placeholder: 'what it is for' })), words(B),
      ...where(() => showCommands(done)), h('div', { class: 'xp-act' }, go), S.readOnly ? note(`Saving is off: ${S.readOnly}.`) : null, done].filter(Boolean);
  },
};
const taken = name => B.options.names.includes(name.trim());
const savable = () => { const n = B.draft.name.trim(); return !S.readOnly && !!n && !taken(n) && !!B.told && !B.told.problems.length; };
function words({ draft: d, told }) {
  const other = taken(d.name) && !(saved && saved.name === d.name.trim());
  return h('div', { class: 'bn-words kv' }, ...inWords(d, told, hours, size).flatMap(([k, v]) => [h('span', { class: 'k' }, k), h('span', { class: 'v' }, v)]), ...(other ? [h('span', { class: 'k' }, 'Name'), h('span', { class: 'v bad' }, 'There is a job of this name; choose another.')] : []));
}

// ------------------------------------------------------------------------------------------- the computer it runs on
function target() {
  if (!on) {
    const { last, here } = B.options.servers;
    let kept = null; try { kept = JSON.parse(localStorage.getItem(KEY)); } catch { /* not readable: start anew */ }
    on = kept || { here: false, alias: last.alias, gpu: 0, projects: { server: last.projects, here } };
  }
  return on;
}
function where(again) {
  const t = target(), place = t.here ? 'here' : 'server', put = change => { Object.assign(t, change); localStorage.setItem(KEY, JSON.stringify(t)); again(); };
  const names = h('datalist', { id: 'sshNames' }, ...B.options.servers.names.map(n => h('option', { value: n })));
  const alias = h('input', { class: 'input', value: t.alias, list: 'sshNames', placeholder: 'its name after ssh', style: { width: '150px' }, onchange: e => put({ alias: e.target.value.trim() }) });
  const folder = h('input', { class: 'input rn-folder', value: t.projects[place], onchange: e => put({ projects: { ...t.projects, [place]: e.target.value.trim() } }) });
  return [row('Runs on', pillsEl([['server', 'A server'], ['here', 'This computer']], place, v => { put({ here: v === 'here' }); openStep('run'); })),
    ...(t.here ? [B.options.trial.problem ? note(`This is where the viewer runs: ${B.options.trial.problem}.`) : note(`This is where the viewer runs: ${B.options.trial.computer}, ${B.options.trial.card}.`)] : [row('Server', alias, names)]),
    row('GPU', numInput(t.gpu, { min: 0, max: 63, onChange: v => put({ gpu: Math.round(v) }) }), mini('as nvidia-smi counts')), row('Projects in', folder)];
}

// ------------------------------------------------------------------------------------------- what to do with a saved job
async function showCommands(into) {
  if (!saved || saved.name !== B.draft.name.trim()) return into.replaceChildren();
  const me = ++asked, t = target(), server = { here: t.here, alias: t.alias, gpu: t.gpu, projects: t.projects[t.here ? 'here' : 'server'] }, head = h('div', { class: 'note good' }, `Saved as ${saved.path}`);
  if (!t.here && !t.alias) return into.replaceChildren(head, h('div', { class: 'note warn' }, 'Which server is to run it? Enter the name that you use after ssh in the field Server above; the commands appear then.'));
  let parts;
  try {
    parts = tab === 'you' ? blocks((await B.ctx.postJson('/api/new/commands', { job: saved.job, server })).blocks, server) : agent((await B.ctx.postJson('/api/new/brief', { job: saved.job, server })).text);
  } catch (e) { parts = [h('div', { class: 'note warn' }, e.message)]; }
  if (me !== asked) return;
  into.replaceChildren(head, h('div', { class: 'rn-tabs' }, pillsEl([['you', 'For you'], ['agent', 'For an AI agent']], tab, v => { tab = v; showCommands(into); })), ...parts);
}
// One block: what it does, a line on where, how long and what one sees, the command, and its own Copy.
function block(title, says, text) {
  const cmd = h('pre', { class: 'rn-cmd' }, text), copy = h('button', { class: 'btn-text sm' }, 'Copy');
  copy.onclick = () => copyText(text).then(() => { copy.textContent = 'Copied'; }, () => getSelection().selectAllChildren(cmd));
  return h('div', { class: 'rn-block' }, h('div', { class: 'rn-head' }, h('b', {}, title), copy), h('div', { class: 'fd-say' }, says), cmd);
}
function blocks(b, server) {
  const { shell, fetched_to: folder } = B.options.servers, e = B.told && B.told.estimate, time = e ? `about ${hours(e.seconds)}` : 'some time', much = e ? `about ${size(e.bytes)}` : 'the project';
  if (b.run) return [note(`Next: copy this command into ${shell}.`), block('Run it', `On this computer, in ${shell}, for ${time}; leave the window open. The job is checked, traced on GPU ${server.gpu}, checked again and packed as a project in ${server.projects}. Step 8 shows how it stands.`, b.run)];
  return [note(`Next: copy the first block into ${shell}.`),
    block('1  Copy engine, site and job to the server', `In ${shell} on this computer. It takes as long as your connection needs for the site; it is done when a line begins with “synced” and the job file has been copied.`, b.copy),
    block('2  Start it', `In the same window. The job runs on ${server.alias}, GPU ${server.gpu}, for ${time}, also when you close the window. Nothing is printed.`, b.start),
    block('3  See how it stands', 'Again and again, as often as you like; it takes a few seconds. The first word is RUNNING while all is well and SOUND when the project is done, and it says what to do if something is not.', b.look),
    block('4  Bring the project here', `Once block 3 says SOUND. It copies ${much} to ${folder} and ends with the same word, once every file is checked here as well. Then open the project from there.`, b.fetch)];
}
function agent(text) {
  return [note('Next: give this page to an AI agent as its task. It starts the job, watches it and brings back the project.'), block('Page for the agent', 'It holds every command, what may go wrong, and what to do then.', text)];
}
