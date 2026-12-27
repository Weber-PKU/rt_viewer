// What is said about the link: path gain, run card, metrics, contribution, the selected path, legend, drawing settings.
import { $, CLASS_NAME, CLASS_SHORT, CLASSES, drawnRelMin, fmt, fmtInt, h, hz, matName, more, pct, TYPE_NAME } from './util.js';
import { antennaText, feedNames } from './antenna.js';
import { CLASS_COLOR, cssGradient, seqStops } from './theme.js';
import { check, pills, pillsEl, slider, toggle } from './controls.js';
import { currentLink, curTime, effective, frameIdx, isTrack, S, same, scene, seqText, stationAntenna, stationsWith, userAntenna, stepMs, wavelengthOf } from './state.js';
import { drawPolarScene } from './polarview.js';
import { refresh, renderAll } from './request.js';
import { openOverview } from './overview.js';
import { exportAntennas } from './exportview.js';
import { fitAgain } from './designer.js';
import { placeOf, whereWords } from './userplace.js';

const tip = $('sceneTip');
export function setBasisPills() {
  pills($('basis'), [['panel', 'Panel'], ['omni', 'Omni']], S.view.basis, v => { S.view.basis = v; S.settings.draw.basis = v; renderAll(); refresh(); });
}

// The few facts needed while exploring; how the run was made and checked is in the Overview.
export function renderRunCard(d) {
  const sy = d.system || {}, T = d.track && d.track.time, st = d.stations[0] || {}, users = new Set(d.links.map(l => l.ue)).size;
  const rows = [
    T && ['Time', `${fmt((T.stop_ms - T.start_ms) / 1000, 1)} s, every ${stepMs() === 1 ? '' : stepMs() + ' '}ms`],
    ['Links', `${fmtInt(d.links.length)}: ${d.stations.length} stations × ${users} users`],
    ['Station', antennaText(st.panel || sy.panel)], ['User', antennaText({ num_rows: 1, num_cols: 1, ...sy.ue })],
    ['Carrier', `${hz(d.summary.frequency_hz)}, ${hz(sy.num_prb * 12 * sy.scs_hz)} wide`],
  ].filter(Boolean);
  $('runHead').textContent = '';
  $('runBody').replaceChildren(h('div', { class: 'run-title' }, d.info.name || d.summary.name),
    h('div', { class: 'kv' }, ...rows.flatMap(([k, v]) => [h('span', { class: 'k' }, k), h('span', { class: 'v' }, v)])),
    ...(d.notes || []).map(n => h('div', { class: 'note warn' }, n)),
    h('button', { class: 'btn-text sm run-more', onclick: openOverview, title: 'How this run was made, its set-up, and whether it passed its checks' }, 'Details and checks'));
}

export function renderHero() {
  const A = S.resp.A, l = A.link, om = A.metrics.omni || {};
  $('heroLabel').textContent = A.track ? `Link ${l.id} · station ${l.station} → UE ${l.ue}` : `Link ${l.id} · station ${l.station}${l.road == null ? '' : ` · road ${l.road}`}`;
  $('heroNum').textContent = fmt(om.path_gain_db, 1);
  $('heroUnit').textContent = 'dB path gain';
  const los = om.has_los ? ((placeOf(S.det.A, l.ue) || {}).house ? 'straight path, through the wall' : 'line of sight') : (l.los ? 'line of sight, no LOS path selected' : 'shadowed');
  $('heroSub').textContent = A.track ? `${los} · ${fmt(l.d2d_m, 1)} m · tick ${A.track.tick} ms` : `${los} · ${fmt(l.d2d_m, 1)} m`;
  const box = $('heroRead'); box.innerHTML = '';                   // path counts are in the Metrics card
  if (S.resp.B) box.append('ref ', h('b', {}, fmt((S.resp.B.metrics.omni || {}).path_gain_db, 1)), ' dB');
  box.hidden = !S.resp.B;
}

