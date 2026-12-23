// Looks at a finished film as a stranger would, and writes what it finds.
//
//     node video/check.mjs [film.mp4]      without a name, the film in FILM_OUT
//
// video/work/check_changes.png: every change of scene, from a quarter of a second before to half a second after. On the screen: the places where the picture changes at once
// instead of moving on, and where something is there for one frame or gone for one, to be looked at in the film.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { film, scenes } from './storyboard.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)); if (existsSync(join(HERE, '.env'))) process.loadEnvFile(join(HERE, '.env'));
const file = resolve(process.argv[2] || join(process.env.FILM_OUT || join(HERE, 'work', 'out'), `${film.name}.mp4`)), out = join(HERE, 'work');
if (!existsSync(file)) { console.error(`no film ${file}; name one, or run make.mjs first`); process.exit(2); }
const ffmpeg = (...a) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...a.map(String)], { maxBuffer: 1 << 30 });
let start = 0; const cuts = scenes.map(s => { const c = { scene: s, from: start }; start += s.length; return c; });
const pick = (frames, width, columns, to) => ffmpeg('-i', file, '-vf', `select='${frames.map(f => `eq(n,${f})`).join('+')}',scale=${width}:-1:flags=lanczos,tile=${columns}x${Math.ceil(frames.length / columns)}:padding=8:color=white`, '-fps_mode', 'passthrough', '-frames:v', 1, join(out, to));

const facts = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file])), v = facts.streams[0], fps = v.r_frame_rate.split('/').reduce((a, b) => a / b);
console.log(`${file}\n${v.width}x${v.height}, ${v.r_frame_rate} frames/s, ${v.nb_frames} frames, ${(+facts.format.duration).toFixed(2)} s, ${v.codec_name} ${v.profile}, ${v.pix_fmt}, ${facts.streams.map(s => s.codec_name).join(' + ')}, ${(facts.format.size / 1e6).toFixed(2)} MB`);
pick(cuts.slice(1).flatMap(c => { const f = Math.round(c.from * fps); return [f - 6, f, f + 6, f + 12]; }), 480, 4, 'check_changes.png');

// Small grey pictures, in fields of 20 x 15 points. A jump is a field that changes far more than in the frames around it; a blink one that comes back at once.
const W = 480, H = 270, raw = ffmpeg('-i', file, '-vf', `scale=${W}:${H}:flags=area,format=gray`, '-f', 'rawvideo', '-'), n = Math.floor(raw.length / (W * H)), FX = 24, FY = 18, w = W / FX, h = H / FY;
const change = (a, b) => { const d = new Float32Array(FX * FY), A = a * W * H, B = b * W * H; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) d[Math.floor(y / h) * FX + Math.floor(x / w)] += Math.abs(raw[A + y * W + x] - raw[B + y * W + x]); return d.map(q => q / (w * h)); };
const one = Array.from({ length: n - 1 }, (_, k) => change(k, k + 1)), median = a => [...a].sort((p, q) => p - q)[a.length >> 1], found = [];
const where = k => { const c = cuts.findLast(x => x.from <= k / fps + 1e-6); return `${c.scene.name} ${(k / fps - c.from).toFixed(2)} s`; };
for (let k = 3; k < n - 4; k++) {
  let jump = 0, blink = 0; const back = change(k - 1, k + 1);
  for (let f = 0; f < FX * FY; f++) { const near = median([-3, -2, 2, 3].map(j => one[k - 1 + j] ? one[k - 1 + j][f] : 0)), now = one[k - 1][f]; if (now > 3 && now > 4 * (near + 0.5)) jump++; if (now > 3 && one[k][f] > 3 && back[f] < 0.35 * now) blink++; }
  if (jump >= 6 || blink >= 3) found.push({ k, jump, blink });
}
console.log(found.length ? `\nframe  second  scene                jump  blink   (fields of ${FX * FY})` : '\nno jump and no blink');
for (const { k, jump, blink } of found) console.log(`${String(k).padStart(5)}  ${(k / fps).toFixed(2).padStart(6)}  ${where(k).padEnd(20)} ${String(jump).padStart(4)}  ${String(blink).padStart(5)}`);
