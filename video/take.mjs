// Taking pictures: the viewer is started on a copy of the project, a browser opens the page, and scene after scene is brought to each of its moments. How the
// page itself is arranged and when it is ready stands in page.js.
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { wait } from '../tests/chrome.mjs';
import { film } from './storyboard.mjs';
import { cameraAt, keyed, settle, steady } from './motion.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), VIEWER = dirname(HERE), WORK = join(HERE, 'work');

// ------------------------------------------------------------------------------------------- the viewer
// It works on a copy of the project, so that the export of the film stays out of the original, and it computes on the processor.
let servers = [], links = [];
export async function startViewer(beside, many = 1) {
  const root = beside('RT_PROJECTS', 'rt_projects'), from = root && join(root, film.project), projects = join(WORK, 'projects'), to = join(projects, film.project);
  if (!from || !existsSync(join(from, '.rtviewer'))) throw new Error(`no project ${film.project} in ${root || 'RT_PROJECTS'}: see "What is needed" in video/README.md`);
  const same = existsSync(join(to, 'PROVENANCE.json')) && ['PROVENANCE.json', 'job.json'].every(f => readFileSync(join(from, f)).equals(readFileSync(join(to, f))));
  if (!same) { console.log(`copying ${film.project}`); rmSync(projects, { recursive: true, force: true }); cpSync(from, to, { recursive: true, filter: f => !resolve(f).startsWith(join(resolve(from), 'exports') + '\\') && !resolve(f).startsWith(join(resolve(from), 'exports') + '/') }); }
  const engine = beside('RTV_ENGINE', 'sionna-rt-weber/src/sionna/rt/sim', 'sionna_rt_weber/src/sionna/rt/sim'), site = beside('RTV_SITE', 'campus_pku_v05');
  await Promise.all(Array.from({ length: many }, async (_, k) => {                     // one for each browser, since a viewer computes one answer after the other
  let port = 8851 + 20 * k; for (; port < 8900; port++) if (!await fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false)) break;
  const settings = join(WORK, 'settings', String(port)); rmSync(settings, { recursive: true, force: true }); mkdirSync(settings, { recursive: true });
  const env = { ...process.env, CUDA_VISIBLE_DEVICES: '-1', RTV_SETTINGS: settings, RT_PROJECTS: projects, ...(engine ? { RTV_ENGINE: engine } : {}), ...(site ? { RTV_SITE: site } : {}) };
  let said = ''; const server = spawn(process.env.RTV_PYTHON || 'python', ['-s', 'server.py', '--projects-root', projects, '--port', String(port)], { cwd: VIEWER, env, stdio: ['ignore', 'pipe', 'pipe'] }); servers[k] = { server, port };
  for (const s of [server.stdout, server.stderr]) s.on('data', d => { said = (said + d).slice(-2000); });
  for (let k = 0; ; k++) {
    if (server.exitCode !== null || k > 240) throw new Error(`the viewer did not start:\n${said}`);
    if (await fetch(`http://127.0.0.1:${port}/api/runs`).then(r => r.ok, () => false)) break; await wait(500);
  }
  })); const { port } = servers[0];
  const { runs } = await fetch(`http://127.0.0.1:${port}/api/runs`).then(r => r.json()); links = (await fetch(`http://127.0.0.1:${port}/api/run?id=${encodeURIComponent(runs[0].id)}`).then(r => r.json())).links;
  return projects;
}
// With whatever it has started.
export function stopViewer() { for (const { server } of servers.filter(Boolean)) { if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(server.pid), '/t', '/f']); else server.kill(); } }

// ------------------------------------------------------------------------------------------- taking the pictures
// Where a job is to run (server: a name and its cards), which the page remembers from earlier. The same numbers at every start wherever the page asks for a random one, as many pixels as the frame has times two in each direction, the light theme.
const early = (fine, server) => `{ let a = 1; Math.random = () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const fine = ${fine}, own = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio').get; Object.defineProperty(window, 'devicePixelRatio', { get: () => own.call(window) * fine });
  localStorage.clear(); sessionStorage.clear(); localStorage.setItem('rtv.theme', 'light'); localStorage.setItem('rtv.realistic', 'high'); ${server ? `localStorage.setItem('rtv.runs_on', '${JSON.stringify({ here: false, remote: '', ...server })}');` : ''} }`;