// ------------------------------------------------------------------------------------------- metrics
// Which ports the figures of one user port and the station ports of one polarisation stand for.
const pairNote = r => {
  const v = r.resolved, first = v.station_antenna.feeds[0], names = feedNames(v.bs_array);
  return v.station_antenna.ports * v.user_antenna.ports > 1 ? `; for user port ${v.port.user + 1}${names.length > 1 ? ` and the station's ${names[v.port.station < first ? 0 : 1]} ports` : ''} (Parameters, Ports)` : '';
};
const METRICS = [
  ['Panel power', r => r.metrics.panel.panel_power_db[frameIdx(r)], 'dB', 1, r => `mean power of a station port at this frame (RBG centres)${pairNote(r)}`],
  ['SNR', r => r.metrics.panel.snr_db[frameIdx(r)], 'dB', 1, r => { const n = r.resolved.station_antenna.ports, z = r.settings.noise; return `One layer over all ${n} station ports with full channel knowledge, received along the user's strongest direction. ${z.p_tot_dbm} dBm, noise figure ${z.nf_db} dB, ${z.iot_db} dB allowed for interference (Parameters, Noise model)`; }],
  ['Delay spread', r => r.metrics.omni?.ds_ns, 'ns', 1, () => 'power-weighted RMS delay (omni)'],
  ['K-factor', r => r.metrics.omni?.k_factor_db, 'dB', 1, () => 'line-of-sight power over the rest (omni); — without a selected LOS path'],
  ['ASD', r => r.metrics.omni?.asd_deg, '°', 1, () => 'azimuth spread of departure, TR 38.901 Annex A'],
  ['ASA', r => r.metrics.omni?.asa_deg, '°', 1, () => 'azimuth spread of arrival'],
  ['ZSD', r => r.metrics.omni?.zsd_deg, '°', 1, () => 'zenith spread of departure'],
  ['ZSA', r => r.metrics.omni?.zsa_deg, '°', 1, () => 'zenith spread of arrival'],
  ['eType II loss', r => r.metrics.panel.et2_loss_db?.[frameIdx(r)], 'dB', 2, r => `direction-energy loss of the Rel-16 eType II report (et2:2); 4 × 8 panel only${pairNote(r)}`],
  ['Particip. ratio', r => r.metrics.panel.spatial_pr?.[frameIdx(r)], '', 2, r => `effective number of directions of the spatial covariance over RBGs; 4 × 8 panel only${pairNote(r)}`],
];

// Tracked worlds: the first and third pass are counted per ms, the diffuse paths are the preview's strongest ones.
// The label is short; the explanation is in the tooltip.
function diffuseText(A) {
  const t = A.track; if (!t || !t.diffuse_kept) return null;
  const share = t.kept_share && t.kept_share.pass2;
  return `preview${share != null ? `, ${pct(share, 0)}` : ''}`;
}

const diffuseTip = A => `Per-ms diffuse paths are not stored. These ${fmtInt(A.track.diffuse_kept)} are the strongest ones of the preview at ${A.track.preview_tick} ms`
  + `${A.track.kept_share.pass2 != null ? `, ${pct(A.track.kept_share.pass2, 1)} of the diffuse power` : ''}. The metrics, contribution, channel and counts include only these diffuse paths; the other mechanisms are all the paths of this instant.`;
