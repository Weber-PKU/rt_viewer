// Asking the server for the current link (and the reference) and drawing the answer everywhere.
import { $, debounce, decode, h } from './util.js';
import { empty as emptyChart } from './charts.js';
import { currentLink, curTime, isTrack, postJson, refPairing, S, scene, stationsWith } from './state.js';
import { drawStations } from './exportview.js';
import { renderContrib, renderDetail, renderHero, renderLegend, renderMetrics } from './cards.js';
import { canvasesFor, chartEls, CHARTS, drawModal, renderCharts } from './channelviews.js';
import { renderRefChip } from './reference.js';
import { renderFar } from './params.js';
import { designerHears, renewFar } from './designer.js';
import { renderTimeline } from './timeline.js';
import { applyWorld } from './world.js';
import { polarNow, renderPolar } from './polarview.js';

// ------------------------------------------------------------------------------------------- requests
let ctrl = null, reqNo = 0;
export const refreshSoon = debounce(() => doRefresh(), 220);
export const refresh = debounce(() => doRefresh(), 25);
export function busy(on, text) { $('busy').hidden = !on; $('loadbar').hidden = !on; if (text) $('busyText').textContent = text; }
// One request for the current state and, with a reference, one for the reference. Every change of the state starts a
// new generation (reqNo); results of an older generation are dropped. A server that cannot be reached is retried
// with backoff; an answer with an error is shown and not retried.
async function doRefresh(attempt = 0) {
  if (!S.runA || S.linkId === null) return;
  if (ctrl) ctrl.abort();
  ctrl = new AbortController();
  const my = ++reqNo, signal = ctrl.signal;
  const tick = isTrack() ? S.tick : undefined;
  const runA = S.runA, linkId = S.linkId, ref = isTrack() && S.ref && S.ref.run !== runA ? null : S.ref, detB = S.det.B;
  busy(true, 'computing'); S.pending = true;
  const pairing = refPairing(linkId);
  try {
    const pa = postJson('/api/link', { run: runA, link: linkId, tick, settings: S.settings }, signal);
    const pb = ref && pairing.ok
      ? postJson('/api/link', { run: ref.run, link: linkId, tick, settings: ref.settings }, signal)
        .then(x => ({ ok: x }), e => (e.name === 'AbortError' ? Promise.reject(e) : { err: e }))
      : Promise.resolve(null);
    const [a, b] = await Promise.all([pa, pb]);
    if (my !== reqNo) return;
    S.resp.A = prep(a);
    S.resp.B = b && b.ok ? prep(b.ok) : null;
    S.refState = !ref ? null : !pairing.ok ? { kind: 'missing', text: pairing.why } : (b && b.err ? { kind: 'error', text: 'Reference failed: ' + b.err.message } : null);
    const T = a.resolved.times_s.length;
    if (!isTrack() && S.frame >= T) S.frame = 0;
    const t = curTime(), l = isTrack() ? a.link : currentLink();
    scene.setLink('A', l, a.station, a.resolved, t);
    scene.setStations('A', stationsWith(S.settings, S.det.A), l.station, a.resolved);
    if (S.resp.B) {
      scene.setLink('B', S.resp.B.link, S.resp.B.station, S.resp.B.resolved, t);
      scene.setStations('B', stationsWith(ref.settings, detB), S.resp.B.link.station, S.resp.B.resolved);
    } else { scene.setLink('B', null); scene.setStations('B', null); }
    scene.setPaths('A', S.resp.A); scene.setPaths('B', S.resp.B);
    if (S.mode === 'export') drawStations();
    if (isTrack() && a.track.tick === S.tick) applyWorld(a.track.world);
    rebindPin();
    renderAll();
  } catch (e) {
    if (e.name === 'AbortError' || my !== reqNo) return;
    console.error(e);
    if (e.status === undefined && attempt < 4) {                          // no answer: the server may be restarting
      showWarn([{ text: `Server not reachable (${e.message}); retrying` }]);
      setTimeout(() => { if (my === reqNo) doRefresh(attempt + 1); }, 800 * 2 ** attempt);
      return;
    }
    if (e.status === 400) designerHears(e.message);
    const shown = S.resp.A;
    if (!shown || shown.run !== runA || shown.link.id !== linkId) renderEmpty(`Link ${linkId}: no data (the request failed)`);
    showWarn([{ text: `Link ${linkId}: ${e.message}`, action: ['Retry', () => doRefresh()] }]);
  } finally {
    if (my === reqNo) {
      busy(false); S.pending = false;
      if (S.tickDirty) { S.tickDirty = false; refreshTick(); }          // the time moved while this answer was on its way
    }
  }
}

