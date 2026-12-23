// The search of a simulation at work, drawn over the map, one thing after the other: the station sends out rays in all directions, a few of them reach a user, and these ways stay while the
// others fade. Then the same for the next user. It runs in the page, beside page.js.
//
// Two things are drawn. What is sent out (violet, short-lived) is traced here: directions spread evenly over the sphere, turned anew for every launch, from the station of the draft that is
// picked, against the surfaces of the radio scene that the page has loaded, with mirror reflections. It shows the work and is no result. What is found (in the colours of the kinds) are the
// strongest paths of the run between this station and a user at the simulated time. In the run itself every launch serves all users; here they are shown in turn, so that one can follow.
window.filmSearch = (() => {
  const src = document.querySelector('script[type=module]').src, M = n => import(src.replace('main.js', n + '.js')), KIND = ['#d62728', '#1f5fd1', '#d97706'], STEP = 80, kept = new Map(), chosen = new Map();
  const smooth = u => { u = Math.min(1, Math.max(0, u)); return u * u * (3 - 2 * u); };
  let T = null, L = null, view = null, launches = null, sent = null, ways = null, links = [], run = null, settings = null, given = null, draft = null, end = 0;

  // s: {station, users: in the order in which they are found, from, to: seconds in which this happens, rays: of one launch, bounces, speed: metres per second of the film, tail: length in metres, life: seconds
  // until a launch is gone, found: paths of a user}
  async function prepare(s) {
    given = { rays: 44, bounces: 2, speed: 100, tail: 16, life: 0.74, found: 3, clock: window.film.given.view.time, ...s }; given.every = (s.to - s.from) / s.users.length; T = await import('three'); L = await Promise.all(['LineSegments2', 'LineSegmentsGeometry', 'LineMaterial'].map(n => import(`three/addons/lines/${n}.js`).then(m => m[n])));
    const { B } = await M('bench'), { S } = await M('state'); view = B.scene.view; draft = () => B.draft; end = B.draft.world.duration_ms;
    run = S.runA; links = s.users.map(u => S.det.A.links.find(l => l.station === s.station && l.ue === u)); settings = JSON.parse(JSON.stringify(S.settings)); settings.draw.n = 12; settings.filters.classes = ['los', 'specular', 'diffraction'];
    sent = [0.1, 0.22, 0.4].map((opacity, i) => ({ opacity, line: line(0x6a4ce2, [0.8, 1, 1.2][i]) })); ways = links.map(() => KIND.map((c, i) => { const g = line(c, 1); g.renderOrder = 63 - i; return g; }));      // the direct path on top
  }
  function line(color, linewidth) { const g = new L[0](new L[1](), new L[2]({ color, linewidth, transparent: true, opacity: 0, depthTest: false, depthWrite: false })); g.renderOrder = 60; g.frustumCulled = false; g.visible = false; view.scene.add(g); return g; }
  function put(g, points, opacity, width) { g.visible = points.length > 0 && opacity > 0.01; if (!g.visible) return; g.geometry.dispose(); g.geometry = new L[1](); g.geometry.setPositions(points); g.material.opacity = opacity; if (width) g.material.linewidth = width; g.material.resolution.set(view.el.clientWidth, view.el.clientHeight); }

  // ------------------------------------------------------------------------------------------- what is sent out
  // From where the station stands when the run begins.
  function launch() {
    const ray = new T.Raycaster(), from = new T.Vector3(...draft().stations.find(x => x.name === given.station).position); return links.map((_, k) => sphere(given.rays, k * 0.618).map(d => trace(ray, view.meshes, from, d, given.bounces)));
  }
  // Directions of a Fibonacci lattice, the steep ones left out: those upwards meet nothing, and those downwards only the ground below the station.
  function sphere(n, turn) { const out = [], all = Math.round(n / 0.29); for (let i = 0; i < all; i++) { const z = 1 - 2 * (i + 0.5) / all, a = 2 * Math.PI * ((i * 0.6180339887 + turn) % 1), r = Math.sqrt(1 - z * z); if (z < 0.2 && z > -0.38) out.push(new T.Vector3(r * Math.cos(a), r * Math.sin(a), z)); } return out; }
  function trace(ray, meshes, from, dir, bounces) {
    const way = [from.clone()], o = from.clone(), d = dir.clone();
    for (let k = 0; k <= bounces; k++) {
      ray.set(o, d); ray.near = 0.01; ray.far = 260; const h = ray.intersectObjects(meshes, false)[0]; if (!h) { way.push(o.clone().addScaledVector(d, 90)); break; }
      way.push(h.point.clone()); const n = h.face.normal.clone().transformDirection(h.object.matrixWorld); if (n.dot(d) > 0) n.negate(); d.addScaledVector(n, -2 * d.dot(n)).normalize(); o.copy(h.point).addScaledVector(n, 0.02);
    }
    return measured(way.flatMap(p => p.toArray()));
  }
  function measured(p) { const at = [0]; for (let i = 3; i < p.length; i += 3) at.push(at.at(-1) + Math.hypot(p[i] - p[i - 3], p[i + 1] - p[i - 2], p[i + 2] - p[i - 1])); return { p, at, long: at.at(-1) }; }
  // The part of a way between two lengths, as pairs of points.
  function part({ p, at }, a, b, out) {
    for (let i = 1; i < at.length; i++) { const x = Math.max(a, at[i - 1]), y = Math.min(b, at[i]), l = at[i] - at[i - 1]; if (y <= x || !l) continue; for (const v of [x, y]) { const u = (v - at[i - 1]) / l; for (let c = 0; c < 3; c++) out.push(p[3 * i - 3 + c] + u * (p[3 * i + c] - p[3 * i - 3 + c])); } }
  }

  // ------------------------------------------------------------------------------------------- what is found
  // The paths of a user at a stored moment, the strongest first.
  async function pathsAt(k, m) {
    const key = `${k}|${m}`; if (!kept.has(key)) kept.set(key, (async () => { const r = await (await fetch('/api/link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ run, link: links[k].id, tick: m * STEP, settings }) })).json(); return ((r.paths || {}).rays || []).filter(q => q.cls < 3).map(q => ({ ...measured(q.pts), cls: q.cls, id: `${q.pass}|${q.chain}` })); })());
    return kept.get(key);
  }
  // Those that are shown. One that was shown stays as long as it is among the twelve strongest, so that the picture is calm; from the moment on at which this user is found.
  async function shownAt(k, m, first) {
    let ids = []; for (let i = first; i <= m; i++) { const key = `${k}|${i}`; if (!chosen.has(key)) { const now = await pathsAt(k, i), stay = now.filter(q => ids.includes(q.id)); chosen.set(key, [...stay, ...now.filter(q => !stay.includes(q))].slice(0, given.found).map(q => q.id)); } ids = chosen.get(key); }
    return (await pathsAt(k, m)).filter(q => ids.includes(q.id));
  }

  // The simulated time at the second in which a user is found: from the clock of the view, which goes evenly between its keys here.
  const tickAt = t => { const K = given.clock, i = Math.max(0, Math.min(K.length - 2, K.findLastIndex(k => k[0] <= t))), [a, b] = [K[i], K[i + 1]]; return a[1] + (b[1] - a[1]) * Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0]))); };
  // t: second of the scene; tick: the simulated time.
  async function draw(t, tick) {
    const { from, every, speed, tail, life } = given, now = Math.min(links.length - 1, Math.floor((t - from) / every + 1e-6)), age = t - from - now * every; if (t > from && !launches) launches = launch();
    const pieces = sent.map(() => []); if (t > from && age < life) for (const w of launches[now]) pieces.forEach((out, j) => part(w, Math.max(0, age * speed - tail * (3 - j)), age * speed - tail * (2 - j), out)); sent.forEach((s, j) => put(s.line, pieces[j], s.opacity * (1 - smooth(age / life))));
    const m = Math.round(Math.min(end, tick) / STEP);
    for (let k = 0; k < links.length; k++) {
      const since = t - from - k * every, lines = KIND.map(() => []), old = smooth((since - every) / 0.45), last = t > given.to ? smooth((t - given.to) / 0.5) : 0; if (since <= 0) { ways[k].forEach(g => { g.visible = false; }); continue; }
      const first = Math.min(m, Math.round(tickAt(from + k * every) / STEP)); for (const q of await shownAt(k, m, first)) part(q, 0, since * speed * Math.max(1, q.long / 62), lines[q.cls]);     // they go out with the others, and the long ones are there soon after
      const pale = Math.max(0.2, 1 - 0.8 * old), opacity = 0.95 * (pale + last * (0.55 - pale)), width = 2.1 - 0.9 * old * (1 - last); ways[k].forEach((g, c) => put(g, lines[c], opacity, width));
    }
  }
  return { prepare, draw };
})();
