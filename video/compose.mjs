// From the pictures of the program to the film: for every frame, which pictures are seen where and what is written and drawn over them (stage.html draws it), and at the
// end the file.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { keyed, pointerOf, settle } from './motion.mjs';
import { underFilm, writeSound } from './sound.mjs';

const FADE = 0.45;                                                       // seconds in which pictures and words come and go
// The film, and what is made beside it from the same frames when make.mjs is asked for it. kbit: steered by size; crf: by quality, 18 being the largest at which leaves and thin rays look like the
// frames themselves; sound: kbit/s of the sound, none without it.
const FILES = { film: { kbit: 3600, sound: 160 }, best: { crf: 16, sound: 160 }, small: { kbit: 700, width: 1280, sound: 64 }, silent: { kbit: 3600 } };
const NAMES = { los: 'Line of sight', specular: 'Reflection', diffraction: 'Diffraction', diffuse: 'Diffuse' };
const ffmpeg = (...a) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...a.map(String)], { stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 1 << 28 });

// ------------------------------------------------------------------------------------------- what a frame shows
const come = (t, { from = 0, to = 1e9, fade = FADE }) => Math.min(settle((t - from) / fade), settle((to - t) / fade));
const minus = v => String(v).replace('-', '\u2212');
// What a user receives with an antenna compared with the first one, in dB: the mean power over half a second of the run around the moment shown, so that the number moves slowly.
const MEAN_MS = 500, kept = new Map(), factsOf = f => { if (!kept.has(f)) kept.set(f, existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')).facts : null); return kept.get(f); };
const near = (j, tick) => Array.from({ length: j.count }, (_, k) => factsOf(j.told(k))).filter(f => f && Math.abs(f.tick - tick) <= MEAN_MS / 2), sum = (list, of) => list.reduce((n, f) => n + of(f), 0);
const meanMore = (j, tick) => { const all = near(j, tick); return 10 * Math.log10(sum(all, f => f.got) / sum(all, f => f.first)); };
// How fast the user moves, in m/s with one decimal, as the mean over the same time.
const meanSpeed = (j, tick) => { const all = near(j, tick), v = sum(all, f => f.speed) / all.length; return v < 0.05 ? '0' : v.toFixed(1); };
export function frameOf(n, { jobs, scenes, fps, film, keep }) {
  const t = n / fps, views = [], at = new Map();
  for (const j of jobs) {
    const v = j.view, u = t - j.start, k = j.still ? 0 : n - j.first; if (k < 0 || !j.still && k >= j.count || u < v.from - 1e-6 || u >= v.to - 1e-6) continue;
    const place = keyed(v.place, u), window = v.window ? keyed(v.window, u) : place, told = JSON.parse(readFileSync(j.told(k), 'utf8'));
    const opacity = come(u, { from: v.from, to: v.to, fade: v.fade ?? FADE }) * (1 - keyed(v.pale ?? 0, u)); at.set(j.name, { place, told, size: v.size, u, job: j });
    views.push({ id: j.name, src: `/frames/${j.file(k).slice(keep.length + 1).replaceAll('\\', '/')}`, place, window, edges: v.edges ? keyed(v.edges, u) : [0, 0, 0, 0], opacity, blur: keyed(v.blur ?? 0, u), level: v.level || 0 });
  }
  views.sort((a, b) => a.level - b.level);
  const point = ([name, p]) => { if (typeof name === 'number') return [name, p]; const v = at.get(name), q = v && v.told.points[p]; if (!q) return null; return [v.place[0] + q[0] / v.size[0] * v.place[2], v.place[1] + q[1] / v.size[1] * v.place[3]]; };
  const fill = (text, name) => text && text.replace(/\{(\w+)\}/g, (_, k) => { const f = (at.get(name) || { told: { facts: {} } }).told.facts; return k === 'gain' ? f.gain == null ? '' : minus(f.gain.toFixed(0)) : k === 'more' ? (m => `${m >= 0.5 ? '+' : ''}${minus(Math.round(m) || 0)}`)(meanMore(at.get(name).job, f.tick)) : k === 'speed' ? meanSpeed(at.get(name).job, f.tick) : k === 'sight' ? f.sight ? 'in sight' : 'blocked' : k === 'tick' ? String(f.tick) : f[k] ?? ''; });
  // The place of a thing in the middle of the time of its label: a label that is to stand still is put beside that one, and only its line follows.
  const placeOnce = (g, s) => { const v = at.get(g.on[0]), j = v.job, mid = Math.round((s.start + (g.from + g.to) / 2) * fps) - j.first, k = [mid, mid + 1, mid - 1].find(x => existsSync(j.told(x))), q = k !== undefined && JSON.parse(readFileSync(j.told(k), 'utf8')).points[g.on[1]]; return q && [v.place[0] + q[0] / v.size[0] * v.place[2], v.place[1] + q[1] / v.size[1] * v.place[3]]; };
  const marks = [];
  for (const s of scenes) for (const g of s.guides || []) {
    const u = t - s.start; if (u < g.from || u > g.to) continue; const opacity = come(u, g), grow = settle((u - g.from) / 0.6); if (opacity <= 0) continue;
    if (g.spot) { const v = at.get(g.spot[0]), all = v && v.told.areas ? g.spot[1].map(n => v.told.areas[n]).filter(Boolean) : []; if (all.length) marks.push({ type: 'spot', dim: g.dim ?? 0.4, shapes: all.map(a => a.map(q => [v.place[0] + q[0] / v.size[0] * v.place[2], v.place[1] + q[1] / v.size[1] * v.place[3]])), src: views.find(x => x.id === g.spot[0]).src, place: v.place, soft: g.soft ?? 14, opacity }); }
    else if (g.join) { const p = g.join.map(point); if (p[0] && p[1]) marks.push({ type: 'line', points: g.by ? [p[0], g.by, [p[1][0], g.by[1]], p[1]] : p, kind: g.kind, quiet: g.quiet, dash: g.dash, opacity, grow }); }
    else if (g.ring) { const p = point(g.ring); if (p) marks.push({ type: 'ring', at: p, r: (g.r || 14) * (1.5 - 0.5 * grow), kind: g.kind, opacity }); }
    else if (g.key) marks.push({ type: 'key', items: g.key.map(k => [k, NAMES[k]]), at: [24, film.size[1] - 22], bottom: true, plate: true, opacity });
    else if (g.clock) { const v = at.get(g.clock); if (v) marks.push({ type: 'clock', text: `t = ${v.told.facts.tick} ms`, at: [film.size[0] - 24, film.size[1] - 22], right: true, bottom: true, plate: true, opacity }); }
    else if (g.say) marks.push({ type: 'say', text: g.say, line: g.line, links: g.links, at: g.at, middle: g.middle, style: g.style, plate: g.plate ?? !g.style, opacity });
    else if (g.label !== undefined) { const to = g.on && point(g.on), base = to && !g.at ? (g.still && placeOnce(g, s) || to).map((v, i) => v + g.off[i]) : g.at; if (base) marks.push({ type: 'label', text: fill(g.label, g.of), value: fill(g.value, g.of), number: g.number, under: [g.under ?? []].flat().map(x => fill(x, g.of)), at: base, right: g.right, middle: g.middle, bottom: g.bottom, style: g.style, to: g.line === false ? null : to, grow, kind: g.kind, plate: g.plate !== false, opacity }); }
  }
  for (const s of scenes) {                                              // what is done in a scene lies in several of its pictures; one pointer goes to all of it
    const u = t - s.start, steps = jobs.filter(j => j.start === s.start && j.view.do).flatMap(j => { const k = Math.max(0, Math.min(j.count - 1, n - j.first)), v = j.view, place = keyed(v.place, u); if (!existsSync(j.told(k))) return []; const told = JSON.parse(readFileSync(j.told(k), 'utf8')); return v.do.map((d, i) => ({ at: d.at, for: d.for, place: told.steps[i] && told.steps[i].map((x, c) => place[c] + x / v.size[c] * place[c + 2]) })).filter(d => d.place); }).sort((a, b) => a.at - b.at);
    const p = steps.length && u >= 0 && u < s.length ? pointerOf(steps, u) : null; if (p && p.opacity > 0) marks.push({ type: 'pointer', ...p });
  }
  return { size: film.size, views, marks };
}

// ------------------------------------------------------------------------------------------- the frames of the film
const TYPE = { '.html': 'text/html', '.png': 'image/png', '.woff2': 'font/woff2' };
export async function openStage({ work, here, fonts }) {
  const server = createServer((q, r) => { const p = decodeURIComponent(q.url.split('?')[0]), f = p.startsWith('/fonts/') ? join(fonts, p.slice(7)) : p.startsWith('/frames/') ? join(work, 'frames', p.slice(8)) : join(here, 'stage.html'); if (p.includes('..') || !existsSync(f)) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'Content-Type': TYPE[extname(f)] || 'application/octet-stream' }); r.end(readFileSync(f)); });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); return { url: `http://127.0.0.1:${server.address().port}/stage.html`, close: () => server.close() };
}
const sha = x => createHash('sha256').update(x).digest('hex').slice(0, 16);
// Frames that were put together before in the same way are kept, each under a name made from what is in it and when its pictures were taken.
export async function put(numbers, o) {
  const { film, shrink, work, here, chrome } = o, style = sha(readFileSync(join(here, 'stage.html'))), folder = join(work, 'film'), stage = await openStage(o); mkdirSync(folder, { recursive: true });
  const frames = numbers.map(n => { const f = { ...frameOf(n, { ...o, keep: join(work, 'frames') }), shrink }, taken = f.views.map(v => statSync(join(work, v.src)).mtimeMs); return { f, file: join(folder, `${sha(style + JSON.stringify([f, taken]))}.png`) }; }), queue = frames.filter((x, i) => !existsSync(x.file) && frames.findIndex(y => y.file === x.file) === i);
  await Promise.all([0, 1].slice(0, Math.min(2, Math.ceil(queue.length / 4))).map(async k => {
    const { send, run } = await chrome(k); await send('Emulation.setDefaultBackgroundColorOverride', {}); await send('Emulation.setDeviceMetricsOverride', { width: film.size[0] / shrink, height: film.size[1] / shrink, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: stage.url }); for (let i = 0; i < 100 && !await run(`return typeof draw === 'function' && document.readyState === 'complete'`).catch(() => false); i++) await new Promise(r => setTimeout(r, 100));
    await run(`await Promise.all(['600 58px Inter', '400 33px Inter', '500 22px Inter', '500 24px "JetBrains Mono"'].map(x => document.fonts.load(x)));`);
    for (let q; (q = queue.shift());) { await run(`await draw(${JSON.stringify(q.f)})`); const tmp = `${q.file}.tmp${k}`; writeFileSync(tmp, Buffer.from((await send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true })).data, 'base64')); renameSync(tmp, q.file); }
  })); stage.close();
  return frames.map(x => x.file);
}

