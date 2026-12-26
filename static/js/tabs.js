// The three views of the page (Explore, Simulation, Export) and what changes when one takes over from another.
import { isTrack, S, scene, updateUrl } from './state.js';
import { applyCompare } from './reference.js';
import { closeOverview } from './overview.js';
import { colourCarrier, fetchWorld, trackGroup } from './world.js';
import { drawWorld, hideExport, showExport } from './exportview.js';
import { hideBench, showBench } from './bench.js';
import { leaveShape, restoreShape } from './shape.js';
import { pills } from './controls.js';
import { renderTrackTimeline, togglePlay } from './timeline.js';
import { closeDesigner } from './designer.js';
import { selectLink } from './links.js';
import { placeNow } from './userplace.js';
import { $ } from './util.js';

// Explore: one link in detail. Export: the whole run on the plan, with the same scene and timeline. Simulation: prepare the next run.
export function setMode(m) {
  const was = S.mode; S.mode = m;
  pills($('pageMode'), [['explore', 'Explore'], ['simulation', 'Simulation'], ['export', 'Export']], m, setMode);
  document.body.dataset.view = m;
  $('app').hidden = m === 'simulation'; $('benchPage').hidden = m !== 'simulation'; closeOverview();
  if (m !== was) closeDesigner();
  if (S.playing && m !== was) togglePlay();
  if (was === 'export' && m !== 'export') {
    hideExport(); scene.setOpts({ link: true }); trackGroup.visible = true;
    restoreShape();
    if (S.linkId !== null) selectLink(S.linkId);
    requestAnimationFrame(() => { scene.resize(); applyCompare(); });  // the comparison comes back; what was drawn while hidden had no size
  }
  if (m === 'export') {
    leaveShape();
    scene.setCompare('off'); for (const id of ['tagA', 'tagB', 'splitHandle']) $(id).hidden = true; scene.setOpts({ link: false });
    pills($('viewMode'), [['3d', 'Oblique'], ['plan', 'Plan']], 'plan', v => scene.setView(v)); scene.setView('plan');
    requestAnimationFrame(() => { scene.resize(); frameRun(); });
    if (isTrack()) { colourCarrier(); renderTrackTimeline(); }
    showExport().then(() => { if (isTrack()) fetchWorld(S.tick); else drawWorld(); });
  }
  if (m === 'simulation') showBench($('benchPage')); else if (was === 'simulation') hideBench();
  if (S.det.A) placeNow();
  updateUrl();
}

export function frameRun() {
  const d = S.det.A;
  scene.frameAll([...d.stations.map(s => s.position), ...(d.track ? d.links.flatMap(l => d.track.ue_tracks[l.ue] || []) : d.links.map(l => l.position))]);
}
