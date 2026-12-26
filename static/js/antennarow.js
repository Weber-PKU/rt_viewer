// The present antenna of the stations or of the users as a row that opens the designer, for Parameters and Export.
import { h } from './util.js';
import { S, curStation, stationAntenna, userAntenna } from './state.js';
import { antennaText } from './antenna.js';
import { exportAntennas } from './exportview.js';
import { markDraft, openDesigner } from './designer.js';

const ICON = '<svg viewBox="0 0 16 16"><path d="M8 14V6.6M5.2 14h5.6M5.4 7.6a3.4 3.4 0 0 1 0-5M10.6 2.6a3.4 3.4 0 0 1 0 5M3.4 9.2a6 6 0 0 1 0-8.2M12.6 1a6 6 0 0 1 0 8.2" fill="none" stroke="currentColor" stroke-width="1.1"/><circle cx="8" cy="5.1" r="1.3" fill="currentColor"/></svg>';
export function antennaButton(of) {
  const exp = S.mode === 'export', s = exp ? exportAntennas() : S.settings, st = curStation(), own = Object.keys(s.stations || {}), a = of === 'user' ? userAntenna(s, S.det.A) : stationAntenna(s, S.det.A, exp ? null : st.name);
  const more = of === 'station' && own.length ? exp ? `, own at ${own.join(', ')}` : own.includes(st.name) ? ', its own' : '' : '', text = antennaText(a) + more;
  const row = h('button', { class: 'an-open', 'data-of': of, title: `${text}\nOpen the antenna designer`, onclick: () => openDesigner(of, exp || of === 'user' || !own.includes(st.name) ? null : st.name) }, h('i', { html: ICON }), h('span', { class: 'an-text' }, text), h('span', { class: 'an-draft', title: 'The designer holds a draft that is not applied' }, 'draft'));
  markDraft(row); return row;
}
export const antennaRow = of => h('div', { class: 'an-row' }, antennaButton(of));
