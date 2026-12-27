// The realistic view: the finely modelled scene in daylight, without any rays, with the people and vehicles of the run moving
// as they do in it. It is loaded when it is first opened (main.js) and draws over the plain scene.
//
// What stands is lit and shaded once: its shadow map is drawn at the start and kept. For every frame only what moves is
// drawn into a second, small shadow map near the camera. While nothing moves, nothing is drawn. The building of a user who is inside can
// be opened (house.js); its shadow is then drawn anew.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { FOV, MAX_POLAR, walk } from './camera.js';
import { House } from './house.js';
import { color } from './theme.js';
import { LEVELS, firstLevel } from './realquality.js';
import { dress, merged, readModel, softEdges } from './realparts.js';
import { Trees } from './realtrees.js';
import { Actors } from './realactors.js';
import { UserAntenna } from './realantenna.js';
import { beforeMast, bySite } from './sites.js';

const HAZE = new THREE.Color(0.60, 0.70, 0.80), SUN = new THREE.Color(1.0, 0.93, 0.82);       // linear
const EYE = 1.6, MOVING_AREA = 70;                                // eye height; half the width of the area in which moving bodies cast shadows
const LEAST = 1.5;                                                // nearest that the mouse wheel comes to the point the camera turns about
const NEAR = 0.3;                                                 // nearest distance that is drawn, on the ground
const POLE = 0.09;                                                // radius of a station's pole, metres
const NEAR_USER = 14, OVER_USER = 2.6;                            // metres from the user the camera goes along with, and above the point it looks at, when it comes from afar
const NEAR_INSIDE = 9, OVER_INSIDE = 9;                           // the same for a user in an opened building, who is seen from above

// The shade in corners is found from the surfaces alone: both sides of them, without glass and without leaves, whose pictures
// are mostly empty.
function solidOnly(ao) {
  const hide = ao.overrideVisibility.bind(ao), back = ao.restoreVisibility.bind(ao); let hidden = [];
  ao.normalMaterial.side = THREE.DoubleSide;
  ao.overrideVisibility = () => { hide(); hidden = []; ao.scene.traverse(o => { if (o.isMesh && o.visible && (o.material.transparent || o.material.alphaTest > 0)) { o.visible = false; hidden.push(o); } }); };
  ao.restoreVisibility = () => { back(); for (const o of hidden) o.visible = true; };
}

