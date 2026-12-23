// Checks users inside buildings in a browser: step 3 of Simulation from a click on a building to a user on its floor, that no figure of an earlier
// choice stands there while the engine counts, and that a building is cut open above the chosen floor and nowhere else.
//
//     node tests/users_check.mjs <address of a page of the viewer> [--gpu] [--shots <folder>]
//
// The viewer needs the site that test_bench.py makes, with "Hall / west" and "Hall / east", and a run with a realistic view (test_realistic.py).
// Prints one JSON object per check; exit code 1 if one is wrong.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openChrome, wait } from './chrome.mjs';

const args = process.argv.slice(2), url = args[0], shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;
const { send, run, errors, stop } = await openChrome({ gpu: args.includes('--gpu'), more: `
  const THREE = await import('three'), { B, openStep, redraw, changed } = await M('bench'), { S, scene } = await M('state'), H = await M('shape'), $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const colour = (canvas, x, y) => { const c = document.createElement('canvas'); c.width = canvas.width; c.height = canvas.height; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(canvas, 0, 0); return [...g.getImageData(Math.round(x), Math.round(y), 1, 1).data].slice(0, 3); };
  const apart = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
  const pick = (el, v) => { el.value = v; el.dispatchEvent(new Event('change')); };
  const onMap = p => { const r = $('#benchScene').getBoundingClientRect(), q = B.scene.view.toScreen(p); return [r.x + q.x, r.y + q.y]; };` });
let bad = 0;
const judge = async (what, script) => {
  let found; try { found = typeof script === 'string' ? await run(script) : script; } catch (e) { found = { ok: false, error: String(e) }; }
  if (!found.ok) bad++; console.log(JSON.stringify({ what, ...found }));
  if (shots) writeFileSync(join(shots, `${what.replace(/\W+/g, '_')}.png`), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
};
const click = async ([x, y]) => { for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); await wait(150); };

