// Makes the film of storyboard.mjs from the running viewer.
//
//     node video/make.mjs                     the whole film with its sound, and its poster
//     ... --also=best,small,silent         beside it the best quality, one of 1280 x 720 below 10 MB, or one without sound
//     node video/make.mjs --preview           every second frame of it, at 1280 x 720; the film takes these frames over later
//     node video/make.mjs --preview --smooth  the same with all frames
//     node video/make.mjs --draft             small and coarse, for a quick look at the movement
//     node video/make.mjs --stills            the finished frames of the moments named in the storyboard
//     node video/make.mjs --sound [film.mp4]   only the sound: makes the track anew and puts it under the finished films, or under the one that is named
//     ... --as=<word>                      adds the word to the name of the file
//     ... [scene or second-second] ...        only these scenes, or this stretch of the film, such as 6-12
//
// A scene shows several pictures of the program at once, its views. Each is taken on its own, at its own size, once: it is kept in video/work/ under a name made from all
// it depends on, which is the view itself, the project, the viewer and the scripts here. So only views that changed are taken again. compose.mjs puts them together, with
// words and lines. See README.md.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openChrome } from '../tests/chrome.mjs';
import { film, scenes as told } from './storyboard.mjs';
import { compose, stills } from './compose.mjs';
import { underFilm, writeSound } from './sound.mjs';
import { emptyExports, startViewer, stopViewer, take } from './take.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), VIEWER = dirname(HERE), WORK = join(HERE, 'work'), args = process.argv.slice(2), has = o => args.includes(o), only = args.filter(a => !a.startsWith('--')), preview = has('--preview'), draft = has('--draft');
if (existsSync(join(HERE, '.env'))) process.loadEnvFile(join(HERE, '.env'));
const beside = (name, ...tries) => process.env[name] ? resolve(process.env[name]) : tries.map(t => resolve(VIEWER, '..', t)).find(existsSync), OUT = process.env.FILM_OUT ? resolve(process.env.FILM_OUT) : join(WORK, 'out');

// ------------------------------------------------------------------------------------------- views and frames
// Seconds of a view count from the start of its scene, also where it comes earlier or stays longer. Pictures are counted in frames of the film.
const fps = draft ? film.fps / 2 : film.fps, shrink = draft ? 2 : 1, every = preview && !draft && !has('--smooth') ? 2 : 1; let start = 0;
const scenes = told.map(s => { const c = { ...s, start }; start += s.length; return c; }), total = Math.round(start * fps), stretch = only.map(a => a.match(/^([\d.]+)-([\d.]+)$/)).filter(Boolean).map(m => [+m[1], +m[2]]), named = only.filter(a => !/^[\d.]+-[\d.]+$/.test(a));
if (has('--sound')) named.length = 0; const unknown = named.filter(n => !scenes.some(s => s.name === n)); if (unknown.length) { console.error(`no scene ${unknown.join(', ')} in storyboard.mjs; there are ${scenes.map(s => s.name).join(', ')}`); process.exit(2); }
const parts = [...stretch, ...scenes.filter(s => named.includes(s.name)).map(s => [s.start, s.start + s.length])], seen = Array.from({ length: total }, (_, n) => n).filter(n => n % every === 0).filter(n => !parts.length || parts.some(([a, b]) => n / fps >= a - 1e-6 && n / fps < b - 1e-6));
const sha = x => createHash('sha256').update(x).digest('hex').slice(0, 12), files = (dir, ends) => readdirSync(dir, { recursive: true }).map(f => join(dir, f)).filter(f => ends.some(e => f.endsWith(e))).sort();
const code = process.env.FILM_CODE || sha([...files(join(VIEWER, 'static'), ['.js', '.css', '.html']), ...readdirSync(VIEWER).filter(f => f.endsWith('.py')).map(f => join(VIEWER, f)), ...['page.js', 'take.mjs', 'motion.mjs', 'run_at_work.json'].map(f => join(HERE, f))].map(f => sha(readFileSync(f))).join()), search = sha(readFileSync(join(HERE, 'search.js')));
if (has('--code')) { console.log(code); process.exit(0); }
const jobs = scenes.flatMap(s => Object.entries(s.views).map(([name, given]) => {
  const v = { page: 'explore', zoom: 2, size: film.size, from: 0, to: s.length, time: s.time || [[0, 0]], ...given }; v.parts ??= { scene: { place: [0, 0, ...v.size] } }; v.place ??= [0, 0, ...v.size];
  const first = v.still ? Math.round(s.start * fps) : Math.max(0, Math.ceil((s.start + v.from) * fps - 1e-6)), count = v.still ? 1 : Math.min(total, Math.ceil((s.start + v.to) * fps - 1e-6)) - first, { place, window, edges, pale, blur, fade, level, to, ...picture } = v;
  const folder = join(WORK, 'frames', `${name}${draft ? '-small' : ''}-${sha(JSON.stringify([picture, film.project, film.viewer, fps, code, ...(v.search ? [search] : [])]))}`), no = k => String(k).padStart(4, '0');
  return { name, view: v, start: s.start, first, count, still: v.still, folder, file: k => join(folder, no(k) + '.png'), told: k => join(folder, no(k) + '.json') };
}));
const moments = scenes.flatMap(s => (s.stills || [s.length / 2]).map((t, i) => ({ name: `${String(scenes.indexOf(s) + 1).padStart(2, '0')}${'abcdefghijkl'[i]}_${s.name}`, frame: Math.min(total - 1, Math.round((s.start + t) * fps)) }))).filter(m => !parts.length || parts.some(([a, b]) => m.frame / fps >= a - 1e-6 && m.frame / fps < b - 1e-6));
const frames = has('--stills') ? moments.map(m => m.frame) : seen;
const missing = j => j.still ? (existsSync(j.file(0)) ? [] : [0]) : frames.map(n => n - j.first).filter(k => k >= 0 && k < j.count && !existsSync(j.file(k)));