export function renderMetrics() {
  const A = S.resp.A, B = S.resp.B, box = $('metrics');
  box.innerHTML = '';
  const t = curTime() * 1e3;
  $('metricHead').textContent = A.track ? `tick ${A.track.tick} ms` : `t = ${fmt(t, 1)} ms`;
  if (!B) {
    const g = h('div', { class: 'mgrid' });
    for (const [k, f, u, d, title] of METRICS) g.append(h('div', { class: 'mrow', title: title(A) }, h('span', { class: 'k' }, k), h('span', { class: 'v' }, fmt(f(A), d), h('small', {}, u))));
    box.append(g);
  } else {
    const tb = h('table', { class: 'mtable' }, h('tr', {}, h('th', {}, ''), h('th', {}, 'Ref'), h('th', {}, 'Current'), h('th', {}, 'Δ')));
    const rows = [['Path gain', r => r.metrics.omni?.path_gain_db, 'dB', 1, () => 'omni path gain of the selected paths'], ...METRICS];
    for (const [k, f, u, d, title] of rows) {
      const a = f(A), b = f(B);
      tb.append(h('tr', { title: title(A) + ' · Δ = current − reference' + (frameIdx(B) < 0 ? ' · the reference has no frame at this time' : '') },
        h('td', {}, k + (u ? ` (${u})` : '')), h('td', {}, fmt(b, d)), h('td', {}, fmt(a, d)), h('td', { class: 'd' }, (a != null && b != null && isFinite(a) && isFinite(b)) ? fmt(a - b, d) : '—')));
    }
    box.append(tb);
  }
  const cnt = A.counts.class, dt = diffuseText(A);
  box.append(h('div', { class: 'mcounts' }, ...CLASSES.map(c => h('span', { title: c === 'diffuse' && dt ? diffuseTip(A) : `${CLASS_NAME[c]}: ${cnt[c].sel} in the channel of ${cnt[c].all}` },
    h('i', { class: 'sw', style: { background: CLASS_COLOR[c] } }), CLASS_SHORT[c], h('b', {}, fmtInt(cnt[c].all)), c === 'diffuse' && dt ? h('small', { class: 'dim' }, ` (${dt})`) : null))));
  const sm = A.stored_metrics;
  if (sm && sm.path_gain_db !== undefined) {
    box.append(h('div', { class: 'note' }, `Stored for this link (run defaults, all paths): path gain ${fmt(sm.path_gain_db, 1)} dB, panel ${fmt(sm.panel_power_db, 1)} dB, eType II ${fmt(sm.et2_loss_db, 2)} dB.`));
  }
}

function selectionText(f, d) {
  const parts = [`mechanisms ${f.classes.map(c => CLASS_SHORT[c]).join(', ') || 'none'}`];
  if (f.depths) parts.push(`interactions ${[...f.depths].sort((a, b) => a - b).join(', ')}`);
  if (f.materials_off.length) parts.push(`without ${f.materials_off.map(matName).join(', ')}`);
  parts.push(`strongest ${fmtInt(d.n)} within ${d.rel_db === null ? 'any' : fmt(d.rel_db, 0) + ' dB'}`);
  if (f.prune_channel) parts.push('channel pruned');
  return parts.join(' · ');
}

// ------------------------------------------------------------------------------------------- paths & contribution
// One card for the selection of paths and what it contributes: each mechanism, interaction count and material appears
// once, with its power share (of the power basis chosen above), its path count and the toggle that includes it. How the
// selected paths are drawn is set in the display settings of the scene.
const kfmt = v => v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e4 ? Math.round(v / 1e3) + 'k' : v >= 1e3 ? (v / 1e3).toFixed(1) + 'k' : String(v);

