// The sound of the film, made here from the storyboard: no samples, nothing downloaded. Every kind of sound lies on a layer of its own. LAYERS says how loud each one is, and
// "off: true" leaves it out. The times come from the scenes, their views and guides, so they move with them. See "The sound" in README.md.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { keyed, settle, steady } from './motion.mjs';

// The background. pad: chords, the measure of everything else; the others in dB beside it. Events: dB over the background at that moment, each in its loudest 40 ms.
export const LAYERS = {
  pad: { bed: 0, room: 0.35 }, street: { bed: 0, room: 0 }, notes: { bed: -2, room: 0.45 },
  rays: { over: 6.5, room: 0.45 }, labels: { over: 6, room: 0.35 }, pointer: { over: 5, room: 0.25 }, air: { over: 4.5, room: 0.25 }, blocked: { over: 8, room: 0.25 }, connected: { over: 7, room: 0.45 },
  antennas: { over: 7, room: 0.35 }, run: { over: 6, room: 0.4 }, done: { over: 7, room: 0.45 },
};
const LOUD = -23, RATE = 48000, FADE = 0.45;                              // LUFS over the whole; samples a second; how long a label takes to come (compose.mjs)

// The chords: scene, second in it, notes, seconds until it has come. Notes that stay from one chord to the next are held. What hangs on the picture, such as Blocked, is put in between below.
const CHORDS = [
  ['opening', 0, 'D3 A3 E4 F#4', 3], ['opening', 5, 'G3 D4 B3 E4', 3.5], ['opening', 10.4, 'A2 E3 B3 E4', 3], ['opening', 15.6, 'D3 F#3 A3 C#4 E4 F#4', 3.4],
  ['link', 1, 'G2 D3 B3 F#4 A4', 3], ['link', 5.6, 'B2 F#3 A3 D4 E4', 3], ['cases', 16.9, 'D3 A3 C#4 F#4 A4', 3],
  ['antennas', 0.2, 'D3 A3 E4', 3], ['simulation', 0, 'B2 F#3 C#4 D4 A4', 3], ['simulation', 5, 'G2 D3 A3 B3 F#4', 3],
  ['export', 0.4, 'G2 D3 B3 F#4 A4', 3], ['export', 4.6, 'E3 B3 D4 G4', 3], ['end', -0.4, 'A2 E3 A3 D4 E4', 2.4], ['end', 2.3, 'D3 A3 D4 F#4 A4', 2.6],
];
const TILES = ['D3 A3 D4 F#4', 'G3 B3 D4 F#4', 'B2 F#3 A3 D4', 'E3 B3 D4 G4'];                                    // one for each user
// Single warm notes, few and far apart: scene, second in it, note, dB.
const NOTES = [
  ['opening', 1.6, 'A4', 0], ['opening', 3.3, 'E5', -3], ['opening', 7.4, 'B4', -2], ['opening', 9.1, 'D5', -4], ['opening', 12.2, 'B4', -4], ['opening', 18.6, 'C#5', -2],
  ['link', 2.9, 'B4', -2], ['link', 5, 'D5', -4], ['link', 12.2, 'F#4', -2], ['cases', 2.8, 'A4', -2], ['cases', 6.8, 'B4', -3], ['cases', 10.6, 'F#4', -2], ['cases', 14.5, 'G4', -3], ['cases', 18.2, 'C#5', -2], ['cases', 20, 'A4', -4],
  ['simulation', 1.3, 'C#5', -4], ['simulation', 6.3, 'D5', -3], ['export', 2.1, 'B4', -4], ['export', 6.4, 'G4', -3], ['end', 0.9, 'E5', -4], ['end', 3.3, 'F#5', -3], ['end', 4.7, 'D5', -5],
];

