// The scene of Simulation: what is being prepared, drawn as it changes and changed where it is drawn. Stations can be
// picked, dragged and turned; users can be ticked (a moving world) or placed and dragged (a still scene); the world moves
// with the time; the rays of a tried instant are shown.
//
// What can be taken hold of lies above the picture as small buttons that follow their point of the scene, so they are easy
// to hit from any distance and work with the keyboard.
import * as THREE from 'three';
import { h } from './util.js';
import { color, onTheme } from './theme.js';
import { SceneView } from './scene3d.js';
import { Bodies } from './bodies.js';
import { sectorsOf } from './draft.js';

const ARM = 16;                                                       // length of a station's arrow, as SceneView draws it
const MAX_HANDLES = 200;                                              // more users than this are drawn as dots only

export class BenchScene {
  // on: {pickStation(name), moveStation(name, [x, y]), turnStation(name, azimuth), toggleUser(id), pickGround([x, y, z]), clickMap(clientX, clientY), movePoint(i, [x, y]), changed()};
  // the move calls come while dragging, `changed` once at the end.
  constructor(el, on) {
    this.el = el; this.on = on; this.handles = []; this.adding = null;
    this.view = new SceneView(el, { onRender: () => this._follow() });
    this.view.setOpts({ link: false, showBeam: true });
    this.layer = h('div', { class: 'bh-layer' }); el.append(this.layer);
    this.extra = new THREE.Group(); this.view.scene.add(this.extra);                         // tracks
    this.motion = null; this.bodies = null; this.time = 0; this.state = null; this.framed = false;
    el.addEventListener('click', e => { if (e.target.tagName !== 'CANVAS' || this._moved(e)) return; if (this.adding) on.pickGround(this.view.surfaceAt(e.clientX, e.clientY)); else if (this.state && this.state.step === 'users') on.clickMap(e.clientX, e.clientY); });
    el.addEventListener('pointerdown', e => { this.down = [e.clientX, e.clientY]; }, true);
    onTheme(() => { this.view.retheme(); if (this.state) this.show(this.state); });
  }
  _moved(e) { return this.down && Math.hypot(e.clientX - this.down[0], e.clientY - this.down[1]) > 4; }

  async setMeshes(files) {
    const key = JSON.stringify(files);
    if (key === this.meshKey) return;
    this.meshKey = key; await this.view.loadScene(files);
  }
  setMotion(motion, cars) {
    if (this.bodies) this.bodies.dispose();
    this.motion = motion; this.bodies = motion ? new Bodies(motion.agents, cars) : null;
    if (this.bodies) this.view.scene.add(this.bodies.group);
  }
  // Click on the ground to place something ('station', 'user' or 'car'), or null. as: the preset of a station.
  setAdding(what, as = null) { this.adding = what; this.addingAs = as; this.el.classList.toggle('adding', !!what); }

