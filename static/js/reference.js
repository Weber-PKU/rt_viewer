// Comparing: the saved reference, its chip in the header, and the side-by-side scene.
import { $ } from './util.js';
import { pills } from './controls.js';
import { clone, currentLink, effective, S, same, scene, SETTING_GROUPS } from './state.js';
import { renderLinkList } from './links.js';
import { updateUrl } from './main.js';
import { renderParamSummaries } from './params.js';
import { refresh, renderAll } from './request.js';

export function saveRef() {                                       // a tracked run: the same run and tick with the Parameters frozen now
  if (!S.resp.A) return;
  S.ref = { run: S.runA, settings: clone(S.settings), name: S.det.A.summary.name };
  S.det.B = S.det.A; S.refState = null;
  renderRefChip(); applyCompare(); renderLinkList(); refresh();
}

export function clearRef() {
  S.ref = null; S.det.B = null; S.resp.B = null; S.refState = null; S.cmp = 'off';
  if (S.pinned && S.pinned.which === 'B') { S.pinned = null; scene.highlight(null); }
  scene.setPaths('B', null); scene.setStations('B', null); scene.setLink('B', null);
  renderRefChip(); applyCompare(); renderLinkList(); renderAll();
  refresh();                                              // a pending pair is dropped and the current state fetched alone
}

function refDiffs() {
  if (!S.ref) return [];
  const d = [];
  if (S.ref.run !== S.runA) d.push('run');
  const l = currentLink(), a = effective(S.settings, S.det.A, l), b = effective(S.ref.settings, S.det.B || S.det.A, l);
  for (const [k, name] of SETTING_GROUPS) if (!same(a[k], b[k])) d.push(name);
  return d;
}

export function renderRefChip() {
  const on = !!S.ref;
  renderParamSummaries();
  $('refChip').hidden = !on; $('cmpMode').hidden = !on;
  $('refSave').textContent = on ? 'Replace' : 'Save reference';
  pills($('cmpMode'), [['off', 'Off'], ['side', 'Side by side'], ['split', 'Split']], S.cmp, v => { S.cmp = v; applyCompare(); });
  if (!on) return;
  $('refText').textContent = S.ref.name;
  const d = refDiffs();
  $('refDiff').textContent = d.length ? 'differs: ' + d.join(', ') : 'same as current';
}

// With a reference the channel views and metrics always compare; Off / Side by side / Split acts on the 3D scene only.
export function applyCompare() {
  if (S.runA) updateUrl();
  const on = S.cmp !== 'off' && !!S.ref;
  scene.setCompare(on ? S.cmp : 'off');
  $('splitHandle').hidden = !(on && S.cmp === 'split');
  $('charts').classList.toggle('cmp', !!S.ref); $('centre').classList.toggle('cmp', !!S.ref);
  $('tagA').hidden = $('tagB').hidden = !on;
  if (on) {
    $('tagA').textContent = 'Ref · ' + S.ref.name; $('tagB').textContent = 'Current · ' + S.det.A.summary.name;
    const r = $('scene').getBoundingClientRect();
    $('splitHandle').style.left = (S.cmp === 'split' ? scene.split * r.width : r.width / 2) + 'px';
  }
  renderAll();
}

export function setupSplit() {
  const hd = $('splitHandle');
  hd.addEventListener('pointerdown', e => {
    hd.setPointerCapture(e.pointerId);
    const r = $('scene').getBoundingClientRect();
    hd.onpointermove = ev => { const f = (ev.clientX - r.left) / r.width; scene.setSplit(f); hd.style.left = (scene.split * r.width) + 'px'; };
  });
  hd.addEventListener('pointerup', () => { hd.onpointermove = null; });
}
