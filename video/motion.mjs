// How things move between the keys of the storyboard. Everything is a function of the second in the scene.
const share = (keys, t) => { let i = 0; while (i < keys.length - 2 && t > keys[i + 1][0]) i++; const [a, b] = [keys[i], keys[i + 1]]; return { i, a, b, dt: b[0] - a[0], u: Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0]))) }; };
const hermite = (p, q, v, w, u) => { const uu = u * u, u3 = uu * u; return (2 * u3 - 3 * uu + 1) * p + (u3 - 2 * uu + u) * v + (3 * uu - 2 * u3) * q + (u3 - uu) * w; };

// From 0 to 1, slow at both ends.
export const settle = u => { u = Math.min(1, Math.max(0, u)); return u * u * (3 - 2 * u); };

// Through all keys [second, [x, y, z]] in one smooth way, at rest at the first and the last one and between two that are the same.
export function glide(keys, t) {
  if (keys.length < 2) return keys[0][1];
  const { i, a, b, dt, u } = share(keys, t), slope = (k, c) => k <= 0 || k >= keys.length - 1 || keys[k][1].every((v, i) => v === keys[k + 1][1][i]) || keys[k][1].every((v, i) => v === keys[k - 1][1][i]) ? 0 : (keys[k + 1][1][c] - keys[k - 1][1][c]) / (keys[k + 1][0] - keys[k - 1][0]);
  return a[1].map((v, c) => hermite(v, b[1][c], slope(i, c) * dt, slope(i + 1, c) * dt, u));
}

// A camera, {from, to}, from keys {at, from, to} or {at, to, far, az, el}: how far from the place it looks at, from which side (degrees from east towards north) and how high above
// the horizon. With one key of the second kind the whole way goes round that place, which is what a flight up to a view from above needs.
export function cameraAt(keys, t) {
  if (!keys.some(k => k.far)) return { from: glide(keys.map(k => [k.at, k.from]), t), to: glide(keys.map(k => [k.at, k.to]), t) };
  const R = Math.PI / 180, round = k => { if (k.far) return [...k.to, k.far, k.az, k.el]; const d = k.from.map((v, i) => v - k.to[i]), far = Math.hypot(...d); return [...k.to, far, Math.atan2(d[1], d[0]) / R, Math.asin(d[2] / far) / R]; };
  const [x, y, z, far, az, el] = glide(keys.map(k => [k.at, round(k)]), t), flat = far * Math.cos(el * R); return { from: [x + flat * Math.cos(az * R), y + flat * Math.sin(az * R), z + far * Math.sin(el * R)], to: [x, y, z] };
}

// The time of the run: through its keys [second, ms] without ever going back, so that fast changes smoothly into slow (monotone cubic of Fritsch and Carlson).
export function steady(keys, t) {
  if (keys.length < 2) return keys[0][1];
  const pace = keys.slice(1).map((k, i) => (k[1] - keys[i][1]) / (k[0] - keys[i][0])), slope = k => k === 0 ? pace[0] : k === pace.length ? pace[k - 1] : pace[k - 1] * pace[k] <= 0 ? 0 : 2 / (1 / pace[k - 1] + 1 / pace[k]);
  const { i, a, b, dt, u } = share(keys, t); return hermite(a[1], b[1], slope(i) * dt, slope(i + 1) * dt, u);
}

// The one pointer of a scene. steps: everything that is clicked, typed or dragged, in order of time, [{at, for, place}] with its place in the frame now. It comes to each place
// shortly before it is pressed, travels on to the next, also from one picture to another, and goes when there is nothing left to do.
const WAY = 0.55, REST = 0.1, STAY = 0.6;                                // seconds on the way, between arriving and pressing, and after the last one
export function pointerOf(steps, t) {
  const over = s => s.at + (s.for || 0), last = steps.findLast(s => t >= over(s)), held = steps.find(s => s.at <= t && t < over(s)), next = steps.find(s => s.at > t);
  if (held) return { at: held.place, down: 1, opacity: 1 };
  const since = last ? t - over(last) : Infinity, down = Math.max(0, 1 - since / 0.25);
  if (!next) return last && since < STAY + 0.4 ? { at: last.place, down, opacity: 1 - settle((since - STAY) / 0.4) } : null;
  const way = Math.min(WAY, last ? next.at - over(last) - REST : WAY), u = (t - (next.at - REST - way)) / way; if (!last && u <= 0) return null;
  const from = last ? last.place : next.place.map((v, i) => v + [140, 180][i]), k = settle(u); return { at: from.map((v, i) => v + k * (next.place[i] - v)), down, opacity: last ? 1 : settle(u / 0.6) };
}

// Numbers or lists of numbers through keys [second, value], at rest at every key: places, widths, how much of something is there.
export function keyed(keys, t) {
  if (!Array.isArray(keys) || !Array.isArray(keys[0])) return keys;
  if (t <= keys[0][0] || keys.length < 2) return keys[0][1];
  const { a, b, u } = share(keys, t), k = settle(u), mix = (p, q) => p + k * (q - p); return Array.isArray(a[1]) ? a[1].map((p, i) => p == null || b[1][i] == null ? b[1][i] : mix(p, b[1][i])) : mix(a[1], b[1]);
}
