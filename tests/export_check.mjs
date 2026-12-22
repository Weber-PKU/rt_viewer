// Checks in a browser what Export says about the power from every station (station_gain), on a run of a moving scene with several stations.
//
//     node tests/export_check.mjs <address of the page>
//
// Prints one JSON object per check; exit code 1 if one is wrong.
import { openChrome, wait } from './chrome.mjs';

const { send, run, errors, stop } = await openChrome({ more: `const { S } = await M('state'), $ = s => document.querySelector(s), tick = () => $('.xp-gain'), note = () => [...document.querySelectorAll('#exRight .xp-note')].map(e => e.textContent).find(t => /each of the|Channel H/.test(t)) || '';
  // The last request for a plan that the page sent, once the answer to it stands on the page.
  const asked = async f => { const was = window.__sent.length; f(); await until(() => window.__sent.length > was && window.__sent.at(-1).done, 30); await W(100); return window.__sent.at(-1).spec; };` });
let bad = 0;
const judge = async (what, script) => { let found; try { found = await run(script); } catch (e) { found = { ok: false, error: String(e) }; } if (!found.ok) bad++; console.log(JSON.stringify({ what, ...found })); };

await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__sent = []; const real = window.fetch; window.fetch = async (u, o) => { if (!String(u).includes('/api/export/')) return real(u, o); if (!String(u).endsWith('/plan')) return new Response('{"exports": [], "status": "running"}'); const x = { spec: JSON.parse(o.body).spec, done: false }; window.__sent.push(x); const r = await real(u, o); setTimeout(() => { x.done = true; }, 50); return r; };` });
await send('Page.navigate', { url: process.argv[2] }); await wait(1000);
await judge('it is off for one file per link', `await until(() => S.det.A && S.resp.A, 200); const spec = await asked(() => { M('tabs').then(T => T.setMode('export')); }); return { ok: spec.layout === 'links' && spec.station_gain === false && !tick().checked && !tick().disabled && note() === '', spec };`);
await judge('a training dataset switches it on, and it says what that costs', `const spec = await asked(() => press('training dataset')), t = note(), n = S.det.A.stations.length; return { ok: spec.station_gain === true && tick().checked && t.includes('each of the ' + n + ' stations') && t.includes('over an episode') && t.includes((n - 1) + ' more link') && t.includes('about ' + n + ' times as long'), text: t };`);
await judge('a choice of one\'s own stays', `const off = await asked(() => tick().click()), back = await asked(() => press('one per link')), on = await asked(() => tick().click()), again = await asked(() => press('training dataset')), links = await asked(() => press('one per link')); return { ok: !off.station_gain && !back.station_gain && on.station_gain && again.station_gain && links.station_gain && note().includes('at every tick'), text: note() };`);
await judge('without channels there is none', `const box = [...document.querySelectorAll('#exRight .xp-check')].find(x => x.textContent.startsWith('Path tables')).querySelector('input'), H = [...document.querySelectorAll('#exRight .xp-check')].find(x => x.textContent.startsWith('Channel H')).querySelector('input'); await asked(() => box.click()); const spec = await asked(() => H.click()), t = note(), shut = tick().disabled; const back = await asked(() => H.click()); return { ok: spec.station_gain === false && shut && t.includes('Channel H') && back.station_gain && !tick().disabled, text: t };`);
if (errors.size) { console.error([...errors].join('\n')); bad++; }
stop(bad ? 1 : 0);
