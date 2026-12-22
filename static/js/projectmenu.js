// Projects and runs in the header: choose, open and close.
import { $, h } from './util.js';
import { get, postJson, S } from './state.js';
import { loadRun } from './main.js';
import { clearRef } from './reference.js';
import { showWarn } from './request.js';

export function setupProjects() {
  const sel = $('projSel');
  const fill = () => {
    sel.innerHTML = '';
    for (const p of S.projects) sel.append(h('option', { value: p.key, title: p.path, disabled: !p.runs }, p.name + (!p.runs ? ' · no runs yet' : { tracked: ' · tracking', static: ' · static' }[p.kind] || ` · ${p.runs} runs`)));
    const cur = S.runs.find(r => r.id === S.runA);
    if (cur) sel.value = cur.project;
    const p = S.projects.find(x => cur && x.key === cur.project);
    document.title = p ? `RT viewer · ${p.name}` : 'RT viewer';
  };
  S.fillProjects = fill; fill();
  sel.onchange = () => { const p = S.projects.find(x => x.key === sel.value); const r = S.runs.find(x => x.project === p.key && x.path === p.default_run) || S.runs.find(x => x.project === p.key); if (r) { fillRunSelects(r.id); loadRun(r.id, S.linkId); } };
  const pop = $('projPop');
  $('projOpenBtn').onclick = async () => {
    pop.hidden = !pop.hidden; if (pop.hidden) return;
    $('projMsg').textContent = ''; $('projPath').focus();
    await fillProjectPop();
  };
  $('projGo').onclick = openProject;
  $('projPath').onkeydown = e => { if (e.key === 'Enter') openProject(); if (e.key === 'Escape') pop.hidden = true; };
}

async function fillProjectPop() {
  const pr = await get('/api/projects');
  const box = $('projRecent'); box.innerHTML = '';
  const open = new Set(pr.open.map(p => p.path));
  for (const path of pr.recent.filter(p => !open.has(p))) {
    const row = h('div', { class: 'recent', title: 'Open ' + path }, h('span', {}, path), h('span', { class: 'tag' }, 'recent'));
    row.onclick = () => { $('projPath').value = path; openProject(); };
    box.append(row);
  }
  for (const p of pr.open) {
    const x = h('button', { class: 'btn-round sm', title: `Close ${p.name}` }, h('span', { html: '<svg viewBox="0 0 16 16"><path d="m4 4 8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.3"/></svg>' }));
    x.onclick = e => { e.stopPropagation(); closeProject(p); };
    const skipped = p.skipped && p.skipped.length ? ` · ${p.skipped.length} skipped` : '';
    box.append(h('div', { class: 'recent open', title: p.path + (skipped ? '\n' + p.skipped.map(s => `${s.path}: ${s.reason}`).join('\n') : '') },
      h('span', {}, p.path), h('span', { class: 'tag' }, `open · ${p.runs} runs${skipped}`), pr.can_open ? x : null));
  }
  if (!pr.can_open) $('projMsg').textContent = 'This server is reachable from other hosts: projects are opened from its command line.';
}

export async function reloadRuns() {
  const all = await get('/api/runs');
  S.runs = all.runs; S.projects = all.projects; S.detCache = {};
}

async function openProject() {
  const path = $('projPath').value.trim(); if (!path) return;
  $('projMsg').textContent = 'opening…';
  try {
    const r = await postJson('/api/projects/open', { path });
    await reloadRuns();
    const p = r.project, run = r.runs.find(x => x.path === p.default_run) || r.runs[0];
    if (run) { $('projPop').hidden = true; $('projMsg').textContent = ''; fillRunSelects(run.id); await loadRun(run.id, null); }
    else {                                               // stays open, so that the answer is seen
      const why = (p.skipped || []).map(x => x.reason);
      await fillProjectPop(); $('projMsg').textContent = `Opened, but it holds no run this viewer reads${why.length ? ': ' + why[0] : '.'}`;
    }
    S.fillProjects();
  } catch (e) { $('projMsg').textContent = e.message; }
}

async function closeProject(p) {
  try { await postJson('/api/projects/close', { key: p.key }); } catch (e) { $('projMsg').textContent = e.message; return; }
  await reloadRuns();
  const cur = S.runs.find(r => r.id === S.runA);
  if (S.ref && !S.runs.some(r => r.id === S.ref.run)) clearRef();
  if (!cur) {
    const next = S.runs[0];
    if (next) { fillRunSelects(next.id); await loadRun(next.id, null); }
    else { S.runA = null; S.resp.A = null; fillRunSelects(null); showWarn([{ text: 'No project open. Open a folder that holds a .rtviewer manifest (Project +).' }]); }
  }
  S.fillProjects(); await fillProjectPop();
}

export function fillRunSelects(sel) {
  const A = $('runA');
  A.innerHTML = '';
  const groups = {};
  const proj = (S.runs.find(r => r.id === sel) || {}).project;
  for (const r of S.runs.filter(r => !proj || r.project === proj)) (groups[r.path.split('/').slice(0, -1).join('/')] ||= []).push(r);
  for (const [g, rs] of Object.entries(groups)) {
    const og = h('optgroup', { label: g });
    for (const r of rs) og.append(h('option', { value: r.id }, `${r.name} · ${r.links} links`));
    A.append(og);
  }
  if (sel) A.value = sel;
  A.parentElement.hidden = A.options.length < 2;             // a packed project holds one run: nothing to choose
  A.onchange = () => { if (A.value) loadRun(A.value, S.linkId); };
}
