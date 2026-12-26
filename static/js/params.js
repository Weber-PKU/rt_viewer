// The Parameters card: antennas, motion, frequency grid, noise, ports.
import { $, fmt, h } from './util.js';
import { pillsEl, prow, slider, toggle } from './controls.js';
import { currentLink, curStation, effective, isTrack, S, same, stationAntenna, userAntenna } from './state.js';
import { antennaText, feedNames, model } from './antenna.js';
import { antennaRow } from './antennarow.js';
import { farEl, syncDesigner } from './designer.js';
import { refreshSoon } from './request.js';
import { polarNow } from './polarview.js';

// The two antennas as they stand, as models (antenna.js), with the ports kept within them.
function antennasOf() {
  const s = S.settings, d = S.det.A, of = a => ({ antenna: a, ...model(a, 1) }), station = of(stationAntenna(s, d, curStation().name)), user = of(userAntenna(s, d));
  s.port.user = Math.min(s.port.user, user.numPorts - 1); s.port.station = Math.min(s.port.station, station.numPorts - 1);
  return { station, user };
}

export function buildParams() {
  const s = S.settings, box = $('params'), d = S.det.A;
  const st = curStation();
  const wasOpen = box.children.length ? new Set([...box.querySelectorAll('.pgroup:not(.closed)')].map(g => g.dataset.key)) : null;
  const scroll = $('left').scrollTop;
  requestAnimationFrame(() => { $('left').scrollTop = scroll; });
  const { station, user } = antennasOf(), own = s.stations[st.name], turned = own || s.bs;       // whose orientation the sliders turn
  box.innerHTML = '';
  const changed = () => { renderParamSummaries(); polarNow(); syncDesigner(); refreshSoon(); };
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
    if (!turned.orientation_deg) return;
    const tr = curStation().orientation.map(r => r * 180 / Math.PI);
    const names = [['Azimuth', 0, -180, 180], ['Downtilt', 1, -30, 60], ['Roll', 2, -90, 90]];
    for (const [n, i, lo, hi] of names) {
      const [inp, val] = slider({ min: lo, max: hi, step: 0.5, value: turned.orientation_deg[i], snap: [tr[i]], fmt: x => fmt(x, 1, '°'), onInput: x => { turned.orientation_deg[i] = x; polarNow(); syncDesigner(); }, onChange: changed });
      ortBox.append(prow(n, inp, val));
    }
    ortBox.append(h('div', { class: 'note' }, 'The sliders snap to the traced angles, where the diffuse pass holds.'));
  };
  group('bs', `Base station ${st.name}`, [
    antennaRow('station'), h('div', { id: 'farStation' }),
    h('div', { class: 'trow' }, 'Override orientation', toggle(!!turned.orientation_deg, on => {
      turned.orientation_deg = on ? curStation().orientation.map(r => r * 180 / Math.PI) : null; drawOrt(); changed();   // exact angles: the diffuse pass stays valid until a slider moves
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
    antennaRow('user'), h('div', { id: 'farUser' }),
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
  const pick = (key, m, name) => {
    const n = m.numPorts;
    return n === 1 ? null : prow(name, ...slider({ min: 1, max: n, step: 1, value: s.port[key] + 1, fmt: x => `${x}${m.feeds.length > 1 ? ` ${feedNames(m.antenna)[x > m.feeds[0] ? 1 : 0]}` : ''}`, onChange: x => { s.port[key] = x - 1; changed(); } }));
  };
  const portBody = [pick('user', user, 'User'), pick('station', station, 'Station'), h('div', { class: 'note' }, 'The pair of time × frequency and of the path powers. The antenna views, panel power and eType II loss take every station port of the same polarisation. The SNR uses all ports.')].filter(Boolean);
  group('port', 'Ports', portBody);
  renderFar(); syncDesigner();
  renderParamSummaries();
}

// Whether the antennas are small enough for the paths of this link, one line under each.
export function renderFar() {
  if (!$('farStation') || !S.det.A) return;
  const st = curStation().name;
  $('farStation').replaceChildren(farEl(stationAntenna(S.settings, S.det.A, st), 'station', st, true)); $('farUser').replaceChildren(farEl(userAntenna(S.settings, S.det.A), 'user', null, true));
}

export function renderParamSummaries() {
  const s = S.settings, d = S.det.A; if (!d || !s) return;
  const l = currentLink() || d.links[0], short = a => antennaText(a).split(', ').slice(0, -1).join(' · ');
  const cur = effective(s, d, l), dfl = effective(S.defaults, d, l);
  const ref = S.ref ? effective(S.ref.settings, S.det.B || d, l) : null;
  const groups = { bs: ['bs', 'stations'], ue: ['ue'], motion: ['motion'], freq: ['freq'], time: ['time'], noise: ['noise'], port: ['port'] };
  const set = (k, txt) => {
    const e = $('sum-' + k); if (!e) return;
    e.textContent = txt; e.classList.toggle('mod', groups[k].some(g => !same(cur[g], dfl[g])));
    if (ref && groups[k].some(g => !same(cur[g], ref[g]))) e.append(h('span', { class: 'neq', title: 'differs from the reference' }, '≠ ref'));
  };
  set('bs', short(cur.bs[0]) + (cur.bs[1] ? ' · rotated' : ''));
  set('ue', short(cur.ue[0]) + (s.ue.orientation_deg ? ' · fixed' : ''));
  set('motion', `${fmt(s.motion.speed_kmh, 1)} km/h · ${fmt(s.motion.heading_deg, 0)}°`);
  set('freq', `${cur.freq[0]} PRB · ${cur.freq[1]} kHz · RBG ${cur.freq[2]}`);
  set('time', `${fmt(s.time.span_ms, 0)} ms / ${s.time.step_ms} ms`);
  set('noise', `${s.noise.p_tot_dbm} dBm · NF ${s.noise.nf_db} · IoT ${s.noise.iot_db}`);
  set('port', `${cur.port[0] + 1} · ${cur.port[1] + 1}`);
}
