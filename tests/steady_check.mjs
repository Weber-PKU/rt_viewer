// Checks that nothing jumps: a panel is as wide with a scrollbar as without, and what is chosen or counted moves no card beside it.
//
//     node tests/steady_check.mjs <address of the page>
//
// The viewer needs a site for Simulation. Prints one JSON object per check; exit code 1 if one is wrong.
import { openChrome, wait } from './chrome.mjs';

const url = process.argv[2];
const { send, run, errors, stop } = await openChrome({ bars: true, more: `
  const $ = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)].filter(e => e.offsetParent), box = e => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width].map(Math.round).join(' '); };` });
let bad = 0;
const judge = (what, ok, found) => { if (!ok) bad++; console.log(JSON.stringify({ what, ok, ...found })); };
const tall = height => send('Emulation.setDeviceMetricsOverride', { width: 1500, height, deviceScaleFactor: 1, mobile: false }), barred = 'e => /auto|scroll/.test(getComputedStyle(e).overflowY)';

await tall(780); await send('Page.navigate', { url }); await wait(1500);
await run(`await until(() => all('#linkList > *').length, 60);`);
for (const [view, ready] of [['Explore', '#right .card'], ['Simulation', '.bn-big'], ['Export', '#exRight .card']]) {
  await run(`press('${view}'); await until(() => all('${ready}').length); await W(1200); if ('${view}' === 'Simulation') (await M('bench')).openStep('cost'); await W(200);`);
  const widths = {}, bars = {};
  for (const h of [2600, 780]) { await tall(h); await wait(500); [widths[h], bars[h]] = await run(`const p = all('main aside, main aside *, #charts, #benchPage > *, #benchPage > * *').filter(${barred}); return [p.map(e => (e.id || e.className) + ' ' + e.clientWidth), p.filter(e => e.scrollHeight > e.clientHeight).length];`); }
  await tall(780); await wait(300);
  judge(`${view}: a panel is as wide with its bar as without`, bars[780] > bars[2600] && JSON.stringify(widths[780]) === JSON.stringify(widths[2600]), { bars, widths });
}
judge('Explore: another link moves no card', ...await run(`press('Explore'); await W(600); const see = () => all('#left .card, #right .card, #charts .chart').map(box).join('|'), was = see(), n = all('#linkList > *').length; let moved = 0; for (let k = 0; k < Math.min(n, 6); k++) { $('#nextLink').click(); await W(500); if (see() !== was) moved++; } return [!moved && n > 1, { links: n, moved }];`));
judge('Simulation: no step and no counting moves the cards on the right', ...await run(`press('Simulation'); await until(() => $('.bn-big')); await W(800); const { B, openStep, changed } = await M('bench'), see = () => all('.bn-side .card').map(box).join('|') + all('.bn-step')[0].getBoundingClientRect().width, was = see(), seen = new Set(); let counted = false;
  for (const e of all('.bn-step')) { openStep(e.dataset.step); await W(150); seen.add(see()); } const s = B.draft.stations[0]; s.on = !s.on; changed(); for (let k = 0; k < 40; k++) { counted ||= !!$('.bn-takes .old') && $('.bn-takes').innerText.includes('Counting'); seen.add(see()); await W(25); } s.on = !s.on; changed(); await until(() => B.current(), 30);
  return [seen.size === 1 && seen.has(was) && !document.scrollingElement.scrollTop && counted && all('.bn-side .card').length === 2, { counted, places: [...seen] }];`));
judge('Simulation: the title that is clicked stays under the pointer', ...await run(`const { openStep } = await M('bench'), steps = $('.bn-steps'), head = $('[data-step=cost] .bn-head'); openStep('users'); await W(200); steps.scrollTop = 1e6; await W(100); const a = head.getBoundingClientRect().top; head.click(); await W(200); const b = head.getBoundingClientRect().top, full = steps.scrollTop > 0; return [Math.abs(a - b) < 2 || !full || $('[data-step=cost]').getBoundingClientRect().height > steps.clientHeight - a, { before: a, after: b, scrolled: steps.scrollTop }];`));
// A drag that rests: the engine's answer about the new place comes while the button is still down.
{
  const mouse = (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  const [x, y] = await run(`const { B, openStep } = await M('bench'); openStep('stations'); await until(() => B.current(), 30); await W(300); window.__s = B.draft.stations.find(s => s.on); window.__p = [[...window.__s.position]]; const r = [...document.querySelectorAll('.bh.station')].find(e => e.textContent === window.__s.name).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2];`);
  const now = () => run(`window.__p.push([...window.__s.position]); return 1;`);
  await mouse('mousePressed', x, y); for (const d of [8, 16, 24]) { await mouse('mouseMoved', x + d, y); await wait(30); } await now();
  await run(`const { B } = await M('bench'); await until(() => B.current(), 30); await W(400);`);
  for (const d of [34, 44, 60]) { await mouse('mouseMoved', x + d, y); await wait(30); } await now(); await mouse('mouseReleased', x + 60, y); await wait(300); await mouse('mouseMoved', x + 140, y); await wait(100); await now();
  const [far1, far2, far3, handles] = await run(`const p = window.__p, far = k => +Math.hypot(p[k][0] - p[0][0], p[k][1] - p[0][1]).toFixed(1); return [far(1), far(2), far(3), document.querySelectorAll('.bh.station').length];`);
  judge('Simulation: a station that rests while it is dragged stays in the hand, and is let go at the end', far1 > 0 && far2 > 1.5 * far1 && far3 === far2 && handles > 1, { metres: [far1, far2, far3] });
}
if (errors.size) { console.error([...errors].join('\n')); bad++; }
stop(bad ? 1 : 0);
