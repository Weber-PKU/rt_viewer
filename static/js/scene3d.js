// The 3D scene: buildings by material, stations with their panel and orientation, users, and the drawn rays.
// With a reference, the reference side (B) and the current side (A) each have their own station, user and rays; the
// buildings and the other users are those of the current run and are shared.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { House, kindCovers } from './house.js';
import { CLASSES, GROUND, drawnRelMin } from './util.js';
import { FOV, MAX_POLAR, middleOf, TAN, walk } from './camera.js';
import { CLASS_COLOR, color, hexToRgb, matColor, seq } from './theme.js';
import { faces, isArray, model, outlineOf } from './antenna.js';
import { clearGroup, elementDiscs, lobeFor, outlineBoxes, roomOf, segments, signLines } from './antennadraw.js';
import { beforeMast, isSector } from './sites.js';

const PANEL_SCALE = 8;           // the 34 cm panel is drawn 8 times larger
const FRONT = 0.115, BOARD = 0.22;                                // of the drawn elements ahead of the middle of their board, and its thickness, in m
const USER_SIZE = 1.6, ONE_SIZE = 1.3;                            // to which the antenna of a user is drawn, with several elements and with one, in m
const ARROW = 16;                                                 // length of the arrow that shows where a station looks, in m
const LOBE = { station: 4, user: 2 }, LOBE_PER_WIDTH = 0.65;      // length of a lobe at its peak in m; of a wide panel at least this share of its width as drawn, which would hide it
const ON_USER = 3, OVER_RAYS = 12;                                // drawing order: a user's antenna comes after the buildings, their edges and the crowns (1 to 2.5), and a lobe after the rays too (5 and up)
const SIDES = ['A', 'B'];
const BESIDE = new Set(['tree_wood', 'street_clutter_metal']);     // what stands near a building and is no part of it

function euler(o) { return new THREE.Euler(o[2], o[1], o[0], 'ZYX'); }   // Sionna R = Rz(yaw) Ry(pitch) Rx(roll)
// Turns the panel of a station; one of several round a mast also goes round it.
function turnPanel(rot, o) { const d = rot.userData.before; rot.rotation.copy(euler(o)); rot.position.set(d * Math.cos(o[0]), d * Math.sin(o[0]), 0); }

// The gain of an antenna over all directions, `reach` metres long at its peak.
function lobeOfGain(antenna, lam, reach) {
  const { surface, cuts } = lobeFor(antenna, lam), lobe = new THREE.Group(); lobe.name = 'lobe'; lobe.scale.setScalar(reach);
  lobe.add(new THREE.Mesh(surface, new THREE.MeshBasicMaterial({ color: color.accent, transparent: true, opacity: 0.14, side: THREE.DoubleSide, depthWrite: false })),
    new THREE.LineSegments(cuts, new THREE.LineBasicMaterial({ color: color.accent, transparent: true, opacity: 0.5, depthWrite: false })));
  for (const o of lobe.children) o.renderOrder = OVER_RAYS;
  return lobe;
}

// The antenna of a user as it is drawn, {ball, parts}. It stands on its board, whose elements are light where they look and dark behind. A single element
// that has no front is a small ball (`ball`), which is not among the parts.
function userAntennaParts(user, lam, withLobe) {
  const m = model(user, lam), one = m.elements.length === 1, ball = one && !faces(m.elements[0].pattern), parts = [];
  if (ball) parts.push(segments(signLines(m, { scale: 0, front: 0, half: 0.95 }), 3.5));
  else {
    const boxes = outlineOf(user, lam), scale = (one ? ONE_SIZE : USER_SIZE) / Math.max(...boxes.flatMap(b => b.size.map((v, i) => 2 * Math.abs(b.center[i]) + v)));
    const skin = outlineBoxes(boxes, scale, 0.05, () => new THREE.MeshLambertMaterial({ color: color.board, transparent: true, opacity: 0.55, depthWrite: false }));
    for (const b of skin) b.userData.antenna = { of: 'user' };
    const room = roomOf(user, m) * scale;
    parts.push(...skin, elementDiscs(m, { scale, front: 0.05, radius: Math.max(0.09, 0.42 * room), side: THREE.FrontSide }), segments(signLines(m, { scale, front: 0.08, half: Math.max(0.12, 0.4 * room) }), one ? 3.5 : 2.6));
  }
  for (const p of parts) p.traverse(o => { o.renderOrder = ON_USER; });
  if (withLobe) parts.push(lobeOfGain(user, lam, LOBE.user));
  return { ball, parts };
}
const userBall = () => { const b = new THREE.Mesh(new THREE.SphereGeometry(0.16, 20, 14), new THREE.MeshLambertMaterial({ color: color.accent })); b.userData.antenna = { of: 'user' }; return b; };