export function renderContrib() {
  const A = S.resp.A, B = S.resp.B, basis = S.view.basis, box = $('contrib'), s = S.settings, p = A.paths;
  box.innerHTML = '';
  const sh = A.shares[basis], f = s.filters, cnt = A.counts;
  const shB = B && !B.shares[basis].empty ? B.shares[basis] : null;
  const notes = () => {
    const say = [];
    say.push(h('div', { class: 'note' }, `${fmtInt(p.n_drawn)} rays${p.n_points ? ` and ${fmtInt(p.n_points)} scatter points` : ''} drawn of ${fmtInt(p.n_drawable)} paths with stored points (${fmtInt(p.n_selected)} ${f.prune_channel ? 'in the channel' : 'selected'}); diffuse points are stored for the strongest paths of each link only.`));
    if (A.track) {
      const t = A.track, d = t.preview_distance_ms;
      say.push(h('div', { class: 'note' }, `Geometry from the preview at ${t.preview_tick} ms (${d === 0 ? 'this tick' : `${Math.abs(d)} ms ${d < 0 ? 'before' : 'after'} the tick`}): ${fmtInt(t.with_points)} of ${fmtInt(t.paths_per_ms)} paths of this instant have points; the rest are counted, not drawn.`));
    }
    if (p.basis_note) box.append(h('div', { class: 'note warn' }, 'Drawing ' + p.basis_note + '.'));
    box.append(more('drawn', `${fmtInt(p.n_drawn + p.n_points)} of ${fmtInt(p.n_selected)} paths drawn`, ...say));
    if (S.ref) {
      const l = currentLink(), a = effective(s, S.det.A, l), b = effective(S.ref.settings, S.det.B || S.det.A, l);
      if (!same(a.filters, b.filters) || !same(a.draw, b.draw))
        box.append(h('div', { class: 'note', style: { color: 'var(--accent)' } }, 'Reference selection: ' + selectionText(S.ref.settings.filters, S.ref.settings.draw) + '.'));
    }
  };
  if (sh.empty) { box.append(h('div', { class: 'note' }, 'This link has no power in this basis (no path, or every path left out).')); notes(); return; }
  if (A.diffuse_excluded) box.append(h('div', { class: 'note warn', title: `${A.misfit.why[0].toUpperCase()}${A.misfit.why.slice(1)}.` }, 'Without the diffuse paths: ', `${A.misfit.elements} of ${A.misfit.of} station elements do not fit them`, h('button', { class: 'btn-text sm', title: 'Give these elements the polarisation and orientation that were traced', onclick: fitAgain }, 'Fit again')));
  // mechanisms
  const stack = h('div', { class: 'stack' }, ...CLASSES.map(c => h('i', { class: f.classes.includes(c) ? '' : 'off', style: { flex: `${sh.class[c] || 0} 1 0`, background: CLASS_COLOR[c] }, title: `${CLASS_NAME[c]} ${pct(sh.class[c], 2)}` })));
  const list = h('div', { class: 'share-list' + (shB ? ' ab' : '') });
  if (shB) list.append(h('span'), h('span'), h('span'), h('span', { class: 'v hd' }, 'cur'), h('span', { class: 'v2 hd' }, 'ref'));
  const toggleClass = c => { f.classes = f.classes.includes(c) ? f.classes.filter(x => x !== c) : [...f.classes, c]; refresh(); };
  for (const c of CLASSES) {
    const off = !f.classes.includes(c);
    list.append(check(!off, () => toggleClass(c), `include ${CLASS_NAME[c].toLowerCase()} paths`), h('i', { class: 'sw', style: { background: CLASS_COLOR[c] } }),
      h('span', { class: off ? 'off' : '', title: c === 'diffuse' && diffuseText(A) ? diffuseTip(A) : `${CLASS_NAME[c]}: ${fmtInt(cnt.class[c].all)} paths, ${fmtInt(cnt.class[c].sel)} in the channel` }, CLASS_NAME[c],
        h('span', { class: 'cnt' }, kfmt(cnt.class[c].all) + (c === 'diffuse' && diffuseText(A) ? ` (${diffuseText(A)})` : ''))),
      h('span', { class: 'v' + (off ? ' off' : '') }, pct(sh.class[c], 1)), h('span', { class: 'v2', title: 'reference' }, shB ? pct(shB.class[c], 1) : ''));
  }
  const slant = A.resolved.power_basis.panel;
  box.append(h('div', { class: 'sub' }, h('span', { class: 'label' }, 'Mechanism'), h('span', { class: 'r mini', title: basis === 'panel' ? 'power of each path between the user port and the station port chosen under Ports' : 'isotropic antennas' },
    `${basis === 'panel' ? slant ? `ports ${A.resolved.port.user + 1} and ${A.resolved.port.station + 1}` : 'through the antennas' : 'omni'} · ${fmt(sh.total_db, 1)} dB total`)), stack, list);
  // interactions
  const dk = Object.keys(sh.depth).sort((a, b) => a - b);
  const mx = Math.max(...dk.map(k => sh.depth[k] || 0), 1e-9);
  const dOn = d => f.depths === null || f.depths === undefined || f.depths.includes(+d);
  const toggleDepth = k => { const all = dk.map(Number), cur = f.depths ?? all; f.depths = dOn(k) ? cur.filter(x => x !== +k) : [...cur, +k].sort((a, b) => a - b); if (f.depths.length === all.length) f.depths = null; refresh(); };
  box.append(h('div', { class: 'sub' }, h('span', { class: 'label' }, 'Interactions'), h('span', { class: 'r mini' }, 'tick to include')), h('div', { class: 'cols' }, ...dk.map(k => h('div', { class: 'c' + (dOn(k) ? '' : ' off'), title: `${k} interactions: ${pct(sh.depth[k], 2)} of the power, ${fmtInt(cnt.depth[k].all)} paths${shB ? ' · ref ' + pct(shB.depth[k], 2) : ''}` },
    h('span', {}, pct(sh.depth[k], 0)), h('i', { style: { height: Math.max(1, (sh.depth[k] || 0) / mx * 34) + 'px' } }), h('span', { class: 'ck' }, check(dOn(k), () => toggleDepth(k), `include paths with ${k} interactions`), k), h('span', { class: 'cnt' }, kfmt(cnt.depth[k].all))))));
  // materials
  const mats = Object.entries(sh.material).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const hb = h('div', { class: 'hbars' });
  const hbMore = h('div', { class: 'hbars' });
  for (const [k, [m, v]] of mats.entries()) {
    const off = f.materials_off.includes(m);
    (k < 5 || off ? hb : hbMore).append(check(!off, () => { f.materials_off = off ? f.materials_off.filter(x => x !== m) : [...f.materials_off, m]; refresh(); }, `include paths touching ${matName(m)}`),
      h('span', { class: 'k' + (off ? ' off' : ''), title: `${matName(m)}: ${fmtInt(cnt.material[m].all)} paths touch it` }, matName(m), h('span', { class: 'cnt' }, kfmt(cnt.material[m].all))), h('span', { class: 'bar' }, h('i', { style: { width: Math.max(0.5, v * 100) + '%', background: '#6f6f6c' } }),
      shB && shB.material[m] !== undefined && shB.material[m] !== null ? h('i', { class: 'b', style: { width: Math.max(0.5, shB.material[m] * 100) + '%' }, title: 'reference ' + pct(shB.material[m]) }) : null), h('span', { class: 'v' }, pct(v, 1)));
  }
  box.append(h('div', { class: 'sub' }, h('span', { class: 'label' }, 'Materials'), h('span', { class: 'r mini', title: 'Power of the paths touching each material. A path touching two counts in both, so the shares do not add up to one.' }, 'off removes every path touching it')), hb);
  if (hbMore.children.length) box.append(more('mats', `${hbMore.children.length / 4} weaker materials`, hbMore));
  box.append(h('div', { class: 'note' }, `The ${f.prune_channel ? 'channel (pruned selection)' : 'selection'} holds ${pct(sh.selected, 1)} of the ${basis === 'panel' ? 'panel' : 'omni'} power${shB ? ` (reference ${pct(shB.selected, 1)})` : ''}.`));
  notes();
}

