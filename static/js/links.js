// The Links card: filter, list, select.
import { $, debounce, fmt, h } from './util.js';
import { pills } from './controls.js';
import { arcLength } from './dsp.js';
import { currentLink, curStation, isTrack, refPairing, S, scene } from './state.js';
import { renderDetail } from './cards.js';
import { updateUrl } from './main.js';
import { buildParams } from './params.js';
import { refresh } from './request.js';
import { applyTracks, colourCarrier, fetchWorld } from './world.js';
import { drawPot } from './overtime.js';
import { polarNow } from './polarview.js';
import { selectInReal } from './shape.js';

export function buildLinkFilters(d) {
  const tk = !!d.track;
  $('fLos').parentElement.hidden = tk; $('fRoad').hidden = tk; $('fDmin').parentElement.hidden = tk;
  document.querySelector('#linkCard .list-head').className = 'list-head' + (tk ? ' tk' : '');
  document.querySelector('#linkCard .list-head').innerHTML = tk ? '<span>id</span><span>bs</span><span>UE</span><span class="r">d<sub>2D</sub> m</span>'
    : '<span>id</span><span>bs</span><span></span><span class="r">d<sub>2D</sub> m</span><span class="r">gain dB</span>';
  const names = d.stations.map(s => s.name);
  if (S.filt.bs !== 'all' && !names.includes(S.filt.bs)) S.filt.bs = 'all';
  pills($('fStation'), [['all', 'All'], ...names.map(s => [s, s])], S.filt.bs, v => { S.filt.bs = v; renderLinkList(); });
  pills($('fLos'), [['all', 'All'], ['los', 'LOS'], ['nlos', 'NLOS']], S.filt.los, v => { S.filt.los = v; renderLinkList(); });
  pills($('fSort'), [['id', 'id'], ['d', 'd'], ['g', 'gain']], S.filt.sort, v => { S.filt.sort = v; renderLinkList(); });
  const roads = [...new Set(d.links.map(l => String(l.road)))].sort((a, b) => (+a) - (+b) || a.localeCompare(b));
  if (S.filt.road !== 'all' && !roads.includes(S.filt.road)) S.filt.road = 'all';
  $('fRoad').innerHTML = ''; $('fRoad').append(h('option', { value: 'all' }, 'all roads'), ...roads.map(r => h('option', { value: r }, 'road ' + r)));
  $('fRoad').value = S.filt.road; $('fRoad').onchange = () => { S.filt.road = $('fRoad').value; renderLinkList(); };
  $('fId').oninput = debounce(() => { S.filt.id = $('fId').value.trim(); renderLinkList(); }, 150);
  const dmax = Math.ceil(Math.max(0, ...d.links.map(l => l.d2d_m || 0)) / 10) * 10;
  $('fDmax').value = S.filt.dmax = dmax; $('fDmin').value = S.filt.dmin = 0;
  $('fDmin').onchange = () => { S.filt.dmin = +$('fDmin').value; renderLinkList(); };
  $('fDmax').onchange = () => { S.filt.dmax = +$('fDmax').value; renderLinkList(); };
}

function filteredLinks() {
  const d = S.det.A; if (!d) return [];
  const f = S.filt;
  let ids = null;
  if (f.id) {
    ids = new Set();
    for (const part of f.id.split(/[ ,]+/)) {
      const m = part.match(/^(\d+)\s*-\s*(\d+)$/);
      if (m) for (let i = +m[1]; i <= +m[2]; i++) ids.add(i); else if (/^\d+$/.test(part)) ids.add(+part);
    }
  }
  if (d.track) return d.links.filter(l => (f.bs === 'all' || l.bs === f.bs) && (!ids || ids.has(l.id)));
  let L = d.links.filter(l => (f.bs === 'all' || l.bs === f.bs) && (f.los === 'all' || (f.los === 'los') === !!l.los) &&
    (f.road === 'all' || String(l.road) === f.road) && (l.d2d_m ?? 0) >= f.dmin && (l.d2d_m ?? 0) <= f.dmax && (!ids || ids.has(l.id)));
  if (f.sort === 'd') L = [...L].sort((a, b) => a.d2d_m - b.d2d_m);
  if (f.sort === 'g') L = [...L].sort((a, b) => (b.stored.path_gain_db ?? -999) - (a.stored.path_gain_db ?? -999));
  return L;
}

