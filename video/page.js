// The part of the film that runs inside the page of the viewer. It is put there by make.mjs and changes nothing of the viewer's files.
//
// One picture of the film (a view of the storyboard) shows parts of the page, each at a place of its own, with everything else hidden. For every frame take.mjs
// calls film.frame() with what is to be seen. It returns once all of it has arrived and is drawn, and tells where the named points lie and what the numbers are,
// so that the stage can put labels and lines there. Nothing here depends on a clock.
(() => {
  const $$ = s => [...document.querySelectorAll(s)], src = () => document.querySelector('script[type=module]').src, M = n => import(src().replace('main.js', n + '.js')), W = ms => new Promise(r => setTimeout(r, ms)), $ = s => document.querySelector(s);
  const until = async (f, what, s = 40) => { for (let k = 0; k < s * 50; k++) { if (f()) return; await W(20); } throw new Error('waited in vain for ' + what); };
  const painted = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const FILM = window.film = { given: null }, HOME = '~/rt_projects';

  // While an export is at work the page asks once a second how far it is. A frame of the film cannot wait that long.
  const later = window.setTimeout.bind(window); window.setTimeout = (f, ms, ...a) => later(f, ms === 1000 && FILM.exported ? 25 : ms, ...a);

  // ------------------------------------------------------------------------------------------- what the server answers
  // All requests pass here, so that a frame can wait for them. Folders of this computer are called ~/rt_projects in every answer.
  let flying = 0, heard = 0, touched = 0;
  const ask = window.fetch.bind(window), inner = x => JSON.stringify(x).slice(1, -1);
  const mask = t => t.split(inner(FILM.given.folder)).join(HOME).split(HOME + '\\\\').join(HOME + '/'), unmask = t => t.split(HOME + '/').join(inner(FILM.given.folder) + '\\\\').split(HOME).join(inner(FILM.given.folder));
  window.fetch = async (url, o) => {
    flying++;
    try {
      if (!FILM.given && url === '/api/sim/cards') return new Response('{}'); if (!FILM.given || !String(url).startsWith('/api/') || String(url).startsWith('/api/visual')) return await ask(url, o);
      if (/^\/api\/(new\/save|sim\/start|sim\/cards)$/.test(url)) { flying--; try { return await new Promise(() => {}); } finally { flying++; } }                            // Start is pressed in the film; nothing is started, and no server is asked
      if (/^\/api\/export\/(start|test)$/.test(url)) { FILM.begun ||= url.endsWith('start'); return new Response('{}'); } if (String(url).startsWith('/api/exports') && FILM.exported) return new Response(JSON.stringify(exportNow()));      // Export is pressed in the film; what follows is the record of one that was made. The trial that measures its time is left out, and so is the time
      const said = o && o.body ? { ...o, body: unmask(o.body) } : o, own = FILM.recorded && doctorOf(url, o); if (own) return new Response(JSON.stringify(own));
      const r = await ask(url, said); if (!/^\/api\/(sim|export|new|runs)/.test(url)) return r;
      let text = mask(await r.text());
      if (r.ok && url === '/api/sim/runs' && FILM.recorded) text = JSON.stringify(withRecorded(JSON.parse(text)));
      if (r.ok && String(url).startsWith('/api/exports')) text = JSON.stringify(asOnServer(JSON.parse(text)));
      return new Response(text, { status: r.status, statusText: r.statusText });
    } finally { flying--; heard = performance.now(); }
  };
  // The page of somebody whose viewer runs on a server: the files are downloaded. How long an export took depends on the computer and is left out.
  const asOnServer = a => ({ exports: a.exports.map(x => ({ ...x, seconds: null })), at_hand: false });
  // The export at work: what the viewer told of a real one while it wrote (export_at_work.json), told again at the pace of the film. FILM.share: how much of its time has gone.
  function exportNow() {
    const all = FILM.exported.states, end = all.at(-1).at_s, t = Math.max(0, FILM.share ?? 0) * end, i = Math.max(0, all.findLastIndex(s => s.at_s <= t)), a = all[i], b = all[i + 1]; if (!FILM.begun) return { exports: [], at_hand: false };
    const u = b ? (t - a.at_s) / (b.at_s - a.at_s) : 0; return { exports: [{ ...a, done: b ? Math.round(a.done + u * (b.done - a.done)) : a.done, left_s: null, seconds: null }], at_hand: false };
  }
  // The run at work on a server: the states that it wrote down itself (run_at_work.json), beside the runs of this computer. How far it is follows the time of the film.
  function withRecorded(a) {
    const { run } = FILM.recorded, now = new Date().toISOString(), here = a.computers.find(c => c.computer.here), states = statesOf(run), done = FILM.done || 0, s = states.findLast(x => x.progress.done <= done) || states[0], part = done / s.progress.total, p = { ...s, progress: { ...s.progress, done, share: part, work: part } };
    return { tasks: [], computers: [{ computer: { here: false, alias: 'my_server', projects: HOME, remote: '' }, name: 'my_server', engine: here.engine, projects: [{ ...p, cards: null, progress: { ...p.progress, updated: now } }], age_s: 1, error: null, asking: false }, { ...here, error: null }] };
  }
  const seconds = t => [[/(\d+) h/, 3600], [/(\d+) min/, 60]].reduce((n, [e, k]) => n + (+(t.match(e) || [0, 0])[1]) * k, 0);
  function statesOf(run) {
    return run.summary.map((line, i) => {
      const [, stage, percent, done, total, used, left, gb] = line.match(/^\[[\d:]+\]\s+\S+\s+(.+?)\s+(\d+)% \((\d+) \/ (\d+) ms\)\s+(.+?) used, (?:about (.+?) left|finished)\s+([\d.]+) GB/);
      return { ...run, headline: `${percent}% done`, summary: run.summary.slice(0, i + 1), bytes: gb * 1e9, progress: { ...run.progress, stage, share: done / total, work: done / total, done: +done, total: +total, elapsed_s: seconds(used), left_s: seconds(left || ''), bytes: gb * 1e9 } };
    });
  }
  function doctorOf(url, o) {
    if (url !== '/api/sim/doctor' || JSON.parse(o.body).computer.alias !== 'my_server') return null;
    const { verdict, headline, points, next } = FILM.recorded.run; return { verdict, headline, points, next };
  }
  // Nothing is asked any more, and what the page puts off for a moment after a change (at most 220 ms) has begun.
  const quiet = () => until(() => !flying && performance.now() - touched > 300 && performance.now() - heard > 60, 'the answers of the server');

  // ------------------------------------------------------------------------------------------- the parts of the page
  const PARTS = {
    scene: '#sceneWrap', parameters: '#paramCard', map: '.bn-scene', strip: '.bn-strip', takes: '.bn-takes', start: '.bn-step[data-step=run] .rn-done .xp-act', 'server run': '.bn-runs .fo-computer:nth-child(1)', 'finished run': '.bn-runs .fo-computer:nth-child(2)',
    doctor: '.bn-runs .fo-computer:nth-child(2) .fo-doctor', back: '.film-back',
    links: '#exLeft > .card:nth-child(1)', exports: '#exLeft > .card:nth-child(2)', stretch: '.xp-timecard', go: '.xp-foot',
  };
  // What is left out of the cards because it cannot be read in a film or belongs to other work. Texts, numbers and drawings are the page's own.
  const LESS = `*, *::before, *::after { transition: none !important; animation: none !important; caret-color: transparent !important; }
    html, body { min-width: 0 !important; min-height: 0 !important; overflow: hidden !important; } :root { --page: #ffffff !important; } body { background: #ffffff !important; }
    body * { visibility: hidden; } .film-chart, .film-chart * { visibility: visible; }
    .film-layer { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
    .film-chart { position: fixed; display: flex; flex-direction: column; gap: 3px; } .film-chart canvas { flex: 1; min-height: 0; width: 100%; } .film-chart.plate { background: rgba(255, 255, 255, 0.9); border-radius: 6px; padding: 3px 5px 0; overflow: hidden; } .film-chart.plate canvas { margin-bottom: -20px; } .film-chart .label { color: var(--ink-2); }
    #sceneWrap .ov, .scene-grip, #loadbar, .tip, .bn-scene > .ov, .bn-hint, .stn-label { display: none !important; } #sceneWrap, .bn-scene { border: 0 !important; border-radius: 0 !important; }
    #paramCard .pgroup:not([data-key=bs]), #resetParams { display: none !important; } #paramCard .pgroup { border: 0 !important; }
    .bn-takes .note, .xp-how, .xp-foot .xp-act .btn-text { display: none !important; } .xp-foot .xp-cost > div:first-child { display: none !important; }
    .fo-run { background: var(--surface); padding: 14px 16px !important; border-radius: 10px !important; } .fo-run .rn-cmd, .fo-run .fo-more > .mini.dim, .fo-run details, .fo-run .fo-do, .fo-where, .fo-run > .mini, .fo-more > .mini { display: none !important; } .fo-more { gap: 10px; }
    .fo-computer:first-child .fo-doctor, .xp-timecard .btn-text { display: none !important; } .rn-done .xp-act { background: #fff; padding: 6px 10px; border-radius: 10px; border: 1px solid var(--line); flex-wrap: nowrap; } .rn-done .xp-act * { white-space: nowrap; } .rn-done .xp-act .mini { font-size: 10px; letter-spacing: -0.01em; }
    #exLeft .us-list, #exLeft .xp-item .btn-text:not([href]) { display: none !important; } #exLeft .xp-table { max-height: none !important; } .xp-table label:hover { box-shadow: none !important; } :focus { outline: none !important; } .xp-timecard .card-body { height: calc(100% - 44px); } .xp-timecard .xp-time { height: 100%; } .xp-timecard .xp-time svg { height: calc(100% - 24px) !important; }`;
  // A run as one large bar over the strip of the time, both with the same ends: how far it is is the time that is simulated.
  const WIDE = `.film-back { background: rgba(255, 255, 255, 0.93); border: 1px solid var(--line); border-radius: 12px; } .fo-computer:nth-child(2) .fo-doctor { display: flex !important; gap: 8px; align-items: baseline; justify-content: flex-end; font-size: 13px; } .fo-run { border: 0 !important; background: none !important; padding: 0 !important; } .fo-run .fo-turn, .fo-computer:nth-child(1) .fo-more { display: none !important; } .fo-run .fo-head { align-items: baseline; gap: 12px; } .fo-run .fo-head b { flex: none !important; font-size: 15px; } .fo-run .fo-word { font-size: 13px; }
    .film-through .fo-head .fo-word { visibility: hidden !important; } .fo-run .xp-bar { height: 14px; border-radius: 7px; margin: 9px 0 0; } .fo-run .xp-bar i { border-radius: 7px; } .bn-strip { border: 0 !important; background: none !important; padding: 0 !important; gap: 0 !important; } .bn-strip .btn-play, .bn-strip > span { display: none !important; } .bs-bar { height: 100% !important; }`;
  let sheet = null;
  const isChart = p => !!p.chart, on = name => FILM.given.view.parts[name].chart ? `.film-chart[data-part="${name}"]` : PARTS[name];
  // Every part stands where the variables of its number say, which a frame may change.
  function layOut(parts) {
    const css = Object.entries(parts).map(([name, p], i) => { const q = on(name); return `${q}, ${q} * { visibility: visible; } ${q} { position: fixed !important; z-index: ${50 + i}; margin: 0 !important; min-height: 0 !important; max-height: none !important; max-width: none !important; left: var(--x${i}) !important; top: var(--y${i}) !important; width: var(--w${i}) !important; height: var(--h${i}) !important; right: auto !important; bottom: auto !important; opacity: var(--o${i}, 1) !important; }`; }).join('\n');
    if (!sheet) { sheet = document.createElement('style'); document.head.append(sheet); } sheet.textContent = LESS + css + (FILM.given.view.clear ? ' html, body { background: transparent !important; }' : '') + (FILM.given.view.wide ? WIDE : '');
  }
  function placeParts(places, shown) {
    const { zoom } = FILM.given.view, set = (k, v) => document.documentElement.style.setProperty(k, v), px = v => v == null ? 'auto' : `${v / zoom}px`;
    places.forEach(([x, y, w, h], i) => { set(`--x${i}`, px(x)); set(`--y${i}`, px(y)); set(`--w${i}`, px(w)); set(`--h${i}`, px(h)); set(`--o${i}`, shown[i]); });
  }

  // ------------------------------------------------------------------------------------------- the start of a view
  FILM.prepare = async given => {
    Object.assign(FILM, { given, done: 0, share: null, begun: false, recorded: given.recorded || null, exported: given.exported || null });
    const { view: s } = given, { S, scene } = await M('state');
    await document.fonts.ready; await until(() => S.det.A && (S.resp.A && !S.pending || s.page === 'export'), 'the run');
    if (given.viewer !== $('meta[name=rtv-version]').content) throw new Error(`the storyboard is made for viewer ${given.viewer}, and this one is ${$('meta[name=rtv-version]').content}: see "A new release" in video/README.md`);
    for (const [name, p] of Object.entries(s.parts)) if (isChart(p)) { const e = document.createElement('div'); e.className = 'film-chart' + (p.plate ? ' plate' : ''); e.dataset.part = name; e.innerHTML = `${p.title ? '<span class="label"></span>' : ''}<canvas></canvas>`; if (p.title) e.firstChild.textContent = p.title; document.body.append(e); }
    if (s.wide) { const e = document.createElement('div'); e.className = 'film-back'; document.body.append(e); }
    layOut(s.parts); placeParts(given.places, given.places.map(() => 1));
    if (s.page === 'explore') await prepareExplore(s, S, scene);
    if (s.page === 'simulation') await prepareSimulation(s);
    if (s.page === 'export') { await until(() => $('#exRight .card'), 'the Export page'); scene.resize(); for (const text of s.press || []) { const b = $$('#exRight button, #exBelow button').find(e => e.textContent.trim() === text); if (!b) throw new Error(`no button "${text}" in Export`); b.click(); } }
    touched = performance.now(); await quiet(); await painted();
  };
  const given0 = v => Array.isArray(v) ? v[0][1] : v;
  async function prepareExplore(s, S, scene) {
    const L = await M('links'), X = await M('shape'), rays = s.rays || {}, link = S.det.A.links.find(l => l.station === s.link[0] && l.ue === s.link[1]), a = s.antenna || {};
    S.settings.draw.n = rays.most ?? 60; S.view.inside = true; if (rays.kinds) S.settings.filters.classes = rays.kinds;
    applyAntenna(S.settings, a, link, S); L.selectLink(link.id);
    scene.renderer.setPixelRatio(devicePixelRatio); scene.setClip(given0(s.clip) ?? 14); scene.resize();
    scene.setOpts({ showCrowns: false, showBeam: false, thickness: rays.width || 1, rayOpacity: rays.opacity || [0.55, 1], showOther: false });
    // Rays in exactly the colours of the charts: the scene hands over screen colours where three.js expects linear ones, which makes them paler.
    const paint = scene._color.bind(scene), linear = v => { v /= 255; return 255 * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); }; scene._color = (...q) => paint(...q).map(linear);
    tidy(s, scene, await M('world'), await M('theme'), s.person ? { figure: new (await M('bodies')).Bodies([{ class: 'pedestrian' }]), carrier: S.det.A.track.ues.find(u => u.id === link.ue).agent } : {});
    if (s.street) {
      const Q = await M('realquality'); Q.LEVELS.high.pixels = 8; X.setShape('real'); await until(() => X.realOn() && X.realView().trees && !X.realView().asked, 'the realistic scene');
      const v = X.realView(); v.setLevel('high'); v.marks.visible = false; v.mark.material.visible = false; await W(1500); layers(scene, v);
    }
    if (Object.values(s.parts).some(p => p.chart === 'power')) { (await M('overtime')).drawPot(); await until(() => powerOf(S), 'the power over time'); }
  }
  function applyAntenna(settings, a, link, S) {
    const b = settings.bs; if (a.rows) b.num_rows = a.rows; if (a.cols) b.num_cols = a.cols; if (a.polarisation) b.polarization = a.polarisation;
    if (a.turn) { const o = S.det.A.stations.find(x => x.name === link.station).orientation.map(r => r * 180 / Math.PI); b.orientation_deg = [o[0] + a.turn, o[1], o[2]]; }
  }
  const powerOf = S => [...S.series.values()].find(x => x.link === S.linkId && x.kind === 'total' && x.status === 'done');
  // Users are drawn as their dot alone, without the arrows and wires of their antennas, stations without their arrow, and the ring on the ground is left out for a user
  // on an upper floor; the windows of the car that carries the user stay windows. Done before every drawing, because the page makes these things anew with every answer.
  function tidy(s, scene, world, theme, { figure = null, carrier = null } = {}) {
    const draw = scene._render.bind(scene); if (figure) { figure.paint(new Set([0])); scene.scene.add(figure.group); }
    scene._render = () => {
      const { ue, ueRot } = scene.side.A;
      for (const o of [...(ue ? ue.children : []), ...(ueRot ? ueRot.children : [])]) if (o.line || o.userData.slants || o.geometry && o.geometry.type === 'RingGeometry' && ue.position.z > 3) o.visible = false;
      if (figure) {                                                      // without the ball at the device, and with the plain figure that the map of Simulation has for people, since the body of the run is a capsule
        for (const g of [ue, scene.groups.users]) if (g) g.visible = false; const o = world.agentObjs.get(carrier); if (o) { o.visible = false; figure.move([{ on: true, x: o.position.x, y: o.position.y, z: o.position.z, yaw: o.rotation.z }]); }
      }
      scene.groups.stationsA.traverse(o => { if (o.line && o.cone) o.visible = false; });
      for (const g of world.agentObjs.values()) for (const m of g.children) if (/window|windscreen/.test(m.userData.part)) Object.assign(m.material, { transparent: true, opacity: 0.4, depthWrite: false }).color.set(theme.color['glass-blue']);
      if (s.only === 'panel') for (const o of scene.scene.children) if (!o.isLight) o.visible = o === scene.groups.stationsA;
      draw();
    };
  }

  // ------------------------------------------------------------------------------------------- street, model and rays over each other
  // The street lies at the bottom. The plain model is drawn over it as far as a soft wave has come that runs over the ground from a point of the world, and the rays
  // lie on top. All three have the same camera and the same moment.
  let L3 = null;
  function layers(scene, real) {
    const make = () => { const c = document.createElement('canvas'); c.className = 'film-layer'; $('#scene').append(c); return c; };
    const look = real.renderer.domElement; look.style.zIndex = 1; L3 = { model: make(), rays: make(), mask: null }; L3.model.style.zIndex = 2; L3.rays.style.zIndex = 3; scene.renderer.domElement.style.visibility = 'hidden';
  }
  async function drawLayers(s, f, scene, real) {
    const T = await import('three'), r = scene.renderer, cam = scene.camera, size = r.getDrawingBufferSize(new T.Vector2()), G = scene.groups, all = f.wave > 1e5, { from, soft } = s.street;
    for (const c of [L3.model, L3.rays]) if (c.width !== size.x || c.height !== size.y) { c.width = size.x; c.height = size.y; }
    L3.mask ??= new T.ShaderMaterial({ side: T.DoubleSide, blending: T.NoBlending, uniforms: { uFrom: { value: new T.Vector2() }, uReach: { value: 0 }, uSoft: { value: 1 }, uClip: { value: 60 } }, vertexShader: 'varying vec3 vAt; void main() { vec4 p = modelMatrix * vec4( position, 1.0 ); vAt = p.xyz; gl_Position = projectionMatrix * viewMatrix * p; }',
      fragmentShader: 'varying vec3 vAt; uniform vec2 uFrom; uniform float uReach, uSoft, uClip; void main() { if ( vAt.z > uClip ) discard; gl_FragColor = vec4( 1.0 - smoothstep( uReach - uSoft, uReach, min( 200.0, length( vAt.xy - uFrom ) ) ) ); }' });
    const put = (c, how, alpha = 1) => { const x = c.getContext('2d'); x.globalCompositeOperation = how; x.globalAlpha = alpha; if (how === 'copy') x.clearRect(0, 0, c.width, c.height); x.drawImage(r.domElement, 0, 0); };
    const pass = (draw, { rays = false, station = false, world = false, clear = 1, over = null }) => {
      const kept = scene.scene.children.map(o => [o, o.visible]); for (const o of scene.scene.children) if (!o.isLight) o.visible = o === G.A ? rays : station ? o === G.stationsA : world && o.visible && !(over && (o === G.users || o === G.ueA || o === G.kinds));
      const old = r.getClearAlpha(); r.setClearAlpha(clear); scene.scene.overrideMaterial = over; r.setScissorTest(false); r.clear(); r.render(scene.scene, cam); scene.scene.overrideMaterial = null; r.setClearAlpha(old); draw(); for (const [o, v] of kept) o.visible = v;
    };
    scene._render();                                                      // brings camera, sizes and groups in order
    const panel = !all && f.panel > 0; if (panel) pass(() => put(L3.rays, 'copy', f.panel), { station: true, clear: 0 });      // the station, which crowns hide in the street
    pass(() => put(L3.rays, panel ? 'source-over' : 'copy', f.raysShown), { rays: true, clear: 0 });
    L3.model.style.opacity = f.wave > 0 ? 1 : 0;
    if (f.wave > 0) {
      pass(() => put(L3.model, 'copy'), { world: true });
      if (!all) {                                                          // the sky, where nothing stands, turns together with the farthest ground, 200 m out
        const u = L3.mask.uniforms, sky = Math.max(0, Math.min(1, (f.wave - 200) / soft)); u.uFrom.value.set(...from); u.uReach.value = f.wave; u.uSoft.value = soft; u.uClip.value = f.clip;
        r.setClearColor(0xffffff, 1); const old = r.getClearAlpha(); pass(() => put(L3.model, 'destination-in'), { world: true, clear: sky * sky * (3 - 2 * sky), over: L3.mask }); r.setClearAlpha(old);
      }
    }
    const look = real.renderer.domElement; look.hidden = all;
    if (!all) { real.lookFrom(scene.persp.position, scene.ctlP.target); real.setTime(f.tick, true); cancelAnimationFrame(real.asked); real.asked = null; real.trees.last = null; real.frame(); }
  }

  async function prepareSimulation(s) {
    const { B, openStep, changed, redraw } = await M('bench'); await until(() => B.draft && B.scene && B.current() && B.motion && B.scene.view.meshes && B.scene.view.meshes.length, 'the site');
    if (s.draft) { const d = B.draft; for (const x of d.stations) { if (s.draft.stations) x.on = s.draft.stations.includes(x.name); if (s.draft.at && s.draft.at[x.name]) { const [e, n, az] = s.draft.at[x.name]; x.position = [e, n, x.position[2]]; x.azimuth_deg = az; } } if (s.draft.window) d.setWindow(...s.draft.window, 100); if (s.draft.name) d.name = s.draft.name; changed(); }
    openStep(s.step || 'stations', s.picked || null); redraw(); touched = performance.now(); await until(() => B.current(), 'the estimate');
    const v = B.scene.view; v.renderer.setPixelRatio(devicePixelRatio); v.setClip(given0(s.clip) ?? 14); v.resize(); v.setOpts({ showCrowns: s.crowns !== false });
    if (s.recorded) { (await M('runsview')).lookAgain(); await until(() => $$('.bn-runs .fo-computer').length === 2 && $$('.bn-runs .fo-head').length === 2, 'the runs'); }
    for (const k of s.open || []) { $$('.bn-runs .fo-head')[k].click(); await W(300); }
    if (s.search) await filmSearch.prepare(s.search);
  }

  // ------------------------------------------------------------------------------------------- one frame
  // f: {tick: the time in ms, camera: {from, to, along}, places and shown of the parts, state: of the recorded run, grow: how far the rays have come,
  // raysShown, wave: how far the model has come over the street, in m}. Returns {points: {name: [x, y]}, facts}.
  // After something was clicked, typed or dragged: until the page has done with it.
  FILM.rest = async () => { touched = performance.now(); await quiet(); await until(() => !$('.xp-state.running'), 'the export', 400); await settled(FILM.given.view); };
  FILM.frame = async f => {
    const s = FILM.given.view, { S, scene } = await M('state'); placeParts(f.places, f.shown);
    let points = {}, facts = {}, areas = {};
    if (s.page === 'explore') ({ points, facts, areas } = await exploreFrame(f, s, S, scene));
    if (s.page === 'simulation' && s.moving) await runTo(s, Math.round(f.tick), facts);
    if (s.page === 'export') await exportTo(s, Math.round(f.tick), f.share);
    if (s.page === 'simulation' && s.parts.map) { const { B } = await M('bench'), v = B.scene.view; if (v.el.clientWidth !== v._w || v.el.clientHeight !== v._h) { v._w = v.el.clientWidth; v._h = v.el.clientHeight; v.resize(); } if (f.camera) place(v, f.camera, [0, 0]); if (s.search) await filmSearch.draw(f.t, Math.round(f.tick)); v._render(); points = pointsOf(s, v); }
    if (s.page === 'export') { const shape = [...document.querySelectorAll('#exRight .xp-note')].map(e => e.textContent).find(t => /^H \[/.test(t)); if (shape) facts.shape = shape.match(/\[(.+?)\]/)[1].split(', ').map(t => t.replace(/ .*/, '')).join(' × '); }
    for (const [name, p] of Object.entries(s.parts)) if (!isChart(p)) { const e = $(PARTS[name]); if (e) { const r = e.getBoundingClientRect(); points[`left ${name}`] = [r.left, r.top + r.height / 2]; } }
    for (const [name, p] of Object.entries(s.points || {})) if (p.on) { const e = $(p.on), r = e && e.offsetParent && e.getBoundingClientRect(); points[name] = r ? [(p.edge ? e.closest(p.edge).getBoundingClientRect() : r).left, r.top + r.height / 2] : null; }
    await painted(); const { zoom } = s; return { points: Object.fromEntries(Object.entries(points).map(([k, v]) => [k, v && v.map(x => x * zoom)])), areas: Object.fromEntries(Object.entries(areas).map(([k, v]) => [k, v && v.map(q => q.map(x => x * zoom))])), facts };
  };
  // The simulated time goes on: the mark in the strip, taken along as a hand would, with the people and cars of the map, and the run that is as far.
  async function runTo(s, tick, facts) {
    const bar = $('.bs-bar'), { B } = await M('bench'), r = bar.getBoundingClientRect();
    if (Math.round(B.time) !== tick) { const own = bar.setPointerCapture; bar.setPointerCapture = () => {}; bar.dispatchEvent(new PointerEvent('pointerdown', { clientX: r.left + r.width * tick / B.draft.world.duration_ms, clientY: r.top + r.height / 2 })); bar.setPointerCapture = own; bar.onpointermove = null; }
    if (FILM.recorded && FILM.done !== tick) { FILM.done = tick; const { lookAgain } = await M('runsview'), want = `${tick / B.draft.world.duration_ms * 100}%`; lookAgain(); touched = 0; await until(() => { const i = $('.bn-runs .fo-computer:nth-child(1) .xp-bar i'); return i && Math.abs(parseFloat(i.style.width) - parseFloat(want)) < 0.01; }, 'the progress of the run'); }
    document.documentElement.classList.toggle('film-through', tick >= B.draft.world.duration_ms);                          // the whole time is simulated: it is not running any more
    facts.stations = Object.fromEntries(B.draft.stations.filter(x => x.on).map(x => [x.name, [...x.position, x.azimuth_deg]]));
    facts.tick = tick; facts.percent = Math.floor(tick / B.draft.world.duration_ms * 100 + 1e-6);
  }
  // The mark in the chosen stretch, and the export that is so far.
  async function exportTo(s, tick, share) {
    const { S } = await M('state'); if (S.tick !== tick) { (await M('timeline')).setTick(tick); await until(() => !flying, 'the world of this moment'); }
    if (!FILM.begun || share === FILM.share) return; FILM.share = share; const x = exportNow().exports[0], want = x.total ? x.done / x.total * 100 : 0;
    await until(() => { const i = $('#exLeft .xp-bar i'), state = $('#exLeft .xp-state'); return state && (x.status !== 'running' ? state.textContent === x.status : i && Math.abs(parseFloat(i.style.width) - want) < 0.01); }, 'the progress of the export');
  }
  async function settled(s) {
    if (s.page === 'simulation') { const { B } = await M('bench'); await until(() => B.current(), 'the estimate'); }
    if (s.page === 'explore') { const { S } = await M('state'); await until(() => !S.pending && S.resp.A, 'the link'); }
  }
  const place = (view, { from, to }, [x, y]) => { view.persp.position.set(from[0] + x, from[1] + y, from[2]); view.ctlP.target.set(to[0] + x, to[1] + y, to[2]); view.ctlP.update(); };
  const atThis = (S, tick) => !S.pending && S.resp.A && S.resp.A.track && S.resp.A.track.tick === tick;
  async function exploreFrame(f, s, S, scene) {
    const tick = Math.round(f.tick), X = await M('shape');
    (await M('timeline')).setTick(tick); await until(() => atThis(S, tick), `the link at ${tick} ms`);
    if (!s.parts.scene) scene.hidden = true; else {
      if (scene.clip !== f.clip) scene.setClip(f.clip); if (s.open) openTo(scene.house, f.cut); if (s.open && s.street && X.realView().house.at) { const h = X.realView().house; if (h.uniforms.uCut.value !== f.cut) { openTo(h, f.cut); X.realView()._shadeOnce(); } }
      const el = scene.el; if (el.clientWidth !== FILM.w || el.clientHeight !== FILM.h) { FILM.w = el.clientWidth; FILM.h = el.clientHeight; scene.resize(); if (s.street) X.realView()._size(); }
      await smooth(S, tick); if (s.under) under(S, s.under, f.under); if (f.grow < 1) grow(S, f.grow);
      if (f.camera) place(scene, f.camera, f.camera.along ? S.resp.A.link.position : [0, 0]);
      document.body.dataset.shape = '3d'; scene.hidden = false; scene.renderer.domElement.hidden = false; scene.setPaths('A', S.resp.A); sightOnTop(scene, S.resp.A); cancelAnimationFrame(scene._raf); scene._raf = null;
      const lobe = s.lobe && await drawLobe(s, S, scene, tick, f.lobe); if (lobe) f.gained = lobe;
      if (s.street) await drawLayers(s, { ...f, tick }, scene, X.realView()); else scene._render();
    }
    const A = S.resp.A, om = A.metrics.omni || {}, points = s.parts.scene ? pointsOf(s, scene, S) : {}; if (s.parts.scene) scene.hidden = true;
    const charts = Object.entries(s.parts).filter(([, p]) => isChart(p)), answers = await Promise.all(charts.map(([, p]) => p.chart === 'power' ? null : answerFor(p, S, tick)));
    for (const [i, [name, p]] of charts.entries()) Object.assign(points, await chart(name, { ...p, window: f.windows[name] }, S, tick, answers[i]));
    return { points, areas: s.parts.scene ? areasOf(s, scene) : {}, facts: { tick, gain: om.path_gain_db, sight: !!om.has_los, speed: A.resolved.speed_mps, ...(f.gained || {}) } };
  }
  // The building of the user, taken off from above down to a height in m. The floors and the lines round them come when the cut has reached the floor of the user.
  function openTo(house, cut) {
    if (!house.at) return; const low = house.at.floor * house.at.storey_m - 0.05; house.uniforms.uCut.value = Math.max(low, cut); const seen = Math.max(0, Math.min(1, 1 - (cut - low) / 3));
    for (const o of house.group.children) { o.userData.full ??= o.material.opacity; o.visible = seen > 0.01; o.material.transparent = true; o.material.opacity = o.userData.full * seen; }
  }
  // The direct path lies on top of all others, also where a reflection close beside it is the stronger one. It keeps the width that its power gives it.
  function sightOnTop(scene, A) {
    const { rays } = A.paths, los = rays.find(r => r.cls === 0); if (!los) return;
    const p = r => 10 ** (r.rel_db / 10), all = rays.reduce((n, r) => n + p(r), 0), wide = Math.min(3, Math.max(0.8, 1.3 * Math.sqrt(rays.length * p(los) / all))), group = scene.groups.A, others = [...group.children], { thickness } = scene.opts; group.remove(...others);
    scene.pathData.A = { ...A, paths: { ...A.paths, rays: [{ ...los, rel_db: 0 }] }, _scatter: null }; scene.opts.thickness = thickness * wide / 1.3; scene._buildPaths('A'); scene.opts.thickness = thickness; scene.pathData.A = A;
    for (const o of group.children) { o.renderOrder = 40; o.material.depthTest = false; } group.add(...others);
  }
  // Seen from above, a way that passes under or close beside a thing looks as if it went through it. Such ways are drawn as if they were weaker, thinner and paler that is, by 14 dB at most.
  function under(S, [x, y], much) {
    const past = p => { for (let i = 3; i < p.length; i += 3) { const a = [p[i - 3], p[i - 2]], d = [p[i] - a[0], p[i + 1] - a[1]], u = Math.max(0, Math.min(1, ((x - a[0]) * d[0] + (y - a[1]) * d[1]) / (d[0] ** 2 + d[1] ** 2 || 1))); if (Math.hypot(a[0] + u * d[0] - x, a[1] + u * d[1] - y) < 0.8) return true; } return false; };
    for (const r of S.resp.A.paths.rays) if (r.cls !== 0) { r.full ??= r.rel_db; r.rel_db = past(r.pts) ? r.full - 14 * much : r.full; }
  }
  // The rays come from the station as fast as each other: each is drawn as far as a front has come that has reached the end of the longest one when share is 1.
  function grow(S, share) {
    const long = p => { let n = 0; for (let i = 3; i < p.length; i += 3) n += Math.hypot(p[i] - p[i - 3], p[i + 1] - p[i - 2], p[i + 2] - p[i - 1]); return n; }, rays = S.resp.A.paths.rays, most = Math.max(...rays.map(r => long(r.pts)), 1);
    S.resp.A.paths.rays = rays.filter(() => share > 0).map(r => { let left = share * most; const q = r.pts.slice(0, 3); for (let i = 3; i < r.pts.length && left > 0; i += 3) { const a = r.pts.slice(i - 3, i), b = r.pts.slice(i, i + 3), d = Math.hypot(...b.map((v, k) => v - a[k])), u = Math.min(1, left / (d || 1)); q.push(...a.map((v, k) => v + u * (b[k] - v))); left -= d; } return { ...r, pts: q }; });
  }

  // ------------------------------------------------------------------------------------------- the beam of a panel
  // The beam that a panel forms for the user, as a lobe on the ground of the scene. The weights of its elements are those that give this user the most power over the band
  // (all antennas send the same power); lobe.weights names another antenna whose weights are kept, such as the same panel before it was turned. The lobe is the gain of the panel with
  // these weights over the azimuth, at the elevation of the user, with the element of TR 38.901: its radius is the amplitude over the largest one, so all lobes are equally long.
  // Told are the width of the beam at half its power, and what the user receives with it and with the antenna lobe.than (compose.mjs compares their means). Everything comes from the channel that the viewer computes.
  const D2R = Math.PI / 180;
  function rowsOf(r) { const { rows, cols, user_ports, station_ports, H } = r.channel, [, F, K] = H.shape, m = rows * cols, s = Math.floor(r.resolved.port.station / m), out = []; for (let q = 0; q < user_ports; q++) for (let f = 0; f < F; f++) { const o = (f * K + q * station_ports + s * m) * 2; out.push(r._H.subarray(o, o + 2 * m)); } return out; }
  const through = (V, w) => V.map(h => { let a = 0, b = 0; for (let i = 0; i < w.length; i += 2) { a += h[i] * w[i] - h[i + 1] * w[i + 1]; b += h[i] * w[i + 1] + h[i + 1] * w[i]; } return [a, b]; }), receivedWith = (V, w) => through(V, w).reduce((n, [a, b]) => n + a * a + b * b, 0) / V.length;
  function bestWeights(V) {
    let w = Float64Array.from(V[0], (x, i) => i % 2 ? -x : x);
    for (let k = 0; k < 40; k++) { const y = through(V, w), n = new Float64Array(w.length); V.forEach((h, j) => { const [a, b] = y[j]; for (let i = 0; i < n.length; i += 2) { n[i] += h[i] * a + h[i + 1] * b; n[i + 1] += h[i] * b - h[i + 1] * a; } }); const l = Math.hypot(...n); w = n.map(x => x / l); } return w;
  }
  function gainOver(r, w, el, step = 0.25) {
    const { rows, cols } = r.channel, [yaw, tilt] = r.resolved.bs_orientation_deg.map(x => x * D2R), { vertical_spacing: dv, horizontal_spacing: dh } = r.resolved.bs_array, out = [];
    for (let az = -180; az < 180; az += step) {
      const kx = Math.cos(el) * Math.cos(az * D2R), ky = Math.cos(el) * Math.sin(az * D2R), kz = Math.sin(el), ahead = kx * Math.cos(yaw) + ky * Math.sin(yaw), y = ky * Math.cos(yaw) - kx * Math.sin(yaw), x = ahead * Math.cos(tilt) - kz * Math.sin(tilt), z = ahead * Math.sin(tilt) + kz * Math.cos(tilt); let A = 0, B = 0;
      for (let c = 0; c < cols; c++) for (let q = 0; q < rows; q++) { const p = 2 * Math.PI * (dh * y * c + dv * z * (rows - 1 - q)), i = 2 * (c * rows + q), C = Math.cos(p), N = Math.sin(p); A += w[i] * C - w[i + 1] * N; B += w[i] * N + w[i + 1] * C; }
      const across = 12 * (Math.atan2(y, x) / D2R / 65) ** 2, up = 12 * (Math.asin(Math.max(-1, Math.min(1, z))) / D2R / 65) ** 2; out.push((A * A + B * B) * 10 ** ((8 - Math.min(30, Math.min(30, across) + Math.min(30, up))) / 10));
    }
    return out;
  }
  let lobeOf = null;
  async function drawLobe(s, S, scene, tick, grown) {
    const T = await import('three'), { LineSegments2 } = await import('three/addons/lines/LineSegments2.js'), { LineSegmentsGeometry } = await import('three/addons/lines/LineSegmentsGeometry.js'), { LineMaterial } = await import('three/addons/lines/LineMaterial.js');
    const A = S.resp.A, [other, first] = await Promise.all([s.lobe.weights ? answerFor({ antenna: s.lobe.weights, plain: true }, S, tick) : A, answerFor({ antenna: s.lobe.than, plain: true }, S, tick)]), V = rowsOf(A), w = bestWeights(rowsOf(other)), one = rowsOf(first), got = receivedWith(V, w), firstGot = receivedWith(one, bestWeights(one));
    const from = S.det.A.stations.find(x => x.name === A.link.station).position, d = A.link.position.map((v, i) => v - from[i]), far = Math.hypot(...d), el = Math.asin(d[2] / far), step = 0.25, g = gainOver(A, w, el, step), top = Math.max(...g), k = g.indexOf(top); let a = k, b = k; while (g[(a - 1 + g.length) % g.length] > top / 2 && k - a < 700) a--; while (g[(b + 1) % g.length] > top / 2 && b - k < 700) b++;
    const at = i => { const az = (-180 + i * step) * D2R, r = grown * 1.06 * far * Math.sqrt(g[(i + g.length) % g.length] / top); return [from[0] + r * Math.cos(el) * Math.cos(az), from[1] + r * Math.cos(el) * Math.sin(az), from[2] + r * Math.sin(el)]; }, rim = g.map((_, i) => at(i));
    if (lobeOf) { scene.scene.remove(lobeOf); lobeOf.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); }); } lobeOf = new T.Group();
    const area = new T.BufferGeometry(); area.setAttribute('position', new T.Float32BufferAttribute(rim.flatMap((p, i) => [...from, ...p, ...rim[(i + 1) % rim.length]]), 3)); const fill = new T.Mesh(area, new T.MeshBasicMaterial({ color: 0x6a4ce2, transparent: true, opacity: 0.38, side: T.DoubleSide, depthTest: false, depthWrite: false })); fill.renderOrder = 50;
    const line = new LineSegmentsGeometry(); line.setPositions(rim.flatMap((p, i) => [...p, ...rim[(i + 1) % rim.length]])); const edge = new LineSegments2(line, new LineMaterial({ linewidth: 1.6, color: 0x4a2fc0, transparent: true, opacity: 0.95, depthTest: false })); edge.material.resolution.set(scene.el.clientWidth, scene.el.clientHeight); edge.renderOrder = 51; lobeOf.add(fill, edge); lobeOf.visible = grown > 0.001; scene.scene.add(lobeOf);
    return { got, first: firstGot, wide: (b - a) * step };
  }

  // ------------------------------------------------------------------------------------------- named points, for labels and lines
  // {on: selector, edge: selector}: something in the page, at its own left side or at that of the card around it; [x, y, z] in the world; {bend: [x, y, z], share}: on the way from a bend to the user; {ray: kind, share}: a place along the strongest ray of that kind, the same one as long as it is there. With apart: the strongest one whose bend is seen at least so many points beside the direct way, held for 60 ms when it is missing, and after it, gliding there, the one that bends nearest; share then counts to the bend, and from 1 to 2 behind it. With pin it stays at the bend that was chosen first; user; station.
  const held = {};
  function pointsOf(s, view, S) {
    const r = view.el.getBoundingClientRect(), on = p => { const q = view.toScreen(p); return q.seen ? [r.left + q.x, r.top + q.y] : null; }, out = {}, A = S && S.resp.A;
    if (A) { out.user = on(A.link.position); const st = S.det.A.stations.find(x => x.name === A.link.station); out.station = on(st.position); }
    for (const [name, p] of Object.entries(s.points || {})) {
      if (p.since > (A ? A.track.tick : 0)) out[name] = null;
      else if (Array.isArray(p)) out[name] = on(p);
      else if (p.bend) out[name] = A && on(p.bend.map((v, i) => v + p.share * (A.link.position[i] - v)));
      else if (p.apart) {
        const kinds = ['los', 'specular', 'diffraction', 'diffuse'], a = out.station, b = out.user; if (!a || !b) { out[name] = null; continue; } const long = Math.hypot(b[0] - a[0], b[1] - a[1]), beside = q => Math.abs((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0])) / long;
        const open = A.paths.rays.filter(q => kinds[q.cls] === p.ray && q.pts.length === 9).map(q => ({ id: idOf(q), world: [...q.pts.slice(3, 6)], leg: [0, 3, 6].map(i => on([q.pts[i], q.pts[i + 1], q.pts[i + 2]])) })).filter(q => q.leg.every(Boolean) && beside(q.leg[1]) >= p.apart && q.leg[1][0] > r.left + 40 && q.leg[1][0] < r.right - 40 && q.leg[1][1] < r.bottom - 40);
        const h = held[name], far = q => Math.hypot(q.leg[1][0] - h.bend[0], q.leg[1][1] - h.bend[1]), stay = () => { const bend = on(h.world); return bend && { id: h.id, world: h.world, leg: [a, bend, b] }; };
        const same = h && open.find(x => x.id === h.id), q = !h ? open[0] : p.pin ? stay() : same || (A.track.tick - h.seen < 60 ? stay() : [...open].sort((x, y) => far(x) - far(y))[0] || stay()); if (!q) { out[name] = null; continue; }
        const k = p.share < 1 ? 0 : 1, u = p.share - k, place = q.leg[k].map((v, i) => v + u * (q.leg[k + 1][i] - v)), now = { id: q.id, world: q.world, bend: q.leg[1], seen: !h || same || q.id !== h.id ? A.track.tick : h.seen, shift: h ? h.shift : [0, 0], since: h ? h.since : -1e9 };
        if (h && q.id !== h.id) { now.shift = h.place.map((v, i) => v - place[i]); now.since = A.track.tick; } const w = Math.min(1, Math.max(0, (A.track.tick - now.since) / 200)), left = 1 - w * w * (3 - 2 * w); now.place = place.map((v, i) => v + left * now.shift[i]); held[name] = now; out[name] = now.place;
      } else if (p.ray) {
        const kinds = ['los', 'specular', 'diffraction', 'diffuse'], rays = A.paths.rays.filter(q => kinds[q.cls] === p.ray), ray = rays.find(q => idOf(q) === held[name]) || rays[0]; if (!ray) { out[name] = null; continue; }
        held[name] = idOf(ray); const P = ray.pts, L = []; let n = 0; for (let i = 3; i < P.length; i += 3) L.push(n += Math.hypot(P[i] - P[i - 3], P[i + 1] - P[i - 2], P[i + 2] - P[i - 1]));
        const want = p.share * n, k = L.findIndex(x => x >= want), before = k ? L[k - 1] : 0, u = (want - before) / (L[k] - before || 1); out[name] = on([0, 1, 2].map(c => P[3 * k + c] + u * (P[3 * k + 3 + c] - P[3 * k + c])));
      }
    }
    return out;
  }

  // The outline of a thing in the picture: {points: [[x, y, z], ...]} of a flat surface or the corners of a body, or {center, radii} of a crown.
  function areasOf(s, view) {
    const r = view.el.getBoundingClientRect(), out = {}, on = p => { const q = view.toScreen(p); return [r.left + q.x, r.top + q.y]; };
    for (const [name, a] of Object.entries(s.areas || {})) {
      const world = a.points || Array.from({ length: 200 }, (_, i) => { const z = 1 - (i + 0.5) / 100, t = i * 2.39996, q = Math.sqrt(1 - z * z); return [q * Math.cos(t), q * Math.sin(t), z].map((v, k) => a.center[k] + v * a.radii[k]); });
      out[name] = around(world.map(on));
    }
    return out;
  }
  function around(P) {                                                     // the convex outline of points
    const q = [...P].sort((a, b) => a[0] - b[0] || a[1] - b[1]), turn = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), half = l => { const h = []; for (const p of l) { while (h.length > 1 && turn(h.at(-2), h.at(-1), p) <= 0) h.pop(); h.push(p); } h.pop(); return h; };
    return [...half(q), ...half(q.reverse())];
  }

  // ------------------------------------------------------------------------------------------- charts
  // Drawn by the viewer's own functions from the answer for this moment, with scales that stay the same through a scene. {chart: beam | delay | channel | power, range: [lowest, highest dB],
  // window: [ms before now, ms after] of the power, antenna: other antennas than those of the view, link: another link}. They return the points of their marks.
  const INK = { los: 'c-los', specular: 'c-spec', diffraction: 'c-diffr', diffuse: 'c-diffuse' };
  async function answerFor(p, S, tick) {
    if (!p.antenna && !p.link) return S.resp.A;
    const settings = JSON.parse(JSON.stringify(S.settings)), link = p.link ? S.det.A.links.find(l => l.station === p.link[0] && l.ue === p.link[1]) : S.det.A.links.find(l => l.id === S.linkId); if (p.plain) settings.bs = { ...S.defaults.bs }; applyAntenna(settings, p.antenna || {}, link, S); settings.draw.n = 1;
    const r = await (await fetch('/api/link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ run: S.runA, link: link.id, tick, settings }) })).json(); if (r.error) throw new Error(r.error);
    const { decode } = await M('util'); r._H = decode(r.channel.H); for (const k of Object.keys(r.spectra)) r.spectra[k]._panel = decode(r.spectra[k].panel); return r;
  }
  async function chart(name, p, S, tick, r) {
    const box = $(`.film-chart[data-part="${name}"]`), cv = box.querySelector('canvas'), C = await M('charts'), D = await M('dsp'), at = (x, y) => { const r = cv.getBoundingClientRect(); return [r.left + x, r.top + y]; }, w = cv.clientWidth, h = cv.clientHeight, [lo, hi] = p.range, out = {};
    const bare = { xticks: p.ticks === false ? [] : undefined, yticks: p.ticks === false ? [] : undefined, ml: p.ticks === false ? 1 : 42 };
    if (p.chart === 'power') {
      const st = powerOf(S), T = [tick - p.window[0], tick + p.window[1]], kinds = p.kinds || ['los', 'specular', 'diffraction'], ser = [...kinds.map(k => ({ y: st.arrays[k], x0: st.t0 - st.step / 2, dx: st.step, color: INK[k], width: 1.6 })), { y: st.arrays.total, x0: st.t0 - st.step / 2, dx: st.step, color: 'ink', width: 2.2 }];
      const a = Math.max(0, Math.floor(T[0] - st.t0) - 2), b = Math.min(st.n, Math.ceil(Math.min(T[1], p.future === false ? tick : 1e9) - st.t0) + 1); for (const q of ser) { q.x0 += a * q.dx; q.y = q.y.slice(a, b); }
      C.lines(cv, ser, { x: T, ylim: [lo, hi], floorGaps: true, ...bare, xlabel: p.ticks === false ? '' : 'ms', ylabel: p.ticks === false ? '' : 'dB' });
      const X = t => bare.ml + (t - T[0]) / (T[1] - T[0]) * (w - bare.ml - 10), Y = v => 8 + (hi - v) / (hi - lo) * (h - 34), y = st.arrays.total[Math.round(tick - st.t0)]; out[`${name}.now`] = at(X(tick), Y(y)); for (const [k, t] of Object.entries(p.marks || {})) out[`${name}.${k}`] = t >= T[0] && t <= T[1] ? at(X(t), Y((st.arrays.total[t - 2] + st.arrays.total[t + 2]) / 2)) : null;
      return out;
    }
    if (p.chart === 'delay' || p.chart === 'angle') {
      const sp = r.spectra[p.chart === 'delay' ? 'delay' : 'aod_az'], n = sp.bins, dx = (sp.edges[1] - sp.edges[0]) / n, x0 = sp.edges[0], y = c => Float32Array.from({ length: n }, (_, i) => { const v = sp._panel[c * n + i]; return v > 0 ? 10 * Math.log10(v) : -Infinity; }), kinds = p.kinds || ['los', 'specular', 'diffraction'], all = ['los', 'specular', 'diffraction', 'diffuse'];
      const ser = kinds.map(k => ({ y: y(all.indexOf(k)), x0, dx, color: INK[k], width: k === 'los' ? 3 : 1.5 })).filter(q => q.y.some(isFinite)).reverse(); const X = p.span || [x0, x0 + n * dx];
      C.lines(cv, ser, { x: X, ylim: [lo, hi], floorGaps: true, ...bare, xlabel: p.ticks === false ? '' : p.chart === 'delay' ? 'ns' : 'deg', ylabel: p.ticks === false ? '' : 'dB' });
      for (const q of ser) { let k = 0; q.y.forEach((v, i) => { if (v > q.y[k]) k = i; }); const kind = Object.keys(INK).find(x => INK[x] === q.color); out[`${name}.${kind}`] = at(bare.ml + (x0 + (k + 0.5) * dx - X[0]) / (X[1] - X[0]) * (w - bare.ml - 10), 8 + (hi - Math.min(hi, q.y[k])) / (hi - lo) * (h - 34)); }
      return out;
    }
    const ch = r.channel, [, F, K] = ch.H.shape, m = ch.rows * ch.cols, port = r.resolved.port, off = port.user * ch.station_ports + Math.floor(port.station / m) * m;
    if (p.chart === 'beam') {
      const b = D.beamDomain(r._H, 0, F, K, off, ch.rows, ch.cols, Math.max(1, Math.round((p.fine || 64) / ch.cols))); for (let i = 0; i < b.data.length; i++) b.data[i] -= 10 * Math.log10(m);          // the same power for a panel of any size
      C.heatmap(cv, b, { originLower: true, x: D.binRange(b.cols), y: D.binRange(b.rows), vmin: lo, vmax: hi, cbar: false, ...bare }); let k = 0; b.data.forEach((v, i) => { if (v > b.data[k]) k = i; });
      out[`${name}.peak`] = at(bare.ml + (k % b.cols + 0.5) / b.cols * (w - bare.ml - 8), 6 + (1 - (Math.floor(k / b.cols) + 0.5) / b.rows) * (h - 32));
    }
    if (p.chart === 'channel') { const g = D.antFreq(r._H, 0, F, K, off, m); C.heatmap(cv, g, { x: [0, F], y: [m, 0], vmin: lo, vmax: hi, cbar: false, ...bare }); }
    return out;
  }

  // Rays between two stored moments. The run keeps the points at which a path meets something every 80 ms, and the page draws those of the nearest moment;
  // power and presence of a path are exact at every millisecond. In a film the rays would jump twelve times a second beside bodies that move evenly, so the points
  // of a path that is there at both moments are taken in between, by time.
  const kept = new Map(), idOf = r => `${r.pass}|${r.chain}`;
  async function pointsAt(S, t) {
    const key = JSON.stringify([S.linkId, t, S.settings.bs, S.settings.ue]);
    if (!kept.has(key)) {
      const { rays } = (await (await fetch('/api/link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ run: S.runA, link: S.linkId, tick: t, settings: { ...S.settings, draw: { ...S.settings.draw, n: 600 } } }) })).json()).paths || {};
      kept.set(key, rays ? new Map(rays.filter(r => r.chain !== null).map(r => [idOf(r), r.pts.slice(3, -3)])) : null); if (kept.size > 6) kept.delete(kept.keys().next().value);
    }
    return kept.get(key);
  }
  async function smooth(S, t) {
    if (S.resp.A._smooth) return; S.resp.A._smooth = true;
    const step = S.det.A.track.time.preview_ms, a = Math.floor(t / step) * step, u = (t - a) / step; if (u < 1e-6) return;
    const [p, q] = [await pointsAt(S, a), await pointsAt(S, a + step)]; if (!p || !q) return;
    for (const r of S.resp.A.paths.rays) { const x = p.get(idOf(r)), y = q.get(idOf(r)); if (x && y && x.length === y.length) r.pts = [...r.pts.slice(0, 3), ...x.map((v, i) => v + u * (y[i] - v)), ...r.pts.slice(-3)]; }
  }

  // ------------------------------------------------------------------------------------------- where the pointer goes
  // "part: text" is the button, box or handle of that text in a part; "part: row 2" the second field of a row; "part: 40 %" a place along its curve or bar; [x, y] a
  // place on the ground of the map, taken at the height of the station that is dragged. Returns [x, y] in the page.
  FILM.find = async (target, height = 10) => {
    const at = (e, x, y) => { const r = e.getBoundingClientRect(); return [r.left + r.width * x, r.top + r.height * y]; }, middle = e => /^(BUTTON|A)$/.test(e.tagName) && !e.classList.contains('bh') ? at(e, 0.72, 0.7) : at(e, 0.5, 0.5);      // on a button beside its word
    if (Array.isArray(target)) { const { B } = await M('bench'), v = B.scene.view, r = v.el.getBoundingClientRect(), p = v.toScreen([...target, height]); return [r.left + p.x, r.top + p.y]; }
    if (target.az !== undefined) { const { B } = await M('bench'), v = B.scene.view, r = v.el.getBoundingClientRect(), x = B.draft.station(target.station), a = target.az * D2R, p = v.toScreen([x.position[0] + 16 * Math.cos(a), x.position[1] + 16 * Math.sin(a), x.position[2]]); return [r.left + p.x, r.top + p.y]; }      // where the handle of this direction lies
    if (target === 'map: turn') return middle($('.bn-scene .bh.turn'));
    const [, part, what] = target.match(/^(.+?): (.+)$/), box = document.querySelector(PARTS[part]), share = what.match(/^([\d.]+) %$/), field = what.match(/^(.+) (\d)$/);
    if (share) { const r = (box.querySelector('.bs-bar') || box.querySelector('svg')).getBoundingClientRect(); return [r.left + r.width * share[1] / 100, r.top + r.height / 2]; }
    const same = e => e.offsetParent && e.textContent.trim() === what, hit = [...box.querySelectorAll('button, a, label, .bh, .fo-head b')].find(same); if (hit) return middle(hit.querySelector('input') || hit);
    const row = field && [...box.querySelectorAll('.prow')].find(e => e.firstChild.textContent.trim() === field[1]), into = row && row.querySelectorAll('input')[field[2] - 1]; if (into) return middle(into);
    throw new Error(`nothing in the page is called "${target}"`);
  };
})();