// How the selected paths are drawn, in the display settings of the scene (the sliders button).
export function buildDrawControls() {
  const box = $('drawCtl'); if (!box) return;
  box.innerHTML = '';
  const s = S.settings; if (!s) return;
  const d = s.draw, f = s.filters;
  const row = (label, title, ...ctl) => h('div', { class: 'srow', title }, h('span', { class: 'label' }, label), ...ctl);
  const [nI, nV] = slider({ min: 1, max: 3000, value: Math.max(1, d.n), log: true, fmt: x => fmtInt(x), onChange: x => { d.n = x; refresh(); } });
  const [tI, tV] = slider({ min: -100, max: 0, step: 1, value: d.rel_db ?? -100, fmt: x => fmt(x, 0, ' dB'), onChange: x => { d.rel_db = x; refresh(); } });
  box.append(
    row('Strongest', 'Draw at most this many paths', nI, nV),
    row('Threshold', 'Draw paths within this many dB of the strongest', tI, tV),
    row('Colour', 'Rays by mechanism or by power', pillsEl([['class', 'Mechanism'], ['power', 'Power']], S.view.colorBy, x => { S.view.colorBy = x; scene.setOpts({ colorBy: x }); renderLegend(); }), h('span')),
    row('Diffuse as', 'Draw diffuse paths as rays or as their scatter point', pillsEl([['rays', 'Rays'], ['points', 'Points']], d.diffuse_points ? 'points' : 'rays', x => { d.diffuse_points = x === 'points'; refresh(); }), h('span')),
    row('Width by power', 'Widths share a total that grows with the number of drawn rays, by power, between a lower and an upper limit', toggle(S.view.widthByPower, x => { S.view.widthByPower = x; scene.setOpts({ widthByPower: x }); }), h('span')),
    row('Prune the channel too', 'Apply the strongest-N and threshold rule to every selected path (with or without stored points): the channel, metrics, spectra and shares then use those paths only', toggle(!!f.prune_channel, x => { f.prune_channel = x; refresh(); }), h('span')));
}

