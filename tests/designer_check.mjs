// Checks the antenna designer with a mouse and keys, on the project demo_8s: opened by a click in the scene, a preset with one click, an element
// moved and turned, several chosen and wired together, undone, applied, fitted to the diffuse paths, an antenna for one station, kept under a
// name, and the same antenna in Export. The panel must keep its size and its buttons their places all the while.
//
//     node tests/designer_check.mjs <address of the page>
//
// Prints one JSON object per check; exit code 1 if one is wrong.
import { openChrome, wait } from './chrome.mjs';

const { send, run, errors, stop } = await openChrome({ bars: true, more: `const { S, scene } = await M('state'), Z = await M('designer'), T = await import('three'), $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)], now = () => Z.designerNow();
  const calm = async () => { await W(120); await until(() => !S.pending && $('#busy').hidden, 90); }, hit = t => { const b = $$('#designer button').find(x => x.offsetParent && x.textContent.trim() === t); if (!b) throw new Error('no button ' + t); b.click(); };
  const spot = (p, camera, el) => { const q = new T.Vector3(...p).project(camera), r = el.getBoundingClientRect(); return [r.x + (q.x + 1) / 2 * r.width, r.y + (1 - q.y) / 2 * r.height]; };
  const element = i => { const v = now().view; return spot(v.m.elements[i].position.map(x => 100 * x), v.camera, v.renderer.domElement); }, frame = () => ['#designer', '.dn-pic', '.dn-side', '.dn-foot'].flatMap(s => { const r = $(s).getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); }).join(' ');
  const quick = async t => { const a = now().now.antenna; hit(t); await until(() => now().now.antenna !== a, 20); await W(60); }, key = async (k, o = {}) => { $('#designer').dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...o })); await W(50); };` });
let bad = 0;
const judge = async (what, script) => { let found; try { found = await run(script); } catch (e) { found = { ok: false, error: String(e) }; } if (!found.ok) bad++; console.log(JSON.stringify({ what, ...found })); return found; };
const mouse = (type, [x, y], o = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...o });
async function drag(a, b = a, modifiers = 0) {
  await mouse('mouseMoved', a, { buttons: 0, button: 'none' }); await mouse('mousePressed', a, { modifiers });
  if (a !== b) for (let k = 1; k <= 6; k++) await mouse('mouseMoved', [0, 1].map(i => a[i] + (b[i] - a[i]) * k / 6), { modifiers });
  await mouse('mouseReleased', b, { modifiers }); await wait(150);
}

