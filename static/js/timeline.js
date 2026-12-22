// The timeline: scrubbing, stepping and playing, for frames, walks and tracking runs.
import { $, debounce, fmt, h } from './util.js';
import { selectEl } from './controls.js';
import { curTime, frameCount, isTrack, S, scene, snap, stepMs, TR, walkDist } from './state.js';
import { renderMetrics } from './cards.js';
import { renderCharts, renderFrameViews } from './channelviews.js';
import { selectLink } from './links.js';
import { updateUrl } from './main.js';
import { moveCursor } from './overtime.js';
import { refreshTick } from './request.js';
import { fetchWorld, worldBusy } from './world.js';
import { realOn, realStep, realStopped, realTime } from './shape.js';

export function setRatePills() {
  const mode = isTrack() && S.shape === 'real' && S.mode === 'explore' ? 'real' : isTrack() ? 'track' : S.walk ? 'walk' : 'frames';
  if (S._rateMode === mode) return;
  S._rateMode = mode;
  const unit = S.walk ? 'steps/s' : 'ms/s';                       // the units ride in the dropdowns' text
  const drop = (el, vals, value, set, label = v => String(v)) => {     // a compact dropdown in place of the pills
    el.innerHTML = ''; el.append(selectEl(vals.map(v => [v, label(v)]), value, v => set(+v)));
  };
  const k = v => `${v >= 1000 ? `${v / 1000}k` : v} ${unit}`;
  if (mode === 'real') drop($('rate'), [100, 250, 500, 1000, 2000], S.realRate, v => { S.realRate = v; }, v => `${v / 1000}×`);
  else if (isTrack()) drop($('rate'), [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000], S.trackRate, v => { S.trackRate = v; }, k);
  else if (S.walk) drop($('rate'), [0.5, 1, 2, 3, 5, 10], S.walkRate, v => { S.walkRate = v; }, k);
  else drop($('rate'), [5, 10, 20, 50, 100, 200, 500, 1000], S.rate, v => { S.rate = v; }, k);
  $('fps').hidden = !!S.walk || mode === 'real';
  drop($('fps'), [1, 2, 3, 5, 10, 15, 20, 30, 60], S.fps, v => { S.fps = v; }, v => `${v} fps`);
}

// A tracked world: the timeline is the world time over the window, ticks mark the previews.
export function renderTrackTimeline() {
  const T = TR().time, span = T.stop_ms - T.start_ms, A = S.resp.A;
  $('play').disabled = span <= 0;
  $('scrubTrack').style.background = 'var(--track)';
  const ticks = $('scrubTicks'), labels = $('tlLabels'); ticks.innerHTML = ''; labels.innerHTML = '';
  if (span / T.preview_ms <= 400) for (let t = T.start_ms; t <= T.stop_ms; t += T.preview_ms) ticks.append(h('i', { style: { left: ((t - T.start_ms) / Math.max(1, span) * 100) + '%' } }));
  for (let k = 0; k <= 4; k++) labels.append(h('span', { style: { left: (k * 25) + '%' } }, `${Math.round(T.start_ms + span * k / 4)}${k === 4 ? ' ms' : ''}`));
  if (!A) { trackReadout(); return; }                        // no link computed yet (the page opened on another view)
  const d = A.track.preview_distance_ms;
  $('tlNote').textContent = `rays: ${A.track.preview_tick} ms`;
  $('tlNote').title = `The 3D rays come from the preview at ${A.track.preview_tick} ms (${d === 0 ? 'this tick' : Math.abs(d) + ' ms ' + (d < 0 ? 'before' : 'after')}): per-ms paths store no interaction points, so their geometry is drawn from the nearest preview. Power, metrics and channel are exact at this tick. Ticks on the scrubber mark the previews.`;
  trackReadout();
}

export function trackReadout() {
  const T = TR().time, f = (S.tick - T.start_ms) / Math.max(1, T.stop_ms - T.start_ms);
  $('scrubKnob').style.left = (f * 100) + '%';
  $('tlNow').textContent = `t = ${S.tick} ms`;
  const A = S.resp.A;
  $('tlDist').textContent = A && A.track && A.track.tick === S.tick ? `UE ${fmt(A.resolved.speed_mps, 2)} m/s · link ${A.link.id}` : '';
  $('tlWarn').hidden = true;
  $('tickIn').step = stepMs(); $('tickIn').value = S.tick;
  S.frame = Math.round((S.tick - T.start_ms) / stepMs());
}

// Move the world to a tick: the agents at once, the link's paths and metrics when the server answers.
export function setTick(t) {
  if (!isTrack()) return;
  if (!isFinite(+t)) return;
  t = snap(+t);
  if (t === S.tick && S.resp.A && S.resp.A.track && S.resp.A.track.tick === t) return;
  if (S.mode === 'export') { S.tick = t; trackReadout(); fetchWorld(t); updateUrl(); return; }
  S.tick = t; realTime(t); trackReadout(); if (!S.playing) fetchWorld(t); moveCursor(); updateUrl(); refreshTick();   // playing: the response brings the world

}

