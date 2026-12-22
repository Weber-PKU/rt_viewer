// Save view: the scene and the charts as images, the numbers as JSON and CSV.
import { CLASSES, download } from './util.js';
import { color } from './theme.js';
import { runs, S, scene, seqText } from './state.js';
import { realOn, realView } from './shape.js';

// Names and contents follow the responses on screen, not the selection that may already have moved on.
const base = id => (id || 'run').split('/').pop();
export const stem = () => { const A = S.resp.A; return A ? `${base(A.run)}_link${A.link.id}${A.track ? '_t' + A.track.tick : ''}${S.resp.B ? '_vs_ref_' + base(S.resp.B.run) : ''}` : 'rt_viewer'; };
export function exportScene() { download(stem() + '_scene.png', realOn() ? realView().screenshot() : scene.screenshot()); }
export function exportCharts() {
  const cards = [...document.querySelectorAll('#charts .chart:not([hidden])')];
  if (!cards.length) return;
  const W = 4, cw = cards[0].clientWidth, ch = cards[0].clientHeight, dpr = window.devicePixelRatio || 1;
  const out = document.createElement('canvas'); out.width = W * cw * dpr; out.height = Math.ceil(cards.length / W) * ch * dpr;
  const ctx = out.getContext('2d'); ctx.fillStyle = color.surface; ctx.fillRect(0, 0, out.width, out.height); ctx.scale(dpr, dpr);
  cards.forEach((card, i) => {
    const x0 = (i % W) * cw, y0 = Math.floor(i / W) * ch, rc = card.getBoundingClientRect();
    ctx.font = '500 10px Inter, sans-serif'; ctx.fillStyle = color['ink-2']; ctx.fillText(card.querySelector('.label').textContent.toUpperCase(), x0 + 10, y0 + 18);
    ctx.font = '10px "JetBrains Mono", monospace'; ctx.fillStyle = color['ink-3']; ctx.fillText(card.querySelector('.sub-title').textContent, x0 + 10, y0 + 32);
    for (const cv of card.querySelectorAll('canvas')) { const r = cv.getBoundingClientRect(); ctx.drawImage(cv, x0 + r.left - rc.left, y0 + r.top - rc.top, r.width, r.height); }
  });
  download(stem() + '_views.png', out.toDataURL('image/png'));
}

function strip(r) {
  if (!r) return null;
  const o = {};
  for (const [k, v] of Object.entries(r)) if (!k.startsWith('_')) o[k] = v;
  o.spectra = {};
  for (const [k, sp] of Object.entries(r.spectra)) o.spectra[k] = { label: sp.label, edges: sp.edges, bins: sp.bins, classes: CLASSES, panel: Array.from(sp._panel), omni: Array.from(sp._omni), ...(sp.overflow ? { overflow: sp.overflow, tau0_ns: sp.tau0_ns } : {}) };
  o.note = 'Arrays in {dtype, shape, b64}: little-endian float32, complex values as trailing [re, im]. channel.H [frames, PRBs, ports] at channel.frame_times_s; channel.tf [times, PRBs]; H0 [RBGs, ports] at t = 0.';
  return o;
}

export function exportJson() {
  if (!S.resp.A) return;
  const data = { exported: new Date().toISOString(), current: strip(S.resp.A), reference: strip(S.resp.B) };
  download(stem() + '.json', new Blob([JSON.stringify(data)], { type: 'application/json' }));
}

// CSV: every row names its side (current or reference), run and link; the settings of each side head the file.
export function exportCsv() {
  const A = S.resp.A; if (!A) return;
  const q = v => v === null || v === undefined ? '' : typeof v === 'string' ? '"' + v.replace(/"/g, '""') + '"' : String(v);
  const line = a => a.map(q).join(',');
  const sides = runs().map(([k, r]) => [k === 'Ref' ? 'reference' : 'current', r]);
  const out = ['# settings', line(['side', 'run', 'link', 'settings_json'])];
  for (const [side, r] of sides) out.push(line([side, r.run, r.link.id, JSON.stringify(r.settings)]));
  out.push('', '# drawn paths', line(['side', 'run', 'link', 'pass', 'index', 'class', 'interactions', 'sequence', 'tau_ns', 'p_panel_db', 'p_omni_db', 'rel_db', 'aod_az_deg', 'aod_el_deg', 'aoa_az_deg', 'aoa_el_deg', 'doppler_hz']));
  for (const [side, r] of sides) for (const p of r.paths.rays) out.push(line([side, r.run, r.link.id, p.pass, p.i, CLASSES[p.cls], p.depth, seqText(p), p.tau_ns, p.p_panel_db, p.p_omni_db, p.rel_db, ...p.aod, ...p.aoa, p.fd_hz]));
  out.push('', '# panel metrics per frame', line(['side', 'run', 'link', 't_ms', 'panel_power_db', 'snr_db', 'et2_loss_db', 'spatial_pr']));
  for (const [side, r] of sides) r.resolved.times_s.forEach((t, i) => out.push(line([side, r.run, r.link.id, t * 1e3, ...['panel_power_db', 'snr_db', 'et2_loss_db', 'spatial_pr'].map(m => (r.metrics.panel[m] || [])[i])])));
  out.push('', '# omni metrics of the selection', line(['side', 'run', 'link', 'metric', 'value']));
  for (const [side, r] of sides) for (const [m, v] of Object.entries(r.metrics.omni || {})) out.push(line([side, r.run, r.link.id, m, v]));
  download(stem() + '.csv', new Blob([out.join('\n')], { type: 'text/csv' }));
}
