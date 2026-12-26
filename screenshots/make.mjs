// Takes the pictures of the documents from a running viewer.
//
//     node screenshots/make.mjs <address of the viewer> [name ...] [--runs <file>] [--software]
//
// The viewer shows the example of the release (demo_200ms or demo) and has the campus as its site. It draws on the graphics card, or on
// the processor with --software.
// --runs: the answer of `sim status --json` on a server while a run is at work, for the picture of the list of runs. The server is called
// my_server in it, and its folders lie below ~.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openChrome, wait } from '../tests/chrome.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), args = process.argv.slice(2), at = args.indexOf('--runs'), told = at < 0 ? null : JSON.parse(readFileSync(args.splice(at, 2)[1], 'utf8'));
const soft = args.includes('--software'), [url, ...only] = args.filter(a => a !== '--software');
const home = x => typeof x === 'string' ? x.replace(/\/(home|Users)\/[^/\s]+(\/[^\s]*)?\/projects\//g, '~/rt_projects/') : Array.isArray(x) ? x.map(home) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, home(v)])) : x;

const { send, run, errors, stop } = await openChrome({ gpu: !soft, more: `
  const { S, scene } = await M('state'), X = await M('shape'), { B, openStep, changed, redraw } = await M('bench'), Q = await M('request'), L = await M('links'), $ = s => document.querySelector(s);
  const calm = async () => { await until(() => S.resp.A && !S.pending); await W(500); }, show = async (link, tick) => { await until(() => S.resp.A); L.selectLink(link); if (tick !== undefined) (await M('timeline')).setTick(tick); await W(300); await calm(); };
  // The link between a station and a user, the camera [m] from the user, and what it looks at.
  const link = (station, ue) => S.det.A.links.find(l => l.station === station && l.ue === ue).id, user = () => S.resp.A.link.position;
  const look = (from, to = [0, 0, 0]) => { const u = user(); scene.ctlP.target.set(u[0] + to[0], u[1] + to[1], u[2] + to[2]); scene.persp.position.set(u[0] + from[0], u[1] + from[1], u[2] + from[2]); scene.ctlP.update(); };
  // From the side of the link, over its middle: out and up are shares of its length.
  const across = (out, up, along = 0) => { const u = user(), p = S.det.A.stations.find(x => x.name === S.resp.A.link.station).position, m = u.map((v, i) => (v + p[i]) / 2), d = [p[0] - u[0], p[1] - u[1]], l = Math.hypot(...d); scene.ctlP.target.set(m[0], m[1], m[2]); scene.persp.position.set(m[0] - out * d[1] + along * d[0], m[1] + out * d[0] + along * d[1], m[2] + up * l); scene.ctlP.update(); };
  const high = px => { $('#sceneWrap').style.height = px + 'px'; };
  // The list of runs names the folder of the projects: in the pictures it is ~/rt_projects.
  const start = async () => { const get = B.ctx.getJson; B.ctx.getJson = async (u, ...a) => { const r = await get(u, ...a); if (u === '/api/sim/runs') for (const c of r.computers) c.computer.projects = '~/rt_projects'; return r; };
    await until(() => $('.bn-big'), 30); await until(() => B.motion && B.current && B.current(), 30); await until(() => $('.fo-where .mini') && $('.fo-where .mini').textContent === '~/rt_projects', 30); };` });
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });

const PICTURES = {
  explore: ['', `await show(link('J', 2)); high(460); await W(200); across(-0.75, 0.95); await W(600);`],
  compare: ['', `await show(link('S', 0)); const R = await M('reference'); R.saveRef(); await W(400); await calm(); S.settings.filters.classes = ['los', 'specular', 'diffraction']; S.cmp = 'side'; R.renderRefChip(); R.applyCompare(); Q.refresh(); await until(() => S.resp.B && !S.pending); high(420); across(0.8, 1.35); await W(900);`],
  polarisation: ['', `await show(link('J', 1)); S.settings.draw.n = 300; Q.refresh(); await W(300); await calm(); const P = await M('polar'), A = S.resp.A.resolved, rad = a => a.map(x => x * Math.PI / 180), found = [];
    for (const r of S.resp.A.paths.rays) { const t = A.traced[r.pass], E = P.arrivingFields(r, { tx: t.tx, txOrientation: t.tx_orientation }, A.bs_array, rad(A.bs_orientation_deg), A.wavelength_m)[0], e = P.ellipse(E, r.kr); if (r.depth > 0) found.push([r, e.axialRatioDb]); }
    found.sort((a, b) => b[0].rel_db - a[0].rel_db); const [best] = found.find(([, r]) => r > 1.5 && r < 20) || found[0]; L.selectPath(best); const k = best.kr; high(460); look([-5 * k[0] - 5 * k[1], -5 * k[1] + 5 * k[0], 4], [2 * k[0], 2 * k[1], 2 * k[2]]); await W(500); $('#right').scrollTop = 520; await W(300);`],
  designer: ['', `await show(link('J', 1), 3210); high(460); across(-0.75, 0.95); const Z = await M('designer'), press_ = t => [...document.querySelectorAll('#designer button')].find(b => b.textContent === t).click(); localStorage.setItem('rtv.antenna.gain', 'all'); await Z.openDesigner('station');
    $('.dn-group .toggle').click(); document.querySelectorAll('.dn-st .toggle')[1].click(); await W(100); press_('8 × 8 ±45°, 32 ports'); await until(() => /downtilt/.test(document.querySelector('.dn-side').textContent)); const tilt = [...document.querySelectorAll('#designer .prow')].find(r => /downtilt/.test(r.textContent)).querySelector('input'); tilt.value = 8; tilt.onchange(); await W(700); press_('Apply'); await calm(); await W(400);`],
  realistic: ['', `await show(link('J', 1)); high(640); X.setShape('real'); X.shapePills(); await until(() => X.realOn() && !X.realView().asked); const v = X.realView(); v.setLevel('high'); v.levelName = 'high'; X.locateInReal(); await W(6000);`],
  indoors: ['', `await show(link('J', 4)); high(460); across(-0.55, 0.85); await W(700);`],
  export: ['?view=export', `await until(() => $('#exRight .card')); await W(5000);`],
  simulation: ['?view=simulation', `await start(); openStep('stations', 'J'); const s = B.draft.station('J'); s.position = [s.position[0] - 6, s.position[1] + 4, s.position[2]]; s.azimuth_deg = 35; changed(); redraw(); await until(() => B.current(), 30); await W(800);`],
  users: ['?view=simulation', `await start(); openStep('users'); const U = await M('benchusers'), [u] = B.options.worlds.find(w => w.id === B.draft.world.id).inside, a = B.motion.users.find(x => x.id === u); U.openHouse(B.told.indoors[0].building, B.told.indoors[0].floor, true); await until(() => B.current(), 30); await W(900); $('.us-house').scrollIntoView({ block: 'center' }); await W(300);`],
  runs: ['?view=simulation', `const told = ${JSON.stringify(home(told))}; await start(); const get = B.ctx.getJson, here = async u => { const c = (await get(u)).computers[0]; return { ...c, computer: { ...c.computer, projects: '~/rt_projects' }, error: null }; }; B.ctx.getJson = async (u, ...a) => u !== '/api/sim/runs' ? get(u, ...a) : { tasks: [], computers: [await here(u), { computer: { here: false, alias: 'my_server', projects: '~/rt_projects', remote: '' }, name: 'my_server', engine: 'x', projects: told.projects, age_s: 1, error: null, asking: false }] };
    B.ctx.postJson = async (u, b) => u.includes('doctor') ? { verdict: told.projects[0].verdict, headline: told.projects[0].headline, points: told.projects[0].points, next: told.projects[0].next } : {}; const mine = () => [...document.querySelectorAll('.fo-head')].filter(x => x.textContent.includes(told.projects[0].name)).pop(); await until(() => document.body.innerText.includes('my_server') && mine(), 30); mine().click(); await W(2500);`],
};
let bad = 0;
await send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.clear(); sessionStorage.clear();` });
for (const [name, [query, script]] of Object.entries(PICTURES)) {
  if (only.length ? !only.includes(name) : name === 'runs' && !told) continue;
  try {
    await send('Page.navigate', { url: url + query }); await wait(1200); await run(`await until(() => S.det.A);`); await run(script);
    writeFileSync(join(HERE, `${name}.png`), Buffer.from((await send('Page.captureScreenshot')).data, 'base64')); console.log(`${name}.png`);
  } catch (e) { bad++; console.error(`${name}: ${e.message}`); }
}
if (errors.size) { console.error([...errors].join('\n')); bad++; }
stop(bad ? 1 : 0);
