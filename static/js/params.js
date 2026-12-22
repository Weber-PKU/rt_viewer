// The Parameters card: antennas, motion, frequency grid, noise, ports.
import { $, fmt, h } from './util.js';
import { numInput, pillsEl, prow, selectEl, slider, toggle } from './controls.js';
import { currentLink, curStation, effective, isTrack, S, same, twoSlants } from './state.js';
import { refreshSoon } from './request.js';
import { polarNow } from './polarview.js';

// Keeps the ports within the panel and the slants that exist.
function clampPorts() {
  const s = S.settings, st = curStation(), p = st.panel || S.det.A.system.panel, ue = S.det.A.system.ue;
  const M = (s.bs.num_rows ?? p.num_rows) * (s.bs.num_cols ?? p.num_cols);
  s.port.m = Math.min(s.port.m, M - 1);
  if (!twoSlants(s.ue.polarization ?? ue.polarization)) s.port.q = 0;
  if (!twoSlants(s.bs.polarization ?? p.polarization)) s.port.s = 0;
}

export function buildParams() {
  const s = S.settings, box = $('params'), d = S.det.A;
  const st = curStation();
  const panel = st.panel || d.system.panel, ue = d.system.ue;
  const wasOpen = box.children.length ? new Set([...box.querySelectorAll('.pgroup:not(.closed)')].map(g => g.dataset.key)) : null;
  const scroll = $('left').scrollTop;
  requestAnimationFrame(() => { $('left').scrollTop = scroll; });
  clampPorts();
  box.innerHTML = '';
  const changed = () => { renderParamSummaries(); polarNow(); refreshSoon(); };
  const rebuilt = () => { clampPorts(); buildParams(); polarNow(); refreshSoon(); };     // the Ports group depends on these
  const group = (key, title, body, closed = true) => {
    if (wasOpen) closed = !wasOpen.has(key);                 // keep the groups as the user left them
    const g = h('div', { class: 'pgroup' + (closed ? ' closed' : ''), 'data-key': key },
      h('div', { class: 'pgroup-head' }, h('span', { class: 'label' }, title), h('span', { class: 'sum', id: 'sum-' + key })),
      h('div', { class: 'pgroup-body' }, ...body));
    g.firstChild.onclick = () => g.classList.toggle('closed');
    box.append(g);
  };
  const v = (o, k, dflt) => o[k] ?? dflt;
  // base station
  const ortBox = h('div', {});
  const drawOrt = () => {
    ortBox.innerHTML = '';
    if (!s.bs.orientation_deg) return;
    const tr = curStation().orientation.map(r => r * 180 / Math.PI);
    const names = [['Azimuth', 0, -180, 180], ['Downtilt', 1, -30, 60], ['Roll', 2, -90, 90]];
    for (const [n, i, lo, hi] of names) {
      const [inp, val] = slider({ min: lo, max: hi, step: 0.5, value: s.bs.orientation_deg[i], snap: [tr[i]], fmt: x => fmt(x, 1, '°'), onInput: x => { s.bs.orientation_deg[i] = x; polarNow(); }, onChange: changed });
      ortBox.append(prow(n, inp, val));
    }
    ortBox.append(h('div', { class: 'note' }, 'The sliders snap to the traced angles, where the diffuse pass holds.'));
  };
  group('bs', `Base station ${st.name}`, [
    prow('Panel', numInput(v(s.bs, 'num_rows', panel.num_rows), { min: 1, max: 16, onChange: x => { s.bs.num_rows = x; rebuilt(); } }), h('span', { class: 'mini' }, '×'),
      numInput(v(s.bs, 'num_cols', panel.num_cols), { min: 1, max: 32, onChange: x => { s.bs.num_cols = x; rebuilt(); } })),
    prow('Spacing λ', numInput(v(s.bs, 'vertical_spacing', panel.vertical_spacing), { min: 0.1, max: 4, step: 0.05, onChange: x => { s.bs.vertical_spacing = x; changed(); } }), h('span', { class: 'mini' }, 'v  h'),
      numInput(v(s.bs, 'horizontal_spacing', panel.horizontal_spacing), { min: 0.1, max: 4, step: 0.05, onChange: x => { s.bs.horizontal_spacing = x; changed(); } })),
    prow('Element', selectEl([['tr38901', '38.901 sector'], ['iso', 'isotropic'], ['dipole', 'short dipole'], ['hw_dipole', 'half-wave dipole']], v(s.bs, 'pattern', panel.pattern), x => { s.bs.pattern = x === panel.pattern ? null : x; changed(); })),
    prow('Polarisation', pillsEl([['V', 'V'], ['H', 'H'], ['VH', 'VH'], ['cross', '±45']], v(s.bs, 'polarization', panel.polarization), x => { s.bs.polarization = x === panel.polarization ? null : x; rebuilt(); })),
    h('div', { class: 'trow' }, 'Override orientation', toggle(!!s.bs.orientation_deg, on => {
      s.bs.orientation_deg = on ? curStation().orientation.map(r => r * 180 / Math.PI) : null; drawOrt(); changed();   // exact angles: the diffuse pass stays valid until a slider moves
    })), ortBox,
  ], false);
  drawOrt();
  // user
  const ueBox = h('div', {});
  const drawUe = () => {
    ueBox.innerHTML = '';
    if (!s.ue.orientation_deg) return;
    for (const [n, i] of [['Yaw', 0], ['Pitch', 1], ['Roll', 2]]) {
      const [inp, val] = slider({ min: -180, max: 180, step: 1, value: s.ue.orientation_deg[i], fmt: x => fmt(x, 0, '°'), onInput: x => { s.ue.orientation_deg[i] = x; polarNow(); }, onChange: changed });
      ueBox.append(prow(n, inp, val));
    }
  };
  group('ue', 'User', [
    ...(isTrack() ? [h('div', { class: 'note', style: { marginTop: 0 } }, 'Position, orientation and speed come from the world at the current tick.')] : []),
    prow('Element', selectEl([['iso', 'isotropic'], ['dipole', 'short dipole'], ['hw_dipole', 'half-wave dipole'], ['tr38901', '38.901 sector']], v(s.ue, 'pattern', ue.pattern), x => { s.ue.pattern = x === ue.pattern ? null : x; changed(); })),
    prow('Polarisation', pillsEl([['V', 'V'], ['H', 'H'], ['VH', 'VH'], ['cross', '±45']], v(s.ue, 'polarization', ue.polarization), x => { s.ue.polarization = x === ue.polarization ? null : x; rebuilt(); })),
    h('div', { class: 'trow' }, 'Override orientation', toggle(!!s.ue.orientation_deg, on => {
      const l = currentLink(); s.ue.orientation_deg = on ? (l.ue_orientation || [0, 0, 0]).map(r => Math.round(r * 180 / Math.PI)) : null; drawUe(); changed();
    })), ueBox,
  ]);
  drawUe();
  // motion
  const [spI, spV] = slider({ min: 0, max: 120, step: 0.5, value: s.motion.speed_kmh, fmt: x => fmt(x, 1, ' km/h'), onChange: x => { s.motion.speed_kmh = x; changed(); } });
  const [hdI, hdV] = slider({ min: -180, max: 180, step: 1, value: s.motion.heading_deg, fmt: x => fmt(x, 0, '°'), onChange: x => { s.motion.heading_deg = x; changed(); } });
  if (!isTrack()) group('motion', 'Motion', [prow('Speed', spI, spV), prow('Heading', hdI, hdV), h('div', { class: 'note' }, 'Heading 0° is +x (east), 90° is +y.')]);
  // frequency
  group('freq', 'Frequency grid', [
    prow('Carrier', h('span', { class: 'val mono', style: { width: 'auto' } }, `${fmt(d.summary.frequency_hz / 1e9, 2)} GHz (the run's)`)),
    prow('PRBs', pillsEl([[25, '25'], [52, '52'], [106, '106'], [133, '133'], [273, '273']], v(s.freq, 'num_prb', d.system.num_prb), x => { s.freq.num_prb = +x; changed(); })),
    prow('SCS kHz', pillsEl([[15, '15'], [30, '30'], [60, '60']], v(s.freq, 'scs_khz', d.system.scs_hz / 1e3), x => { s.freq.scs_khz = +x; changed(); })),
    prow('RBG size', pillsEl([[2, '2'], [4, '4'], [8, '8'], [16, '16']], v(s.freq, 'rbg_size', d.system.rbg_size), x => { s.freq.rbg_size = +x; changed(); })),
  ]);
  // time
  const [tsI, tsV] = slider({ min: 10, max: 2000, step: 10, value: s.time.span_ms, fmt: x => fmt(x, 0, ' ms'), onChange: x => { s.time.span_ms = x; changed(); }, log: true });
  if (!isTrack()) group('time', 'Frames', [prow('Span', tsI, tsV),
    prow('Step', pillsEl([[0.5, '0.5'], [1, '1'], [2, '2'], [5, '5'], [10, '10 ms']], s.time.step_ms, x => { s.time.step_ms = +x; changed(); })),
    prow('Phase ref.', pillsEl([['absolute', 'absolute'], ['los', 'LOS delay']], s.tau_ref, x => { s.tau_ref = x; changed(); }, 'pills sm')),
    h('div', { class: 'note' }, 'One reference delay per link, kept over all frames: absolute (as H.npy) or the line-of-sight distance / c. At most 2001 frames: a longer span gets a coarser step.')]);
  // noise
  const nz = s.noise;
  const mk = (k, lo, hi, st_, u) => { const [i_, v_] = slider({ min: lo, max: hi, step: st_, value: nz[k], fmt: x => fmt(x, 0, u), onChange: x => { nz[k] = x; changed(); } }); return [i_, v_]; };
  group('noise', 'Noise model', [prow('Tx power', ...mk('p_tot_dbm', 0, 46, 1, ' dBm')), prow('Noise fig.', ...mk('nf_db', 0, 15, 0.5, ' dB')),
    prow('Interference', ...mk('iot_db', 0, 30, 1, ' dB')), h('div', { class: 'note' }, '−174 dBm/Hz over the PRB bandwidth. Interference is one fixed allowance here, not computed from other cells.')]);
  // ports
  const Q = s.ue.polarization || ue.polarization, Sx = s.bs.polarization || panel.polarization;
  const M = (s.bs.num_rows || panel.num_rows) * (s.bs.num_cols || panel.num_cols);
  const portBody = [prow('Element', ...slider({ min: 1, max: Math.max(M, 2), step: 1, value: s.port.m + 1, fmt: x => '#' + x, onChange: x => { s.port.m = Math.min(x, M) - 1; changed(); } }))];
  if (twoSlants(Q)) portBody.push(prow('UE slant', pillsEl([[0, '1'], [1, '2']], s.port.q, x => { s.port.q = +x; changed(); })));
  if (twoSlants(Sx)) portBody.push(prow('BS slant', pillsEl([[0, '1'], [1, '2']], s.port.s, x => { s.port.s = +x; changed(); })));
  portBody.push(h('div', { class: 'note' }, 'The element shown in time × frequency; the slant pair of the antenna views, panel power, eType II loss and path powers. The SNR uses every port.'));
  group('port', 'Ports', portBody);
  renderParamSummaries();
}