export function setupSteps() {
  const box = $('steps'), s = isTrack() ? stepMs() : 1, up = [...(s < 1 ? [s] : []), ...[1, 10, 100].filter(k => k >= s)];
  box.innerHTML = '';
  for (const k of [...up.map(k => -k).reverse(), ...up]) {
    const b = h('button', { title: `${k > 0 ? '+' : '−'}${Math.abs(k)} ms` }, (k > 0 ? '+' : '−') + Math.abs(k));
    b.onclick = () => setTick(S.tick + k);
    box.append(b);
  }
}

export function renderTimeline() {
  const A = S.resp.A; if (!A) return;
  setRatePills();
  if (A.track) return renderTrackTimeline();
  if (S.walk) return renderWalkTimeline();
  const r = A.resolved, T = r.times_s.length, tEnd = r.times_s[T - 1];
  const track = $('scrubTrack'), ticks = $('scrubTicks'), labels = $('tlLabels');
  ticks.innerHTML = ''; labels.innerHTML = '';
  $('play').disabled = T <= 1;
  if (T <= 1) {                                                // a single instant: nothing to scrub or play
    track.style.background = 'var(--track)';
    labels.append(h('span', { style: { left: '0%' } }, 'single instant, t = 0'));
    $('tlNote').textContent = 'One frame: set a span in Frames to see the channel evolve';
    setFrame(0, false);
    return;
  }
  const tv = r.t_valid_s;
  const frac = tv ? Math.min(1, tv / tEnd) : 1;
  track.style.background = frac >= 1 ? 'var(--track)' : `linear-gradient(90deg, var(--track) 0 ${frac * 100}%, var(--track-off) ${frac * 100}% 100%)`;
  const step = niceStep(tEnd * 1e3, 10);
  for (let t = 0; t <= tEnd * 1e3 + 1e-6; t += step) ticks.append(h('i', { style: { left: (t / (tEnd * 1e3) * 100) + '%' } }));
  labels.append(h('span', { style: { left: '0%' } }, '0 ms'));
  if (tv && frac < 1) labels.append(h('span', { style: { left: (frac * 100) + '%' } }, `${r.valid_span_m} m at ${fmt(tv * 1e3, 0)} ms`));
  labels.append(h('span', { style: { left: '100%' } }, `${fmt(tEnd * 1e3, 0)} ms`));
  $('tlNote').textContent = r.speed_mps > 0
    ? `Doppler from one snapshot · ${fmt(r.speed_mps * 3.6, 1)} km/h, heading ${fmt(A.settings.motion.heading_deg, 0)}° · f_D max ${fmt(r.fd_max_hz, 1)} Hz`
    : 'User at rest: the frames repeat the snapshot';
  setFrame(Math.min(S.frame, T - 1), false);
}

// A tick step that gives at most n ticks over span (> 0); 1 for an empty span.
const niceStep = (span, n) => { if (!(span > 0)) return 1; const s0 = span / n, m = Math.pow(10, Math.floor(Math.log10(s0))); return [1, 2, 5, 10].map(k => k * m).find(s => span / s <= n) || 10 * m; };
function renderWalkTimeline() {
  const n = S.walk.links.length, i = S.walk.links.indexOf(S.linkId);
  $('play').disabled = n <= 1;
  $('scrubTrack').style.background = 'var(--track)';
  const ticks = $('scrubTicks'); ticks.innerHTML = '';
  const every = Math.max(1, Math.ceil(n / 60));
  for (let k = 0; k < n; k += every) ticks.append(h('i', { style: { left: (k / Math.max(1, n - 1) * 100) + '%' } }));
  const labels = $('tlLabels'); labels.innerHTML = '';
  labels.append(h('span', { style: { left: '0%' } }, 'step 0'), h('span', { style: { left: '100%' } }, `step ${n - 1} · ${fmt(walkDist(n - 1), 2)} m walked`));
  $('tlNote').textContent = `Walk ${S.walk.traj} of station ${S.walk.bs}: the stored positions, one trace each · one reference delay for the walk`;
  S.frame = Math.max(0, i);
  walkReadout();
}

function walkReadout() {
  const n = S.walk.links.length, i = S.frame;
  $('scrubKnob').style.left = (i / Math.max(1, n - 1) * 100) + '%';
  $('tlNow').textContent = `step ${i} / ${n - 1}`;
  $('tlDist').textContent = `${fmt(walkDist(i), 3)} m walked · link ${S.walk.links[i]}`;
  $('tlWarn').hidden = true;
}

