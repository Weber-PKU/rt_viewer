// The page with the antenna designer in a Chrome of its own, for designer_check.mjs and designer_state_check.mjs: what a check may use in the page, a mouse
// and a keyboard.
import { openChrome, wait } from './chrome.mjs';

const { send, run, errors, stop } = await openChrome({ bars: true, more: `const { S, scene } = await M('state'), Z = await M('designer'), T = await import('three'), $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)], now = () => Z.designerNow();
  const calm = async () => { await W(120); await until(() => !S.pending && $('#busy').hidden, 90); }, hit = t => { const b = $$('#designer button').find(x => x.offsetParent && x.textContent.trim() === t); if (!b) throw new Error('no button ' + t); b.click(); };
  const spot = (p, camera, el) => { const q = new T.Vector3(...p).project(camera), r = el.getBoundingClientRect(); return [r.x + (q.x + 1) / 2 * r.width, r.y + (1 - q.y) / 2 * r.height]; };
  const element = i => { const v = now().view; return spot(v.m.elements[i].position.map(x => 100 * x), v.camera, v.renderer.domElement); }, frame = () => ['#designer', '.dn-pic', '.dn-side', '.dn-foot'].flatMap(s => { const r = $(s).getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); }).join(' ');
  const quick = async t => { const a = now().now.antenna; hit(t); await until(() => now().now.antenna !== a, 20); await W(60); }; const pickOwn = name => { const p = $('.dn-pick'); p.value = [...p.options].find(o => o.value.startsWith('o ') && o.textContent === name).value; p.onchange(); }, row = t => $$('#designer .prow').find(r => r.firstChild.textContent.startsWith(t)), at = e => { e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, button = t => $$('#designer button').find(x => x.offsetParent && x.textContent.trim() === t);` });
let bad = 0;
const judge = async (what, script) => { let found; try { found = await run(script); } catch (e) { found = { ok: false, error: String(e) }; } if (!found.ok) bad++; console.log(JSON.stringify({ what, ...found })); return found; };
const mouse = (type, [x, y], o = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...o });
// Real keys, to whatever has the focus: a letter or digit, or a name such as Tab, ArrowLeft, Escape. modifiers: 2 Ctrl, 8 Shift.
const CODES = { Tab: 9, Enter: 13, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46 };
async function press(...names) {
  for (const n of names) {
    const [k, modifiers] = n.startsWith('Ctrl ') ? [n.slice(5), 2] : n.startsWith('Shift ') ? [n.slice(6), 8] : [n, 0], one = k.length === 1, o = { key: k, code: one ? (/\d/.test(k) ? 'Digit' + k : 'Key' + k.toUpperCase()) : k, windowsVirtualKeyCode: CODES[k] ?? k.toUpperCase().charCodeAt(0), modifiers };
    await send('Input.dispatchKeyEvent', { type: 'keyDown', ...o, ...(one && !modifiers ? { text: k } : k === 'Enter' ? { text: '\r' } : {}) }); await send('Input.dispatchKeyEvent', { type: 'keyUp', ...o }); await wait(60);
  }
}
async function click(script) { const p = await run(`return at(${script});`); await wait(60); await drag(p); }
async function drag(a, b = a, modifiers = 0) {
  await mouse('mouseMoved', a, { buttons: 0, button: 'none' }); await mouse('mousePressed', a, { modifiers });
  if (a !== b) for (let k = 1; k <= 6; k++) await mouse('mouseMoved', [0, 1].map(i => a[i] + (b[i] - a[i]) * k / 6), { modifiers });
  await mouse('mouseReleased', b, { modifiers }); await wait(150);
}

async function go(query, width = 1280, height = 800) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }); await send('Page.navigate', { url: process.argv[2] + query }); await wait(600);
  await run(`await until(() => S.det.A && S.resp.A, 90); await calm();`);                                    // the scene is there from the next script on
}
function finish() { if (errors.size) { console.error([...errors].join('\n')); bad++; } stop(bad ? 1 : 0); }
const failed = e => { console.error(String(e)); bad++; };
export { click, drag, failed, finish, go, judge, press, run };