export function renderLinkList() {
  if (!S.det.A) return;
  const L = filteredLinks(), box = $('linkList');
  $('linkCount').textContent = `${L.length} / ${S.det.A.links.length}`;
  box.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (const l of L) {
    const pr = S.ref ? refPairing(l.id) : { ok: true };
    if (isTrack()) {
      const row = h('div', { class: 'lrow tk' + (l.id === S.linkId ? ' on' : ''), 'data-id': l.id, title: `link ${l.id} · station ${l.bs} · UE ${l.ue} · distance at the start of the window` },
        h('span', {}, l.id), h('span', {}, l.bs), h('span', {}, l.ue), h('span', { class: 'r' }, fmt(l.d2d_m, 1)));
      row.onclick = () => selectLink(l.id);
      frag.append(row);
      continue;
    }
    const row = h('div', { class: 'lrow' + (l.id === S.linkId ? ' on' : ''), 'data-id': l.id, title: `link ${l.id} · station ${l.bs} · road ${l.road}${pr.ok ? '' : ' · ' + pr.why}` },
      h('span', {}, l.id), h('span', {}, l.bs), h('i', { class: 'los' + (l.los ? '' : ' n') }),
      h('span', { class: 'r' }, fmt(l.d2d_m, 1)), h('span', { class: 'r' + (pr.ok ? '' : ' miss') }, fmt(l.stored.path_gain_db, 1)));
    row.onclick = () => selectLink(l.id);
    frag.append(row);
  }
  box.append(frag);
  scrollToSelected();
}

function scrollToSelected() {
  const box = $('linkList'), on = box.querySelector('.lrow.on'); if (!on) return;
  const top = on.offsetTop - box.offsetTop, bot = top + on.offsetHeight;
  if (top < box.scrollTop) box.scrollTop = top - 4; else if (bot > box.scrollTop + box.clientHeight) box.scrollTop = bot - box.clientHeight + 4;
}

export function stepLink(k) {
  const L = filteredLinks(); if (!L.length) return;
  const i = L.findIndex(l => l.id === S.linkId);
  selectLink(L[(i + k + L.length) % L.length].id);
}

// Select a drawn path (null: none): it is marked in the scene and described in its card.
export function selectPath(ray, which = 'A') {
  S.pinned = ray ? { ray, which } : null;
  scene.highlight(ray, which);
  renderDetail(); polarNow(); drawPot();
}

export function selectLink(id, reframe = false, keepCamera = false) {
  const prevBs = currentLink()?.bs;
  S.linkId = id;
  const l = currentLink(); if (!l) return;
  for (const r of $('linkList').children) r.classList.toggle('on', +r.dataset.id === id);
  scrollToSelected();
  const st = curStation();
  scene.setLink('A', l, st, null);
  if (!keepCamera) scene.frameLink();
  if (isTrack()) { colourCarrier(); applyTracks(); fetchWorld(S.tick); }
  scene.setStations('A', S.det.A.stations, l.bs, null);
  selectPath(null); selectInReal();
  updateUrl();
  const w = (S.det.A.walks || []).find(w => w.links.includes(id)) || null;
  if (!w) S.walk = null;
  else if (!S.walk || S.walk.bs !== w.bs || S.walk.traj !== w.traj) {
    const pos = w.links.map(i => S.det.A.links.find(x => x.id === i).position);
    S.walk = { ...w, cum: arcLength(pos) };
  }
  if (S.walk) S.frame = S.walk.links.indexOf(id);
  if (prevBs !== undefined && prevBs !== l.bs) buildParams();   // the station's own panel and orientation
  refresh();
}