// ------------------------------------------------------------------------------------------- path detail
// What stands in the scene for a station or the user, in words.
function antennaTold({ of, name }) {
  const s = S.mode === 'export' ? exportAntennas() : S.settings;
  return antennaText(of === 'user' ? userAntenna(s, S.det.A) : stationAntenna(s, S.det.A, name));
}
export function sceneHover(hit, x, y) {
  if (!hit) { tip.hidden = true; return; }
  tip.innerHTML = ''; const where = ue => { const w = whereWords(S.det.A, ue); return w ? h('div', {}, w) : ''; };
  if (hit.kind === 'antenna') tip.append(h('div', { class: 't' }, hit.antenna.of === 'user' ? 'Antenna of the user' : `Antenna of station ${hit.antenna.name}`), h('div', { class: 'mono' }, antennaTold(hit.antenna)));
  else if (hit.kind === 'user' && S.mode === 'export') tip.append(h('div', { class: 't' }, `UE ${hit.link.ue}`), where(hit.link.ue), h('div', { class: 'mono' }, 'click: add or leave out its links'));
  else if (hit.kind === 'user' && isTrack()) {
    const l = hit.link;
    tip.append(h('div', { class: 't' }, `UE ${l.ue} · link ${l.id}`), where(l.ue), h('div', { class: 'mono' }, `station ${l.station} · tick ${S.tick} ms`));
  } else if (hit.kind === 'user') {
    const l = hit.link;
    tip.append(h('div', { class: 't' }, `Link ${l.id} · ${l.station}`), h('div', { class: 'mono' }, `${l.los == null ? '' : l.los ? 'LOS · ' : 'NLOS · '}${fmt(l.d2d_m, 1)} m${l.road == null ? '' : ` · road ${l.road}`} · ${fmt(l.stored.path_gain_db, 1)} dB`), where(l.ue));
  } else {
    const r = hit.ray, resp = S.resp[hit.which] || S.resp.A, basis = resp ? resp.paths.basis : 'panel';
    tip.append(h('div', { class: 't', style: { color: CLASS_COLOR[CLASSES[r.cls]] } }, `${CLASS_NAME[CLASSES[r.cls]]}${hit.which === 'B' ? ' · reference' : ''}`),
      h('div', { class: 'mono' }, seqText(r)),
      h('div', { class: 'mono' }, `${fmt(r.tau_ns, 1)} ns · ${fmt(r.rel_db, 1)} dB rel · ${fmt(basis === 'panel' ? r.p_panel_db : r.p_omni_db, 1)} dB ${basis}`));
  }
  tip.hidden = false;
  const tw = tip.offsetWidth;
  tip.style.left = Math.min(window.innerWidth - tw - 8, x + 14) + 'px'; tip.style.top = (y + 14) + 'px';
}

