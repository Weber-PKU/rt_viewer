// Moving about with the keyboard, in every view of the scene: W A S D over the ground in the direction of view, Q down and E up, faster
// with Shift. The way covered depends on the time a key is held and not on how often the screen is drawn. The keys belong to the
// place on the keyboard, whatever is printed there.
import { h } from './util.js';
import { slider } from './controls.js';

const KEY = 'rtv.speed', WAY = { KeyD: [1, 0, 0], KeyA: [-1, 0, 0], KeyW: [0, 1, 0], KeyS: [0, -1, 0], KeyE: [0, 0, 1], KeyQ: [0, 0, -1] };
const FASTER = 4, LONGEST_S = 1;                                         // Shift; the longest time that one frame may stand for, after the page was held up
let speed = +localStorage.getItem(KEY) || 15, view = () => null, last = 0, fast = false, frame = null;
const held = new Set();

// get(): what is moved, something with fly(right, ahead, up) in metres, or null while there is nothing to move.
export function initFly(get) {
  view = get;
  document.addEventListener('keydown', e => {
    if (e.key === 'Shift') { advance(); fast = true; }
    if (!WAY[e.code] || e.ctrlKey || e.metaKey || e.altKey || writes(document.activeElement) || !view()) return;
    e.preventDefault(); if (held.has(e.code)) return;
    advance(); held.add(e.code); if (!frame) frame = requestAnimationFrame(step);
  });
  document.addEventListener('keyup', e => { if (e.key === 'Shift' || held.has(e.code)) advance(); if (e.key === 'Shift') fast = false; held.delete(e.code); });
  for (const [on, what] of [[window, 'blur'], [document, 'visibilitychange']]) on.addEventListener(what, () => { held.clear(); fast = false; });
}
// Whether what has the focus takes letters: a slider or a tick does not.
const writes = el => !!el && (el.isContentEditable || ['SELECT', 'TEXTAREA'].includes(el.tagName) || el.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'button'].includes(el.type));

function step() { advance(); frame = held.size ? requestAnimationFrame(step) : null; }
function advance() {
  const now = performance.now(), s = Math.min(LONGEST_S, (now - last) / 1000) * speed * (fast ? FASTER : 1), v = held.size && view(); last = now;
  if (!v) { if (held.size && !v) held.clear(); return; }
  const [x, y, z] = [...held].reduce((a, k) => a.map((n, i) => n + WAY[k][i]), [0, 0, 0]), l = Math.hypot(x, y) || 1;
  if (x || y || z) v.fly(x / l * s, y / l * s, z * s);
}

// The button for the corner of a scene, with the keys and the speed behind it.
export function flyButton() {
  const panel = h('div', { class: 'fly card', hidden: true }), b = h('button', { class: 'btn-round glass', title: 'Move with the keyboard: keys and speed' }, h('span', { html: '<svg viewBox="0 0 16 16"><path d="M8 1.8v12.4M1.8 8h12.4M6.2 3.6 8 1.8l1.8 1.8M6.2 12.4 8 14.2l1.8-1.8M3.6 6.2 1.8 8l1.8 1.8M12.4 6.2 14.2 8l-1.8 1.8" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>' }));
  b.onclick = () => {
    panel.hidden = !panel.hidden; b.classList.toggle('on', !panel.hidden); if (panel.hidden) return;
    const [bar, now] = slider({ min: 1, max: 200, value: speed, log: true, fmt: v => `${v} m/s`, onInput: v => { speed = v; localStorage.setItem(KEY, v); } });
    panel.replaceChildren(h('div', { class: 'srow' }, h('span', { class: 'label' }, 'Speed'), bar, now), ...[['W A S D', 'over the ground'], ['Q E', 'down, up'], ['Shift', `${FASTER} times as fast`]].map(([k, what]) => h('div', { class: 'fly-key' }, h('span', { class: 'mono' }, k), what)));
  };
  return h('div', { class: 'fly-box' }, b, panel);
}
