// Checks the realistic view in a browser: after loading, and after every click on a quality or on "Follow user", the picture that
// stays while the camera rests must hold every tree in view, trunk and leaves alike. Following a user from afar, the camera must
// come down to where the crowns are in the picture.
//
//     node tests/realistic_check.mjs <address of a page of the viewer> [--gpu] [--starts 3] [--slow] [--trees] [--camera x,y,z,a,b,c]
//                                    [--road x,y,a,b] [--shots <folder>]
//
// Every start is a cold one, with the cache off. --slow: the files of the view arrive late and in another order at each start.
// --gpu: draw on the graphics card, else in software. --trees: look for every single tree in the pixels, which takes a scene in
// which none hides another (test_realistic.py makes one). --camera: a second look, from x, y, z towards a, b, c. --road: a dark
// road from x, y to a, b on a light lawn, which must be seen whole from 900 m above. Prints one JSON object per resting picture; exit
// code 1 if one is wrong.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openChrome, wait } from './chrome.mjs';

const args = process.argv.slice(2), url = args[0], flag = k => args.includes(k), value = (k, d) => flag(k) ? args[args.indexOf(k) + 1] : d;
const LEVELS = ['medium', 'high', 'low'];

// What runs in the page. It uses the page's own modules, so it sees the view that the page shows.
const IN_PAGE = `
  const THREE = await import('three'), H = await M('shape');
  const rest = async () => { await until(() => H.realOn() && !H.realView().asked); await W(300); return H.realView(); };
  const pixels = v => { const gl = v.renderer.getContext(), s = v.renderer.getDrawingBufferSize(new THREE.Vector2()), p = new Uint8Array(s.x * s.y * 4); gl.readPixels(0, 0, s.x, s.y, gl.RGBA, gl.UNSIGNED_BYTE, p); return { p, w: s.x, h: s.y }; };
  const off = (a, b, i) => Math.abs(a.p[i] - b.p[i]) + Math.abs(a.p[i + 1] - b.p[i + 1]) + Math.abs(a.p[i + 2] - b.p[i + 2]);
  // The resting picture against what belongs into it.
  const look = (v, single) => {
    const shown = pixels(v), T = v.trees, q = v.level, meshes = [...T.sets.values()].flat(), leaves = meshes.filter(m => m.material.alphaTest > 0), trunks = meshes.filter(m => !(m.material.alphaTest > 0));
    const on = (x, y, z) => { const s = new THREE.Vector3(x, y, z).project(v.camera); return s.z < 1 && Math.abs(s.x) < 0.98 && Math.abs(s.y) < 0.98 ? [(s.x + 1) / 2, (s.y + 1) / 2] : null; };
    const view = T.list.map((t, i) => ({ i, t, trunk: on(t.x, t.y, t.z + 0.45 * (t.crown.center[2] - t.crown.radii[2] - t.z)), crown: on(...t.crown.center), far: v.camera.position.distanceTo(new THREE.Vector3(...t.crown.center)) })).filter(x => (x.trunk || x.crown) && x.far < q.view);
    const held = list => { const at = new Set(); for (const m of list) for (let k = 0; k < m.count; k++) { const e = m.instanceMatrix.array; at.add(e[k * 16 + 12].toFixed(2) + ' ' + e[k * 16 + 13].toFixed(2)); } return at; }, key = t => Math.fround(t.x).toFixed(2) + ' ' + Math.fround(t.y).toFixed(2);
    const has = [held(trunks), held(leaves)], unplaced = view.filter(x => !has.every(s => s.has(key(x.t)))).length;
    v.frame(); const again = pixels(v); let wrong = 0; for (let i = 0; i < shown.p.length; i += 4) if (off(shown, again, i) > 12) wrong++;
    const out = { level: v.levelName, trees_in_view: view.length, crowns_in_view: view.filter(x => x.crown).length, unplaced, wrong_pixels: wrong, by_detail: [...T.shown] };
    if (single) {                                             // for each tree: pixels that its trunk (crown) makes, and that the resting picture had
      const without = list => { for (const m of list) m.visible = false; v.frame(); const p = pixels(v); for (const m of list) m.visible = true; return p; };
      const seen = (bare, at) => { let n = 0; const x0 = Math.round(at[0] * shown.w), y0 = Math.round(at[1] * shown.h); for (let y = Math.max(0, y0 - 3); y <= Math.min(shown.h - 1, y0 + 3); y++) for (let x = Math.max(0, x0 - 3); x <= Math.min(shown.w - 1, x0 + 3); x++) { const i = (y * shown.w + x) * 4; if (off(again, bare, i) > 8 && off(shown, again, i) <= 12) n++; } return n > 0; };
      const no = [without(trunks), without(leaves)];
      out.no_trunk = view.filter(x => x.trunk && !seen(no[0], x.trunk)).map(x => x.i); out.no_crown = view.filter(x => x.crown && !seen(no[1], x.crown)).map(x => x.i); v.frame();
    }
    return out;
  };
  // Along a dark road on a light lawn: the share of points that look as they should, on the road and on the lawn up to 200 m beside it.
  const road = (v, [x0, y0, x1, y1]) => {
    const s = pixels(v), light = (x, y) => { const p = new THREE.Vector3(x, y, 0).project(v.camera); if (Math.abs(p.x) > 0.95 || Math.abs(p.y) > 0.95 || p.z > 1) return null; const i = (Math.round((p.y + 1) / 2 * s.h) * s.w + Math.round((p.x + 1) / 2 * s.w)) * 4; return s.p[i] + s.p[i + 1] + s.p[i + 2]; };
    const n = 200, l = Math.hypot(x1 - x0, y1 - y0), line = m => Array.from({ length: n + 1 }, (_, k) => light(x0 + (x1 - x0) * k / n - (y1 - y0) / l * m, y0 + (y1 - y0) * k / n + (x1 - x0) / l * m)).filter(a => a !== null);
    const on = line(0), beside = [-200, -150, -100, -50, 50, 100, 150, 200].flatMap(line), lawn = [...beside].sort((a, b) => a - b)[beside.length >> 1];
    return { points: on.length + beside.length, whole: +((on.filter(a => a < 0.75 * lawn).length + beside.filter(a => Math.abs(a - lawn) < 0.06 * lawn).length) / (on.length + beside.length)).toFixed(3) };
  };`;