// ---- step 3 of a still scene
await send('Page.navigate', { url: url + '?view=simulation' }); await wait(800);
await judge('a building is opened by a click on it', `await until(() => $('.bn-big'), 40); press('Still scene'); await W(200); openStep('users'); press('Placed by hand'); await W(200); B.scene.setAdding(null); B.scene.lookAt(B.options.buildings[0]); await W(300); return { ok: B.house === null && !$('.us-house') };`);
await click(await run(`return onMap([320, -10, 12]);`));
await judge('its card shows the floors', `const s = $('.us-house select'); return { ok: B.house && B.house.name === 'Hall / west' && s.options.length === 4 && s.options[0].textContent === 'ground floor' && $$('.fp-wall').length > 4, house: B.house };`);
await run(`pick($('.us-house select'), '3'); await W(150);`);
await judge('the part that ends below a floor is no part of it', `return { ok: $$('.fp-floor').length === 1 && $$('.fp-lower').length > 0 && B.scene.view.house.at.floor === 3 };`);
await click(await run(`const s = $('.fp'); s.scrollIntoView({ block: 'center' }); const r = s.getBoundingClientRect(); return [r.x + r.width * 0.3, r.y + r.height * 0.4];`));
await judge('no old figure stands there while the engine counts', `const say = $('.bn-takes').innerText, old = $('.bn-side .old'); return { ok: say.includes('Counting') && !!old && !B.current(), say };`);
await judge('a click on the plan puts a user there, and waves may enter', `const p = B.draft.points[0]; await until(() => B.current(), 30); const d = B.draft; return { ok: d.points.length === 1 && p.building === 'Hall / west' && p.floor === 3 && d.open && !$('.bn-side .old') && B.told.problems.length === 0 && B.told.indoors.length === 1 && $('.us-list').innerText.includes('3rd floor of Hall / west') && $('.us-list').innerText.includes('-loss walls'), p, text: $('.us-list').innerText, problems: B.told.problems };`);
await click(await run(`B.scene.frame(); B.scene.lookAt(B.options.buildings[0]); await W(300); return onMap([330, 0, 6]);`));
await judge('so does a click on the floor in the map', `await until(() => B.current(), 30); const p = B.draft.points[1]; return { ok: !!p && p.floor === 3 && Math.hypot(p.at[0] - 330, p.at[1]) < 1, p };`);
await judge('the kind of one building is chosen in its card', `press('high loss'); await until(() => B.current(), 30); const kinds = Object.fromEntries(B.told.buildings.map(b => [b.name, b.walls])); return { ok: kinds['Hall / west'] === 'high_loss' && B.draft.job().buildings.walls['Hall / west'] === 'high_loss' && $('.fp').classList.contains('high_loss'), kinds };`);
await judge('buildings have the colour of their walls in this step only', `const has = () => B.scene.view.groups.kinds.children.length; const here = has(); openStep('stations'); await W(100); const there = has(), cut = B.scene.view.house.at; openStep('users'); await W(100); return { ok: here === 1 && there === 0 && cut === null && B.scene.view.house.at !== null };`);
await judge('the switch closes the building', `$('.bn-scene .inside').click(); await W(100); const shut = B.scene.view.house.at; $('.bn-scene .inside').click(); await W(100); return { ok: shut === null && B.scene.view.house.at !== null };`);
await judge('step 7 says who is inside', `openStep('run'); await until(() => B.current(), 30); const t = $('.bn-words').innerText; openStep('users'); return { ok: t.includes('2 inside buildings') && t.includes('1 chosen by hand'), text: t };`);
// ---- a moving world
await judge('whoever is added waits for a new world', `openStep('scene'); press('Moving world'); await W(300); openStep('users'); await until(() => B.motion && B.current(), 30); (await M('benchusers')).openHouse('Hall / east', 2, true); await W(300); return { ok: !!$('.fp.pick') && !$('.us-name') };`);
await click(await run(`const s = $('.fp'); s.scrollIntoView({ block: 'center' }); const r = s.getBoundingClientRect(); return [r.x + r.width * 0.5, r.y + r.height * 0.4];`));
await judge('they are listed with a name for the world', `const m = B.draft.more; return { ok: m.length === 1 && m[0].building === 'Hall / east' && m[0].floor === 2 && m[0].carries_ue && $('.us-name').value === 'w_2' && $$('.bh.user.fresh').length === 1 && B.draft.settings.world.id === 'w', more: m };`);
await judge('a car may be faster than usual, up to what the engine allows', `const U = await M('benchusers'), car = B.options.cars[0], speed = () => [...$$('.bn-step.on .row, .bn-step.on div')].find(r => r.firstChild && r.firstChild.textContent === 'In a car').querySelector('input'), say = () => $('.bn-step.on').innerText, put = kmh => { const i = speed(); i.value = kmh; i.dispatchEvent(new Event('change')); U.placeCar([500, 50, 0]); return B.draft.more.pop(); };
  openStep('users'); const first = +speed().value, usual = put(first), calm = say(), quick = put(45), told = say(), most = put(500); redraw();
  return { ok: car.speed_limit_kmh === 20 && first === 20 && !('speed_limit_kmh' in usual) && quick.speed_limit_kmh === 45 && Math.abs(quick.speed_mps * 3.6 - 45) < 1e-9 && most.speed_limit_kmh === car.max_speed_limit_kmh && !calm.includes('step 6') && told.includes('up to 60') && told.includes('launch rays every 5 ms') && B.draft.more.length === 1, first, usual, quick, most };`);
await judge('a refusal of the engine is said', `press('Make this world'); await until(() => $('.bn-step.on .note.warn'), 30); const t = $('.bn-step.on .note.warn').innerText; return { ok: t.includes('description') && B.draft.more.length === 1, text: t };`);

