// The plan of one floor of a building, north up: its outer walls, the users on it, and a click for the place of a new one.
import { h } from './util.js';
import { depthOf, isInside, outerWalls, wingsOn } from './indoors.js';

const NS = 'http://www.w3.org/2000/svg', WIDE = 380, HIGH = 260, EDGE = 14;                       // largest size in pixels, and the margin round the building
const svg = (tag, a = {}, text) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); if (text) e.textContent = text; return e; };

// b: a building; floor; users: [{at: [x, y], name, fresh}]; pick([x, y]): called with a place inside, null where nobody can be put.
export function floorPlan({ b, floor, users, pick }) {
  const all = b.boxes, x0 = Math.min(...all.map(w => w[0])), x1 = Math.max(...all.map(w => w[1])), y0 = Math.min(...all.map(w => w[2])), y1 = Math.max(...all.map(w => w[3]));
  const k = Math.min((WIDE - 2 * EDGE) / (x1 - x0), (HIGH - 2 * EDGE - 12) / (y1 - y0)), W = (x1 - x0) * k + 2 * EDGE, H = (y1 - y0) * k + 2 * EDGE + 12, X = x => EDGE + (x - x0) * k, Y = y => EDGE + (y1 - y) * k;
  const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'fp' + (pick ? ' pick' : '') + (b.walls ? ` ${b.walls}` : ''), role: 'img', 'aria-label': `Plan of floor ${floor} of ${b.name}` }), wings = wingsOn(b, floor);
  s.style.maxWidth = `${W}px`;
  const lines = (boxes, cls) => { for (const [xa, ya, xb, yb] of outerWalls(boxes)) s.append(svg('line', { x1: X(xa), y1: Y(ya), x2: X(xb), y2: Y(yb), class: cls })); };
  for (const [xa, xb, ya, yb] of wings) s.append(svg('rect', { x: X(xa), y: Y(yb), width: (xb - xa) * k, height: (yb - ya) * k, class: 'fp-floor' }));
  if (wings.length < all.length) lines(all, 'fp-lower');                                      // parts of the building that end below this floor
  lines(wings, 'fp-wall');
  for (const u of users) { const [x, y] = u.at, g = svg('g', { class: 'fp-user' + (u.fresh ? ' fresh' : '') }); g.append(svg('circle', { cx: X(x), cy: Y(y), r: 7 }), svg('text', { x: X(x), y: Y(y) + 3 }, u.name)); s.append(g); }
  const bar = [50, 20, 10, 5].find(m => m * k < W / 3) || 5; s.append(svg('path', { d: `M${EDGE} ${H - 10}h${bar * k}`, class: 'fp-bar' }), svg('text', { x: EDGE + bar * k + 5, y: H - 7, class: 'fp-say' }, `${bar} m`));
  const say = svg('text', { x: W - EDGE, y: H - 7, class: 'fp-say end' }), dot = svg('circle', { r: 4, class: 'fp-here', visibility: 'hidden' }); s.append(say, dot);
  const at = e => { const r = s.getBoundingClientRect(), f = W / r.width; return [+(x0 + ((e.clientX - r.left) * f - EDGE) / k).toFixed(1), +(y1 - ((e.clientY - r.top) * f - EDGE) / k).toFixed(1)]; };
  if (pick) {
    s.onpointermove = e => { const p = at(e), ok = isInside(wings, ...p); dot.setAttribute('visibility', ok ? 'visible' : 'hidden'); dot.setAttribute('cx', X(p[0])); dot.setAttribute('cy', Y(p[1])); say.textContent = ok ? `${depthOf(b, floor, ...p).toFixed(1)} m behind the wall` : ''; };
    s.onpointerleave = () => { dot.setAttribute('visibility', 'hidden'); say.textContent = ''; };
    s.onclick = e => { const p = at(e); if (isInside(wings, ...p)) pick(p); };
  }
  return h('div', { class: 'fp-box' }, s);
}