// ------------------------------------------------------------------------------------------- only the sound
if (has('--sound')) {
  const began = Date.now(), as = (args.find(a => a.startsWith('--as=')) || '').replace('--as=', ''), track = join(WORK, 'sound', 'track.wav'), given = only.filter(f => f.endsWith('.mp4')).map(f => existsSync(f) ? resolve(f) : join(OUT, f)), finished = readdirSync(OUT).filter(f => f.startsWith(film.name) && f.endsWith('.mp4') && !/silent|preview|draft/.test(f)).map(f => join(OUT, f));
  mkdirSync(join(WORK, 'sound'), { recursive: true }); writeSound({ film, scenes: told, jobs, fps }, track, join(WORK, 'sound')); console.log(track); for (const f of given.length ? given : finished) console.log(underFilm(f, track, as ? join(OUT, `${film.name}_${as}.mp4`) : f, /_small/.test(f) ? 64 : 160)); console.log(`done in ${Math.round((Date.now() - began) / 1000)} s`); process.exit(0);
}

// ------------------------------------------------------------------------------------------- all of it
const browsers = [], chrome = async (k = 0) => browsers[k] ??= await openChrome({ gpu: true }); let bad = 0;
const LOCK = join(WORK, 'running'), alive = () => { try { process.kill(+readFileSync(LOCK, 'utf8'), 0); return true; } catch { return false; } };
if (alive()) { console.error('another make.mjs is at work in video/work'); process.exit(2); } mkdirSync(WORK, { recursive: true }); writeFileSync(LOCK, String(process.pid));
// Two browsers share the views, the longest first. One that cannot be taken does not stop the others.
async function takeAll(open, folder) {
  emptyExports(folder); const cost = ([j, k]) => k.length * (j.view.street ? 3 : 1), queue = [...open].sort((a, b) => cost(b) - cost(a));
  await Promise.all([0, 1].slice(0, open.length).map(async k => { for (let q; (q = queue.shift());) try { await take(...q, folder, await chrome(k), { fps, shrink, lane: k }); } catch (e) { bad = 1; console.error(`${q[0].name}: ${e.message}`); } }));
  if (bad) throw new Error('nothing was put together, because pictures are missing');
}
try {
  const began = Date.now(), open = jobs.map(j => [j, missing(j)]).filter(([, k]) => k.length), since = () => Math.round((Date.now() - began) / 1000); if (open.length) await takeAll(open, await startViewer(beside, Math.min(2, open.length))); console.log(`all pictures there after ${since()} s`);
  mkdirSync(OUT, { recursive: true });
  const made = await (has('--stills') ? stills : compose)({ film, scenes, jobs, fps, shrink, moments, frames, work: WORK, here: HERE, out: OUT, fonts: join(VIEWER, 'static/vendor/fonts'), chrome, every, name: `${film.name}${draft ? '_draft' : preview ? '_preview' : ''}${(args.find(a => a.startsWith('--as=')) || '').replace('--as=', '_')}${only.length ? '_' + only.join('_') : ''}`, also: (args.find(a => a.startsWith('--also=')) || '').replace('--also=', '').split(',').filter(Boolean), whole: !only.length && !preview && !draft, preview: preview && !draft });
  for (const f of made) console.log(`${f}  ${(statSync(f).size / 1e6).toFixed(2)} MB`); console.log(`done in ${since()} s`);
} catch (e) { bad = 1; console.error(e.stack.slice(0, 600)); }
stopViewer(); rmSync(LOCK, { force: true }); for (const b of browsers) b.stop(bad); if (!browsers.length) process.exit(bad);
