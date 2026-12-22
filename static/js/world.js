// A tracking run in the scene: people, cars and user tracks at the present time.
import * as THREE from 'three';
import { $ } from './util.js';
import { color, paint } from './theme.js';
import { currentLink, isTrack, postJson, S, scene, TR } from './state.js';
import { chartEls, CHARTS } from './channelviews.js';
import { drawWorld } from './exportview.js';
import { setupSteps } from './timeline.js';
import { placeNow, placeOf } from './userplace.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';

export let agentGroup, trackGroup, agentObjs = new Map(), trackLines = new Map();
const partGeo = new Map();
export function initWorld() {
  agentGroup = new THREE.Group(); trackGroup = new THREE.Group();
  scene.scene.add(agentGroup, trackGroup);
}
const AGENT_COLOR = { body: 'body', rider: 'body', cycle: 'body-3', shell: 'body-2', windows: 'glass-blue', windscreen: 'glass-blue', people: 'body', cabin: 'body-2' };      // names of theme.js
// The parts of the engine's cars are named after the car: suv_shell, suv_people.
const agentColor = part => paint(AGENT_COLOR[part.split('_').pop()] || 'body-2');
export let worldBusy = false, worldNext = null;
export async function fetchWorld(t) {                               // cheap: poses only, so that scrubbing is smooth
  if (worldBusy) { worldNext = t; return; }
  worldBusy = true;
  try { const w = await postJson('/api/track/world', { run: S.runA, tick: t }); if (w.tick === S.tick || S.mode === 'export') applyWorld(w); } catch (e) { /* the link response follows */ }
  worldBusy = false;
  if (worldNext !== null) { worldNext = null; fetchWorld(S.tick); }
}

// What differs for a tracked world: the charts over frames are replaced by the power over the window, the parameters of
// motion and frames go, a reference is the same run at the same tick, and the scene holds the agents and the UE tracks.
export function setTrackMode(on) {
  document.body.classList.toggle('tracked', on);
  $('steps').hidden = !on; $('tickBox').hidden = !on; if (on) setupSteps();
  for (const c of CHARTS) chartEls[c.id].card.hidden = c.track ? !on : (on && ['tf', 'ser'].includes(c.id));
  S._rateMode = null;
  if (!on) $('tlNote').textContent = '';
}

export function clearWorld() {
  for (const g of agentObjs.values()) agentGroup.remove(g);
  agentObjs = new Map();
  for (const l of trackLines.values()) { trackGroup.remove(l); l.geometry.dispose(); l.material.dispose(); }
  trackLines = new Map();
}

function loadPly(url) {
  return new Promise(res => new PLYLoader().load(url, g => { g.computeVertexNormals(); res(g); }, undefined, () => res(null)));
}
export async function buildAgents(d) {
  clearWorld();
  const run = S.runA, gen = S.runGen;
  const parts = [...new Set(d.track.agents.flatMap(a => a.parts))];
  for (const p of parts) if (!partGeo.has(run + p)) partGeo.set(run + p, await loadPly(`/api/track/mesh?run=${encodeURIComponent(run)}&part=${encodeURIComponent(p)}`));
  if (gen !== S.runGen) return;
  for (const a of d.track.agents) {
    const g = new THREE.Group(); g.visible = false;
    for (const p of a.parts) {
      const geo = partGeo.get(run + p); if (!geo) continue;
      const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: agentColor(p), flatShading: true }));
      m.userData = { part: p }; g.add(m);
    }
    agentObjs.set(a.id, g); agentGroup.add(g);
  }
  colourCarrier();
  if (S.worldNow) applyWorld(S.worldNow);
}

export function buildTracks(d) {
  for (const l of trackLines.values()) { trackGroup.remove(l); l.geometry.dispose(); l.material.dispose(); }
  trackLines = new Map(); const inside = ue => !!(placeOf(d, +ue) || {}).house;
  for (const [ue, pts] of Object.entries(d.track.ue_tracks)) {
    if (pts.length < 2) continue;
    const geo = new THREE.BufferGeometry().setFromPoints(pts.map(p => new THREE.Vector3(p[0], p[1], inside(ue) ? p[2] : 0.15)));
    const ln = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: color['ink-3'], transparent: true, opacity: 0.4 }));
    trackLines.set(+ue, ln); trackGroup.add(ln);
  }
  applyTracks();
}

export function applyTracks() {
  const sel = isTrack() && S.mode !== 'export' && currentLink() ? currentLink().ue : null;
  for (const [ue, ln] of trackLines) {
    const on = ue === sel;
    ln.material.color.set(on ? color.accent : color['ink-3']); ln.material.opacity = on ? 0.95 : 0.4; ln.renderOrder = on ? 3 : 1;
  }
  scene.render();
}

export function colourCarrier() {
  const l = S.mode === 'export' ? null : currentLink(), ue = l && isTrack() && TR().ues.find(u => u.id === l.ue);
  for (const [id, g] of agentObjs) for (const m of g.children) m.material.color.set(ue && ue.agent === id ? color.accent : agentColor(m.userData.part));
  scene.render();
}

// Agents and users at the poses of one tick; the users are those of the station of the current link.
export function applyWorld(w) {
  if (!isTrack() || w.tick !== S.tick && S.mode !== 'export') return;
  S.worldNow = w;
  const shown = new Set(w.agents.id);
  for (const [id, g] of agentObjs) if (!shown.has(id)) g.visible = false;
  w.agents.id.forEach((id, i) => { const g = agentObjs.get(id); if (g) { g.visible = true; g.position.set(w.agents.x[i], w.agents.y[i], w.agents.z[i]); g.rotation.z = w.agents.yaw[i]; } });
  if (S.mode === 'export') { drawWorld({ ...w, run: S.runA }); return; }
  const bs = (currentLink() || {}).station, pos = new Map(w.ues.id.map((id, i) => [id, w.ues.pos[i]]));
  placeNow();
  scene.setUsers(S.det.A.links.filter(l => l.station === bs && pos.has(l.ue)).map(l => ({ ...l, position: pos.get(l.ue), los: l.id === S.linkId })));
  scene.render();
}
