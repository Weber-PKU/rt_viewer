// Checks moving about: Rays, Plan and Realistic show the same place when one is switched to another, and the keys move the camera evenly,
// in every view of the page, unless a field has the focus.
//
//     node tests/views_check.mjs <address of a page of the viewer> [--gpu]
//
// The run must bring a realistic view, and the viewer a site for Simulation. Prints one JSON object per check; exit code 1 if one is wrong.
import { openChrome, wait } from './chrome.mjs';

const url = process.argv[2], SPEED = 15;
const { send, run, errors, stop } = await openChrome({ gpu: process.argv.includes('--gpu'), more: `
  const THREE = await import('three'), H = await M('shape'), { S, scene } = await M('state'), B = (await M('bench')).B, now = () => S.mode === 'simulation' ? B.scene.view : H.realOn() ? H.realView() : scene;
  const place = v => { const c = v.camera, t = v.controls.target; return { at: c.position.toArray(), to: t.toArray(), zoom: c.zoom }; };
  // Where points of the scene, buildings, users and stations, lie in the picture, in pixels of the page.
  const points = () => [...S.det.A.stations, ...S.det.A.links].map(x => x.position).concat((scene.meshes || []).flatMap(m => { const a = m.geometry.attributes.position, n = Math.ceil(a.count / 40); return Array.from({ length: Math.floor(a.count / n) }, (_, i) => [a.getX(i * n), a.getY(i * n), a.getZ(i * n)]); }));
  const seen = () => { const c = now().camera, r = now().renderer.domElement.getBoundingClientRect(); c.updateMatrixWorld(); return points().map(p => { const v = new THREE.Vector3(...p).project(c); return v.z < 1 && Math.abs(v.x) < 1 && Math.abs(v.y) < 1 ? [r.x + (v.x + 1) / 2 * r.width, r.y + (1 - v.y) / 2 * r.height] : null; }); };
  const apart = (a, b) => ({ points: a.filter(Boolean).length, pixels: Math.max(...a.map((p, i) => !p !== !b[i] ? 1e3 : p ? Math.hypot(p[0] - b[i][0], p[1] - b[i][1]) : 0)) });
  const to = async name => { press(name); await W(200); if (name === 'Realistic') await until(() => H.realOn() && !H.realView().asked); await W(200); };` });

let bad = 0;
const judge = (what, ok, found) => { if (!ok) bad++; console.log(JSON.stringify({ what, ok, ...found })); };
const key = (type, code, modifiers = 0) => send('Input.dispatchKeyEvent', { type, code, key: code.startsWith('Key') ? code.slice(3).toLowerCase() : code.replace(/Left$/, ''), windowsVirtualKeyCode: code.startsWith('Key') ? code.charCodeAt(3) : { ShiftLeft: 16, ControlLeft: 17, ArrowRight: 39, Space: 32 }[code], modifiers });
// Holds keys and says how far the view moved, and for how long the page saw them held.
// With two keys that is the time of both; the first one is held a little longer.
async function hold(codes, ms = 400, modifiers = 0) {
  await run(`window.__was = place(now()); window.__held = []; window.__hear = e => window.__held.push([e.type, performance.now()]); for (const t of ['keydown', 'keyup']) document.addEventListener(t, window.__hear); `);
  for (const c of codes) await key('keyDown', c, modifiers); await wait(ms); for (const c of [...codes].reverse()) await key('keyUp', c, modifiers);
  return run(`for (const t of ['keydown', 'keyup']) document.removeEventListener(t, window.__hear); await W(120); const a = window.__was, b = place(now()), d = b.at.map((x, i) => x - a.at[i]), look = a.to.map((x, i) => x - a.at[i]), l = Math.hypot(look[0], look[1]) || 1, h = window.__held;
    return { s: (h[h.length - ${codes.length}][1] - h[${codes.length - 1}][1]) / 1000, ahead: (d[0] * look[0] + d[1] * look[1]) / l, right: (d[0] * look[1] - d[1] * look[0]) / l, east: d[0], north: d[1], up: d[2], zoom: b.zoom / a.zoom, turned: Math.hypot(...b.to.map((x, i) => x - a.to[i] - d[i])) };`);
}
const near = (x, y) => Math.abs(x - y) < 0.4 + 0.05 * Math.abs(y);

