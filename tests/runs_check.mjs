// Checks the last step of Simulation and the list of runs beside the steps in a browser, on what test_runs.py has prepared: a server "host" with a run at work, a paused
// one and a finished one, and a server "away".
//
//     node tests/runs_check.mjs <address of the page> [--read-only | --no-site]
//
// --read-only: the viewer may only look and has a run "halted" of its own. --no-site: it has no site folder, and the same servers.
// Prints one JSON object per check; exit code 1 if one is wrong.
import { openChrome, wait } from './chrome.mjs';

const url = process.argv[2];
const { send, run, errors, stop } = await openChrome({ more: `const { B, openStep } = await M('bench'), $ = s => document.querySelector(s), card = name => [...document.querySelectorAll('.fo-run')].find(x => x.innerText.includes(name)), button = (el, t) => [...el.querySelectorAll('button')].find(b => b.textContent === t), names = el => [...el.querySelectorAll('.fo-do button')].map(b => b.textContent).join(', ');` });
let bad = 0;
const judge = async (what, script) => { let found; try { found = await run(script); } catch (e) { found = { ok: false, error: String(e) }; } if (!found.ok) bad++; console.log(JSON.stringify({ what, ...found })); };

await send('Page.navigate', { url: url + '?view=simulation' }); await wait(1000);
if (process.argv.includes('--read-only')) {
  await judge('who may only look sees the runs and asks no doctor', `await until(() => $('.bn-big'), 30); let asked = 0; const post = B.ctx.postJson; B.ctx.postJson = (u, ...a) => { if (u.includes('doctor')) asked++; return post(u, ...a); };
    await until(() => card('halted'), 20); card('halted').querySelector('.fo-head').click(); await W(1500); const t = card('halted').innerText; return { ok: !asked && t.includes('two') && !/Doctor|is looking|read only/.test(t) && !names(card('halted')), asked, text: t };`);
  if (errors.size) { console.error([...errors].join('\n')); bad++; }
  stop(bad ? 1 : 0); await wait(5000);
}
if (process.argv.includes('--no-site')) {
  await judge('without a site the runs are there, and it says what is not', `await until(() => card('rests'), 30); const all = $('.bn-alone').innerText; return { ok: all.includes('Nothing can be simulated from here: no site folder') && names(card('going')) === 'Pause, Stop' && names(card('ready')) === 'Fetch' && !/undefined|NaN/.test(all), text: all.slice(0, 500) };`);
  await judge('a run opens there too, and the view can be left and opened again', `card('rests').querySelector('.fo-head').click(); await until(() => card('rests').innerText.includes('ATTENTION'), 30); const T = await M('tabs'); T.setMode('explore'); await W(300); T.setMode('simulation'); await until(() => card('rests'), 20); return { ok: document.querySelectorAll('.bn-alone').length === 1 };`);
  if (errors.size) { console.error([...errors].join('\n')); bad++; }
  stop(bad ? 1 : 0); await wait(5000);
}
await judge('every computer and run is there', `await until(() => $('.bn-big'), 30); await until(() => card('going') && card('rests') && document.body.innerText.includes('cannot be reached'), 20).catch(() => {}); const t = $('.bn-runs').innerText; return { ok: $('.bn-runs .head-val').textContent === '1 at work' && ['going', 'rests', 'ready', 'host', 'away'].every(x => t.includes(x)) && !/is not|undefined|NaN/.test(t), text: t.slice(0, 900) };`);
await judge('the buttons are those that make sense', `const all = { going: names(card('going')), rests: names(card('rests')), ready: names(card('ready')) }; return { ok: all.going === 'Pause, Stop' && all.rests === 'Resume' && all.ready === 'Fetch', ...all };`);
await judge('how old the figure is', `const t = card('going').innerText; return { ok: /40 %/.test(t) && /as of 1[0-3] min ago/.test(t), text: t };`);
await judge('the bar follows the work, where the engine tells it', `const get = B.ctx.getJson, w = () => card('going').querySelector('.xp-bar i').style.width, was = w(); B.ctx.getJson = async (...a) => { const r = await get(...a); for (const c of r.computers || []) for (const p of c.projects || []) if (p.progress) p.progress.work = 0.7; return r; }; await until(() => w() !== was, 15); const now = w(), t = card('going').innerText; B.ctx.getJson = get; return { ok: was === '40%' && now === '70%' && /70 %/.test(t), was, now };`);
await judge('a run opens with its log and the doctor', `card('rests').querySelector('.fo-head').click(); await until(() => card('rests').innerText.includes('ATTENTION'), 30); const t = card('rests').innerText; return { ok: t.includes('two') && t.includes('paused it') && card('rests').querySelector('.fo-track .held').textContent === 'run', text: t };`);
await judge('Stop asks first', `button(card('going'), 'Stop').click(); await W(100); const asks = card('going').innerText.includes('Stop it now?'); button(card('going'), 'Keep it running').click(); await W(100); return { ok: asks && names(card('going')) === 'Pause, Stop' };`);
await judge('a refusal is said', `button(card('rests'), 'Resume').click(); await until(() => card('rests').querySelector('.fo-do ~ .note.warn'), 40); const t = card('rests').querySelector('.fo-do ~ .note.warn').innerText; return { ok: t.length > 10, text: t };`);
await judge('the job, the computer and its folders are kept for the next time', `B.draft.name = 'mine'; openStep('run'); await W(300); const i = $('.bn-step.on input[list]'); i.value = 'host'; i.dispatchEvent(new Event('change')); await until(() => $('.pc-cards').innerText.length > 10 && !$('.pc-cards').innerText.includes('Asking'), 30);
  const P = await M('placeview'), kept = JSON.parse(localStorage.getItem('rtv.runs_on')); return { ok: kept.alias === 'host' && P.placeWords().startsWith('host, card'), cards: $('.pc-cards').innerText };`);