// ------------------------------------------------------------------------------------------- tools
const smooth = settle, tau = 2 * Math.PI, dB = x => 10 ** (x / 20), hz = n => { const [, s, o] = n.match(/^([A-G]#?)(\d)$/); return 440 * 2 ** (['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'].indexOf(s) / 12 + +o - 4 - 0.75); };
const chance = seed => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const normal = r => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(tau * r());
// Filters of second order (RBJ): kind low, high or band; the corner may be a function of the sample.
function filter(x, kind, corner, q = 0.7071, every = 64) {
  let b0, b1, b2, a1, a2, x1 = 0, x2 = 0, y1 = 0, y2 = 0; const moving = typeof corner === 'function', set = f => { const w = tau * f / RATE, c = Math.cos(w), a = Math.sin(w) / (2 * q), n = 1 + a; [b0, b1, b2] = kind === 'low' ? [(1 - c) / 2, 1 - c, (1 - c) / 2] : kind === 'high' ? [(1 + c) / 2, -1 - c, (1 + c) / 2] : [a, 0, -a]; b0 /= n; b1 /= n; b2 /= n; a1 = -2 * c / n; a2 = (1 - a) / n; }; set(moving ? corner(0) : corner);
  for (let i = 0; i < x.length; i++) { if (moving && i % every === 0) set(corner(i)); const v = x[i], y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = v; y2 = y1; y1 = y; x[i] = y; } return x;
}
const pink = (n, r) => { const out = new Float64Array(n), b = new Float64Array(6); for (let i = 0; i < n; i++) { const w = 2 * r() - 1; b[0] = 0.99886 * b[0] + w * 0.0555179; b[1] = 0.99332 * b[1] + w * 0.0750759; b[2] = 0.969 * b[2] + w * 0.153852; b[3] = 0.8665 * b[3] + w * 0.3104856; b[4] = 0.55 * b[4] + w * 0.5329522; b[5] = -0.7616 * b[5] - w * 0.016898; out[i] = (b[0] + b[1] + b[2] + b[3] + b[4] + b[5] + w * 0.5362) * 0.11; } return out; };
// The weighting of ITU-R BS.1770 at 48 kHz, squared and summed over both channels.
function weighed(L, R, from = 0, to = L.length) {
  const out = new Float64Array(to - from); for (const X of [L, R]) { let a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0; for (let i = from; i < to; i++) { const x = X[i], y = 1.53512485958697 * x - 2.69169618940638 * a + 1.19839281085285 * b + 1.69065929318241 * c - 0.73248077421585 * d; b = a; a = x; d = c; c = y; const z = y - 2 * e + f + 1.99004745483398 * g - 0.99007225036621 * h; f = e; e = y; h = g; g = z; out[i - from] += z * z; } } return out;
}
const lufs = p => -0.691 + 10 * Math.log10(p + 1e-20), meanOf = (p, a, b) => { let n = 0; a = Math.max(0, a | 0); b = Math.min(p.length, b | 0); for (let i = a; i < b; i++) n += p[i]; return n / Math.max(1, b - a); };
const loudest = (p, w) => { let n = 0, most = 0, at = 0; for (let i = 0; i < p.length; i++) { n += p[i]; if (i >= w) n -= p[i - w]; if (n > most) { most = n; at = i; } } return { level: lufs(most / w), at: at - w / 2 }; };
export function wholeLoudness(L, R) {                                    // with the two gates of BS.1770
  const p = weighed(L, R), blocks = []; for (let i = 0; i + 0.4 * RATE <= p.length; i += 0.1 * RATE) blocks.push(meanOf(p, i, i + 0.4 * RATE)); const open = blocks.filter(b => lufs(b) > -70), avg = a => a.reduce((x, y) => x + y, 0) / a.length, gate = lufs(avg(open)) - 10; return lufs(avg(open.filter(b => lufs(b) > gate)));
}
export function fft(re, im, back) {
  const n = re.length; for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) { const half = len >> 1, c = new Float64Array(half), s = new Float64Array(half); for (let k = 0; k < half; k++) { c[k] = Math.cos(tau * k / len); s[k] = (back ? 1 : -1) * Math.sin(tau * k / len); } for (let i = 0; i < n; i += len) for (let k = 0; k < half; k++) { const a = i + k, b = a + half, x = re[b] * c[k] - im[b] * s[k], y = re[b] * s[k] + im[b] * c[k]; re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y; } }
  if (back) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}
// A room: noise that dies away, the high part sooner. Left and right are the real and the imaginary part of one answer.
let hall = null; const SIZE = 1 << 18, LONG = Math.round(2.6 * RATE);
function room(L, R, much) {
  if (!hall) { const r = chance(11), re = new Float64Array(SIZE), im = new Float64Array(SIZE); for (const [X, k] of [[re, 0], [im, 1]]) { for (const [corner, time, level] of [[900, 2.3, 1], [2600, 1.3, 0.55]]) { const n = filter(filter(Float64Array.from({ length: LONG }, () => normal(r)), 'low', corner), 'high', 160); for (let i = 0; i < LONG; i++) { const t = i / RATE - 0.014; if (t > 0) X[i] += level * n[i] * smooth(t / 0.03) * 10 ** (-3 * t / time) * smooth((LONG / RATE - i / RATE) / 0.3); } } let e = 0; for (let i = 0; i < LONG; i++) e += X[i] ** 2; for (let i = 0; i < LONG; i++) X[i] /= Math.sqrt(e); } fft(re, im); hall = [re, im]; }
  const step = SIZE - LONG, wet = [new Float32Array(L.length), new Float32Array(L.length)]; for (let from = 0; from < L.length; from += step) { const re = new Float64Array(SIZE), im = new Float64Array(SIZE); let any = 0; for (let i = 0; i < step && from + i < L.length; i++) { re[i] = 0.5 * (L[from + i] + R[from + i]); any = Math.max(any, Math.abs(re[i])); } if (any < 1e-9) continue; fft(re, im); for (let i = 0; i < SIZE; i++) { const a = re[i], b = im[i]; re[i] = a * hall[0][i] - b * hall[1][i]; im[i] = a * hall[1][i] + b * hall[0][i]; } fft(re, im, true); for (let i = 0; i < SIZE && from + i < L.length; i++) { wet[0][from + i] += re[i]; wet[1][from + i] += im[i]; } }
  for (let i = 0; i < L.length; i++) { L[i] += much * wet[0][i]; R[i] += much * wet[1][i]; }
}

// ------------------------------------------------------------------------------------------- the background
const sides = p => { const a = (Math.max(-1, Math.min(1, p)) + 1) * Math.PI / 4; return [Math.SQRT2 * Math.cos(a), Math.SQRT2 * Math.sin(a)]; };
// Chords of soft tones, each of two that are a little apart, so that they move slowly against each other. Their colour goes slowly to and fro, and is darker in the street than in the model.
function pad(chords, n, open) {
  const L = new Float32Array(n), R = new Float32Array(n), names = [...new Set(chords.flatMap(c => c.notes))], r = chance(5), BLOCK = 240, total = n / BLOCK | 0;
  const much = (name, t) => { let v = 0; for (const c of chords) { const u = smooth((t - c.at) / c.fade); v += (((c.notes.includes(name)) ? 1 / Math.sqrt(c.notes.length) : 0) - v) * u; } return v; };
  for (const name of names) for (const side of [-1, 1]) {
    const f = hz(name) * (1 + side * 0.0011), slow = [0.045 + 0.05 * r(), 0.03 + 0.04 * r()], at = [r() * tau, r() * tau], [gl, gr] = sides(side * (0.25 + 0.2 * r())), low = f < 130 ? 0.75 : 1; let before = null;
    const ph = Array.from({ length: 6 }, () => r() * tau); for (let b = 0; b <= total; b++) {
      const t = b * BLOCK / RATE, v = much(name, t) * (0.8 + 0.2 * Math.sin(tau * slow[0] * t + at[0])) * low, dark = 0.95 - 0.2 * Math.sin(tau * slow[1] * t + at[1]) + 0.35 * open(t), now = Array.from({ length: 6 }, (_, h) => (h + 1) * f > 2600 ? 0 : v * 0.1 * Math.exp(-dark * h) * (h % 2 ? 0.8 : 1));
      if (before && b * BLOCK <= n && (v > 1e-5 || before[0] > 1e-6)) for (let h = 0; h < 6; h++) { const a = before[h], d = (now[h] - a) / BLOCK, w = tau * (h + 1) * f / RATE; if (a < 1e-7 && now[h] < 1e-7) continue; let c = Math.cos(ph[h] + w * (b - 1) * BLOCK), s = Math.sin(ph[h] + w * (b - 1) * BLOCK); const cw = Math.cos(w), sw = Math.sin(w), from = (b - 1) * BLOCK; for (let i = 0; i < BLOCK; i++) { const x = (a + d * i) * s; L[from + i] += gl * x; R[from + i] += gr * x; const q = c * cw - s * sw; s = s * cw + c * sw; c = q; } }
      before = now;
    }
  }
  return [L, R];
}
// Open air and a road far away: noise, low and soft, with the leaves above it, and now and then a car that passes at a distance. open(t): how much of the street is there.
function street(n, open) {
  const out = []; for (const seed of [21, 22]) {
    const r = chance(seed), wind = Array.from({ length: 4 }, () => [0.05 + 0.12 * r(), r() * tau]), sway = t => wind.reduce((v, [f, p]) => v + Math.sin(tau * f * t + p), 0) / 4, air = filter(filter(pink(n, r), 'low', i => 520 + 180 * sway(i / RATE)), 'high', 150), leaves = filter(filter(pink(n, r), 'band', i => 1900 + 400 * sway(i / RATE + 3), 0.6), 'low', 3400), road = filter(filter(pink(n, r), 'low', 280), 'high', 130);
    out.push(Float32Array.from({ length: n }, (_, i) => { const t = i / RATE, o = open(t); return o < 1e-4 ? 0 : o * (air[i] * (0.9 + 0.35 * sway(t)) + 0.3 * leaves[i] * (0.8 + 0.6 * sway(t + 7)) + 0.9 * road[i]); }));
  }
  for (const X of out) filter(X, 'high', 110);
  const cars = [[3.2, 2.4, -0.5, 0.5], [9.6, 2.8, 0.5, -0.4], [14.4, 2.2, -0.3, 0.5]], end = n / RATE; for (const [at, wide, a, b] of [...cars, [end - 2.6, 2.4, 0.4, -0.4]]) { const from = Math.max(0, (at - 2 * wide) * RATE | 0), len = Math.min(n, (at + 2 * wide) * RATE | 0) - from, x = filter(filter(pink(len, chance(at * 100 | 0)), 'low', i => 260 + 420 * Math.exp(-((((from + i) / RATE - at) / wide * 1.4) ** 2))), 'high', 100); for (let i = 0; i < len; i++) { const t = (from + i) / RATE, u = (t - at) / wide, [gl, gr] = sides(a + (b - a) * smooth((u + 1.5) / 3)), v = 0.75 * open(t) * Math.exp(-3 * u * u) * smooth((2 - Math.abs(u)) * 2) * x[i]; out[0][from + i] += gl * v; out[1][from + i] += gr * v; } }
  return out;
}

// ------------------------------------------------------------------------------------------- the voices of the events
// Each gives a mono sound of its length in seconds; the time in it that belongs to the picture is `hit`. Soft beginnings everywhere, little above 3 kHz.
const make = (long, f) => Float64Array.from({ length: Math.ceil(long * RATE) }, (_, i) => f(i / RATE)), bell = (t, attack, decay) => smooth(t / attack) * Math.exp(-Math.max(0, t - attack) / decay);
const VOICE = {
  // felt on glass: a label that comes
  tick: ({ note, soft = 1 }) => ({ hit: 0.007, x: make(0.5, t => { const f = hz(note); return bell(t, 0.009, 0.07 * soft) * (Math.sin(tau * f * t) + 0.22 * Math.exp(-t / 0.03) * Math.sin(tau * 2.01 * f * t) + 0.4 * Math.sin(tau * f / 2 * t)); }) }),
  // a small soft knock: the pointer presses or lets go
  knock: ({ note }) => { const r = chance(3), n = filter(filter(make(0.16, t => (2 * r() - 1) * bell(t, 0.006, 0.014)), 'band', 900, 0.8), 'low', 2200), f = hz(note); return { hit: 0.005, x: n.map((v, i) => { const t = i / RATE; return 0.8 * v + 0.5 * bell(t, 0.006, 0.04) * Math.sin(tau * f * t); }) }; },
  // a warm single note, as of a soft electric piano
  warm: ({ note, long = 1.3, attack = 0.03 }) => ({ hit: attack * 0.6, x: make(long * 3.2, t => { const f = hz(note); return bell(t, attack, long) * smooth((long * 3.2 - t) / 0.3) * (Math.sin(tau * f * t + 0.5 * Math.exp(-t / 0.5) * Math.sin(tau * f * t)) + 0.16 * Math.exp(-t / 0.4) * Math.sin(tau * 3 * f * t)); }) }),
  // small high tones that follow each other upwards: rays that grow
  shimmer: ({ long, notes }) => { const N = notes.map((n, i) => [i / notes.length * long * 0.86, hz(n)]); return { hit: 0.03, swell: true, x: make(long + 0.7, t => N.reduce((v, [at, f], i) => { const u = t - at; return u <= 0 ? v : v + bell(u, 0.05, 0.2) * (0.6 + 0.4 * i / N.length) * (Math.sin(tau * f * u) + 0.3 * Math.sin(tau * f * 1.003 * u)); }, 0)) }; },
  // a breath of air that rises or falls: the camera, or something large, moves
  breath: ({ long, from, to, seed = 9 }) => { const r = chance(seed), n = pink(Math.ceil(long * RATE), r), s = u => Math.sin(Math.PI * Math.min(1, u)) ** 2; filter(n, 'band', i => from * (to / from) ** smooth(i / n.length), 0.9); filter(n, 'low', 1500); filter(filter(n, 'high', 220), 'high', 220); return { hit: 0.03, swell: true, x: n.map((v, i) => v * s(i / n.length)) }; },
  // a low note under a cloth
  muted: ({ note }) => { const f = hz(note); return { hit: 0.045, x: make(2.6, t => bell(t, 0.075, 0.75) * smooth((2.6 - t) / 0.4) * [1, 0.7, 0.45, 0.16].reduce((v, a, h) => v + a * Math.exp(-h * t * 1.6) * Math.sin(tau * (h + 1) * f * t), 0)) }; },
  // several notes that swell together
  chord: ({ notes, attack = 0.35, long = 1.2 }) => ({ hit: attack * 0.35, swell: attack > 0.2, x: make(attack + 3 * long, t => notes.reduce((v, n, i) => { const f = hz(n), u = t - (attack > 0.2 ? 0.05 : 0.015) * i; return u <= 0 ? v : v + bell(u, attack, long) * (Math.sin(tau * f * u) + 0.25 * Math.sin(tau * 2 * f * u) * Math.exp(-u / 0.9)); }, 0) * smooth((attack + 3 * long - t) / 0.4)) }),
  // a tone made of many close together: wide is a rustling cloud, narrow a clear tone. wide in Hz, clear 0 to 1, falls: by how many semitones it sinks in the end
  tone: ({ note, wide, clear, rise, falls = 0 }) => { const r = chance(31), f = hz(note), all = Array.from({ length: 28 }, () => [normal(r) * wide, r() * tau, 1 / Math.sqrt(28)]), long = rise + 1.5; let ph = 0; return { hit: 0.05, swell: true, x: make(long, t => { ph += tau * f * 2 ** (-falls * smooth((t - rise * 0.7) / 0.9) / 12) / RATE; let v = 0; for (const [d, p, a] of all) v += a * Math.sin(ph + tau * d * t + (wide > 1 ? p : 0.02 * p)); return smooth(t / rise) * Math.exp(-Math.max(0, t - rise) / 0.45) * smooth((long - t) / 0.3) * (v * (wide > 1 ? 1 : 0.19) + clear * 0.18 * Math.sin(2 * ph)); }) }; },
};

// ------------------------------------------------------------------------------------------- what sounds when
// Everything is read from the storyboard. at: the second of the film at which it is seen first, on the frame; says: what is heard and why, for the list.
export function eventsOf({ film, scenes: told, jobs = [], fps = film.fps }) {
  let start = 0; const scenes = told.map(s => { const c = { ...s, start }; start += s.length; return c; }), S = Object.fromEntries(scenes.map(s => [s.name, s])), onFrame = t => Math.ceil(t * fps - 1e-6) / fps, all = [], add = (layer, at, voice, given, says, more = {}) => all.push({ layer, at: onFrame(at), voice, given, says, x: 0.5, ...more });
  // Where a thing lies in the picture, from 0 on the left to 1, as the pictures that were taken tell; the middle if there are none.
  const across = (view, t, of) => { const j = jobs.find(q => q.name === view); if (!j) return 0.5; const k = j.still ? 0 : Math.round(t * fps) - j.first, file = j.told(Math.max(0, Math.min(j.count - 1, k))); if (!existsSync(file)) return 0.5; const p = of(JSON.parse(readFileSync(file, 'utf8'))), place = keyed(j.view.place, t - j.start); return p ? Math.max(0, Math.min(1, (place[0] + p[0] / j.view.size[0] * place[2]) / film.size[0])) : 0.5; };
  const O = S.opening, K = S.link, C = S.cases, N = S.antennas, M = S.simulation, E = S.export, H = S.end, way = O.views.street, inFilm = (s, t) => s.start + t;

  // labels: one tick for each that comes; what comes together is one soft group, spread over the picture
  const TUNE = { opening: ['A5', 'D5', 'F#5', 'E5', 'B5'], link: ['F#5', 'D5', 'A5', 'B4', 'E5'], simulation: ['D5', 'F#5'], cases: ['A4'], export: ['D5', 'E5', 'F#5', 'A5', 'B5'] }, first = new Map();
  for (const s of scenes) for (const g of s.guides || []) { if (!TUNE[s.name] || g.from <= 0 || g.join || g.spot || g.clock || g.key || g.ring || ['Blocked', 'still connected', '{percent} %', 'time-lapse', '0 s', '8 s', 'simulated time'].includes(g.label)) continue; if (!g.say && (!g.label || !g.on && /small/.test(g.style))) continue; const at = inFilm(s, g.from) + FADE / 2, near = [...first.values()].find(q => q.s === s && Math.abs(q.at - at) < 0.05), x = g.at ? g.at[0] / film.size[0] : across(g.on[0], at, d => d.points[g.on[1]]); if (near) near.all.push([x, g]); else first.set(at, { s, at, all: [[x, g]] }); }
  const count = {};                                                     // names of axes come without one
  for (const { s, at, all: list } of [...first.values()].sort((a, b) => a.at - b.at)) list.sort((a, b) => a[0] - b[0]).forEach(([x, g], i) => { const k = count[s.name] = (count[s.name] ?? -1) + 1, tune = TUNE[s.name]; add('labels', at + 0.045 * i, 'tick', { note: tune[k % tune.length], soft: g.say ? 1.8 : 1 }, i ? null : `soft tick${list.length > 1 ? 's, one for each' : ''}: ${list.map(([, q]) => q.say || q.label || q.value).join(', ').slice(0, 70)}`, { x, down: list.length > 1 ? 3 : 0 }); });
  for (const [name, p] of Object.entries(K.views.charts.parts)) if (Array.isArray(p.shown)) add('labels', inFilm(K, (p.shown[0][0] + p.shown[1][0]) / 2), 'tick', { note: name === 'delay' ? 'A4' : 'F#4', soft: 1.8 }, `soft low tick: the chart ${p.title} comes to full strength`, { x: 0.84 });

  // the street: rays that grow, and the model that comes over it (that is in the background: pad and street)
  const [[g0], [g1]] = way.grow; add('rays', g0, 'shimmer', { long: g1 - g0, notes: ['A4', 'D5', 'E5', 'F#5', 'A5', 'B5', 'D6', 'E6', 'F#6'] }, 'fine tones that rise: the rays grow from the station to the user', { until: g1, x: across('street', g0, d => d.points.station), x2: across('street', g1, d => d.points.user) });
  const up = way.camera.findIndex(k => k.el > 80), high = way.camera.findLastIndex(k => k.el > 80); add('air', way.camera[up - 1].at, 'breath', { long: way.camera[up].at - way.camera[up - 1].at, from: 260, to: 950 }, 'a light breath that rises: the camera goes up', { until: way.camera[up].at, x: 0.35, x2: 0.45 }); add('air', way.camera[high].at, 'breath', { long: way.camera[high + 1].at - way.camera[high].at, from: 900, to: 260, seed: 10 }, 'the same, falling: the camera comes down', { until: way.camera[high + 1].at, x: 0.45, x2: 0.3 });

  // blocked, and still connected
  const drop = K.views.charts.parts.power.marks.drop; let n = Math.floor(K.start * fps); while (steady(O.time, n / fps) < drop - 0.5 && n < start * fps) n++; const lost = n / fps, back = inFilm(K, K.guides.find(g => g.label === 'still connected').from) + 0.1;
  add('blocked', lost, 'muted', { note: 'E2' }, 'the high part of the chord goes, a low note under a cloth: Blocked', { x: 0.4 }); add('connected', back, 'chord', { notes: ['A3', 'D4', 'F#4', 'A4'], attack: 0.4, long: 1.1 }, 'the chord comes back, warmer: still connected', { x: 0.3 });

  // the building that is opened
  const [[o0], [o1]] = C.views.floor.open; add('air', inFilm(C, o0), 'breath', { long: o1 - o0 + 0.5, from: 420, to: 800, seed: 12 }, 'a short breath: the upper floors go', { x: 0.7, until: inFilm(C, o1) });

  // antennas: the narrower the beam, the clearer the tone; the last one sinks and turns away
  [['D4', 62, 0], ['F#4', 20, 0.5], ['A4', 0.8, 1], ['A4', 0.8, 0.3, 2]].forEach(([note, wide, clear, falls = 0], i) => { const [[a], [b]] = N.views[`beam${i}`].lobe.grow, x = (N.views[`beam${i}`].place[0] + 225) / film.size[0]; add('antennas', inFilm(N, a), 'tone', { note, wide, clear, falls, rise: b - a }, ['a broad, soft rustle of a tone: 2 × 2', 'narrower and clearer: 4 × 8', 'a clear, narrow tone: 8 × 32', 'the same tone sinks and turns away: it misses the cyclist'][i], { until: inFilm(N, b), x, down: i === 3 ? 1.5 : 0 }); });

  // the pointer
  for (const s of [M, E]) for (const [name, v] of Object.entries(s.views)) for (const [i, d] of (v.do || []).entries()) { const at = inFilm(s, d.at), x = across(name, at, q => q.steps[i]); add('pointer', at, 'knock', { note: d.click ? 'A3' : 'D4' }, `small soft knock: ${d.click ? 'click on ' + d.click.replace(/^.*?: /, '') : 'takes hold of ' + String(d.drag).replace('map: turn', 'the direction').replace('map: ', 'station ').replace(/^strip.*/, 'the simulated time').replace(/^stretch.*/, 'the time to export')}`, { x }); if (d.for) add('pointer', at + d.for, 'knock', { note: 'A3' }, null, { x }); }

  // the run: a pulse for every launch of rays, higher with the bar, and at rest when all is simulated
  const q = M.views.setup.search, SCALE = ['A3', 'B3', 'D4', 'E4', 'F#4', 'A4'], total = M.time.at(-1)[1], step = (q.to - q.from) / q.users.length;
  q.users.forEach((u, k) => { const t = q.from + k * step, part = keyed(M.time, t) / total; add('run', inFilm(M, t) + 1e-3, 'warm', { note: SCALE[Math.min(4, k)], long: 0.5, attack: 0.06 }, k ? null : `${q.users.length} gentle pulses, each a little higher: rays are sent out for one user after the other`, { x: 0.5 + 0.12 * (k % 2 ? 1 : -1) }); });
  const full = M.time.find(([, v]) => v >= total)[0]; add('run', inFilm(M, full), 'chord', { notes: ['D3', 'A3', 'D4', 'F#4'], attack: 0.09, long: 1.2 }, 'the pulses come to rest in a chord: 100 %', { x: 0.5 });
  const strip = M.views.work.parts.strip.place; add('air', inFilm(M, strip[0][0]), 'breath', { long: strip[1][0] - strip[0][0] + 0.2, from: 500, to: 700, seed: 14 }, 'a short breath to the left: the strip glides over to Export', { x: 0.6, x2: 0.25, until: inFilm(M, strip[1][0]) });
  const share = E.views.pick.share.at(-1)[0]; add('done', inFilm(E, share), 'chord', { notes: ['B3', 'F#4'], attack: 0.05, long: 0.8 }, 'two soft notes: the export is done', { x: 0.25 });

  const places = { lost, back, full: inFilm(M, full), run: [inFilm(M, q.from), inFilm(M, q.to)], tiles: Object.values(C.views).map(v => inFilm(C, (v.pale.findLast((k, i) => v.pale[i + 1] && k[1] > 0 && v.pale[i + 1][1] === 0 && k[0] < 16) || [0.9])[0])) };
  return { all: all.sort((a, b) => a.at - b.at), scenes, S, places, seconds: start };
}
// How much of the street is heard, 1 to 0, from the way of the model over it: evenly less to the ear, until the last of it is covered.
export function openOf({ S }) { const a = S.opening.views.street.wave, b = S.end.views.home.wave; return t => { const u = t - S.end.start, w = u > b[0][0] ? keyed(b, u) : keyed(a, t - S.opening.start); return Math.exp(-w / 62) * (1 - smooth((w - 190) / 95)); }; }

// Chords differ in how loud they are to the ear, and one that goes while another comes leaves a hollow. Slowly, over three seconds, most of that is made even.
function even(X) {
  const p = weighed(...X), hop = RATE / 10, wide = 1.5 * RATE, L = []; for (let i = 0; i < p.length; i += hop) L.push(lufs(meanOf(p, i - wide, i + wide))); const mid = [...L].sort((a, b) => a - b)[L.length >> 1], want = L.map(v => Math.max(-7, Math.min(7, 0.8 * (mid - v)))), soft = want.map((_, i) => { let v = 0, k = 0; for (let j = Math.max(0, i - 8); j <= Math.min(want.length - 1, i + 8); j++) { v += want[j]; k++; } return v / k; });
  for (const x of X) for (let i = 0; i < x.length; i++) { const u = i / hop, a = u | 0, b = Math.min(soft.length - 1, a + 1); x[i] *= dB(soft[a] + (u - a) * (soft[b] - soft[a])); }
}

// ------------------------------------------------------------------------------------------- all of it
// Returns the track, its layers and its events, each with the level it got and where its loudest place lies.
export function synthesise(o) {
  const told = eventsOf(o), { S, places, seconds } = told, n = Math.round(seconds * RATE), open = openOf(told), at = ([s, t]) => S[s].start + t, two = () => [new Float32Array(n), new Float32Array(n)], layers = {}, on = k => !LAYERS[k].off;
  const chords = [...CHORDS.map(c => ({ at: at(c), notes: c[2].split(' '), fade: c[3] })), ...TILES.map((c, i) => ({ at: places.tiles[i], notes: c.split(' '), fade: 2.6 })), { at: places.lost - 0.03, notes: ['E3', 'G3', 'B3'], fade: 0.4 }, { at: places.back, notes: ['D3', 'A3', 'D4', 'F#4', 'A4'], fade: 1.5 },
    { at: places.run[0] - 0.6, notes: ['A2', 'E3', 'A3', 'D4', 'E4'], fade: 1.4 }, { at: places.full, notes: ['D3', 'F#3', 'A3', 'D4', 'F#4'], fade: 0.9 }].sort((a, b) => a.at - b.at);
  // the background first: its level is the measure
  layers.pad = pad(chords, n, open); even(layers.pad); const quiet = t => 1 - 0.36 * open(t); for (const X of layers.pad) for (let i = 0; i < n; i++) X[i] *= quiet(i / RATE); room(...layers.pad, LAYERS.pad.room);
  const level = (X, a = 0, b = n) => lufs(meanOf(weighed(X[0], X[1]), a, b)), scale = (X, g) => { for (const x of X) for (let i = 0; i < n; i++) x[i] *= g; }, inModel = [S.link.start * RATE, S.simulation.start * RATE], base = -26; scale(layers.pad, dB(base - level(layers.pad, ...inModel)));
  layers.street = street(n, open); scale(layers.street, dB(base + LAYERS.street.bed - level(layers.street, 1 * RATE, 12 * RATE)));
  layers.notes = two(); const put = (X, sound, t, x, x2, g, long) => { const from = Math.round((t - sound.hit) * RATE); for (let i = 0; i < sound.x.length; i++) { const k = from + i; if (k < 0 || k >= n) continue; const [l, r] = sides(0.9 * ((x2 === undefined ? x : x + (x2 - x) * smooth(i / RATE / long)) - 0.5) * 1.3); X[0][k] += g * l * sound.x[i]; X[1][k] += g * r * sound.x[i]; } }, own = sound => loudest(weighed(sound.x, sound.x), 0.04 * RATE);
  const moving = []; { const { search: q } = S.simulation.views.setup, step = (q.to - q.from) / q.users.length; q.users.forEach((u, k) => { for (const [part, note] of [[0.36, ['E4', 'E4', 'A4', 'A4', 'B4'][k]], [0.68, ['A4', 'B4', 'D5', 'E5', 'F#5'][k]]]) moving.push([places.run[0] + (k + part) * step, note, -2.5, 0.35]); }); }      // a little more movement while the run is at work
  [...NOTES.map(([s, t, note, d]) => [at([s, t]), note, d, 1.1]), ...moving].forEach(([t, note, d, long], i) => { const v = VOICE.warm({ note, long, attack: 0.05 }); put(layers.notes, v, t, 0.5 + 0.22 * Math.sin(2.4 * i), undefined, dB(base + LAYERS.notes.bed + d - own(v).level)); }); room(...layers.notes, LAYERS.notes.room);
  for (const k of ['pad', 'street', 'notes']) if (!on(k)) layers[k] = two();
  const bed = two(); for (const k of ['pad', 'street', 'notes']) for (const c of [0, 1]) for (let i = 0; i < n; i++) bed[c][i] += layers[k][c][i]; const under = weighed(...bed);
  // the events: each as loud as the table says, compared with the background around it. It is set by what is heard, with the room and with what still sounds of the one before, so it is measured and corrected
  for (const k of Object.keys(LAYERS)) layers[k] ??= two();
  for (const e of told.all) { const v = e.sound = VOICE[e.voice](e.given), m = own(v), around = e.around = lufs(meanOf(under, (e.at - 1.5) * RATE, (e.at + 1.5) * RATE)); e.over = LAYERS[e.layer].over - (e.down || 0); e.gain = dB(around + e.over - m.level); e.hit = e.at; e.peak = e.at - v.hit + m.at / RATE; e.swell = !!v.swell; e.long = v.x.length / RATE; const w = 96, h = []; for (let i = 0; i + w < v.x.length && i < RATE; i += 24) { let q = 0; for (let k = i; k < i + w; k++) q += v.x[k] ** 2; h.push(q); } const most = Math.max(...h); const half = (h.findIndex(q => q > most / 4) * 24 + w / 2) / RATE; if (!v.swell) v.hit = half - 0.01; e.half = half - v.hit; }      // a quick one stands at half its height just when its frame is seen
  for (const k of Object.keys(LAYERS)) if (LAYERS[k].over !== undefined && on(k)) for (let turn = 0; turn < 3; turn++) {
    const X = layers[k] = two(), mine = told.all.filter(e => e.layer === k); for (const e of mine) put(X, e.sound, e.at, e.x, e.x2, e.gain, (e.until ?? e.at + 1) - e.at); room(...X, LAYERS[k].room);
    for (const [i, e] of mine.entries()) { const from = Math.max(0, (e.at - 0.05) * RATE | 0), next = mine[i + 1] ? mine[i + 1].at - 0.01 : Infinity, m = loudest(weighed(...X, from, Math.min(n, Math.max(e.at + 0.09, Math.min(next, e.at + e.long)) * RATE | 0)), 0.04 * RATE); e.is = m.level - e.around; e.peak = from / RATE + m.at / RATE; if (turn < 2) e.gain *= dB(e.over - e.is); }
  }
  // together: nothing below 45 Hz, little above 6 kHz, from silence and to silence, at the loudness that is wanted
  const mix = two(), ends = i => { const t = i / RATE; return smooth(t / 1.6) * smooth((seconds - 0.03 - t) / 1.5); }; for (const X of Object.values(layers)) for (const c of [0, 1]) { filter(filter(filter(X[c], 'low', 6200), 'low', 6800), 'high', 45); for (let i = 0; i < n; i++) { X[c][i] *= ends(i); mix[c][i] += X[c][i]; } }
  const g = dB(LOUD - wholeLoudness(...mix)); for (const X of [mix, ...Object.values(layers)]) scale(X, g); for (const X of mix) { X[0] = 0; X[n - 1] = 0; }
  return { mix, layers, gain: g, events: told.all.map(({ sound, ...e }) => e), chords, places, seconds, scenes: told.scenes };
}

// 24 bits, with a trace of noise below the last one, so that quiet ends do not turn rough.
export function wav([L, R]) {
  const n = L.length, b = Buffer.alloc(44 + n * 6), r = chance(77); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 6, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 6, 28); b.writeUInt16LE(6, 32); b.writeUInt16LE(24, 34); b.write('data', 36); b.writeUInt32LE(n * 6, 40);
  for (let i = 0; i < n; i++) for (const [c, X] of [L, R].entries()) { const v = X[i] === 0 ? 0 : Math.max(-8388608, Math.min(8388607, Math.round(X[i] * 8388607 + r() - r()))); b.writeIntLE(v, 44 + 6 * i + 3 * c, 3); } return b;
}
export function writeSound(o, file, folder) { const s = synthesise(o); writeFileSync(file, wav(s.mix)); if (folder) { mkdirSync(folder, { recursive: true }); for (const [k, X] of Object.entries(s.layers)) writeFileSync(join(folder, `${k}.wav`), wav(X)); writeFileSync(join(folder, 'events.json'), JSON.stringify(s.events)); } return s; }
// Puts the track under a film. The pictures are copied as they are, so this takes a second or two.
export function underFilm(film, track, to = film, kbit = 160) {
  const part = `${to}.part.mp4`; execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', film, '-i', track, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', `${kbit}k`, '-ar', String(RATE), '-movflags', '+faststart', part]); rmSync(to, { force: true }); renameSync(part, to); return to;
}