  // Draws the draft for one step of the page. s: {stations, picked, panel, lam: the wavelength in metres, step, users: Set, window, points, dots, crowns, bare: without leaves, house: the building that is
  // looked into with its floor, kinds: buildings to be shown in the colour of their walls, more: [{at, text}] of whoever is still to be added}
  show(s) {
    this.state = s;
    this.drawStations(); this.view.setHouse(s.house || null); this.view.setKinds(s.kinds && s.kinds.length ? s.kinds : null);
    this.view.setUsers((s.dots || []).map((p, i) => ({ id: i, position: p, los: true, color: color.accent })));
    this.view.setCrowns(s.crowns || [], s.bare); this._lines(s); this._handles(s);
    if (this.bodies) this.bodies.paint(new Set(this.motion.users.filter(u => s.users.has(u.id)).map(u => u.row)));
    this.setTime(this.time);
    if (!this.framed && s.stations.length) { this.framed = true; this.frame(); }
  }
  // The stations alone, for every move of a drag: the handles stay as they are.
  drawStations() {
    const s = this.state;
    this.view.setStations('A', s.stations.filter(x => x.on).flatMap(sectorsOf).map(x => ({ name: x.name, site: x.site, sector: x.sector, position: x.position, orientation: [x.azimuth_deg * Math.PI / 180, x.downtilt_deg * Math.PI / 180, 0], panel: s.panel })), '*', null, s.lam);
    for (const l of this.view.labels.A) l.el.remove(); this.view.labels.A = [];             // the handles carry the names
  }
  frame() {
    const s = this.state, pts = [...s.stations.filter(x => x.on).map(x => x.position), ...(s.dots || []), ...(s.points || [])];
    const ball = new THREE.Box3().setFromPoints(pts.map(p => new THREE.Vector3(...p))).getBoundingSphere(new THREE.Sphere()), v = this.view, narrow = Math.min(1, this.el.clientWidth / this.el.clientHeight);
    const d = Math.max(60, ball.radius) / Math.sin(v.persp.fov * Math.PI / 360) / narrow;                                    // seen from the south, half from above
    v.ctlP.target.set(ball.center.x, ball.center.y, 0); v.persp.position.set(ball.center.x - 0.2 * d, ball.center.y - 0.6 * d, 0.77 * d); v.ctlP.update(); v.frameAll(pts); v.tie();
  }
  // The building that a place of the picture shows, as high as it is drawn, or null.
  buildingAt(clientX, clientY, buildings, opened) {
    const ray = this.view.rayAt(clientX, clientY).ray, hit = new THREE.Vector3(); let best = null, near = Infinity;
    for (const b of buildings) for (const [x0, x1, y0, y1, height] of b.boxes) {
      const top = opened && opened.name === b.name ? opened.floor * opened.storey_m : this.view.clip;
      if (!ray.intersectBox(new THREE.Box3(new THREE.Vector3(x0, y0, 0), new THREE.Vector3(x1, y1, Math.min(height, top))), hit)) continue;
      const d = hit.distanceTo(ray.origin); if (d < near) { near = d; best = b; }
    }
    return best;
  }
  // Comes to a building, from the side the camera is on.
  lookAt(b) {
    const box = new THREE.Box3(); for (const [x0, x1, y0, y1] of b.boxes) box.expandByPoint(new THREE.Vector3(x0, y0, 0)).expandByPoint(new THREE.Vector3(x1, y1, 0));
    const c = box.getCenter(new THREE.Vector3()), v = this.view, d = v.persp.position.clone().sub(v.ctlP.target).normalize().multiplyScalar(1.9 * box.getSize(new THREE.Vector3()).length());
    if (v.mode === 'plan') v.frameAll([box.min.toArray(), box.max.toArray()]); else v.lookFrom(c.clone().add(d), c);
  }
  setTime(t) {
    this.time = t;
    if (this.motion) { this.bodies.move(this.motion.at(t)); for (const u of this.motion.usersNow()) { const g = this.handles.find(x => x.user === u.id); if (g) { g.at = u.position; g.hidden = !u.on; } } }
    this.view.render();
  }
  // The rays of one link of a trial (an answer of /api/link), or null.
  setRays(answer) { this.view.setOpts({ link: !!answer }); this.view.setPaths('A', answer); }