export class RealisticView {
  // on: {pickUser(id), progress(share), letGo()}; letGo: the camera follows nobody any more
  constructor(el, on) {
    this.el = el; this.on = on; this.on_ = false; this.time = 0; this.clock = { value: 0 };
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: true });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping; this.renderer.toneMappingExposure = 0.70;
    this.renderer.shadowMap.enabled = true; this.renderer.shadowMap.type = THREE.PCFSoftShadowMap; this.renderer.info.autoReset = false;
    this.renderer.domElement.className = 'real-canvas'; el.append(this.renderer.domElement);
    this.scene = new THREE.Scene(); this.camera = new THREE.PerspectiveCamera(FOV, 1, NEAR, 6000); this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement); this.controls.maxPolarAngle = MAX_POLAR; this.controls.minDistance = LEAST; this.controls.zoomSpeed = 1.2;
    this.controls.addEventListener('change', () => this.draw());
    this.levelName = firstLevel(this.renderer.getContext()); this.top = 0;                    // height of the highest thing that stands
    this.still = new THREE.Group(); this.house = new House(); this.scene.add(this.still, this.house.group);
    this._click(); new ResizeObserver(() => this._size()).observe(el);
  }
  get level() { return LEVELS[this.levelName]; }

  // ------------------------------------------------------------------------------------------- loading
  // given: {scene: scene.json, file(name), motion or null, stations: [{name, position, orientation, panel}], users: [{id, position}], wavelength}
  async load(given) {
    const { scene, file, motion } = given, toScene = new THREE.Matrix4().setFromMatrix3(new THREE.Matrix3().set(...scene.axes.gltf_to_scene.flat()));
    this.given = given;
    const models = Array.isArray(scene.tree_models) ? scene.tree_models : Object.keys(scene.tree_models);
    const total = 2 + models.length * scene.tree_lods + (motion ? new Set(motion.agents.map(a => `${a.class}|${a.asset}`)).size : 0); let done = 0;
    const one = () => this.on.progress(Math.min(1, ++done / total));
    this._light(new THREE.Vector3(...scene.sun_direction.towards_sun));
    this.trees = new Trees(scene.trees, file, toScene, this.clock);
    this.actors = motion ? new Actors(motion, file, toScene) : null;
    const [ground, buildings] = await Promise.all([...['ground.glb', 'buildings.glb'].map(async f => { const p = await readModel(file(f), toScene); one(); return p; }),
      this.trees.load(models, scene.tree_lods, one), this.actors && this.actors.load(new Set(Object.keys(scene.files)), one)]);
    for (const [parts, casts] of [[ground, false], [buildings, true]]) for (const p of merged(parts)) {
      const m = new THREE.Mesh(p.geometry, dress(p.material, casts ? this.house.code() : {})); m.castShadow = casts;
      if (casts) m.customDepthMaterial = this.house.cut(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: p.material.map || null, alphaTest: p.material.alphaTest || 0, side: THREE.DoubleSide })); m.receiveShadow = true; m.matrixAutoUpdate = false; this.still.add(m);
    }
    this.still.add(this._far(), ...bySite(given.stations).map(g => this._mast(g.stations, given.wavelength)));
    this.scene.add(this.trees.group); if (this.actors) this.scene.add(this.actors.group);
    this._marks(given.users); this.setLevel(this.levelName); this.setTime(this.time);
  }
  // Land beyond the modelled ground, so that the view does not end at its edge.
  _far() {
    const m = new THREE.Mesh(new THREE.CircleGeometry(5000, 48), dress(new THREE.MeshStandardMaterial({ color: 0x66754f, roughness: 1 })));
    m.position.z = -0.35; m.receiveShadow = true; return m;
  }
  // Sky, the light it gives from everywhere, the sun, and a second light that only holds the shadows of what moves.
  _light(towards) {
    this.towards = towards.normalize();
    const sky = this._sky(2.6, 1.1), ground = new THREE.Mesh(new THREE.CircleGeometry(4000, 32), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.20, 0.185, 0.15), toneMapped: false }));
    ground.position.z = -2;                                         // what the light from around sees: a paler sky, and sunlit ground below
    const around = new THREE.Scene(); around.add(this._sky(7, 0.45), ground); const pm = new THREE.PMREMGenerator(this.renderer); this.scene.environment = pm.fromScene(around, 0.02, 1, 6000).texture; pm.dispose();
    this.scene.add(sky);
    this.sun = new THREE.DirectionalLight(SUN, 6.2); this.moving = new THREE.DirectionalLight(0xffffff, 0);
    for (const l of [this.sun, this.moving]) { l.castShadow = true; this.scene.add(l, l.target); }
    this.sun.shadow.autoUpdate = false; this.sun.shadow.normalBias = 0.06; this.moving.shadow.normalBias = 0.02; this.moving.shadow.bias = -0.0004;
  }
  _sky(turbidity, rayleigh) {
    const sky = new Sky(), u = sky.material.uniforms; sky.scale.setScalar(5000); sky.material.fog = false;
    u.up.value.set(0, 0, 1); u.sunPosition.value.copy(this.towards); u.turbidity.value = turbidity; u.rayleigh.value = rayleigh; u.mieCoefficient.value = 0.0035; u.mieDirectionalG.value = 0.8;
    return sky;
  }
  // A station as it stands in the street: a pole, a cabinet at its foot, and the panel at its true size and direction, or the panels of its sectors round it.
  _mast(sectors, wavelength) {
    const g = new THREE.Group(), grey = dress(new THREE.MeshStandardMaterial({ color: 0x8f9498, roughness: 0.45, metalness: 0.7 })), white = dress(new THREE.MeshStandardMaterial({ color: 0xe6e7e6, roughness: 0.5 }));
    const s = sectors[0], n = sectors.length, [x, y, z] = s.position, W = s.panel.num_cols * s.panel.horizontal_spacing * wavelength + 0.08, H = s.panel.num_rows * s.panel.vertical_spacing * wavelength + 0.08;
    const put = (geo, mat, at) => { const m = new THREE.Mesh(geo, mat); m.position.set(...at); m.castShadow = m.receiveShadow = true; g.add(m); return m; };
    const back = n > 1 ? [0, 0] : [-0.26 * Math.cos(s.orientation[0]), -0.26 * Math.sin(s.orientation[0])], before = n > 1 ? Math.max(0.26, beforeMast(W + 0.09, n)) : 0;      // the pole stands behind the panel, or in the middle of several
    put(new THREE.CylinderGeometry(POLE * 0.7, POLE, z + 0.35, 20), grey, [back[0], back[1], (0.35 - z) / 2]).rotation.x = Math.PI / 2;
    put(new THREE.CylinderGeometry(0.17, 0.17, 0.03, 20), grey, [back[0], back[1], 0.015 - z]).rotation.x = Math.PI / 2;
    put(new THREE.BoxGeometry(0.45, 0.6, 1.1), white, [back[0], back[1] + 0.5, 0.55 - z]);
    for (const { orientation: o } of sectors) {
      const head = new THREE.Group(), arm = Math.max(0.2, before - 0.04); head.rotation.set(o[2], o[1], o[0], 'ZYX'); head.position.set(before * Math.cos(o[0]), before * Math.sin(o[0]), 0); g.add(head);
      for (const [geo, mat, at] of [[new THREE.BoxGeometry(0.09, W, H), white, [0, 0, 0]], ...[H / 4, -H / 4].map(up => [new THREE.BoxGeometry(arm, 0.05, 0.05), grey, [-0.04 - arm / 2, 0, up]])]) {
        const m = new THREE.Mesh(geo, mat); m.position.set(...at); m.castShadow = m.receiveShadow = true; head.add(m);
      }
    }
    g.position.set(x, y, z); return g;
  }

  // ------------------------------------------------------------------------------------------- users
  // A small dot above every user; the one of the selected link is drawn with its antenna in its place.
  _marks(users) {
    const dot = () => { const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'); x.beginPath(); x.arc(32, 32, 22, 0, 7); x.fillStyle = 'rgba(255,255,255,0.35)'; x.fill(); x.lineWidth = 8; x.strokeStyle = '#fff'; x.stroke(); return new THREE.CanvasTexture(c); };
    const make = (n, size) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3)); const p = new THREE.Points(g, new THREE.PointsMaterial({ size, sizeAttenuation: false, map: dot(), color: color.accent, transparent: true, depthWrite: false, toneMapped: false, fog: false })); p.frustumCulled = false; p.renderOrder = 5; this.scene.add(p); return p; };
    this.users = users; this.marks = make(users.length, 8); this.mine = new UserAntenna(); this.scene.add(this.mine.group); this.selected = null;
  }
  // The antenna of the selected user. angles: yaw, pitch and roll in rad, or null for a user whose antenna looks along its way.
  setAntenna(antenna, wavelength, angles) { if (!this.mine) return; this.mine.show(antenna, wavelength); this.angles = angles; this._placeUsers(); this.draw(); }
  selectUser(id) { this.selected = id; this._placeUsers(); this.draw(); }
  _placeUsers() {
    if (!this.marks) return;
    if (this.given.motion) { const now = new Map(this.given.motion.usersNow().map(u => [u.id, u])); for (const u of this.users) { const n = now.get(u.id); u.on = !!n && n.on; if (u.on) { u.position = n.position; u.yaw = n.yaw; } } }
    const a = this.marks.geometry.attributes.position; this.mine.place(null);
    this.users.forEach((u, i) => {
      const [x, y, z] = u.position, on = u.on !== false, mine = u.id === this.selected; a.setXYZ(i, x, y, on && !mine ? z + 0.55 : -100);
      if (mine && on) { this.mine.place(u.position, this.angles || [u.yaw || 0, 0, 0]); if (this.follow) this._followTo(u.position); }
    });
    a.needsUpdate = true;
  }
  _followTo(p) {
    const d = new THREE.Vector3(...p).sub(this.controls.target); if (this.followed) this.camera.position.add(d); this.controls.target.add(d);
    if (!this.followed) { this._comeNear(); this.followed = true; }
    this.controls.update();
  }
  // To the user from afar: down to the street, where trees have crowns above their trunks, from the side the camera is on. A
  // camera that is near already stays where it is.
  _comeNear() {
    const at = this.controls.target, back = this.camera.position.clone().sub(at);
    if (back.length() > NEAR_USER) this.camera.position.copy(this._free(at, Math.atan2(back.y, back.x), ...(this._isInside(at) ? [NEAR_INSIDE, OVER_INSIDE] : [NEAR_USER, OVER_USER])));
    this.camera.position.z = Math.max(this.camera.position.z, EYE);
  }
  setFollow(on) { this.follow = on; this.followed = false; this._placeUsers(); this.draw(); }
  _click() {
    const c = this.renderer.domElement; let down = null;
    c.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
    c.addEventListener('click', e => {
      if (!this.users || (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4)) return;
      const r = c.getBoundingClientRect(), v = new THREE.Vector3(); let best = null, near = 16;
      for (const u of this.users) { if (u.on === false) continue; v.set(u.position[0], u.position[1], u.position[2] + 0.55).project(this.camera); if (v.z > 1) continue; const d = Math.hypot((v.x + 1) / 2 * r.width + r.left - e.clientX, (1 - v.y) / 2 * r.height + r.top - e.clientY); if (d < near) { near = d; best = u; } }
      if (best) this.on.pickUser(best.id);
    });
  }

  // ------------------------------------------------------------------------------------------- a building that is looked into
  // {name, boxes, storey_m, walls, floor} or null.
  setHouse(b) {
    if (!this.trees || !this.house.open(b, () => dress(new THREE.MeshStandardMaterial({ color: 0xa88f6e, roughness: 0.85, side: THREE.DoubleSide })))) return;
    // From above one sees the inner sides of the walls, which are not drawn otherwise.
    for (const m of this.still.children) if (m.customDepthMaterial) { m.userData.side ??= m.material.side; m.material.side = b ? THREE.DoubleSide : m.userData.side; m.material.needsUpdate = true; }
    this._shadeOnce(); this.trees.last = null; this.draw();
  }
  _isInside(p) { const b = this.house.at; return !!b && b.boxes.some(([x0, x1, y0, y1]) => p.x > x0 && p.x < x1 && p.y > y0 && p.y < y1); }

  // ------------------------------------------------------------------------------------------- quality
  setLevel(name) {
    this.levelName = name; const q = this.level, r = this.renderer;
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.pixels));
    this.scene.fog = new THREE.FogExp2(HAZE, 1.3 / q.view);
    if (this.composer) this.composer.dispose();
    this.composer = q.samples || q.occlusion ? this._composer(q) : null;
    for (const [light, size] of [[this.sun, q.still], [this.moving, q.moving]]) { if (light.shadow.map) { light.shadow.map.dispose(); light.shadow.map = null; } light.shadow.mapSize.set(size, size); }
    this.moving.castShadow = q.moving > 0; this.trees.wind.uWind.value = 0;
    this.scene.traverse(o => { if (o.material) softEdges(o.material, q.samples > 0); });
    this._size(); this._shadeOnce(); this.trees.last = null; this.draw();
  }
  _composer(q) {
    const c = new EffectComposer(this.renderer, new THREE.WebGLRenderTarget(8, 8, { type: THREE.HalfFloatType, samples: q.samples }));
    c.addPass(new RenderPass(this.scene, this.camera));
    if (q.occlusion) { const ao = new GTAOPass(this.scene, this.camera, 8, 8); ao.updateGtaoMaterial({ radius: 1.2, distanceExponent: 1.5, thickness: 1.5, scale: 1, samples: 12 }); ao.blendIntensity = 0.85; c.addPass(ao); solidOnly(ao); this.house.cut(ao.normalMaterial); }
    const out = new OutputPass(); out.material.fragmentShader = out.material.fragmentShader.replace(/\}\s*$/, 'gl_FragColor.a = 1.0; }');       // soft edges leave their alpha behind; the page must not shine through
    c.addPass(out); return c;
  }
  // The shadows of everything that stands, over the whole scene, drawn into the sun's map and kept.
  _shadeOnce() {
    const box = new THREE.Box3(), c = new THREE.Vector3();
    for (const m of this.still.children) if (m.isMesh && m.castShadow) box.expandByObject(m);
    for (const t of this.given.scene.trees) box.expandByPoint(c.set(t.x, t.y, t.crown.center[2] + t.crown.radii[2]));
    this.top = Math.max(box.max.z, ...this.given.stations.map(s => s.position[2]));
    box.getCenter(c); const r = box.getSize(new THREE.Vector3()).length() / 2, cam = this.sun.shadow.camera;
    cam.up.set(0, 0, 1); cam.left = cam.bottom = -r; cam.right = cam.top = r; cam.near = 1; cam.far = 2 * r + 2; cam.updateProjectionMatrix();
    this.sun.target.position.copy(c); this.sun.position.copy(c).addScaledVector(this.towards, r + 1);
    this._casting(true); this.trees.all(this.levelName === 'low' ? 1 : 0);
    this.sun.shadow.needsUpdate = true; const auto = this.moving.shadow.autoUpdate; this.moving.shadow.autoUpdate = false;
    this.renderer.render(this.scene, this.camera);
    this.moving.shadow.autoUpdate = auto; this._casting(false);
  }
  // Which half casts shadows in the maps that are drawn next.
  _casting(still) {
    this.still.traverse(o => { if (o.isMesh) { o.userData.casts ??= o.castShadow; o.castShadow = still && o.userData.casts; } });
    this.trees.group.traverse(o => { if (o.isMesh) o.castShadow = still; });
    if (this.actors) this.actors.group.traverse(o => { if (o.isMesh) o.castShadow = !still; });
  }
  _size() {
    const w = this.el.clientWidth, h = this.el.clientHeight; if (!w || !h) return;
    this.renderer.setSize(w, h); this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    if (this.composer) { this.composer.setPixelRatio(this.renderer.getPixelRatio()); this.composer.setSize(w, h); }
    if (this.trees) this.trees.last = null; this.draw();
  }

  // To a user at street level, looking past them at the station; to the side where no trunk or person stands in between.
  visit(user, station) {
    const inside = this._isInside({ x: user[0], y: user[1] }), at = new THREE.Vector3(user[0], user[1], inside ? user[2] - 0.2 : 1.3);
    this.lookFrom(this._free(at, Math.atan2(user[1] - station[1], user[0] - station[0]), ...(inside ? [NEAR_INSIDE, OVER_INSIDE] : [7, 1.1])), at);
  }
  // A place `far` metres from the user at `at` and `up` above that point, in the direction `away` or as little beside it as
  // leaves the view free of walls, trunks and people.
  _free(at, away, far, up) {
    const place = turn => at.clone().add(new THREE.Vector3(far * Math.cos(away + turn), far * Math.sin(away + turn), up));
    const stands = [...this.given.scene.trees, ...(this.given.motion ? this.given.motion.pose.slice(0, this.given.motion.agents.length).filter(p => p.on && Math.hypot(p.x - at.x, p.y - at.y) > 0.6) : [])];
    const room = p => { const d = p.clone().sub(at).setZ(0), l = d.length(); d.divideScalar(l); return Math.min(...stands.map(s => { const x = s.x - at.x, y = s.y - at.y, k = Math.max(0, Math.min(l + 1, x * d.x + y * d.y)); return Math.hypot(x - k * d.x, y - k * d.y); })); };
    const walls = this.still.children.filter(m => m.userData.casts), ray = new THREE.Raycaster();
    const open = p => { const d = p.clone().sub(at), l = d.length(); ray.set(at, d.divideScalar(l)); ray.far = l + 0.5; return !ray.intersectObjects(walls, false).some(x => !this.house.hides(x.point)); };
    const tries = [0.22, -0.22, 0.5, -0.5, 0.8, -0.8, 1.2, -1.2, 1.6, -1.6, 2.2, -2.2, 3].map(place), byRoom = () => [...tries].sort((p, q) => room(q) - room(p));
    return tries.find(p => room(p) > 1.1 && open(p)) || byRoom().find(open) || byRoom()[0];
  }
  dispose() {
    this.on_ = false; cancelAnimationFrame(this.asked); this.controls.dispose(); if (this.composer) this.composer.dispose();
    this.scene.traverse(o => { if (o.geometry) o.geometry.dispose(); for (const m of [o.material].flat()) if (m) { if (m.map) m.map.dispose(); m.dispose(); } });
    this.renderer.dispose(); this.renderer.domElement.remove();
  }

  // ------------------------------------------------------------------------------------------- time and drawing
  show(on) { this.on_ = on; this.renderer.domElement.hidden = !on; if (on) this._size(); }
  // Look from a place at a point. The point moves along the line of sight if it is nearer than the wheel may come, so that the picture stays.
  lookFrom(position, target) {
    const d = target.clone().sub(position); if (d.length() < LEAST) d.setLength(LEAST * 1.001);
    this.camera.position.copy(position); this.controls.target.copy(position).add(d); this.controls.update(); this.followed = false; this.draw();
  }
  // Move about, in metres to the right, ahead and up. Whoever walks away follows nobody.
  fly(right, ahead, up) { if (this.follow) { this.follow = false; this.on.letGo(); } walk(this.camera, this.controls, right, ahead, up); this.draw(); }
  setTime(t, moving = false) {
    this.time = t; this.clock.value = t / 1000;
    if (this.trees) this.trees.wind.uWind.value = this.level.wind && moving ? 1 : 0;
    if (this.actors) this.actors.move(t);
    this._placeUsers(); this.draw();
  }
  draw() { if (this.on_ && !this.asked) this.asked = requestAnimationFrame(() => { this.asked = null; this.frame(); }); }
  frame() {
    if (!this.trees || !this.level) return;
    this._nearPlane(); this.camera.updateMatrixWorld(); this.renderer.info.reset(); this.trees.choose(this.camera, this.level); this._movingShadow(); this.mine.fit(this.camera, this.el.clientHeight);
    // three.js r160 looks for changed data before it counts the render. What the render before drew into a shadow map would pass for
    // up to date and stay for one frame as it was there: after _shadeOnce all trees. Counting once more beforehand prevents it.
    this.renderer.info.render.frame++;
    if (this.composer) this.composer.render(); else this.renderer.render(this.scene, this.camera);
  }
  // High above everything nothing is near, and the depth can be told finer from there on: a road lies only centimetres off the
  // pavement and would vanish in it from afar. Half the height, because things at the edge of the picture are less deep in it.
  _nearPlane() {
    const near = Math.max(NEAR, (this.camera.position.z - this.top) / 2);
    if (Math.abs(near - this.camera.near) > 0.02 * near) { this.camera.near = near; this.camera.updateProjectionMatrix(); }
  }
  // The map of the moving bodies covers what lies before the camera, moved in whole texels so that edges stay calm.
  _movingShadow() {
    if (!this.moving.castShadow || !this.actors) return;
    const s = this.moving.shadow, cam = s.camera, d = this.controls.target.clone().sub(this.camera.position), near = this.camera.position.clone().addScaledVector(d.setZ(0).normalize(), Math.min(MOVING_AREA * 0.7, this.camera.position.distanceTo(this.controls.target))), texel = 2 * MOVING_AREA / s.mapSize.x;
    near.set(Math.round(near.x / texel) * texel, Math.round(near.y / texel) * texel, 0);
    cam.up.set(0, 0, 1); cam.left = cam.bottom = -MOVING_AREA; cam.right = cam.top = MOVING_AREA; cam.near = 1; cam.far = 260; cam.updateProjectionMatrix();
    this.moving.target.position.copy(near); this.moving.position.copy(near).addScaledVector(this.towards, 130);
  }
  screenshot() { this.frame(); return this.renderer.domElement.toDataURL('image/png'); }

  // Frame times in ms over n frames with the camera turning and the world moving, each finished on the graphics card before
  // the next begins, and what one frame draws.
  async measure(n = 120) {
    const gl = this.renderer.getContext(), px = new Uint8Array(4), times = [], p0 = this.camera.position.clone(), T = this.given.motion, was = this.time;
    for (let i = 0; i < n + 10; i++) {
      const t0 = performance.now(), a = (i / n - 0.5) * 0.6, d = p0.clone().sub(this.controls.target).applyAxisAngle(new THREE.Vector3(0, 0, 1), a);
      this.camera.position.copy(this.controls.target).add(d); this.camera.lookAt(this.controls.target); this.camera.updateMatrixWorld();
      if (T) { this.actors.move(T.start + (i * 16.7) % (T.stop - T.start)); this._placeUsers(); }
      this.frame(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); if (i >= 10) times.push(performance.now() - t0);
      if (i % 20 === 19) await new Promise(r => setTimeout(r));
    }
    this.lookFrom(p0, this.controls.target.clone()); this.setTime(was); times.sort((a, b) => a - b);
    const { calls, triangles } = this.renderer.info.render, size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    return { level: this.levelName, size: [size.x, size.y], median_ms: +times[n >> 1].toFixed(2), p95_ms: +times[Math.floor(n * 0.95)].toFixed(2), calls, triangles, trees: this.trees.shown };
  }
}
