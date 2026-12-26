// The picture of one antenna on its own, in the designer: what it stands on, its elements with the field direction of every feed, its axes, a
// ruler, and its gain as a lobe. Elements are picked, moved and turned here; what comes of it is told to the designer, which holds the antenna.
//
// Lengths are drawn in centimetres. A drag moves the chosen elements in the plane through the first one that faces the eye most.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { alone, apertureM, gainTogether } from './antenna.js';
import { clearGroup, outlineBoxes, placeOf, quaternion, roomOf, segments, signLines } from './antennadraw.js';
import { color, isDark, seq } from './theme.js';
import { h } from './util.js';

const CM = 100, RANGE_DB = 30, STEP_DEG = 15;                           // metres to what is drawn; how far down the lobe goes; steps of a turn
const RODS = new Set(['dipole', 'hw_dipole', 'monopole']);
const css = c => new THREE.Color(c);
const line = (a, b, c, o = {}) => segments([[a, b, c]], o.width || 1.5, o.more);

export class AntennaView {
  // told: {select(Set), move([dx, dy, dz] in metres, done), turn([yaw, pitch] in degrees, done), grid(): metres}
  constructor(el, told) {
    this.el = el; this.told = told; this.gain = 'all'; this.selected = new Set(); this.marked = new Set();
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true }); this.renderer.setPixelRatio(window.devicePixelRatio || 1);
    el.append(this.renderer.domElement);
    this.ruler = h('div', { class: 'av-ruler' }, h('i'), h('span', { class: 'mono' })); this.box = h('div', { class: 'av-box', hidden: true });
    this.names = ['x', 'y', 'z'].map((n, i) => h('span', { class: 'av-axis mono', title: ['ahead', 'left', 'up'][i] }, n)); el.append(this.ruler, this.box, ...this.names);
    this.scene = new THREE.Scene(); this.scene.add(new THREE.HemisphereLight(0xffffff, 0xb8b8b4, 2.4)); const sun = new THREE.DirectionalLight(0xffffff, 1.4); sun.position.set(3, 1, 4); this.scene.add(sun);
    this.camera = new THREE.PerspectiveCamera(32, 1, 0.1, 1e5); this.camera.up.set(0, 0, 1);
    this.orbit = new OrbitControls(this.camera, this.renderer.domElement); this.orbit.addEventListener('change', () => this.render()); this.orbit.zoomSpeed = 1.2;
    this.parts = new THREE.Group(); this.lobe = new THREE.Group(); this.scene.add(this.parts, this.lobe);
    this.ray = new THREE.Raycaster();
    this.watch = new ResizeObserver(() => this.resize()); this.watch.observe(el); this._pointer(); this.retheme();
  }
  retheme() { this.renderer.setClearColor(color.sky, 1); if (this.m) this.draw(); }
  resize() { const w = this.el.clientWidth, k = this.el.clientHeight; if (!w || !k) return; this.renderer.setSize(w, k); this.camera.aspect = w / k; this.camera.updateProjectionMatrix(); this.render(); }

  // The antenna as asked for, its model (antenna.js), and boxes behind it. The eye keeps its place unless `frame` or the size has changed a lot.
  show(antenna, m, boxes, { frame = false } = {}) {
    this.antenna = antenna; this.m = m; this.boxes = boxes;
    for (const i of [...this.selected]) if (i >= m.elements.length) this.selected.delete(i);
    const reach = Math.max(apertureM(m) / 2, ...boxes.map(b => Math.hypot(...b.center.map((c, i) => Math.abs(c) + b.size[i] / 2))), m.lam / 3) * CM;
    if (frame || !this.reach || reach > 1.7 * this.reach || reach < this.reach / 1.7) { this.reach = reach; this.frame(); }
    this.draw();
  }
  frame() { this.orbit.target.set(0, 0, 0); this.camera.position.set(0.8, 0.52, 0.36).normalize().multiplyScalar(this.reach * 5.8); this.camera.near = this.reach / 50; this.camera.far = this.reach * 60; this.camera.updateProjectionMatrix(); this.orbit.update(); }
  setSelected(s) { this.selected = new Set(s); this.draw(); }
  setMarked(s) { this.marked = new Set(s); }
  setGain(which) { this.gain = which; this.drawLobe(); this.render(); }

  draw() {
    const m = this.m, g = this.parts; clearGroup(g);
    const room = roomOf(this.antenna, m) * CM, size = Math.min(room * 0.36, this.reach * 0.3), front = size * 0.16; this.size = size; this.front = front;
    for (const b of outlineBoxes(this.boxes, CM, size * 0.14, () => new THREE.MeshLambertMaterial({ color: css(color.board), transparent: true, opacity: isDark() ? 0.42 : 0.16, depthWrite: false, side: THREE.DoubleSide }))) {
      b.position.x -= size * 0.12; g.add(b); const edge = new THREE.LineSegments(new THREE.EdgesGeometry(b.geometry), new THREE.LineBasicMaterial({ color: css(color.edge) })); edge.position.copy(b.position); g.add(edge);
    }
    // the elements by their shape: a plate, a rod for dipoles, a ball for isotropic ones
    const shapes = { plate: new THREE.BoxGeometry(size * 0.16, size * 1.5, size * 1.5), rod: new THREE.CylinderGeometry(size * 0.12, size * 0.12, size * 1.8, 12).rotateX(Math.PI / 2), ball: new THREE.SphereGeometry(size * 0.5, 20, 14) };
    const kind = e => RODS.has(e.pattern) ? 'rod' : e.pattern === 'iso' ? 'ball' : 'plate', m4 = new THREE.Matrix4(), one = new THREE.Vector3(1, 1, 1), plain = css(color['body-2']), chosen = css(color.accent), odd = css(color.warn);
    this.solids = [];
    for (const [k, geometry] of Object.entries(shapes)) {
      const rows = m.elements.map((e, i) => i).filter(i => kind(m.elements[i]) === k); if (!rows.length) { geometry.dispose(); continue; }
      const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshLambertMaterial({ color: 0xffffff }), rows.length); mesh.userData.rows = rows;
      rows.forEach((i, n) => { mesh.setMatrixAt(n, m4.compose(placeOf(m, i, CM, 0), quaternion(m.turns[i]), one)); mesh.setColorAt(n, this.selected.has(i) ? chosen : this.marked.has(i) ? odd : plain); });
      g.add(mesh); this.solids.push(mesh);
    }
    g.add(segments(signLines(m, { scale: CM, front, half: size * 1.05 }), 3));
    this._handle(g); this._axes(g); this.drawLobe(); this.render();
  }
  // Where the first chosen element looks, with a ball to turn it by.
  _handle(g) {
    this.ball = null; const i = this.first(); if (i === null) return;
    const from = placeOf(this.m, i, CM, 0), ahead = new THREE.Vector3(1, 0, 0).applyQuaternion(quaternion(this.m.turns[i])), l = Math.max(this.size * 4, this.reach * 0.55), to = from.clone().addScaledVector(ahead, l);
    g.add(line(from, to, color.accent, { width: 2 }));
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(this.reach * 0.045, 18, 12), new THREE.MeshLambertMaterial({ color: css(color.accent) })); this.ball.position.copy(to); this.ball.userData.length = l; g.add(this.ball);
  }
  _axes(g) {
    const l = this.reach * 1.3; this.tips = [[l, 0, 0], [0, l, 0], [0, 0, l]].map(p => new THREE.Vector3(...p));
    for (const t of this.tips) g.add(line(new THREE.Vector3(), t, color['ink-3'], { width: 1 }));
  }
  first() { return this.selected.size ? Math.min(...this.selected) : null; }

  // The gain over all directions as a lobe: its length and its colour count the dB above RANGE_DB below the peak.
  drawLobe(coarse = false) {
    clearGroup(this.lobe); this.peak = null; if (!this.m || this.gain === 'off') return this.told.peak(null);
    const i = this.first() ?? 0, m = this.gain === 'element' ? alone(this.m, i) : this.m, wide = apertureM(m), n = m.elements.length;
    const step = Math.max(n > 1024 ? 6 : coarse || n > 256 ? 4 : 1.5, Math.min(5, wide ? 57.3 * m.lam / wide / 5 : 5)), rows = 2 * Math.round(90 / step), cols = 2 * rows, dirs = new Float64Array(3 * (rows + 1) * (cols + 1));
    for (let r = 0; r <= rows; r++) for (let c = 0; c <= cols; c++) { const t = Math.PI * r / rows, p = 2 * Math.PI * c / cols, k = 3 * (r * (cols + 1) + c); dirs[k] = Math.sin(t) * Math.cos(p); dirs[k + 1] = Math.sin(t) * Math.sin(p); dirs[k + 2] = Math.cos(t); }
    const own = this.gain === 'element' ? { ...m, elements: [{ ...m.elements[0], position: [0, 0, 0] }] } : m, G = gainTogether(own, dirs);
    let top = 0, best = 0; G.forEach((v, k) => { if (v > top) { top = v; best = k; } });
    top = this._summit(own, [0, 1, 2].map(j => dirs[3 * best + j]), step, top);
    this.peak = 10 * Math.log10(top); this.told.peak(this.peak, RANGE_DB, this.gain === 'element' ? i : null);
    const R = this.reach * 1.3, at = this.gain === 'element' ? placeOf(this.m, i, CM, 0) : new THREE.Vector3(), pos = new Float32Array(dirs.length), col = new Float32Array(dirs.length), index = [];
    for (let k = 0; k < G.length; k++) { const x = Math.max(0, 1 + 10 * Math.log10(G[k] / top) / RANGE_DB) || 0, c = seq(0.12 + 0.76 * x); for (const j of [0, 1, 2]) { pos[3 * k + j] = dirs[3 * k + j] * x * R; col[3 * k + j] = (c[j] / 255) ** 2.2; } }
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { const a = r * (cols + 1) + c, b = a + cols + 1; index.push(a, b, a + 1, b, b + 1, a + 1); }
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); geo.setIndex(index);
    const skin = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: isDark() ? 0.3 : 0.36, side: THREE.DoubleSide, depthWrite: false })); skin.position.copy(at); skin.renderOrder = 3; this.lobe.add(skin);
  }

  // The peak between the directions of the grid, near the best of them.
  _summit(m, k, step, top) {
    for (let d = step / 2 * Math.PI / 180; d > 1e-4; d /= 2) {
      const t = Math.acos(Math.max(-1, Math.min(1, k[2]))), p = Math.atan2(k[1], k[0]), near = [];
      for (const a of [-d, 0, d]) for (const b of [-d, 0, d]) { const u = t + a, v = p + b / Math.max(0.05, Math.sin(t)); near.push(Math.sin(u) * Math.cos(v), Math.sin(u) * Math.sin(v), Math.cos(u)); }
      gainTogether(m, near).forEach((g, i) => { if (g > top) { top = g; k = near.slice(3 * i, 3 * i + 3); } });
    }
    return top;
  }

  render() { if (this._raf) return; this._raf = requestAnimationFrame(() => { this._raf = null; this._render(); }); }
  _render() {
    const w = this.el.clientWidth, k = this.el.clientHeight; if (!w || !k || !this.m) return;
    for (const g of [this.parts, this.lobe]) g.traverse(o => { if (o.material && o.material.resolution) o.material.resolution.set(w, k); });
    this.renderer.render(this.scene, this.camera);
    this.tips.forEach((t, i) => { const p = t.clone().multiplyScalar(1.06).project(this.camera); this.names[i].style.transform = `translate(${((p.x + 1) / 2 * w).toFixed(1)}px, ${((1 - p.y) / 2 * k).toFixed(1)}px) translate(-50%, -50%)`; });
    // the ruler: a round length as it looks at the middle of the antenna
    const px = k / (2 * Math.tan(this.camera.fov * Math.PI / 360) * this.camera.position.distanceTo(this.orbit.target)), most = 110 / px, unit = 10 ** Math.floor(Math.log10(most)), cm = [5, 2, 1].map(f => f * unit).find(v => v <= most);
    this.ruler.firstChild.style.width = cm * px + 'px'; this.ruler.lastChild.textContent = `${+cm.toPrecision(3)} cm = ${+(cm / CM / this.m.lam).toPrecision(2)} λ`;
  }

  // ------------------------------------------------------------------ picking, moving, turning
  _at(e) { const r = this.renderer.domElement.getBoundingClientRect(); this.ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2), this.camera); return this.ray; }
  _hit(e) {
    const ray = this._at(e); if (this.ball && ray.intersectObject(this.ball, false).length) return { ball: true };
    const hit = ray.intersectObjects(this.solids || [], false)[0]; return hit ? { element: hit.object.userData.rows[hit.instanceId] } : null;
  }
  _pointer() {
    const dom = this.renderer.domElement; let busy = null;
    dom.addEventListener('pointermove', e => { if (!busy && !e.buttons) dom.style.cursor = this._hit(e) ? 'grab' : ''; });
    // Before the orbit hears of it: a press on an element or on the ball is a drag of that, with Shift on nothing a frame around several.
    dom.addEventListener('pointerdown', e => {
      if (e.button !== 0) return; const hit = this._hit(e), start = [e.clientX, e.clientY];
      if (!hit && !e.shiftKey) { this._click = start; return; }
      e.stopImmediatePropagation(); dom.setPointerCapture(e.pointerId); this.orbit.enabled = false;
      if (hit && hit.ball) busy = this._turning();
      else if (hit) {
        const i = hit.element, was = this.selected.has(i);
        if (e.shiftKey || e.ctrlKey) { const s = new Set(this.selected); if (was) s.delete(i); else s.add(i); this.told.select(s); busy = { move() {}, up() {} }; }
        else { if (!was) this.told.select(new Set([i])); busy = this._moving(i, e, was); }
      } else busy = this._framing(start);
    }, true);
    dom.addEventListener('pointermove', e => { if (busy) busy.move(e); });
    const end = e => {
      if (busy) { const b = busy; busy = null; this.orbit.enabled = true; b.up(e); return; }
      if (this._click && Math.hypot(e.clientX - this._click[0], e.clientY - this._click[1]) < 4) this.told.select(new Set());
      this._click = null;
    };
    dom.addEventListener('pointerup', end); dom.addEventListener('pointercancel', end);
  }
  _moving(i, e, was) {
    const p0 = new THREE.Vector3(...this.m.elements[i].position).multiplyScalar(CM), eye = this.camera.getWorldDirection(new THREE.Vector3()), k = [0, 1, 2].reduce((a, b) => Math.abs(eye.getComponent(b)) > Math.abs(eye.getComponent(a)) ? b : a, 0);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3().setComponent(k, 1), p0), hit = new THREE.Vector3(), from = this._at(e).ray.intersectPlane(plane, new THREE.Vector3()) || p0.clone(); let moved = false;
    return {
      move: ev => {
        if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 4 || !this._at(ev).ray.intersectPlane(plane, hit)) return;
        moved = true; const grid = ev.altKey ? 0 : this.told.grid() * CM;
        const d = [0, 1, 2].map(j => { if (j === k) return 0; const to = p0.getComponent(j) + hit.getComponent(j) - from.getComponent(j); return ((grid ? Math.round(to / grid) * grid : to) - p0.getComponent(j)) / CM; });
        this.told.move(d, false);
      },
      up: () => { if (moved) this.told.move(null, true); else if (was) this.told.select(new Set([i])); },
    };
  }
  _turning() {
    const from = placeOf(this.m, this.first(), CM, 0), ball = new THREE.Sphere(from, this.ball.userData.length), p = new THREE.Vector3(); let moved = false;
    return {
      move: e => {
        const ray = this._at(e).ray; if (!ray.intersectSphere(ball, p)) ray.closestPointToPoint(from, p);
        const v = p.clone().sub(from).normalize(), snap = x => e.altKey ? +x.toFixed(1) : Math.round(x / STEP_DEG) * STEP_DEG; moved = true;
        this.told.turn([snap(Math.atan2(v.y, v.x) * 180 / Math.PI), snap(Math.atan2(-v.z, Math.hypot(v.x, v.y)) * 180 / Math.PI)], false);
      },
      up: () => { if (moved) this.told.turn(null, true); },
    };
  }
  _framing([x0, y0]) {
    const r = this.el.getBoundingClientRect(); let last = null;
    return {
      move: e => { const l = Math.min(x0, e.clientX) - r.left, t = Math.min(y0, e.clientY) - r.top, w = Math.abs(e.clientX - x0), k = Math.abs(e.clientY - y0); last = [l, t, l + w, t + k]; this.box.hidden = false; Object.assign(this.box.style, { left: l + 'px', top: t + 'px', width: w + 'px', height: k + 'px' }); },
      up: () => {
        this.box.hidden = true; if (!last) return; const s = new Set(this.selected);
        this.m.elements.forEach((_, i) => { const p = placeOf(this.m, i, CM, 0).project(this.camera), x = (p.x + 1) / 2 * r.width, y = (1 - p.y) / 2 * r.height; if (x >= last[0] && x <= last[2] && y >= last[1] && y <= last[3]) s.add(i); });
        this.told.select(s);
      },
    };
  }
}