export class SceneView {
  constructor(el, cb = {}) {
    this.el = el; this.cb = cb;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(window.devicePixelRatio || 1);
    this.renderer.setClearColor(color.sky, 1);
    el.append(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xd8d8d4, 2.2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.3); sun.position.set(-0.5, -0.8, 1.6); this.scene.add(sun);
    const sun2 = new THREE.DirectionalLight(0xffffff, 0.45); sun2.position.set(0.7, 0.4, 0.8); this.scene.add(sun2);
    this.persp = new THREE.PerspectiveCamera(FOV, 1, 0.5, 6000); this.persp.up.set(0, 0, 1);
    this.ortho = new THREE.OrthographicCamera(-100, 100, 100, -100, -2000, 4000); this.ortho.up.set(0, 1, 0);
    this.ortho.position.set(0, 0, 1000);
    this.ctlP = new OrbitControls(this.persp, this.renderer.domElement);
    this.ctlO = new OrbitControls(this.ortho, this.renderer.domElement);
    this.ctlO.enableRotate = false; this.ctlO.screenSpacePanning = true;
    this.ctlO.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    for (const c of [this.ctlP, this.ctlO]) { c.addEventListener('change', () => this.render()); c.zoomSpeed = 1.2; }
    this.ctlP.maxPolarAngle = MAX_POLAR;
    this.mode = '3d'; this.setView('3d');
    this.house = new House(); this.house.clip = this.clip = 14; this.scene.add(this.house.group);
    this.opacity = 0.85;
    this.groups = {};
    for (const k of ['buildings', 'users', 'stationsA', 'stationsB', 'ueA', 'ueB', 'A', 'B', 'hl', 'ellipse', 'kinds', 'crowns', 'worn']) { this.groups[k] = new THREE.Group(); this.scene.add(this.groups[k]); }
    this.compare = 'off'; this.split = 0.5;
    this.raycaster = new THREE.Raycaster(); this.raycaster.params.Line2 = { threshold: 6 };
    this.raycaster.params.Points = { threshold: 1 };
    this.labels = { A: [], B: [], M: [] };                               // M: marks (setMarks)
    this.pathData = { A: null, B: null };
    this.side = { A: {}, B: {} };            // per side: link, station, resolved, ue object
    this.sceneToken = 0;
    this.opts = { colorBy: 'class', widthByPower: true, showUsers: true, showBeam: true, showOther: true, showCrowns: true, link: true, rayOpacity: [0.55, 0.95], thickness: 1, pick: 'link' };
    new ResizeObserver(() => this.resize()).observe(el);
    this._pointer();
    this.resize();
  }

  get camera() { return this.mode === 'plan' ? this.ortho : this.persp; }
  get controls() { return this.mode === 'plan' ? this.ctlO : this.ctlP; }

  resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.render();
  }

  // '3d' or 'plan'. The plan shows what the middle of the picture showed, equally large. Back from it, the camera has its earlier
  // angle, above the place that the plan shows now.
  setView(mode) {
    const was = this.mode; this.mode = mode;
    this.ctlP.enabled = mode !== 'plan'; this.ctlO.enabled = mode === 'plan';
    if (mode === 'plan' && was !== 'plan') {
      const at = middleOf(this.persp.position, this.ctlP.target);
      this._showPlan(at.x, at.y, Math.max(5, this.persp.position.distanceTo(at) * TAN)); this.tie();
    } else if (mode !== 'plan' && was === 'plan') {
      const { position, target, middle, half } = this._tied, k = this._half() / half, now = new THREE.Vector3(this.ctlO.target.x, this.ctlO.target.y, middle.z), moved = p => p.clone().sub(middle).multiplyScalar(k).add(now);
      this.lookFrom(moved(position), moved(target));
    }
    this.render();
  }
  _half() { return this._orthoHalf / this.ortho.zoom; }                    // of the height that the plan shows, in metres
  _showPlan(x, y, half) { this.ctlO.target.set(x, y, 0); this.ortho.position.set(x, y, 1000); this.ortho.zoom = 1; this._orthoHalf = half; this.ctlO.update(); }
  // Plan and camera as they are now show the same.
  tie() { this._tied = { position: this.persp.position.clone(), target: this.ctlP.target.clone(), middle: middleOf(this.persp.position, this.ctlP.target).setX(this.ctlO.target.x).setY(this.ctlO.target.y), half: this._half() }; }
  lookFrom(position, target) { this.persp.position.copy(position); this.ctlP.target.copy(target); this.ctlP.update(); this.render(); }
  // Move about, in metres to the right, ahead and up. Over the plan, up is as far as its height would be seen from.
  fly(right, ahead, up) {
    if (this.mode !== 'plan') { walk(this.persp, this.ctlP, right, ahead, up); return this.render(); }
    const far = this._half() / TAN; this.ortho.zoom *= far / Math.max(10, far + up); this.ortho.updateProjectionMatrix();
    this.ortho.position.x += right; this.ortho.position.y += ahead; this.ctlO.target.x += right; this.ctlO.target.y += ahead; this.ctlO.update(); this.render();
  }

  // ------------------------------------------------------------------ buildings
  // files: [{url, key}], a PLY and its material each; where a run made buildings that hold users objects of their own, -house<k> follows the
  // material. Loads into a fresh group and swaps it in at the end; a newer call makes
  // an older one drop its results.
  async loadScene(files) {
    const token = ++this.sceneToken;
    const g = new THREE.Group(), meshes = [];
    const loader = new PLYLoader();
    const box = new THREE.Box3(), split = files.some(f => /-house\d+$/.test(f.key));
    await Promise.all(files.filter(f => f.key !== 'floor_of_houses').map(({ url, key: name }) => new Promise(res => {
      loader.load(url, geom => {
        if (token !== this.sceneToken) { geom.dispose(); res(); return; }
        const [, stuff, k] = /^(.*?)(?:-house(\d+))?$/.exec(name), key = stuff, ground = GROUND.has(key), piece = k !== undefined ? +k : split || BESIDE.has(key) ? -1 : undefined;
        geom.computeVertexNormals();
        const mat = new THREE.MeshLambertMaterial({ color: matColor(key), flatShading: true, side: THREE.DoubleSide, transparent: !ground, opacity: ground ? 1 : this.opacity,
          depthWrite: ground || this.opacity > 0.98, polygonOffset: true, polygonOffsetFactor: ground ? 2 : 1, polygonOffsetUnits: 1 });
        if (!ground) this.house.cut(mat, piece);
        const mesh = new THREE.Mesh(geom, mat); mesh.userData = { key, ground };
        mesh.renderOrder = ground ? 0 : 1;
        g.add(mesh); meshes.push(mesh);
        if (!ground && key !== 'tree_wood') {
          const eg = new THREE.EdgesGeometry(geom, 25);
          const lm = new THREE.LineBasicMaterial({ color: color.edge, transparent: true, opacity: 0.45 * this.opacity, depthWrite: false });
          this.house.cut(lm, piece);
          const ls = new THREE.LineSegments(eg, lm); ls.userData = { edge: true }; ls.renderOrder = 2; g.add(ls);
        }
        if (!ground) { geom.computeBoundingBox(); box.union(geom.boundingBox); }
        res();
      }, undefined, () => res());
    })));
    if (token !== this.sceneToken) { clearGroup(g); return; }
    this.scene.remove(this.groups.buildings); clearGroup(this.groups.buildings);
    this.groups.buildings = g; this.scene.add(g); this.meshes = meshes;
    this.bounds = box;
    this.render();
  }

  // The crowns of the trees, [x, y, z, rx, ry, rz] each, thin enough to see the rays in them. bare: branches without leaves.
  setCrowns(list, bare = false) {
    const g = this.groups.crowns; clearGroup(g); g.visible = this.opts.showCrowns;
    if (list.length) {
      const m = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshLambertMaterial({ color: bare ? 0x9a8b76 : 0x6f9b57, transparent: true, opacity: bare ? 0.18 : 0.32, depthWrite: false }), list.length), q = new THREE.Quaternion();
      list.forEach(([x, y, z, a, b, c], i) => m.setMatrixAt(i, new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(a, b, c))));
      m.renderOrder = 2; g.add(m);
    }
    this.render();
  }

  // The colours of the present theme for what stays in the scene; stations, users and rays take them when drawn again.
  retheme() {
    this.renderer.setClearColor(color.sky, 1);
    for (const c of this.groups.buildings.children) c.material.color.set(c.userData.edge ? color.edge : matColor(c.userData.key));
    const b = this.house.at; if (b) { this.setHouse(null); this.setHouse(b); } this._covers();
    this.render();
  }

  setClip(z) { this.house.clip = this.clip = z; this._covers(); this.render(); }
  // Look into a building down to one of its floors, or null (house.js).
  setHouse(b) {
    if (!this.house.open(b, () => new THREE.MeshLambertMaterial({ color: color.room, transparent: true, opacity: 0.92, depthWrite: false, side: THREE.DoubleSide }))) return;
    this.house.lines(); this.render();
  }
  // All buildings in the colour of their walls, or null: [{boxes, walls}].
  setKinds(buildings) { const key = JSON.stringify(buildings && buildings.map(b => [b.boxes, b.walls])); if (key === this.kindsKey) return; this.kindsKey = key; this.kinds = buildings; this._covers(); this.render(); }
  _covers() { clearGroup(this.groups.kinds); const m = this.kinds && kindCovers(this.kinds, this.clip); if (m) this.groups.kinds.add(m); }
  setOpacity(o) {
    this.opacity = o;
    for (const c of this.groups.buildings.children) {
      if (c.userData.ground) continue;
      if (c.userData.edge) c.material.opacity = 0.45 * o;
      else { c.material.opacity = o; c.material.depthWrite = o > 0.98; c.material.transparent = o <= 0.98; }
      c.material.needsUpdate = true;
    }
    this.render();
  }

  // ------------------------------------------------------------------ stations
  // The stations of one side; the active one with its resolved panel and orientation. wave: the wavelength in metres, needed where nothing is resolved. The sectors of a site share a mast, with their panels round it.
  setStations(which, stations, active, resolved, wave = null) {
    const g = this.groups['stations' + which]; clearGroup(g);
    for (const l of this.labels[which]) l.el.remove();
    this.labels[which] = [];
    this.side[which].panel = null;
    if (!stations) { this.render(); return; }
    const lam = (resolved && resolved.wavelength_m) || wave;
    const boxesOf = arr => isArray(arr) ? [{ center: [0, 0, 0], size: [0, arr.num_cols * arr.horizontal_spacing * lam, arr.num_rows * arr.vertical_spacing * lam] }] : outlineOf(arr, lam);
    const wide = arr => Math.max(...boxesOf(arr).map(b => 2 * Math.abs(b.center[1]) + b.size[1])) * PANEL_SCALE + BOARD, antennaOf = s => s.name === active && resolved ? resolved.bs_array : s.antenna || s.panel;
    const shown = stations.filter(s => (s.name === active || active === '*' || this.opts.showOther) && antennaOf(s)), masts = new Set();
    for (const s of shown) {
      const isA = s.name === active || active === '*';               // '*': every station in full
      const arr = antennaOf(s), M = model(arr, lam), site = isSector(s) ? shown.filter(x => x.site === s.site) : [s], full = site.some(x => x.name === active || active === '*');
      const ort = isA && resolved ? resolved.bs_orientation_deg.map(v => v * Math.PI / 180) : s.orientation;
      const op = isA ? 1 : 0.35;
      const outer = new THREE.Group(); outer.position.fromArray(s.position); g.add(outer);
      if (!masts.has(site[0].name)) {
        masts.add(site[0].name); const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, s.position[2], 8), new THREE.MeshLambertMaterial({ color: 0x6f6f6c, transparent: !full, opacity: full ? 1 : 0.35 }));
        mast.rotation.x = Math.PI / 2; mast.position.z = -s.position[2] / 2; outer.add(mast);
      }
      const rot = new THREE.Group(); rot.userData.before = beforeMast(Math.max(...site.map(x => wide(antennaOf(x)))), site.length); turnPanel(rot, ort); outer.add(rot);
      const paint = () => new THREE.MeshLambertMaterial({ color: color.board, transparent: !isA, opacity: op });
      for (const b of outlineBoxes(boxesOf(arr), PANEL_SCALE, BOARD, paint)) { b.userData.antenna = { of: 'station', name: s.name }; rot.add(b); }
      if (isA && active !== '*') this.side[which].panel = rot;                       // the directions of its feeds are drawn by setAntennas
      else rot.add(elementDiscs(M, { scale: PANEL_SCALE, front: FRONT, radius: roomOf(arr, M) * PANEL_SCALE * 0.26, opacity: op }));
      const arrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0.2, 0, 0), ARROW - rot.userData.before, isA ? color.ink : color['ink-3'], 2.0, 1.0);
      if (!isA) { arrow.line.material.transparent = true; arrow.line.material.opacity = 0.5; arrow.cone.material.transparent = true; arrow.cone.material.opacity = 0.5; }
      rot.add(arrow);
      if (isA && this.opts.showBeam) {
        rot.add(lobeOfGain(arr, lam, Math.max(LOBE.station, LOBE_PER_WIDTH * wide(arr))));
      }
      const label = (text, sub, dim, pos) => { const l = document.createElement('div'); l.className = 'stn-label' + (dim ? ' dim' : ''); l.append(text); if (sub) { const e = document.createElement('span'); e.className = 'stn-sub'; e.textContent = sub; l.append(e); } l.style.display = 'none'; this.el.append(l); this.labels[which].push({ el: l, pos: new THREE.Vector3(...pos) }); };
      const above = [s.position[0], s.position[1], s.position[2] + 2.2], one = isA && active !== '*';
      if (site.length === 1 || one) label(s.name, isA ? ` ${(ort[0] * 180 / Math.PI).toFixed(0)}° · ${(ort[1] * 180 / Math.PI).toFixed(1)}° down` : '', !isA, above);
      else {                                                       // the name of the site stands once above its mast, and the number of each sector where it looks
        if (s === site[0] && !site.some(x => x.name === active)) label(s.site, '', !full, above);
        const far = ARROW * Math.cos(ort[1]); label(String(s.sector), '', !isA, [s.position[0] + far * Math.cos(ort[0]), s.position[1] + far * Math.sin(ort[0]), s.position[2] - ARROW * Math.sin(ort[1])]);
      }
    }
    this.render();
  }

  // ------------------------------------------------------------------ users
  setUsers(links) {
    const g = this.groups.users; clearGroup(g);
    this.userLinks = links; this.userMesh = null;
    if (!links.length) { this.render(); return; }
    const mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.42, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffffff }), links.length);
    const m4 = new THREE.Matrix4(), col = new THREE.Color();
    links.forEach((l, i) => {
      m4.makeScale(...Array(3).fill(l.worn ? 0 : 1)).setPosition(...l.position);
      mesh.setMatrixAt(i, m4);
      mesh.setColorAt(i, col.set(l.color ?? (l.los ? color.user : color['user-off'])));
    });
    mesh.instanceColor.needsUpdate = true;
    mesh.visible = this.opts.showUsers;
    g.add(mesh); this.userMesh = mesh; this._makeRoom();
    this.render();
  }

  // Several users with the antenna they all have (Export): [{id, position, angles in rad}]. They are made once and then only placed anew. setUsers leaves
  // out the dots of those marked `worn`.
  setWorn(list, antenna = null, lam = null) {
    const g = this.groups.worn, key = JSON.stringify([list.map(u => u.id), antenna, lam, this.opts.showBeam, color.accent]);
    if (g.userData.key !== key) {
      clearGroup(g); g.userData.key = key;
      for (const _ of list) { const { ball, parts } = userAntennaParts(antenna, lam, this.opts.showBeam), one = new THREE.Group(); if (ball) one.add(userBall()); one.add(...parts); g.add(one); }
    }
    list.forEach((u, i) => { g.children[i].position.fromArray(u.position); g.children[i].rotation.copy(euler(u.angles)); });
    this.render();
  }

  // The dot of the user whose antenna is drawn gives way to it.
  _makeRoom() {
    const a = this.side.A, m = new THREE.Matrix4(); if (!this.userMesh || !a.link) return;
    this.userLinks.forEach((l, i) => { const k = l.worn || l.ue === a.link.ue && a.drawn && this.opts.link ? 0 : 1; this.userMesh.setMatrixAt(i, m.makeScale(k, k, k).setPosition(...l.position)); });
    this.userMesh.instanceMatrix.needsUpdate = true;
  }

  // The user of one side: its antenna (resolved orientation) and heading, moved to time t.
  setLink(which, link, station, resolved, t = 0) {
    const g = this.groups['ue' + which]; clearGroup(g);
    const sd = this.side[which];
    sd.link = link; sd.station = station; sd.resolved = resolved; sd.ue = null; sd.ueRot = null; sd.drawn = false;          // until setAntennas
    if (!link) { this.render(); return; }
    const ort = (resolved ? resolved.ue_orientation_deg.map(v => v * Math.PI / 180) : link.ue_orientation) || [0, 0, 0];
    const ue = new THREE.Group(); ue.position.fromArray(link.position);
    sd.ueBall = userBall(); ue.add(sd.ueBall);
    const rot = new THREE.Group(); rot.rotation.copy(euler(ort)); ue.add(rot);
    sd.ueRot = rot;                                                                 // its elements are drawn by setAntennas
    rot.add(new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 0), 2.6, color.ink, 0.8, 0.45));
    const ring = new THREE.Mesh(new THREE.RingGeometry(1.3, 1.6, 40), new THREE.MeshBasicMaterial({ color: color.accent, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false }));
    ring.position.z = -link.position[2] + 0.05; ue.add(ring);
    if (resolved && resolved.speed_mps > 0) {
      const v = new THREE.Vector3().fromArray(resolved.velocity).normalize();
      ue.add(new THREE.ArrowHelper(v, new THREE.Vector3(0, 0, -link.position[2] + 0.1), 6, 0x8a8a8a, 1.2, 0.7));
    }
    if (which === 'A') this._makeRoom();
    g.add(ue); sd.ue = ue; sd.base = new THREE.Vector3().fromArray(link.position);
    this.setFrame(t);
  }

  // The elements of a side's antennas with the field directions of their feeds, and the way both are turned: {station, user} antennas as antenna.js
  // takes them, {stationAngles, userAngles} in rad, the wavelength lam.
  setAntennas(which, { station, user, stationAngles, userAngles, lam }) {
    const sd = this.side[which];
    const put = (parent, ...parts) => { const old = parent.children.find(c => c.userData.signs); if (old) { clearGroup(old); parent.remove(old); } const g = new THREE.Group(); g.userData.signs = true; g.add(...parts); parent.add(g); };
    if (sd.panel) {
      turnPanel(sd.panel, stationAngles);
      const m = model(station, lam), half = 0.4 * roomOf(station, m) * PANEL_SCALE;
      put(sd.panel, segments(signLines(m, { scale: PANEL_SCALE, front: FRONT, half }), 1.8));
    }
    if (sd.ueRot) {
      sd.ueRot.rotation.copy(euler(userAngles));
      const { ball, parts } = userAntennaParts(user, lam, this.opts.showBeam);
      sd.ueBall.visible = ball; if (!sd.drawn) { sd.drawn = true; if (which === 'A') this._makeRoom(); }
      put(sd.ueRot, ...parts);
    }
    this.render();
  }

  // The ellipse of the selected path near the user, across its last stretch (null: none).
  setEllipse(e) {
    const g = this.groups.ellipse; clearGroup(g);
    if (e) {
      const p = e.points.map(q => new THREE.Vector3().fromArray(q));
      g.add(segments(p.slice(1).map((q, i) => [p[i], q, color[e.color]]), 3, { depthTest: false, transparent: true })); g.children[0].renderOrder = 23;
    }
    this._ellipseWhich = e ? e.which : 'A';
    this.render();
  }
  ellipsePlace(ray) {
    const n = ray.pts.length, ue = ray.pts.slice(n - 3), last = Math.hypot(...[0, 1, 2].map(i => ray.pts[n - 6 + i] - ue[i])), d = Math.min(4, last / 2);
    return ue.map((x, i) => x + d * ray.kr[i]);
  }

  // Moves each side's user along its own velocity to time t (s).
  setFrame(t) {
    for (const w of SIDES) {
      const sd = this.side[w];
      if (!sd.ue || !sd.resolved) continue;
      const v = sd.resolved.velocity;
      sd.ue.position.set(sd.base.x + v[0] * t, sd.base.y + v[1] * t, sd.base.z + v[2] * t);
    }
    this.render();
  }

  // Text marks that follow points (e.g. users on the plan): [{id, text, pos, dim}]; elements are kept by id.
  setMarks(list) {
    const old = new Map(this.labels.M.map(l => [l.id, l]));
    this.labels.M = list.map(m => {
      const l = old.get(m.id) || { id: m.id, el: document.createElement('div') };
      old.delete(m.id);
      if (!l.el.parentNode) this.el.append(l.el);
      l.el.className = 'stn-label mark' + (m.dim ? ' dim' : ''); if (l.el.textContent !== m.text) l.el.textContent = m.text;
      l.pos = new THREE.Vector3(m.pos[0], m.pos[1], m.pos[2]);
      return l;
    });
    for (const l of old.values()) l.el.remove();
    this.render();
  }

  // The plan so that all these points fit, with a margin.
  frameAll(points) {
    if (!points.length) return;
    const b = new THREE.Box3().setFromPoints(points.map(p => new THREE.Vector3(p[0], p[1], 0))), c = b.getCenter(new THREE.Vector3()), s = b.getSize(new THREE.Vector3());
    const asp = Math.max(0.2, this.el.clientWidth / Math.max(1, this.el.clientHeight));
    this._showPlan(c.x, c.y, Math.max(20, s.y / 2, s.x / 2 / asp) * 1.12); this.render();
  }

  frameLink() {
    const { link, station } = this.side.A;
    if (!link || !station) return;
    const a = new THREE.Vector3().fromArray(station.position), b = new THREE.Vector3().fromArray(link.position);
    const mid = a.clone().add(b).multiplyScalar(0.5); mid.z = 2;
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    const D = Math.max(d * 1.04, 46);
    const u = new THREE.Vector3(b.x - a.x, b.y - a.y, 0).normalize();
    if (!isFinite(u.x)) u.set(1, 0, 0);
    let side = new THREE.Vector3(-u.y, u.x, 0);
    if (side.y > 0) side.negate();
    const off = u.clone().multiplyScalar(-0.3 * D).add(side.multiplyScalar(0.95 * D)).add(new THREE.Vector3(0, 0, 0.95 * D));
    this.ctlP.target.copy(mid); this.persp.position.copy(mid.clone().add(off)); this.ctlP.update();
    this._showPlan(mid.x, mid.y, Math.max(30, d * 0.75)); this.tie(); this.render();
  }

  // ------------------------------------------------------------------ rays
  setPaths(which, resp) { this.pathData[which] = resp; this._buildPaths(which); this.render(); }
  setOpts(o) {
    Object.assign(this.opts, o);
    if (this.userMesh) this.userMesh.visible = this.opts.showUsers;
    this.groups.crowns.visible = this.opts.showCrowns;
    this._buildPaths('A'); this._buildPaths('B'); this.render();
  }

  _color(rel, relMin, cls) {
    if (this.opts.colorBy === 'power') return seq(0.3 + 0.7 * Math.max(0, Math.min(1, (rel - relMin) / -relMin)));
    return hexToRgb(CLASS_COLOR[CLASSES[cls]]);
  }

  _buildPaths(which) {
    const g = this.groups[which]; clearGroup(g);
    const r = this.pathData[which];
    if (!r) return;
    const rays = r.paths.rays;
    const relMin = drawnRelMin(r);                                       // the weakest drawn ray or point
    const [oLo, oHi] = this.opts.rayOpacity || [0.55, 0.95];
    const th = this.opts.thickness || 1;
    const NB = 10;                                                       // opacity levels by power relative to the strongest
    const level = rel => Math.max(0, Math.min(NB - 1, Math.round((1 - Math.min(1, Math.max(0, rel / relMin))) * (NB - 1))));
    const alpha = k => oLo + (oHi - oLo) * k / (NB - 1);
    // Width by power: W_MEAN px for a ray holding the average power of the drawn rays, growing with the square root of its
    // share (opacity already follows power), between W_MIN and W_MAX; many rays of similar power stay thin.
    const W_MEAN = 1.3, W_MIN = 0.8, W_MAX = 3.0;
    const pw = rays.map(r => Math.pow(10, (r.rel_db ?? relMin) / 10));
    const ptot = pw.reduce((a, b) => a + b, 0) || 1;
    const width = i => th * (this.opts.widthByPower ? Math.min(W_MAX, Math.max(W_MIN, W_MEAN * Math.sqrt(rays.length * pw[i] / ptot))) : 1.6);
    const bins = new Map();                                              // (width step, opacity level) -> segments
    for (let i = rays.length - 1; i >= 0; i--) {                       // weakest first, strongest drawn last
      const ray = rays[i];
      const k = level(ray.rel_db ?? relMin), wq = Math.round(width(i) * 4) / 4;
      const key = wq + '|' + k;
      if (!bins.has(key)) bins.set(key, { w: wq, k, pos: [], col: [], seg: [] });
      const b = bins.get(key);
      const c = this._color(ray.rel_db ?? relMin, relMin, ray.cls).map(v => v / 255);
      const p = ray.pts;
      for (let q = 0; q + 5 < p.length; q += 3) {
        b.pos.push(p[q], p[q + 1], p[q + 2], p[q + 3], p[q + 4], p[q + 5]);
        b.col.push(...c, ...c); b.seg.push(i);
      }
    }
    const w = this.el.clientWidth, h = this.el.clientHeight;
    for (const b of [...bins.values()].sort((x, y) => x.k - y.k || x.w - y.w)) {
      const geo = new LineSegmentsGeometry(); geo.setPositions(b.pos); geo.setColors(b.col);
      const mat = new LineMaterial({ linewidth: Math.max(0.3, b.w), vertexColors: true, worldUnits: false, transparent: true,
        opacity: alpha(b.k), depthTest: true, depthWrite: alpha(b.k) > 0.98 });
      mat.resolution.set(w, h);
      const ls = new LineSegments2(geo, mat); ls.userData = { seg: b.seg, which }; ls.renderOrder = 5 + b.k;
      g.add(ls);
    }
    // diffuse scatter points, in the same power levels
    if (r._scatter && r._scatter.n) {
      const n = r._scatter.n, pos = r._scatter.pos, rel = r._scatter.rel;
      const pb = Array.from({ length: NB }, () => ({ p: [], c: [] }));
      for (let i = 0; i < n; i++) {
        const c = this._color(rel[i], relMin, CLASSES.indexOf('diffuse'));
        const b = pb[level(rel[i])];
        b.p.push(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]); b.c.push(c[0] / 255, c[1] / 255, c[2] / 255);
      }
      pb.forEach((b, k) => {
        if (!b.p.length) return;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(b.p, 3)); geo.setAttribute('color', new THREE.Float32BufferAttribute(b.c, 3));
        const pts = new THREE.Points(geo, new THREE.PointsMaterial({ size: 3 + 3 * k / (NB - 1), sizeAttenuation: false, vertexColors: true,
          transparent: true, opacity: alpha(k), depthWrite: false }));
        pts.renderOrder = 4; g.add(pts);
      });
    }
  }

  highlight(ray, which = 'A') {
    const g = this.groups.hl; clearGroup(g);
    this._hlWhich = which;
    if (ray) {
      const geo = new LineSegmentsGeometry();
      const p = ray.pts, pos = [];
      for (let k = 0; k + 5 < p.length; k += 3) pos.push(p[k], p[k + 1], p[k + 2], p[k + 3], p[k + 4], p[k + 5]);
      geo.setPositions(pos);
      const mat = new LineMaterial({ linewidth: 5, color: color.ink, worldUnits: false, depthTest: false, transparent: true, opacity: 0.9 });
      mat.resolution.set(this.el.clientWidth, this.el.clientHeight);
      const ls = new LineSegments2(geo, mat); ls.renderOrder = 20; g.add(ls);
      const geo2 = new LineSegmentsGeometry(); geo2.setPositions(pos);
      const mat2 = new LineMaterial({ linewidth: 2.2, color: new THREE.Color(CLASS_COLOR[CLASSES[ray.cls]]), worldUnits: false, depthTest: false, transparent: true });
      mat2.resolution.set(this.el.clientWidth, this.el.clientHeight);
      const ls2 = new LineSegments2(geo2, mat2); ls2.renderOrder = 21; g.add(ls2);
      const dots = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(p.slice(3, p.length - 3)), 3)),
        new THREE.PointsMaterial({ size: 8, sizeAttenuation: false, color: color.ink, depthTest: false }));
      dots.renderOrder = 22; g.add(dots);
    }
    this.render();
  }

  setCompare(mode) { this.compare = mode; this.render(); }
  setSplit(f) { this.split = Math.min(0.95, Math.max(0.05, f)); this.render(); }

  // ------------------------------------------------------------------ render
  _viewports() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    // comparison: the reference (side B) on the left, the current state (side A) on the right
    if (this.compare === 'side') return [{ which: 'B', x: 0, w: Math.floor(w / 2), h, full: w }, { which: 'A', x: Math.floor(w / 2), w: w - Math.floor(w / 2), h, full: w }];
    if (this.compare === 'split') { const sx = Math.round(this.split * w); return [{ which: 'B', x: 0, w: sx, h, scissor: true, full: w }, { which: 'A', x: sx, w: w - sx, h, scissor: true, full: w }]; }
    return [{ which: 'A', x: 0, w, h, full: w }];
  }

  _setCam(vp) {
    const cam = this.camera;
    const aspW = vp.scissor ? vp.full : vp.w;
    if (cam.isPerspectiveCamera) { cam.aspect = aspW / vp.h; }
    else { const hh = this._orthoHalf || 100; cam.top = hh; cam.bottom = -hh; cam.left = -hh * aspW / vp.h; cam.right = hh * aspW / vp.h; }
    cam.updateProjectionMatrix();
  }

  hide(on) { this.hidden = on; this.renderer.domElement.hidden = on; for (const l of Object.values(this.labels).flat()) l.el.style.visibility = on ? 'hidden' : ''; if (!on) this.resize(); }
  render() {
    if (this._raf || this.hidden) return;
    this._raf = requestAnimationFrame(() => { this._raf = null; this._render(); });
  }

  _render() {
    const r = this.renderer, cam = this.camera;
    const h = this.el.clientHeight;
    const vps = this._viewports();
    r.setScissorTest(true);
    for (const w of SIDES) for (const l of this.labels[w]) l.el.style.display = 'none';
    for (const vp of vps) {
      this._setCam(vp);
      for (const w of SIDES) { const on = vp.which === w; const own = on && this.opts.link; this.groups[w].visible = own; this.groups['stations' + w].visible = on; this.groups['ue' + w].visible = own; }
      this.groups.hl.visible = this.opts.link && vp.which === (this._hlWhich || 'A');
      this.groups.ellipse.visible = this.opts.link && vp.which === this._ellipseWhich;
      const vw = vp.scissor ? vp.full : vp.w, vx = vp.scissor ? 0 : vp.x;
      for (const g of [this.groups.A, this.groups.B, this.groups.hl, this.groups.ellipse, this.house.group, this.groups['stations' + vp.which], this.groups['ue' + vp.which], this.groups.worn]) g.traverse(o => { if (o.material && o.material.resolution) o.material.resolution.set(vw, h); });
      r.setViewport(vx, 0, vw, h); r.setScissor(vp.x, 0, vp.w, h);
      r.render(this.scene, cam);
      for (const l of [...this.labels[vp.which], ...(vp.which === 'A' ? this.labels.M : [])]) {                         // labels of this side, inside its pane
        const p = l.pos.clone().project(cam);
        const x = vx + (p.x + 1) / 2 * vw, y = (1 - p.y) / 2 * h;
        const vis = p.z < 1 && x >= vp.x - 2 && x <= vp.x + vp.w + 2 && y >= -10 && y <= h + 10;
        l.el.style.display = vis ? '' : 'none';
        l.el.style.left = x + 'px'; l.el.style.top = y + 'px';
      }
    }
    r.setScissorTest(false);
    if (this.cb.onRender) this.cb.onRender();
  }

  // Where a point of the scene lies in the view, in pixels: {x, y, seen}.
  toScreen(p) {
    const v = new THREE.Vector3(p[0], p[1], p[2]).project(this.camera);
    return { x: (v.x + 1) / 2 * this.el.clientWidth, y: (1 - v.y) / 2 * this.el.clientHeight, seen: v.z < 1 };
  }
  // The point at height z under a place of the view, or null; and the ground or roof there, as far as buildings are drawn.
  toPlane(clientX, clientY, z) {
    const hit = new THREE.Vector3();
    return this.rayAt(clientX, clientY).ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -z), hit) ? hit.toArray() : null;
  }
  surfaceAt(clientX, clientY) {
    const hit = this.rayAt(clientX, clientY).intersectObjects(this.meshes || [], false).find(x => x.object.userData.ground || x.point.z <= this.clip);
    return hit ? hit.point.toArray() : this.toPlane(clientX, clientY, 0);
  }
  rayAt(clientX, clientY) {
    const r = this.el.getBoundingClientRect(), ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((clientX - r.left) / r.width * 2 - 1, 1 - (clientY - r.top) / r.height * 2), this.camera);
    return ray;
  }

  screenshot() { this._render(); return this.renderer.domElement.toDataURL('image/png'); }

  // ------------------------------------------------------------------ picking
  _pointer() {
    const dom = this.renderer.domElement;
    let down = null;
    dom.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
    dom.addEventListener('pointermove', e => { if (e.buttons) return; this._hover(e); });
    dom.addEventListener('pointerleave', () => { this.cb.onHover && this.cb.onHover(null); });
    dom.addEventListener('click', e => {
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
      const hit = this._pick(e);
      if (hit && hit.kind === 'antenna') this.cb.onPickAntenna(hit.antenna);
      else if (hit && hit.kind === 'user') this.cb.onPickUser && this.cb.onPickUser(hit.link);
      else if (hit && hit.kind === 'ray') this.cb.onClickRay && this.cb.onClickRay(hit.ray, hit.which);
      else this.cb.onClickRay && this.cb.onClickRay(null);
    });
  }

  _pick(e) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const vps = this._viewports();
    const vp = vps.find(v => mx >= v.x && mx < v.x + v.w) || vps[0];
    const vw = vp.scissor ? vp.full : vp.w, vx = vp.scissor ? 0 : vp.x;
    this._setCam(vp);
    const ndc = new THREE.Vector2(((mx - vx) / vw) * 2 - 1, -(my / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera); this.raycaster.camera = this.camera;
    const g = this.groups[vp.which];
    const lines = this.opts.link ? g.children.filter(c => c.isLineSegments2) : [];
    lines.forEach(c => c.material.resolution.set(vw, rect.height));
    let best = null;
    for (const c of lines) {
      for (const hit of this.raycaster.intersectObject(c, false)) {
        const seg = c.userData.seg[hit.faceIndex];
        if (seg === undefined) continue;
        const d = hit.distance;
        if (!best || c.renderOrder > best.order || (c.renderOrder === best.order && d < best.d)) best = { d, order: c.renderOrder, seg, which: vp.which };
      }
    }
    let user = null;
    if (this.userMesh && this.userMesh.visible) {                      // the nearest user within 12 px on screen
      let bd = 12 * 12;
      const v = new THREE.Vector3();
      for (const l of this.userLinks) {
        v.set(l.position[0], l.position[1], l.position[2]).project(this.camera);
        if (v.z > 1) continue;
        const sx = vx + (v.x + 1) / 2 * vw, sy = (1 - v.y) / 2 * rect.height;
        const d2 = (sx - mx) ** 2 + (sy - my) ** 2;
        if (d2 < bd) { bd = d2; user = { kind: 'user', link: l }; }
      }
    }
    const ray = best && this.pathData[best.which] ? { kind: 'ray', ray: this.pathData[best.which].paths.rays[best.seg], which: best.which } : null;
    const antenna = this.cb.onPickAntenna && vp.which === 'A' ? this._pickAntenna(vx, vw, mx, my, rect.height) : null;
    if (antenna && antenna.on) return antenna;                             // the pointer is on the antenna itself
    if (this.opts.pick === 'path') return ray || antenna || user;
    return user && !(antenna && antenna.antenna.of === 'user' && this.side.A.link && user.link.ue === this.side.A.link.ue) ? user : antenna || user || ray;      // Link mode: users before rays
  }
  // The antenna under the pointer, or within 10 px of it: {kind, antenna: {of: 'station' or 'user', name}, on: whether it is hit itself}.
  _pickAntenna(vx, vw, mx, my, height) {
    const parts = [], v = new THREE.Vector3(); let near = null, best = 100;
    for (const g of [this.groups.stationsA, ...(this.opts.link ? [this.groups.ueA] : []), this.groups.worn]) g.traverse(o => { if (o.userData.antenna) parts.push(o); });
    const hit = this.raycaster.intersectObjects(parts, false)[0];
    if (hit) return { kind: 'antenna', antenna: hit.object.userData.antenna, on: true };
    for (const o of parts) { o.getWorldPosition(v).project(this.camera); if (v.z > 1) continue; const d = (vx + (v.x + 1) / 2 * vw - mx) ** 2 + ((1 - v.y) / 2 * height - my) ** 2; if (d < best) { best = d; near = o; } }
    return near && { kind: 'antenna', antenna: near.userData.antenna, on: false };
  }

  _hover(e) {
    const t = performance.now();
    if (this._lastHover && t - this._lastHover < 40) return;
    this._lastHover = t;
    const hit = this._pick(e);
    this.renderer.domElement.style.cursor = hit ? 'pointer' : '';
    this.cb.onHover && this.cb.onHover(hit, e.clientX, e.clientY);
  }
}