// The server has no engine in its home, and the script that would copy one takes long (test_runs.py).
// Who follows a task asks 600 ms after the last answer; two who follow the same one would ask in shorter turns.
await judge('copying engine and site is followed once, and only while the step is open', `const P = await M('placeview'), get = B.ctx.getJson; let asked = []; B.ctx.getJson = (u, ...a) => { if (u.includes('/api/sim/task')) asked.push(performance.now()); return get(u, ...a); };
  P.place().remote = ''; openStep('run'); const copy = () => [...document.querySelectorAll('.pc-cards button')].find(b => b.textContent === 'Copy engine and site'); await until(copy, 30); copy().click(); await until(() => $('.pc-cards').innerText.includes('begun'), 30);
  const per = async s => { asked = []; await W(1000 * s); return asked.length; }, gaps = () => asked.slice(1).map((t, i) => Math.round(t - asked[i])), once = await per(3); for (let k = 0; k < 3; k++) { openStep('run'); await until(() => $('.pc-cards').innerText.includes('begun'), 30); } const again = await per(3), apart = gaps();
  openStep('scene'); await W(700); const away = await per(3); openStep('run'); await until(() => $('.pc-cards').innerText.includes('begun'), 30); button($('.pc-cards'), 'Cancel').click(); await until(() => $('.pc-cards').innerText.includes('Cancelled'), 20);
  B.ctx.getJson = get; P.place().remote = 'below'; return { ok: once > 1 && again > 1 && apart.every(ms => ms > 550) && away === 0 && !copy().disabled, once, again, away, apart };`);
await judge('the list stands beside every step, and what did not change is left alone', `const was = card('ready'), log = card('rests').querySelector('.rn-cmd'), seen = []; for (const s of ['scene', 'cost', null]) { openStep(s); await W(1000); seen.push(card('ready') === was && was.isConnected && card('rests').querySelector('.rn-cmd') === log); } await W(3000); seen.push(card('ready') === was); return { ok: seen.every(Boolean), seen };`);
await judge('nothing is asked once another view is open', `const T = await M('tabs'); T.setMode('explore'); await W(3000); const asked = () => performance.getEntriesByType('resource').filter(r => r.name.includes('/api/sim/')).length, before = asked(); await W(5500); return { ok: asked() === before };`);
if (errors.size) { console.error([...errors].join('\n')); bad++; }
stop(bad ? 1 : 0);