const goWalkStep = debounce(i => selectLink(S.walk.links[i], false, true), 120);
function setFrame(i, redraw = true) {
  if (isTrack()) { if (redraw) setTick(TR().time.start_ms + i * stepMs()); return; }
  if (S.walk) {
    S.frame = Math.max(0, Math.min(S.walk.links.length - 1, i));
    walkReadout();
    if (redraw && S.walk.links[S.frame] !== S.linkId) goWalkStep(S.frame);
    return;
  }
  const A = S.resp.A; if (!A) return;
  const r = A.resolved, T = r.times_s.length;
  S.frame = Math.max(0, Math.min(T - 1, i));
  const t = curTime(), frac = T > 1 ? S.frame / (T - 1) : 0;
  $('scrubKnob').style.left = (frac * 100) + '%';
  const dist = r.speed_mps * t;
  $('tlNow').textContent = `t = ${fmt(t * 1e3, 1)} ms`;
  $('tlDist').textContent = `${fmt(dist, 3)} m · ${fmt(dist / r.wavelength_m, 2)} λ`;
  const over = dist > r.valid_span_m + 1e-9;
  $('tlWarn').hidden = !over;
  $('tlWarn').textContent = over ? `beyond ${r.valid_span_m} m: one snapshot no longer holds` : '';
  if (redraw) { scene.setFrame(t); renderFrameViews(); renderMetrics(); }
}

export function setupScrub() {
  const sc = $('scrub');
  const go = e => { const r = sc.getBoundingClientRect(); const f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); setFrame(Math.round(f * (frameCount() - 1))); };
  const stop = () => { sc.onpointermove = null; };                 // a drag needs the button held: any release, cancel or lost capture ends it
  sc.addEventListener('pointerdown', e => { if (frameCount() <= 1 || e.button !== 0) return; sc.setPointerCapture(e.pointerId); go(e);
    sc.onpointermove = ev => { if (!(ev.buttons & 1)) { stop(); return; } go(ev); }; });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) sc.addEventListener(ev, stop);
}

let playT = null;
export function togglePlay() {
  if (!S.playing && frameCount() <= 1) return;
  S.playing = !S.playing;
  $('playIcon').innerHTML = S.playing ? '<path d="M4.5 3.5h2.5v9H4.5zM9 3.5h2.5v9H9z" fill="currentColor"/>' : '<path d="M5 3.5v9l7.5-4.5z" fill="currentColor"/>';
  if (!S.playing) { cancelAnimationFrame(playT); if (realOn() && isTrack()) realStopped(); return; }
  let last = performance.now(), acc = 0, shown = 0;
  const tick = now => {
    if (!S.playing || !S.resp.A) return;
    const due = now - shown >= 1000 / (S.fps || 5);          // at most S.fps frames per second (default 5)
    if (realOn() && isTrack()) { realStep((now - last) / 1000 * S.realRate); last = now; playT = requestAnimationFrame(tick); return; }
    if (isTrack()) {                                        // the next tick once the last response has arrived
      acc += (now - last) / 1000 * S.trackRate; last = now;
      if (!(S.mode === 'export' ? worldBusy : S.pending) && due && acc >= stepMs()) { shown = now; const T = TR().time, adv = Math.floor(acc / stepMs()) * stepMs(); acc -= adv; setTick(S.tick + adv > T.stop_ms ? T.start_ms : S.tick + adv); }
      else if (S.pending) acc = Math.min(acc, Math.max(50, S.trackRate / (S.fps || 5)));
      playT = requestAnimationFrame(tick); return;
    }
    if (S.walk) {                                           // one trace per step: the next one once this one has arrived
      const arrived = !S.pending && S.resp.A.link.id === S.linkId;
      if (arrived && now - last >= 1000 / S.walkRate) {
        last = now; S.frame = (S.frame + 1) % S.walk.links.length; walkReadout();
        selectLink(S.walk.links[S.frame], false, true);
      }
      playT = requestAnimationFrame(tick); return;
    }
    const r = S.resp.A.resolved, dt = r.step_ms || 1;
    acc += (now - last) / 1000 * S.rate; last = now;
    const adv = Math.floor(acc / dt);
    if (adv > 0 && due) { shown = now; acc -= adv * dt; let i = S.frame + adv; if (i >= frameCount()) i = 0; setFrame(i); }
    playT = requestAnimationFrame(tick);
  };
  playT = requestAnimationFrame(tick);
}

export function setupSceneResize() {
  const wrap = $('sceneWrap'), grip = $('sceneGrip');
  const apply = hpx => { wrap.style.height = hpx ? hpx + 'px' : ''; };
  apply(+localStorage.getItem('rtv.sceneH') || 0);
  grip.addEventListener('pointerdown', e => {
    grip.setPointerCapture(e.pointerId);
    const y0 = e.clientY, h0 = wrap.getBoundingClientRect().height;
    grip.onpointermove = ev => {
      const hpx = Math.round(Math.max(260, Math.min(window.innerHeight - 260, h0 + ev.clientY - y0)));
      apply(hpx); localStorage.setItem('rtv.sceneH', hpx);
    };
  });
  grip.addEventListener('pointerup', () => { grip.onpointermove = null; renderCharts(); });
  grip.addEventListener('dblclick', () => { localStorage.removeItem('rtv.sceneH'); apply(0); renderCharts(); });
}