await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: process.argv[2] + '?run=demo:campus_pku/demo&link=6&tick=3210' }); await wait(600);
try {
  await run(`await until(() => S.det.A && S.resp.A, 90); await calm();`);                                    // the scene is there from the next script on
  const at = await run(`return { station: spot(S.det.A.stations.find(s => s.name === 'J').position, scene.camera, scene.renderer.domElement), snr: S.resp.A.metrics.panel.snr_db[0] };`);
  await drag(at.station);
  await judge('a click on the antenna in the scene opens it', `await until(() => now() && $('.dn-quick button'), 20); window.__frame = frame(); const n = now(); return { ok: n.of === 'station' && n.now.m.numPorts === 64 && $('.dn-foot').textContent.includes('Applied') && !$('.dn-far .bad'), far: $('.dn-far').textContent };`);
  await run(`hit('Off'); $('#designer details').open = true;`);
  const a = await run(`return element(5);`); await drag(a); await drag(a, [a[0] - 60, a[1] - 40]);
  const moved = await judge('an element is chosen and dragged on the grid', `const n = now(), p = n.now.m.elements[5].position, g = n.now.m.lam / 8, on = v => Math.abs(v / g - Math.round(v / g)) < 1e-3, v = n.view, b = spot(v.ball.position.toArray(), v.camera, v.renderer.domElement);
    return { ok: [...n.sel].join() === '5' && p[0] === 0 && on(p[1]) && on(p[2]) && p[1] < -0.12 && p[2] > 0.03 && !!n.now.antenna.elements && n.undo.length === 1, p, ball: b };`);
  await drag(moved.ball, [moved.ball[0] + 90, moved.ball[1] - 40]);
  const turned = await judge('the ball turns it, and the hint names it', `const n = now(), o = n.now.m.elements[5].orientation_deg; return { ok: o.some(x => x) && o.every(x => x % 15 === 0) && n.undo.length === 2 && /^1 of 32 elements does not fit/.test($('.dn-hint').textContent) && n.view.marked.has(5), o, hint: $('.dn-hint').textContent, from: element(24), to: element(31) };`);
  await drag([turned.from[0] - 25, turned.from[1] - 25], [turned.to[0] + 25, turned.to[1] + 25], 8);
  await judge('a frame chooses several, and they share a port', `const n = now().sel.size; hit('Wire together'); await W(60); const m = now().now.m; return { ok: n === 9 && m.numPorts === 64 - 2 * 8 && m.ports[24][0] === m.ports[31][0], chosen: n, ports: m.numPorts };`);
  await judge('undo and redo', `for (let k = 0; k < 3; k++) await key('z', { ctrlKey: true }); const back = now(), was = [back.now.m.numPorts, !back.now.antenna.elements]; for (let k = 0; k < 2; k++) await key('y', { ctrlKey: true }); return { ok: was[0] === 64 && was[1] && now().now.m.numPorts === 64 && now().now.m.elements[5].orientation_deg.some(x => x), was };`);
  await judge('Apply changes the channel, without the diffuse paths', `hit('Apply'); await calm(); const r = S.resp.A; return { ok: r.misfit && r.misfit.elements === 1 && r.misfit.of === 32 && r.resolved.station_antenna.ports === 64 && Math.abs(r.metrics.panel.snr_db[0] - ${at.snr}) > 0.1 && $('.dn-foot').textContent.includes('Applied'), snr: r.metrics.panel.snr_db[0] };`);
  await judge('Fit again brings them back', `hit('Fit again'); await W(60); hit('Apply'); await calm(); return { ok: S.resp.A.misfit === null && $('.dn-hint').textContent === '' };`);
  await judge('kept under a name, renamed, taken again, deleted', `const name = async (button, value, go) => { button(); const i = $('.dn-foot input'); i.value = value; hit(go); await until(() => !$('.dn-foot input'), 20); }, title = () => $('.dn-pick').selectedOptions[0].textContent, tool = i => $$('#designer .dn-line .btn-round')[i];
    await name(() => hit('Keep as…'), 'One', 'Save'); const first = title(); await name(() => tool(0).click(), 'Two', 'Rename'); const second = title(), n = now().now.antenna.elements.length; await quick('4 × 8 ±45°, 64 ports'); const p = $('.dn-pick'); p.value = 'o Two'; p.onchange(); await W(60); const again = now().now.antenna.elements.length;
    tool(1).click(); tool(1).click(); await W(400); return { ok: first === 'One' && second === 'Two' && n === 32 && again === 32 && !(await (await fetch('/api/antennas')).json()).own.length, first, second };`);
  await judge('a change wins over a preset that is still on its way', `await quick('4 × 8 ±45°, 64 ports'); hit('8 × 8 ±45°, 32 ports'); const v = now().view; v.told.select(new Set([0, 1])); v.told.turn([30, 0], false); v.told.turn(null, true); await W(700); const m = now().now.m; return { ok: m.elements.length === 32 && m.elements[1].orientation_deg[0] === 30 && /^2 of 32 elements do not fit/.test($('.dn-hint').textContent), n: m.elements.length, hint: $('.dn-hint').textContent };`);
  await judge('Reset returns to the antenna of the run', `hit('Reset'); await calm(); return { ok: Object.values(S.settings.bs).every(v => v === null) && Math.abs(S.resp.A.metrics.panel.snr_db[0] - ${at.snr}) < 1e-6 };`);
  await judge('one station with an antenna of its own', `$('.dn-group .toggle').click(); await W(50); $$('.dn-st .toggle')[1].click(); await W(50); await quick('8 × 8 ±45°, 32 ports'); hit('Apply'); await calm(); return { ok: Object.keys(S.settings.stations).join() === 'J' && S.settings.bs.elements === null && S.resp.A.resolved.station_antenna.ports === 32 && /its own/.test($('.an-open').textContent), row: $('.an-open').textContent };`);
  await judge('two clicks to a user with 8 ports', `Z.openDesigner('user'); await until(() => $('.dn-quick button'), 9); await quick('2 × 2 V/H, 8 ports'); hit('Apply'); await calm(); const r = S.resp.A; return { ok: r.resolved.user_antenna.ports === 8 && r.metrics.panel.port_pair_db[0].length === 2 && $$('.pp-cell').length === 4 && /Each of 8 × 32 ports/.test($('#polar').textContent), snr: r.metrics.panel.snr_db[0] };`);
  await judge('a phone beside its body is too near, and the line says by how much', `await quick('Phone, 8 antennas'); hit('Apply'); await calm(); const f = S.resp.A.far_field.user, l = $('.dn-far .far-line'); return { ok: f.nearest.distance_m < f.need_m === l.classList.contains('bad') && l.textContent.includes(Math.round(f.error_deg) + '°') && l.title.includes('2 D² / λ'), text: l.textContent, title: l.title };`);
  await judge('nothing in the panel has moved', `return { ok: frame() === window.__frame, was: window.__frame, is: frame() };`);
  await judge('Export takes the antennas of Explore', `(await M('tabs')).setMode('export'); await until(() => /As in Explore/.test($('#exRight').textContent), 30); const closed = !now(); $$('#exRight button').find(b => b.textContent === 'As in Explore').click(); await until(() => /32 ports, 64 elements/.test($('#exRight').textContent), 30); const X = (await M('exportview')).exportAntennas(); return { ok: closed && X.ue.elements.length === 8 && Object.keys(X.stations).join() === 'J' && !/As in Explore/.test($('#exRight').textContent) && !$('.xp-sum').textContent, says: $$('.xp-facts').at(-1).textContent };`);
  await judge('the designer in Export follows its form', `Z.openDesigner('user'); await until(() => $('.dn-quick button'), 9); await quick('Isotropic ±45°'); hit('Apply'); await W(100); const was = now().now.m.numPorts; $$('#exRight button').find(b => b.textContent === 'As in Explore').click(); await W(100); return { ok: was === 2 && now().now.m.numPorts === 8 && S.settings.ue.elements.length === 8, was, is: now().now.m.numPorts };`);
} catch (e) { console.error(String(e)); bad++; }
if (errors.size) { console.error([...errors].join('\n')); bad++; }
stop(bad ? 1 : 0);
