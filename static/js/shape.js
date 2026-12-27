// How Explore shows the scene: Rays (the radio scene with its paths), Plan (the same from above) or Realistic (the finely
// modelled scene in daylight, realistic.js, loaded when it is first opened and only for projects that bring it).
import { $, h } from './util.js';
import { pills, pillsEl } from './controls.js';
import { clamp, currentLink, curStation, get, S, scene, snap, TR } from './state.js';
import { Motion } from './motion.js';
import { selectLink } from './links.js';
import { antennasNow } from './polarview.js';
import { applyCompare } from './reference.js';
import { moveCursor } from './overtime.js';
import { refreshTick, showWarn } from './request.js';
import { setRatePills, trackReadout } from './timeline.js';
import { placeNow } from './userplace.js';

let real = null, realRun = null, opening = 0, time = 0;
export const realOn = () => S.shape === 'real' && S.mode === 'explore' && !!real && realRun === S.runA;
export const realView = () => real;                                     // for measuring, and for Save view

// The switch in the corner of the scene; Realistic is there only where the project brings it.
export function shapePills() {
  if (S.shape === 'real' && !S.det.A.visual) S.shape = '3d';
  pills($('viewMode'), [['3d', 'Rays'], ['plan', 'Plan'], ...(S.det.A.visual ? [['real', 'Realistic', 'The scene in daylight, with people and vehicles moving as in the run']] : [])], S.shape, v => setShape(v, true));
}
// carry: the new one is to show the place that the present one shows. Otherwise each has its own camera as it was left.
export function setShape(shape, carry = false) {
  if (carry && realOn() && shape !== 'real') { real.follow = false; scene.setView('3d'); scene.lookFrom(real.camera.position, real.controls.target); }
  S.shape = shape; document.body.dataset.shape = shape; opening++;
  if (shape !== 'real') scene.setView(shape); else if (carry) { scene.setView('3d'); if (real && realRun === S.runA) real.lookFrom(scene.persp.position, scene.ctlP.target); }
  scene.hide(shape === 'real'); if (real) real.show(shape === 'real' && realRun === S.runA);
  $('realBar').hidden = shape !== 'real'; S._rateMode = null; setRatePills(); applyCompare();
  if (shape === 'real') open();
}
// The view that belongs to the present run and mode: after a run was loaded, or when Explore comes back.
export function restoreShape() { shapePills(); setShape(S.shape); }
export function leaveShape() { document.body.dataset.shape = ''; scene.hide(false); if (real) real.show(false); $('realBar').hidden = true; }

async function open() {
  const me = opening, run = S.runA, d = S.det.A;
  if (realRun !== run) {
    $('realTools').replaceChildren();                                  // they belong to the view that goes
    const say = share => { const l = $('realLoad'); l.hidden = share >= 1; l.textContent = `Loading the realistic scene, ${Math.round(share * 100)} %`; };
    say(0);
    try {
      const at = `/api/visual/${encodeURIComponent(run)}/`, [{ RealisticView }, about, moves] = await Promise.all([import('./realistic.js'), get(at + 'scene.json'), d.track ? get(`/api/track/motion?run=${encodeURIComponent(run)}`) : null]);
      if (me !== opening) return;
      if (real) real.dispose();
      real = new RealisticView($('scene'), { pickUser, progress: say, letGo: bar }); realRun = null; time = S.tick;
      const next = real;
      await next.load({ scene: about, file: name => `${at}${name}?v=${about.files[name].sha256.slice(0, 8)}`, motion: moves && new Motion(moves), stations: d.stations.map(s => ({ ...s, panel: d.system.panel })), users: usersOf(d), wavelength: 299792458 / d.summary.frequency_hz });
      if (real !== next) return;
      realRun = run; next.lookFrom(scene.persp.position, scene.ctlP.target);
    } catch (e) { say(1); console.error(e); showWarn([{ text: `The realistic view cannot be shown: ${e.message}` }]); return; }
    say(1); if (me !== opening) return;
  }
  bar(); real.show(true); real.setTime(S.tick); selectInReal(); placeNow();
}
const usersOf = d => [...new Map(d.links.map(l => [l.ue, { id: l.ue, position: l.position }])).values()];
function pickUser(id) {
  const d = S.det.A, l = d.links.find(l => l.station === (currentLink() || {}).station && l.ue === id) || d.links.find(l => l.ue === id);
  if (l) selectLink(l.id, false, true);
}
export function selectInReal() { if (realOn()) { antennaInReal(); real.selectUser(currentLink().ue); } }
// The antenna of the users as it stands in Parameters. One that looks along the way turns with its user.
export function antennaInReal() {
  if (!realOn() || !currentLink()) return;
  const { user, userAngles, lam } = antennasNow(), t = S.det.A.track; real.setAntenna(user, lam, t && t.orientation_policy === 'heading' && !S.settings.ue.orientation_deg ? null : userAngles);
}

// Quality, and the camera that goes along with the selected user.
function bar() {
  const follow = h('button', { class: 'btn-text glass' + (real.follow ? ' on' : ''), title: 'The camera goes along with the selected user' }, 'Follow user');
  follow.onclick = () => { real.setFollow(!real.follow); follow.classList.toggle('on', real.follow); };
  $('realTools').replaceChildren(follow, pillsEl([['low', 'Low'], ['medium', 'Medium'], ['high', 'High']], real.levelName, v => { real.setLevel(v); import('./realquality.js').then(q => q.keepLevel(v)); }, 'pills glass'));
}
// To the selected user, at street level, looking at the station.
export function locateInReal() { const l = currentLink(), u = real.users.find(x => x.id === l.ue); real.visit(u.position, curStation().position); }

// ------------------------------------------------------------------------------------------- time
// The time was set by hand.
export function realTime(t) { time = t; if (realOn()) real.setTime(t); }
// One step of playing: the world moves with every frame of the screen; the numbers beside it follow when it stops.
export function realStep(ms) {
  const T = TR().time; time = clamp(time, T.start_ms, T.stop_ms) + ms; if (time > T.stop_ms) time = T.start_ms;
  S.tick = snap(time); real.setTime(time, true); trackReadout(); moveCursor();
}
export function realStopped() { real.setTime(time); refreshTick(); }
