// Checks the last two steps of Simulation in a browser, on what test_runs.py has prepared: a server "host" with a run at work, a paused
// one and a finished one, and a server "away".
//
//     node tests/runs_check.mjs <address of the page>
//
// Prints one JSON object per check; exit code 1 if one is wrong.
import { openChrome, wait } from './chrome.mjs';

const url = process.argv[2];
const { send, run, errors, stop } = await openChrome({ more: `const { B, openStep } = await M('bench'), $ = s => document.querySelector(s), card = name => [...document.querySelectorAll('.fo-run')].find(x => x.innerText.includes(name)), button = (el, t) => [...el.querySelectorAll('button')].find(b => b.textContent === t), names = el => [...el.querySelectorAll('.fo-do button')].map(b => b.textContent).join(', ');` });
let bad = 0;
const judge = async (what, script) => { let found; try { found = await run(script); } catch (e) { found = { ok: false, error: String(e) }; } if (!found.ok) bad++; console.log(JSON.stringify({ what, ...found })); };

await send('Page.navigate', { url: url + '?view=simulation' }); await wait(1000);
await judge('every computer and run is there', `await until(() => $('.bn-big'), 30); openStep('follow'); await until(() => card('going') && card('rests') && document.body.innerText.includes('cannot be reached'), 20).catch(() => {}); const t = $('.fo-list').innerText; return { ok: ['going', 'rests', 'ready', 'host', 'away'].every(x => t.includes(x)) && !/is not|undefined|NaN/.test(t), text: t.slice(0, 900) };`);
await judge('the buttons are those that make sense', `const all = { going: names(card('going')), rests: names(card('rests')), ready: names(card('ready')) }; return { ok: all.going === 'Pause, Stop' && all.rests === 'Resume' && all.ready === 'Fetch', ...all };`);
await judge('how old the figure is', `const t = card('going').innerText; return { ok: /40 %/.test(t) && /as of 10 min ago/.test(t), text: t };`);
await judge('the bar follows the work, where the engine tells it', `const get = B.ctx.getJson, w = () => card('going').querySelector('.xp-bar i').style.width, was = w(); B.ctx.getJson = async (...a) => { const r = await get(...a); for (const c of r.computers || []) for (const p of c.projects || []) if (p.progress) p.progress.work = 0.7; return r; }; await until(() => w() !== was, 15); const now = w(), t = card('going').innerText; B.ctx.getJson = get; return { ok: was === '40%' && now === '70%' && /70 %/.test(t), was, now };`);
await judge('a run opens with its log and the doctor', `card('rests').querySelector('.fo-head').click(); await until(() => card('rests').innerText.includes('ATTENTION'), 30); const t = card('rests').innerText; return { ok: t.includes('two') && t.includes('paused it') && card('rests').querySelector('.fo-track .held').textContent === 'run', text: t };`);
await judge('Stop asks first', `button(card('going'), 'Stop').click(); await W(100); const asks = card('going').innerText.includes('Stop it now?'); button(card('going'), 'Keep it running').click(); await W(100); return { ok: asks && names(card('going')) === 'Pause, Stop' };`);
await judge('a refusal is said', `button(card('rests'), 'Resume').click(); await until(() => card('rests').querySelector('.fo-do ~ .note.warn'), 40); const t = card('rests').querySelector('.fo-do ~ .note.warn').innerText; return { ok: t.length > 10, text: t };`);
await judge('the job, the computer and its folders are kept for the next time', `B.draft.name = 'mine'; openStep('run'); await W(300); const i = $('.bn-step.on input[list]'); i.value = 'host'; i.dispatchEvent(new Event('change')); await until(() => $('.pc-cards').innerText.length > 10 && !$('.pc-cards').innerText.includes('Asking'), 30);
  const P = await M('placeview'), kept = JSON.parse(localStorage.getItem('rtv.runs_on')); return { ok: kept.alias === 'host' && P.placeWords().startsWith('host, card'), cards: $('.pc-cards').innerText };`);
await judge('nothing is asked once the step is closed', `openStep('scene'); await W(3000); const asked = () => performance.getEntriesByType('resource').filter(r => r.name.includes('/api/sim/')).length, before = asked(); await W(5500); return { ok: asked() === before };`);
if (errors.size) { console.error([...errors].join('\n')); bad++; }
stop(bad ? 1 : 0);