export function renderParamSummaries() {
  const s = S.settings, d = S.det.A; if (!d || !s) return;
  const l = currentLink() || d.links[0], st = curStation(), p = st.panel || d.system.panel;
  const cur = effective(s, d, l), dfl = effective(S.defaults, d, l);
  const ref = S.ref ? effective(S.ref.settings, S.det.B || d, l) : null;
  const groups = { bs: ['bs'], ue: ['ue'], motion: ['motion'], freq: ['freq'], time: ['time'], noise: ['noise'], port: ['port'] };
  const set = (k, txt) => {
    const e = $('sum-' + k); if (!e) return;
    e.textContent = txt; e.classList.toggle('mod', groups[k].some(g => !same(cur[g], dfl[g])));
    if (ref && groups[k].some(g => !same(cur[g], ref[g]))) e.append(h('span', { class: 'neq', title: 'differs from the reference' }, '≠ ref'));
  };
  const b = s.bs;
  set('bs', `${b.num_rows ?? p.num_rows}×${b.num_cols ?? p.num_cols} · ${b.pattern ?? p.pattern} · ${b.polarization ?? p.polarization}${cur.bs[6] ? ' · rotated' : ''}`);
  set('ue', `${s.ue.pattern ?? d.system.ue.pattern} · ${s.ue.polarization ?? d.system.ue.polarization} · ${s.ue.orientation_deg ? 'fixed' : 'as traced'}`);
  set('motion', `${fmt(s.motion.speed_kmh, 1)} km/h · ${fmt(s.motion.heading_deg, 0)}°`);
  set('freq', `${cur.freq[0]} PRB · ${cur.freq[1]} kHz · RBG ${cur.freq[2]}`);
  set('time', `${fmt(s.time.span_ms, 0)} ms / ${s.time.step_ms} ms`);
  set('noise', `${s.noise.p_tot_dbm} dBm · NF ${s.noise.nf_db} · IoT ${s.noise.iot_db}`);
  set('port', `element ${cur.port[2] + 1}${twoSlants(cur.ue[1]) || twoSlants(cur.bs[5]) ? ` · slants ${cur.port[0] + 1}/${cur.port[1] + 1}` : ''}`);
}