// ---- the cut, in the plain scene: a house of the engine's (house1), another one, and a wall of the rest of the scene, each 12 m high
await judge('only the chosen house is cut', `(await M('tabs')).setMode('explore'); await until(() => S.resp.A && $('#busy').hidden, 200);
  const box = (x, y) => { const p = [0, 1].flatMap(i => [0, 1].flatMap(j => [0, 1].map(k => [x + 20 * i, y + 20 * j, 12 * k].join(' ')))), f = [[0, 1, 3], [0, 3, 2], [4, 6, 7], [4, 7, 5], [0, 4, 5], [0, 5, 1], [2, 3, 7], [2, 7, 6], [1, 5, 7], [1, 7, 3]];
    return URL.createObjectURL(new Blob(['ply\\nformat ascii 1.0\\nelement vertex 8\\nproperty float x\\nproperty float y\\nproperty float z\\nelement face ' + f.length + '\\nproperty list uchar int vertex_indices\\nend_header\\n' + p.join('\\n') + '\\n' + f.map(t => '3 ' + t.join(' ')).join('\\n') + '\\n'])); };
  scene.setOpts({ link: false }); scene.setOpacity(1); await scene.loadScene([{ url: box(1000, 0), key: 'brick_wall-house0' }, { url: box(1040, 0), key: 'brick_wall-house1' }, { url: box(1080, 0), key: 'brick_wall' }, { url: box(1040.5, 21), key: 'brick_wall-house0' }]);
  const at = new THREE.Vector3(1050, 10, 0); scene.lookFrom(new THREE.Vector3(1050, 0, 120), at);
  const see = async () => { await W(120); scene._render(); const k = scene.renderer.domElement.width / scene.el.clientWidth; return [[1010, 10], [1050, 10], [1090, 10], [1050, 21.5]].map(([x, y]) => { const q = scene.toScreen([x, y, 12]); return colour(scene.renderer.domElement, q.x * k, q.y * k); }); };
  const before = await see(); scene.setHouse({ name: 'h', boxes: [[1040, 1060, 0, 20, 12]], storey_m: 3, walls: 'low_loss', floor: 2, piece: 1 }); const cut = await see(); scene.setHouse(null); const after = await see();
  const moved = before.map((c, i) => apart(c, cut[i])); return { ok: moved[1] > 4 && !moved[0] && !moved[2] && !moved[3] && before.every((c, i) => !apart(c, after[i])), moved, before, cut };`);
await judge('the clip acts on the others and not on the open house', `const h = { name: 'h', boxes: [[1040, 1060, 0, 20, 12]], storey_m: 3, walls: 'low_loss', floor: 3, piece: 1 }, wall = async () => { await W(120); scene._render(); const k = scene.renderer.domElement.width / scene.el.clientWidth; return [[1050, 7.5], [1090, 11.5]].map(([x, z]) => { const q = scene.toScreen([x, 0, z]); return colour(scene.renderer.domElement, q.x * k, q.y * k); }); };
  scene.lookFrom(new THREE.Vector3(1070, -90, 25), new THREE.Vector3(1070, 0, 6)); scene.setHouse(h); const whole = await wall(); scene.setClip(5); const low = await wall(); scene.setClip(14); scene.setHouse(null); return { ok: !apart(whole[0], low[0]) && apart(whole[1], low[1]) > 4, whole, low };`);
// ---- and in the realistic view: the house of the park, from above. Its floor is seen, lit through the open roof, and closing it brings the old picture back.
await judge('the realistic house is opened and closed again', `press('Realistic'); await until(() => H.realOn() && !H.realView().asked, 60); const v = H.realView(); v.lookFrom(new THREE.Vector3(-325, -25, 45), new THREE.Vector3(-325, 0, 3));
  const see = async z => { v.frame(); const s = v.renderer.domElement, p = new THREE.Vector3(-325, 0, z).project(v.camera), c = colour(s, (p.x + 1) / 2 * s.width, (1 - p.y) / 2 * s.height); return c; };
  const b = { name: 'park', boxes: [[-340, -310, -15, 15, 15]], storey_m: 3, walls: 'high_loss', floor: 2 }, roof = await see(3); v.setHouse(b); await W(300); const floor = await see(3), casts = v.sun.shadow.map; v.house.group.visible = false; const bare = await see(3); v.house.group.visible = true; v.setHouse(null); await W(300); const again = await see(3);
  return { ok: apart(roof, floor) > 12 && apart(floor, bare) > 12 && floor[0] > 90 && apart(roof, again) <= 2, roof, floor, bare, again };`);
if (errors.size) { console.error([...errors].join('\n')); bad++; }
stop(bad ? 1 : 0);
