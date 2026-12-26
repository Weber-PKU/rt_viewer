// Opening a run: reading what it holds and handing it to every part of the page.
import { clone, get, postJson, S, scene, snap } from './state.js';
import { buildAgents, buildTracks, clearWorld, setTrackMode } from './world.js';
import { buildDrawControls, renderRunCard } from './cards.js';
import { buildLinkFilters, renderLinkList, selectLink } from './links.js';
import { buildParams } from './params.js';
import { busy, showWarn } from './request.js';
import { clearRef } from './reference.js';
import { fillRunSelects, reloadRuns } from './projectmenu.js';
import { openOverview } from './overview.js';
import { restoreShape } from './shape.js';
import { setMode } from './tabs.js';
import { trackReadout } from './timeline.js';
import { $ } from './util.js';

export async function runDetails(id, fresh = false) {
  if (fresh || !S.detCache[id]) S.detCache[id] = await get(`/api/run?id=${encodeURIComponent(id)}`);
  return S.detCache[id];
}

// The material of a mesh file: that of the object it is named after. A part of a building that holds users keeps its number (scene3d.js).
function materialOfFile(d, file) {
  const stem = file.replace(/\.ply$/, ''), m = d.materials.find(m => m.objects.some(o => o.name.endsWith(stem)));
  return m ? m.key + (/-house\d+$/.exec(stem) || [''])[0] : stem;
}

// A newer call supersedes an older one: its result is dropped, and the scene keeps the newest buildings only.
export async function loadRun(id, keepLink, tick = null) {
  const gen = ++S.runGen;
  busy(true, 'loading run');
  let d;
  try { d = await runDetails(id, true); } catch (e) {
    if (gen === S.runGen) { busy(false); if (S.runA) $('runA').value = S.runA; showWarn([{ text: `Cannot open run ${id}: ${e.message}` }]); }
    return;
  }
  if (gen !== S.runGen) return;
  S.runA = id; S.det.A = d;
  if (S.fillProjects) S.fillProjects();
  if (!S.defaults) { S.defaults = clone(d.defaults); S.settings = clone(d.defaults); }
  const gone = Object.keys(S.settings.stations).filter(n => !d.stations.some(s => s.name === n)); for (const n of gone) delete S.settings.stations[n];     // a run knows its own stations only
  if (gone.length) d.notes = [...(d.notes || []), `Station${gone.length > 1 ? 's' : ''} ${gone.join(', ')} of the run before had an antenna of ${gone.length > 1 ? 'their' : 'its'} own, which is dropped: this run has no such station.`];
  S.resp.A = null; S.pinned = null; scene.highlight(null); S.series = new Map();
  if (d.track) { if (S.ref && S.ref.run !== id) clearRef(); S.tick = snap(tick ?? d.track.time.start_ms); }
  setTrackMode(!!d.track);
  if (d.track) trackReadout();
  renderRunCard(d);
  buildLinkFilters(d);
  scene.loadScene(d.scene_files.map(f => ({ url: `/api/scene?run=${encodeURIComponent(id)}&file=${encodeURIComponent(f)}`, key: materialOfFile(d, f) })));
  scene.setCrowns(d.crowns ? d.crowns.crowns : [], !!d.crowns && d.crowns.season === 'bare'); $('crownsRow').hidden = !d.crowns;
  if (d.track) { buildTracks(d); buildAgents(d); scene.setUsers([]); } else { clearWorld(); scene.setUsers(d.links); }
  const ids = d.links.map(l => l.id);
  S.linkId = ids.includes(keepLink) ? keepLink : (S.linkId !== null && ids.includes(S.linkId) ? S.linkId : ids[0]);
  buildDrawControls();
  buildParams();
  renderLinkList();
  selectLink(S.linkId, true);
  if (S.mode === 'explore') restoreShape(); else setMode(S.mode);
}

// The same for a project by its folder, which is opened first if it is not yet.
export async function openFolderIn(folder, view) {
  await reloadRuns(); let p = S.projects.find(x => x.path === folder);
  if (!p) { p = (await postJson('/api/projects/open', { path: folder })).project; await reloadRuns(); }
  if (!S.runs.some(r => r.project === p.key)) throw new Error(p.skipped && p.skipped.length ? `It cannot be read: ${p.skipped[0].reason}` : 'It holds no run that this viewer reads.');
  await openProjectIn(p.key, view); S.fillProjects();
}
// Open the default run of a project in one of the views, reading the list again if it is new.
export async function openProjectIn(key, view) {
  if (!S.projects.some(p => p.key === key)) await reloadRuns();
  const p = S.projects.find(x => x.key === key), run = S.runs.find(r => r.project === key && r.path === (p && p.default_run)) || S.runs.find(r => r.project === key);
  if (!run) return;
  fillRunSelects(run.id); setMode(view === 'export' ? 'export' : 'explore'); await loadRun(run.id, null);
  if (view === 'overview') openOverview();
}