export function renderDetail() {
  const card = $('detailCard'), p = S.pinned;
  card.hidden = !p;
  if (!p) return;
  const r = p.ray, box = $('detail');
  $('detailHead').textContent = `${p.which === 'B' ? 'ref · ' : ''}pass ${r.pass} · #${r.i}`;
  box.innerHTML = '';
  const nodes = [h('span', { class: 'node' }, h('b', {}, 'BS'))];
  r.types.forEach((t, i) => { nodes.push(h('span', { class: 'arr' }, '→'), h('span', { class: 'node' }, h('b', {}, TYPE_NAME[t] || t), h('small', {}, r.materials[i] ? matName(r.materials[i]) : 'object ' + r.objects[i]))); });
  nodes.push(h('span', { class: 'arr' }, '→'), h('span', { class: 'node' }, h('b', {}, 'UE')));
  const resp = S.resp[p.which] || S.resp.A;
  const tau0 = resp.spectra.delay.tau0_ns;
  const rows = [['Class', CLASS_NAME[CLASSES[r.cls]]], ['Delay', `${fmt(r.tau_ns, 2)} ns (excess ${fmt(r.tau_ns - tau0, 2)})`],
    ['Power, panel', `${fmt(r.p_panel_db, 1)} dB`], ['Power, omni', `${fmt(r.p_omni_db, 1)} dB`], ['Rel. strongest', `${fmt(r.rel_db, 1)} dB (${resp.paths.basis})`],
    ['Departure', `az ${fmt(r.aod[0], 1)}°, el ${fmt(r.aod[1], 1)}°`], ['Arrival', `az ${fmt(r.aoa[0], 1)}°, el ${fmt(r.aoa[1], 1)}°`],
    ['Doppler', r.fd_hz === null ? 'not stored for diffuse previews' : `${fmt(r.fd_hz, 2)} Hz`]];
  box.append(h('div', { class: 'seq' }, ...nodes), h('div', { class: 'kv' }, ...rows.flatMap(([k, v]) => [h('span', { class: 'k' }, k), h('span', { class: 'v mono' }, v)])));
}

export function renderLegend() {
  const box = $('legend'); box.innerHTML = '';
  const lg = h('div', { class: 'legend' });
  if (S.view.colorBy === 'class') for (const c of CLASSES) lg.append(h('div', { class: 'li' }, h('i', { class: 'ln', style: { background: CLASS_COLOR[c] } }), CLASS_NAME[c]));
  else {
    const rel = drawnRelMin(S.resp.A);
    lg.append(h('div', {}, 'power relative to the strongest'), h('i', { class: 'bar', style: { background: cssGradient(seqStops().slice(2)) } }), h('div', { class: 'ends' }, h('span', {}, fmt(rel, 0) + ' dB'), h('span', {}, '0 dB')));
  }
  box.append(lg);
}

export function buildLayers() {
  const box = $('layers');
  const opt = (label, key, def) => h('div', { class: 'trow' }, label, toggle(def, v => {
    scene.setOpts({ [key]: v });
    if (key === 'showBeam' || key === 'showOther') {
      const l = currentLink();
      scene.setStations('A', stationsWith(S.settings, S.det.A), l.station, S.resp.A && S.resp.A.resolved, wavelengthOf(S.det.A));
      if (S.resp.B) scene.setStations('B', stationsWith(S.ref.settings, S.det.B), S.resp.B.link.station, S.resp.B.resolved);
      drawPolarScene();
    }
  }));
  const crowns = opt('Tree crowns', 'showCrowns', true); crowns.id = 'crownsRow'; crowns.hidden = true;          // for a run that counted them (run.js)
  box.append(h('div', { class: 'label', style: { marginBottom: '4px' } }, 'Layers'), opt('All users', 'showUsers', true), opt('Gain of the antennas', 'showBeam', true), opt('Other stations', 'showOther', true), crowns);
}