// The list of exports begins empty. An export is made after all other pictures were taken, because the doctor in the list of runs looks at it as well.
export const emptyExports = folder => { const e = join(folder, film.project, 'exports'); if (existsSync(e)) for (const f of readdirSync(e)) rmSync(join(e, f), { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); };
// j: a view of the storyboard as make.mjs counts it; numbers: which of its pictures are missing; folder: where the projects are; b: the browser; shrink: 2 for a preview.
// Beside every picture stands what it told: where its named points lie, and its numbers.
export async function take(j, numbers, folder, b, { fps, shrink, lane = 0 }) {
  const { port } = servers[lane % servers.length];
  const v = j.view, { send, run, errors } = b, [w, h] = v.size, parts = Object.values(v.parts), from = Date.now(), secondOf = k => (j.first + k) / fps - j.start;
  if (w % v.zoom || h % v.zoom) throw new Error(`zoom ${v.zoom} does not divide ${w} x ${h} evenly`);
  if (!b.ready) { b.ready = true; await send('Browser.setDownloadBehavior', { behavior: 'deny' }); }
  if (b.early) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: b.early }); b.early = (await send('Page.addScriptToEvaluateOnNewDocument', { source: early(shrink > 1 ? 1 : 2, v.server) })).identifier;
  if (v.exports) emptyExports(folder);
  await send('Emulation.setDefaultBackgroundColorOverride', { color: v.clear ? { r: 0, g: 0, b: 0, a: 0 } : { r: 255, g: 255, b: 255, a: 1 } }); await send('Emulation.setDeviceMetricsOverride', { width: w / v.zoom, height: h / v.zoom, deviceScaleFactor: v.zoom / shrink, mobile: false });
  const first = Math.round(steady(v.time, secondOf(Math.min(...numbers)))), link = v.link && links.find(l => l.station === v.link[0] && l.ue === v.link[1]).id;
  await send('Page.navigate', { url: `http://localhost:${port}/?${[v.page === 'explore' ? '' : `view=${v.page}`, link === undefined ? '' : `link=${link}`, `tick=${first}`].filter(Boolean).join('&')}` }); await wait(1200);
  for (let k = 0; !await run(`return !!document.querySelector('script[type=module]') && document.readyState === 'complete'`).catch(() => false); k++) { if (k > 60) throw new Error('the page does not load'); await wait(250); }
  await run(readFileSync(join(HERE, 'page.js'), 'utf8')); if (v.search) await run(readFileSync(join(HERE, 'search.js'), 'utf8'));
  const recorded = v.recorded ? { run: JSON.parse(readFileSync(join(HERE, v.recorded), 'utf8')).projects[0] } : null, exported = v.exported ? JSON.parse(readFileSync(join(HERE, v.exported), 'utf8')) : null, placesAt = u => parts.map(p => keyed(p.place, u));
  await run(`await film.prepare(${JSON.stringify({ view: v, places: placesAt(secondOf(numbers[0])), viewer: film.viewer, folder, recorded, exported })})`);
  mkdirSync(j.folder, { recursive: true });
  const mouse = (type, [x, y], down) => send('Input.dispatchMouseEvent', { type, x, y, button: down ? 'left' : 'none', buttons: down && type !== 'mouseReleased' ? 1 : 0, clickCount: down ? 1 : 0 }), find = async t => run(`return await film.find(${JSON.stringify(t)})`);
  const steps = (v.do || []).map(a => ({ ...a, target: a.click || a.type || a.drag })), last = Math.max(...numbers), want = new Set(numbers);
  // What is to be seen at a second of the scene.
  const seenAt = t => {
    const camera = v.camera && { ...cameraAt(v.camera, t), along: !!v.along };
    return { t, tick: steady(v.time, t), camera, places: placesAt(t), shown: parts.map(p => keyed(p.shown ?? 1, t)), windows: Object.fromEntries(Object.entries(v.parts).filter(([, p]) => p.window).map(([n, p]) => [n, keyed(p.window, t)])), grow: keyed(v.grow ?? 1, t), raysShown: keyed(v.raysShown ?? 1, t), wave: keyed(v.wave ?? 1e6, t), lobe: keyed(v.lobe?.grow ?? 1, t), clip: keyed(v.clip ?? 14, t), under: keyed(v.under?.[2] ?? 0, t), cut: v.open && keyed(v.open, t), share: v.share && steady(v.share, t), panel: keyed(v.street?.panel ?? 0, t) };
  };
  let drawn = -1;
  for (let k = 0; k <= last; k++) {
    const t = secondOf(k); let changed = false;
    if (drawn !== k - 1 && steps.some(a => !a.over && t >= a.at - 1e-6)) { await run(`await film.frame(${JSON.stringify(seenAt(t))})`); drawn = k; }           // where pictures are left out, the page still has to be where it is clicked
    for (const a of steps) {                                            // what is clicked, typed or dragged until now, with the real mouse of the browser
      if (a.over || t < a.at - 1e-6) continue;
      if (!a.begun) { a.begun = true; a.start = await find(a.target); await mouse('mouseMoved', a.start); if (a.drag) { a.goal = await find(a.to); await mouse('mousePressed', a.start, true); } }
      if (a.drag) {
        if (a.target.startsWith('map: ')) { await run(`await film.frame(${JSON.stringify(seenAt(t))})`); a.goal = await find(a.to); }      // the camera goes on meanwhile, and the place on the ground with it
        const u = settle((t - a.at) / a.for), p = a.start.map((q, i) => q + u * (a.goal[i] - q)), over = t >= a.at + a.for - 1e-6; a.now = p;
        await mouse('mouseMoved', p, true); if (over) await mouse('mouseReleased', p, true);
        changed = true; if (!over) continue; a.end = p;
      } else {
        await mouse('mousePressed', a.start, true); await mouse('mouseReleased', a.start, true); a.end = a.start;
        if (a.type) { await run(`document.activeElement.select()`); await send('Input.insertText', { text: String(a.text) }); await run(`document.activeElement.blur()`); }
      }
      a.over = true; changed = false; if (!a.last) await run(`await film.rest()`);
    }
    if (!want.has(k)) continue;
    if (changed) await run(`await film.rest()`);
    const told = await run(`return await film.frame(${JSON.stringify(seenAt(t))})`); drawn = k; told.steps = []; for (const a of steps) { const p = a.end || a.now || await find(a.target).catch(() => null); told.steps.push(p && p.map(x => x * v.zoom)); }
    const png = Buffer.from((await send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true })).data, 'base64'), tmp = join(j.folder, 'part.tmp');
    writeFileSync(j.told(k), JSON.stringify(told)); writeFileSync(tmp, png); renameSync(tmp, j.file(k)); want.delete(k); const n = numbers.length - want.size; if (want.size && n % 48 === 0) console.log(`  ${j.name}: ${n} of ${numbers.length}, ${Math.round((Date.now() - from) / 1000)} s`);
  }
  if (errors.size) { console.error([...errors].join('\n')); errors.clear(); }
  console.log(`${j.name}: ${numbers.length} pictures in ${Math.round((Date.now() - from) / 1000)} s`);
}