let start = 0;
const { send, run, on, errors, stop } = await openChrome({ gpu: flag('--gpu'), more: IN_PAGE });
const late = u => [...u].reduce((h, c) => (h * 31 + c.charCodeAt(0) + start * 977) >>> 0, 7) % 2500;      // ms, another order at each start
on('Fetch.requestPaused', p => setTimeout(() => send('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {}), late(p.request.url)));

let bad = 0;
const judge = async (what, found) => {
  const ok = found.trees_in_view > 0 && (what !== 'follow' || found.crowns_in_view >= found.trees_in_view / 2) && !found.unplaced && !found.wrong_pixels && !(found.no_trunk || []).length && !(found.no_crown || []).length && !(found.road && !(found.road.points > 500 && found.road.whole > 0.97)); if (!ok) bad++;
  console.log(JSON.stringify({ start, what, ok, ...found }));
  if (flag('--shots')) writeFileSync(join(value('--shots'), `${start}_${what.replace(/\W+/g, '_')}.png`), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
};
try {
  if (flag('--slow')) await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/visual/*' }] });
  const single = flag('--trees'), camera = value('--camera', null);
  for (; start < +value('--starts', 1); start++) {
    const first = LEVELS[start % 3], others = [1, 2, 3].map(k => LEVELS[(start + k) % 3]), look = `const v = await rest(); return look(v, ${single});`;
    await send('Page.navigate', { url }); await wait(1000);
    await run(`localStorage.setItem('rtv.realistic', '${first}'); const { S } = await M('state'); await until(() => S.det.A && [...document.querySelectorAll('button')].some(b => b.textContent === 'Realistic')); press('Realistic');`);
    await judge('after loading', await run(look));
    if (flag('--road')) await judge('from high', await run(`const at = [${value('--road')}], [x, y] = [(at[0] + at[2]) / 2, (at[1] + at[3]) / 2], v = await rest(); press('High'); await rest(); v.lookFrom(new THREE.Vector3(x - 400, y - 600, 900), new THREE.Vector3(x, y, 0)); await rest(); const seen = road(v, at); return { ...look(v, false), road: seen };`));
    if (camera) await judge('near', await run(`const v = await rest(), [x, y, z, a, b, c] = [${camera}]; v.lookFrom(new THREE.Vector3(x, y, z), new THREE.Vector3(a, b, c)); return look(await rest(), ${single});`));
    for (const l of others) await judge(l, await run(`press('${l[0].toUpperCase() + l.slice(1)}'); ${look}`));
    await judge('follow', await run(`press('Follow user'); const v = await rest(); return look(v, false);`));
  }
} catch (e) { console.error(String(e)); bad++; }
if (errors.size) { console.error([...errors].join('\n')); bad++; }
stop(bad ? 1 : 0);