// ------------------------------------------------------------------------------------------- the file
export async function compose(o) {
  const { work, out, name, film, frames } = o, fps = o.fps / o.every, total = frames.length, files = await put(frames, o), list = join(work, 'film.txt'), log = join(work, 'pass'), made = [];
  writeFileSync(list, files.map(f => `file '${f.replaceAll('\\', '/')}'\nduration ${(1 / fps).toFixed(6)}\n`).join(''));
  const encode = (to, width, rest, passes = [null]) => {
    for (const pass of passes) ffmpeg('-f', 'concat', '-safe', 0, '-r', fps, '-i', list, '-vf', `scale=${width ? `${width}:-2:` : ''}out_color_matrix=bt709:out_range=tv:flags=lanczos+accurate_rnd,format=yuv420p`, '-an', '-frames:v', total, '-r', fps, '-c:v', 'libx264', '-preset', o.whole ? 'veryslow' : 'medium', '-profile:v', 'high', '-g', fps * 5,
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', ...rest, ...(pass ? ['-pass', pass, '-passlogfile', log] : []), ...(pass === 1 ? ['-f', 'null', '-'] : ['-movflags', '+faststart', to]));
    made.push(to); return to;
  };
  if (o.whole) {
    const track = join(work, 'sound', 'track.wav'); mkdirSync(dirname(track), { recursive: true }); writeSound({ film, scenes: o.scenes, jobs: o.jobs, fps: o.fps }, track, dirname(track));
    for (const kind of ['film', ...o.also]) { const f = FILES[kind], to = encode(join(out, `${name}${kind === 'film' ? '' : '_' + kind}.mp4`), f.width, f.crf ? ['-crf', f.crf, '-aq-mode', 3] : ['-b:v', `${f.kbit}k`, '-aq-mode', 3], f.crf ? [null] : [1, 2]); if (f.sound) underFilm(to, track, to, f.sound); }
    const poster = join(out, 'poster.png'); ffmpeg('-i', files[Math.round(film.poster * fps)], poster); made.push(poster);
  } else encode(join(out, `${name}.mp4`), o.preview ? 1280 : null, ['-crf', o.preview ? 17 : 21]);
  const per = o.whole ? 2 : 3, sheet = join(o.whole ? work : out, `contact_sheet${o.whole ? '' : '_' + name}.png`); ffmpeg('-i', made[0], '-map', '0:v:0', '-vf', `fps=${per}:round=up,scale=${o.whole ? 480 : 320}:-1:flags=lanczos,tile=12x${Math.ceil(total / fps * per / 12)}:padding=6:color=white`, '-frames:v', 1, sheet); made.push(sheet);
  return made;
}
export async function stills(o) {
  const to = join(o.out, 'stills'), made = await put(o.moments.map(m => m.frame), o); mkdirSync(to, { recursive: true });
  return o.moments.map((m, i) => { const file = join(to, `${m.name}${o.shrink > 1 ? '_small' : ''}.png`); ffmpeg('-i', made[i], file); return file; });
}