  _lines(s) {
    for (const c of [...this.extra.children]) { c.geometry.dispose(); c.material.dispose(); this.extra.remove(c); }
    if (this.motion) for (const u of this.motion.users) {
      const all = this.motion.track(u), on = s.users.has(u.id), i = t => Math.round((t - this.motion.start) / this.motion.step), part = on ? all.slice(i(s.window[0]), i(s.window[1]) + 1) : [];
      for (const [pts, c, o] of [[all, color['ink-3'], 0.3], [part, color.accent, 0.95]]) if (pts.length > 1) this.extra.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts.map(p => new THREE.Vector3(p[0], p[1], p[2] + 0.15))), new THREE.LineBasicMaterial({ color: c, transparent: true, opacity: o })));
    }
  }

  // ------------------------------------------------------------------------------------------- handles
  // While one is held they stay, or it would slip out of the hand when the engine's answer comes; they are made anew once it is let go.
  _handles(s) {
    const tipOf = x => { const a = x.azimuth_deg * Math.PI / 180, d = x.downtilt_deg * Math.PI / 180, [px, py, pz] = x.position; return [px + ARM * Math.cos(d) * Math.cos(a), py + ARM * Math.cos(d) * Math.sin(a), pz - ARM * Math.sin(d)]; };      // the end of the arrow of a station
    if (this.held) { this.late = true; return; }
    this.layer.replaceChildren(); this.handles = [];
    const add = (at, attrs, text, o = {}) => { const el = h('button', attrs, text), g = { el, at, ...o }; this.handles.push(g); this.layer.append(el); return g; };
    for (const x of s.stations) {
      const edit = s.step === 'stations', g = add([...x.position.slice(0, 2), x.position[2] + 2.2], { class: `bh station${x.on ? ' on' : ''}${s.picked === x.name && edit ? ' picked' : ''}`, title: edit ? 'Click to edit, drag to move' : `${x.sectors > 1 ? 'Site' : 'Station'} ${x.name}` }, x.name);
      g.el.onclick = () => { if (!g.dragged) this.on.pickStation(x.name); };
      if (!edit) continue;
      let tip = null;
      this._drag(g, x.position[2], p => { this.on.moveStation(x.name, p); g.at = [...p, x.position[2] + 2.2]; if (tip) tip.at = tipOf(x); });
      if (s.picked === x.name && x.on) {
        tip = add(tipOf(x), { class: 'bh turn', title: `Drag to turn the ${x.sectors > 1 ? 'site' : 'station'}` }, '');
        this._drag(tip, x.position[2], p => { const az = Math.atan2(p[1] - x.position[1], p[0] - x.position[0]) * 180 / Math.PI; this.on.turnStation(x.name, Math.round(az)); tip.at = tipOf(x); });
      }
    }
    if (this.motion && s.step !== 'stations' && s.step !== 'scene') for (const u of this.motion.users) add([0, 0, 0], { class: 'bh user' + (s.users.has(u.id) ? ' on' : ''), title: `User ${u.id}: click to take it or leave it out`, onclick: () => this.on.toggleUser(u.id) }, String(u.id), { user: u.id });
    for (const m of s.more || []) add(m.at, { class: 'bh user fresh', title: 'Not in the world yet' }, m.text);
    if (s.points && s.points.length <= MAX_HANDLES) s.points.forEach((p, i) => { const g = add(p, { class: 'bh user on', title: 'Drag to move this user' }, String(i + 1)); this._drag(g, p[2], q => { this.on.movePoint(i, q); g.at = [...q, p[2]]; }); });
  }
  // Moves a handle in the horizontal plane of its point; `move` gets [x, y].
  _drag(g, z, move) {
    g.el.onpointerdown = e => {
      if (e.button) return;
      g.el.setPointerCapture(e.pointerId); g.dragged = false; this.held = g; const from = [e.clientX, e.clientY];
      g.el.onpointermove = ev => {
        if (!g.dragged && Math.hypot(ev.clientX - from[0], ev.clientY - from[1]) < 4) return;
        const p = this.view.toPlane(ev.clientX, ev.clientY, z); if (!p) return;
        g.dragged = true; move([+p[0].toFixed(2), +p[1].toFixed(2)]); this.view.render();
      };
    };
    g.el.onpointerup = g.el.onpointercancel = g.el.onlostpointercapture = () => {
      if (this.held !== g) return;
      g.el.onpointermove = null; this.held = null; const late = this.late; this.late = false;
      if (g.dragged) this.on.changed(); else if (late) setTimeout(() => this._handles(this.state));         // after the click that follows
    };
  }
  _follow() {
    const w = this.el.clientWidth, hh = this.el.clientHeight;
    for (const g of this.handles) {
      const p = this.view.toScreen(g.at), show = p.seen && !g.hidden && p.x > -20 && p.x < w + 20 && p.y > -10 && p.y < hh + 10;
      g.el.style.display = show ? '' : 'none';
      if (show) g.el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, -50%)`;
    }
  }
}