// No response for the selected link: nothing of another link or run stays on screen.
function renderEmpty(text) {
  S.resp.A = null; S.resp.B = null; S.pinned = null;
  scene.setPaths('A', null); scene.setPaths('B', null); scene.highlight(null);
  $('heroLabel').textContent = `Link ${S.linkId}`; $('heroNum').textContent = '—'; $('heroSub').textContent = ''; $('heroRead').textContent = text;
  for (const id of ['metrics', 'contrib']) $(id).innerHTML = '';
  $('metrics').append(h('div', { class: 'note' }, text));
  for (const c of CHARTS) { const { plot, sub } = chartEls[c.id]; sub.textContent = ''; const [cv] = canvasesFor(plot, 1); emptyChart(cv, 'no data'); }
  renderDetail(); renderPolar();
}

// After a refresh the pinned ray is the same path of the new response (same pass and index), or none.
function rebindPin() {
  if (!S.pinned) return;
  const r = S.resp[S.pinned.which];
  const same = x => x.pass === S.pinned.ray.pass && (x.chain !== null && x.chain !== undefined ? x.chain === S.pinned.ray.chain : x.i === S.pinned.ray.i);
  const nr = r && r.paths.rays.find(same);
  if (nr) { S.pinned.ray = nr; scene.highlight(nr, S.pinned.which); } else { S.pinned = null; scene.highlight(null); }
}

function prep(r) {
  const out = r;
  if (r.channel) { out._H = decode(r.channel.H); out._tf = decode(r.channel.tf); }
  out._H0 = decode(r.H0);
  for (const k of Object.keys(r.spectra)) for (const b of ['panel', 'omni']) r.spectra[k]['_' + b] = decode(r.spectra[k][b]);
  const pos = decode(r.paths.scatter.pos), rel = decode(r.paths.scatter.rel_db);
  out._scatter = { pos, rel, n: pos ? pos.length / 3 : 0 };
  return out;
}

// ------------------------------------------------------------------------------------------- render all
export function renderAll() {
  const A = S.resp.A; if (!A) return;
  renderHero(); renderMetrics(); renderContrib(); renderTimeline(); renderCharts(); renderLegend(); renderDetail(); polarNow(); renderFar(); renewFar();
  const w = [...A.warnings];
  if (S.refState) w.push({ kind: 'ref', text: S.refState.text });
  if (S.resp.B) for (const x of S.resp.B.warnings) if (x.kind !== 'span') w.push({ text: 'Reference: ' + x.text });
  if (S.ref) { renderRefChip(); $('tagA').textContent = 'Ref · ' + S.ref.name; $('tagB').textContent = 'Current · ' + S.det.A.summary.name; }
  if (!$('modal').hidden) drawModal();
  showWarn(w.filter(x => x.kind !== 'span' && x.kind !== 'diffuse_excluded'));          // the cards say it
}

export function showWarn(ws) {
  const box = $('warnBox');
  if (S.stale) ws = [S.stale, ...ws];
  box.innerHTML = '';
  box.hidden = !ws.length;
  for (const w of ws) {
    const n = h('div', { class: 'note warn' }, h('span', {}, w.text));
    if (w.action) { const b = h('button', { class: 'btn-text sm' }, w.action[0]); b.onclick = w.action[1]; n.append(b); }
    box.append(n);
  }
}

// A new tick while dragging or playing: one request at a time; when an answer arrives the newest
// tick is asked for next, so the paths, the table, the metrics and the contribution follow the scrubber and end on its
// last position. (A debounce would wait for the drag to stop.)
let tickAt = 0, tickTimer = null;

export function refreshTick() {
  clearTimeout(tickTimer);
  if (S.pending) { S.tickDirty = true; return; }
  const wait = 30 - (performance.now() - tickAt);
  if (wait > 0) { tickTimer = setTimeout(refreshTick, wait); return; }
  tickAt = performance.now();
  doRefresh();
}