try {
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('rtv.realistic', 'low'); localStorage.setItem('rtv.speed', ${SPEED});` });
  await send('Page.navigate', { url }); await wait(1000);
  // The first link takes seconds on a processor, and more than a minute while other tests run beside this one.
  await run(`await until(() => S.det.A && scene.meshes && document.getElementById('busy').hidden && [...document.querySelectorAll('button')].some(b => b.textContent === 'Realistic'), 200);`);

  // ---- one place in three views
  const switched = await run(`const out = {}, was = place(scene), rays = seen(); await to('Realistic'); out.realistic = apart(rays, seen()); await to('Rays'); out.back = apart(rays, seen());
    await to('Plan'); const plan = seen(), c = scene.ctlO.target, mid = scene.toScreen([c.x, c.y, 0]); out.middle = Math.hypot(mid.x - scene.el.clientWidth / 2, mid.y - scene.el.clientHeight / 2); await to('Rays'); out.from_plan = apart(rays, seen());
    await to('Plan'); await to('Realistic'); out.plan_to_realistic = apart(rays, seen()); await to('Plan'); out.realistic_to_plan = apart(plan, seen()); await to('Rays'); return out;`);
  for (const [k, x] of Object.entries(switched)) judge(`same place: ${k}`, k === 'middle' ? x < 2 : x.points > 20 && x.pixels < 2, k === 'middle' ? { pixels: x } : x);
  // What was moved in the plan moves the camera with it, at its old angle: a step of the plan's zoom by two halves the distance.
  const moved = await run(`const a = place(scene); await to('Plan'); scene.fly(30, 10, 0); scene.ortho.zoom *= 2; scene.ortho.updateProjectionMatrix(); await to('Rays'); const b = place(scene), v = x => x.at.map((p, i) => p - x.to[i]), p = v(a), q = v(b), len = x => Math.hypot(...x);
    const r = { angle: Math.acos(Math.min(1, p.reduce((s, x, i) => s + x * q[i], 0) / len(p) / len(q))) * 180 / Math.PI, nearer: len(p) / len(q), east: b.to[0] - a.to[0], north: b.to[1] - a.to[1] }; scene.frameLink(); return r;`);
  judge('back from a plan that was moved', moved.angle < 0.1 && Math.abs(moved.nearer - 2) < 0.02 && Math.abs(moved.east - 30) < 3 && Math.abs(moved.north - 10) < 3, moved);

  // ---- the keys
  const flat = async (what, prepare = '') => {
    if (prepare) await run(prepare);
    const w = await hold(['KeyW']), a = await hold(['KeyA']), e = await hold(['KeyE']), q = await hold(['KeyQ']), both = await hold(['KeyW', 'KeyD']), fast = await hold(['ShiftLeft', 'KeyS'], 400, 8);
    judge(`keys in ${what}`, near(w.ahead, SPEED * w.s) && near(w.right, 0) && near(w.up, 0) && w.turned < 1e-3 && near(a.right, -SPEED * a.s) && near(e.up, SPEED * e.s) && near(q.up, -SPEED * q.s) && near(both.right, SPEED * both.s / Math.SQRT2) && both.ahead > both.right - 0.4 && near(fast.ahead, -4 * SPEED * fast.s), Object.fromEntries(Object.entries({ w, a, e, q, both, fast }).map(([k, x]) => [k, [x.s, x.ahead, x.right, x.up].map(v => +v.toFixed(3))])));
  };
  await flat('Rays'); await flat('Realistic', `await to('Realistic');`); await run(`await to('Rays');`);
  // Drawn five times a second, a key covers the same way.
  await run(`window.__raf = window.requestAnimationFrame; window.requestAnimationFrame = f => setTimeout(() => f(performance.now()), 200);`);
  const slow = await hold(['KeyW'], 700); await run(`window.requestAnimationFrame = window.__raf;`);
  judge('keys at five frames a second', near(slow.ahead, SPEED * slow.s) && slow.s > 0.6, slow);
  await run(`await to('Plan');`); const n = await hold(['KeyW']), east = await hold(['KeyD']), high = await hold(['KeyE']); await run(`await to('Rays');`);
  judge('keys in Plan', near(n.north, SPEED * n.s) && near(n.east, 0) && near(east.east, SPEED * east.s) && high.zoom < 1, { n, high: high.zoom });
  await run(`document.getElementById('fId').focus();`); const typing = await hold(['KeyW', 'KeyD']); const kept = await run(`const v = document.activeElement.id; document.activeElement.blur(); return v;`);
  judge('no key while a field has the focus', kept === 'fId' && Math.hypot(typing.ahead, typing.right, typing.up) < 1e-6, {});
  const ctrl = await hold(['KeyD'], 200, 2); judge('no key together with Ctrl', Math.hypot(ctrl.ahead, ctrl.right) < 1e-6, {});
  // Space and Ctrl move once they were held for 0.2 s, or at once beside another key; a tap is no movement.
  const rise = await hold(['Space'], 700), sink = await hold(['ControlLeft'], 700, 2), slant = await hold(['KeyW', 'Space'], 500);
  judge('Space goes up and Ctrl down', near(rise.up, SPEED * (rise.s - 0.2)) && near(sink.up, -SPEED * (sink.s - 0.2)) && Math.hypot(rise.ahead, rise.right, sink.ahead, sink.right) < 1e-3 && slant.up > 0.3 * SPEED && slant.ahead > 0.3 * SPEED, { rise, sink, slant });
  await key('keyDown', 'KeyW'); await key('keyDown', 'ControlLeft', 2); await wait(300); const leave = await run(`const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented;`); await key('keyUp', 'ControlLeft'); await key('keyUp', 'KeyW');
  judge('on the way down the browser asks before the tab closes, and only then', leave && await run(`const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return !e.defaultPrevented;`), {});
  const plays = () => run(`return !!S.playing;`), at = await plays(), tap = await hold(['Space'], 60), on = await plays(); await hold(['Space'], 60);
  judge('a tap of Space plays and pauses', on !== at && await plays() === at && Math.abs(tap.up) < 1e-6, { at, on });
  const before = await run(`return S.linkId + " " + S.tick;`); await key('keyDown', 'ArrowRight'); await key('keyUp', 'ArrowRight'); judge('the arrow keys keep their meaning', await run(`await W(200); return S.linkId + " " + S.tick;`) !== before, {});
  await key('keyDown', 'ControlLeft', 2); await key('keyDown', 'ArrowRight', 2); await key('keyUp', 'ArrowRight', 2); const z = () => run(`return now().camera.position.z;`), z0 = await z(); await wait(400); const z1 = await z(); await key('keyUp', 'ControlLeft'); judge('Ctrl with an arrow moves the time and nothing else', z0 === z1, { z0, z1 });
  await flat('Export', `(await M('tabs')).setMode('export'); await W(500); press('Oblique'); await W(200);`);
  await flat('Simulation', `(await M('tabs')).setMode('simulation'); await until(() => B.scene && B.scene.framed);`);
  const lowest = await run(`const v = B.scene.view; v.fly(0, 0, -1e4); return v.persp.position.z;`); judge('nobody walks below the ground', Math.abs(lowest - 1) < 1e-6, { lowest });
} catch (e) { console.error(String(e)); bad++; }
if (errors.size) { console.error([...errors].join('\n')); bad++; }
stop(bad ? 1 : 0);
