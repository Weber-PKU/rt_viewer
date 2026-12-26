// Canvas charts: heatmaps and line charts with axes, colour bars and a hover read-out.
import { niceTicks, fmt, esc } from './util.js';
import { color, cyc, CYC_STOPS, paint, seq, seqStops } from './theme.js';

const MONO = '"JetBrains Mono", ui-monospace, Consolas, monospace';
const SANS = 'Inter, system-ui, sans-serif';

export function setup(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(10, canvas.clientWidth), hgt = Math.max(10, canvas.clientHeight);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hgt * dpr)) {
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(hgt * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, hgt);
  ctx.fillStyle = color.surface; ctx.fillRect(0, 0, w, hgt);
  return { ctx, w, h: hgt };
}

function title(ctx, box, text) {
  ctx.font = `500 9px ${SANS}`; ctx.fillStyle = color['ink-2']; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  if ('letterSpacing' in ctx) ctx.letterSpacing = '1.2px';
  ctx.fillText(text.toUpperCase(), box.x + box.w / 2, box.y - 5);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
}

// An empty plot: the title (if any) and a short reason in the middle.
export function empty(canvas, text, o = {}) {
  const { ctx, w, h } = setup(canvas);
  const box = { x: 8, y: o.title ? 17 : 6, w: w - 16, h: h - (o.title ? 17 : 6) - 8 };
  if (o.title) title(ctx, box, o.title);
  ctx.strokeStyle = color.grid; ctx.setLineDash([3, 3]); ctx.strokeRect(box.x + 0.5, box.y + 0.5, box.w - 1, box.h - 1); ctx.setLineDash([]);
  ctx.font = `11px ${SANS}`; ctx.fillStyle = color['ink-3']; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, box.x + box.w / 2, box.y + box.h / 2);
  canvas._hover = null;
}

function axes(ctx, box, xr, yr, o) {
  const { x, y, w, h } = box;
  ctx.font = `9.5px ${MONO}`; ctx.fillStyle = color['ink-3']; ctx.strokeStyle = color.grid; ctx.lineWidth = 1;
  const xt = o.xticks || niceTicks(xr[0], xr[1], Math.max(2, Math.floor(w / 58)));
  const yt = o.yticks || niceTicks(yr[0], yr[1], Math.max(2, Math.floor(h / 30)));
  const X = v => x + (v - xr[0]) / (xr[1] - xr[0]) * w;
  const Y = v => y + h - (v - yr[0]) / (yr[1] - yr[0]) * h;
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (const v of xt) { const px = X(v); if (px < x - 0.5 || px > x + w + 0.5) continue; if (o.grid) { ctx.beginPath(); ctx.moveTo(px + 0.5, y); ctx.lineTo(px + 0.5, y + h); ctx.stroke(); } ctx.fillText(o.xfmt ? o.xfmt(v) : fmtTick(v), px, y + h + 3); }
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (const v of yt) { const py = Y(v); if (py < y - 0.5 || py > y + h + 0.5) continue; if (o.grid) { ctx.beginPath(); ctx.moveTo(x, py + 0.5); ctx.lineTo(x + w, py + 0.5); ctx.stroke(); } ctx.fillText(o.yfmt ? o.yfmt(v) : fmtTick(v), x - 4, py); }
  ctx.strokeStyle = color.axis; ctx.beginPath(); ctx.moveTo(x, y + h + 0.5); ctx.lineTo(x + w, y + h + 0.5); ctx.stroke();
  ctx.font = `9.5px ${SANS}`; ctx.fillStyle = color['ink-3'];
  if (o.xlabel) { ctx.textAlign = 'right'; ctx.textBaseline = 'bottom'; ctx.fillText(o.xlabel, x + w, y + h + 25); }
  if (o.ylabel) { ctx.save(); ctx.translate(x - 40, y); ctx.rotate(-Math.PI / 2); ctx.textAlign = 'right'; ctx.textBaseline = 'top'; ctx.fillText(o.ylabel, 0, 0); ctx.restore(); }
  return { X, Y };
}
const fmtTick = v => { const a = Math.abs(v); const s = a >= 1000 ? v.toFixed(0) : a >= 10 ? (+v.toFixed(1)).toString() : (+v.toFixed(2)).toString(); return s.replace('-', '−'); };

// ------------------------------------------------------------------------------------------- heatmap
// data: Float32Array rows*cols (row-major, row 0 drawn at the top unless o.originLower)
export function heatmap(canvas, d, o = {}) {
  const { ctx, w, h } = setup(canvas);
  const cb = o.cbar !== false ? 34 : 0;
  const ml = o.ml ?? 42, top = o.title ? 17 : 6;
  const box = { x: ml, y: top, w: w - ml - 8 - cb, h: h - top - 26 };
  if (box.w < 10 || box.h < 10) return;
  if (o.title) title(ctx, box, o.title);
  const { rows, cols } = d;
  let vmin = o.vmin, vmax = o.vmax;                         // paired charts pass both, so equal values get equal colours
  if (vmin === undefined || vmax === undefined) {
    let mx = -Infinity; for (const v of d.data) if (isFinite(v) && v > mx) mx = v;
    vmax = vmax ?? mx; vmin = vmin ?? (vmax - (o.range ?? 30));
  }
  if (!(vmax > vmin)) vmin = vmax - 1;
  const cm = o.cmap === 'cyc' ? cyc : seq;
  // Cells are painted per device pixel and written with putImageData: scaling a small bitmap with drawImage lets the
  // GPU sample it on two triangles at fractional coordinates, which shows as a diagonal seam and uneven cell edges.
  const dpr = window.devicePixelRatio || 1;
  const X0 = Math.round(box.x * dpr), Y0 = Math.round(box.y * dpr);
  const W = Math.round((box.x + box.w) * dpr) - X0, H = Math.round((box.y + box.h) * dpr) - Y0;
  const rgb = new Uint8ClampedArray(rows * cols * 4);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const v = d.data[r * cols + c], k = (r * cols + c) * 4, col = cm((v - vmin) / (vmax - vmin));
    rgb[k] = col[0]; rgb[k + 1] = col[1]; rgb[k + 2] = col[2]; rgb[k + 3] = isFinite(v) ? 255 : 0;
  }
  const ci = Int32Array.from({ length: W }, (_, x) => Math.min(cols - 1, Math.floor((x + 0.5) * cols / W)));
  const img = ctx.createImageData(W, H);
  for (let y = 0; y < H; y++) {
    let r = Math.min(rows - 1, Math.floor((y + 0.5) * rows / H));
    if (o.originLower) r = rows - 1 - r;
    for (let x = 0; x < W; x++) { const k = (r * cols + ci[x]) * 4, q = (y * W + x) * 4; img.data[q] = rgb[k]; img.data[q + 1] = rgb[k + 1]; img.data[q + 2] = rgb[k + 2]; img.data[q + 3] = rgb[k + 3]; }
  }
  ctx.putImageData(img, X0, Y0);
  const xr = o.x || [0, cols], yr = o.y || [0, rows];
  const { X, Y } = axes(ctx, box, xr, yr, { ...o, grid: false });
  if (o.vline !== undefined && o.vline !== null) {
    ctx.strokeStyle = color.surface; ctx.lineWidth = 2.5; const px = X(o.vline);
    ctx.beginPath(); ctx.moveTo(px, box.y); ctx.lineTo(px, box.y + box.h); ctx.stroke();
    ctx.strokeStyle = color.ink; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(px, box.y); ctx.lineTo(px, box.y + box.h); ctx.stroke();
  }
  if (o.marks) for (const m of o.marks) {
    ctx.strokeStyle = paint(m.color) || color.ink; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(X(m.x), Y(m.y), 4, 0, 2 * Math.PI); ctx.stroke();
  }
  if (cb) colourbar(ctx, { x: box.x + box.w + 8, y: box.y, w: 6, h: box.h }, vmin, vmax, o.cmap === 'cyc' ? CYC_STOPS : seqStops(), o.unit || 'dB', o.cmap === 'cyc');
  // The [row, column] at a place of the canvas, or null.
  canvas._cell = (mx, my) => {
    if (mx < box.x || mx > box.x + box.w || my < box.y || my > box.y + box.h) return null;
    const r = Math.min(rows - 1, Math.floor((my - box.y) / box.h * rows));
    return [o.originLower ? rows - 1 - r : r, Math.min(cols - 1, Math.floor((mx - box.x) / box.w * cols))];
  };
  canvas._hover = (mx, my) => {
    const at = canvas._cell(mx, my); if (!at) return null;
    const [r, c] = at;
    const v = d.data[r * cols + c];
    return o.hover ? o.hover(r, c, v) : `${fmt(v, 1)} ${o.unit || 'dB'}`;
  };
  return { vmin, vmax };
}

function colourbar(ctx, b, vmin, vmax, stops, unit, cyclic) {
  const g = ctx.createLinearGradient(0, b.y + b.h, 0, b.y);
  stops.forEach((s, i) => g.addColorStop(i / (stops.length - 1), s));
  ctx.fillStyle = g; ctx.beginPath(); ctx.roundRect(b.x, b.y, b.w, b.h, 3); ctx.fill();
  ctx.font = `9px ${MONO}`; ctx.fillStyle = color['ink-3']; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  if (cyclic) { ctx.fillText('π', b.x + b.w + 3, b.y + 4); ctx.fillText('−π', b.x + b.w + 3, b.y + b.h - 4); ctx.fillText('0', b.x + b.w + 3, b.y + b.h / 2); return; }
  ctx.fillText(fmtTick(Math.round(vmax)), b.x + b.w + 3, b.y + 4);
  ctx.fillText(fmtTick(Math.round(vmin)), b.x + b.w + 3, b.y + b.h - 4);
  ctx.fillText(unit, b.x + b.w + 3, b.y + b.h / 2);
}

// ------------------------------------------------------------------------------------------- lines
// series: [{y: array, x?: array, x0, dx, color, dash, width, fill, name, step}]
export function lines(canvas, series, o = {}) {
  const { ctx, w, h } = setup(canvas);
  const ml = o.ml ?? 42, top = o.title ? 17 : 8;
  const box = { x: ml, y: top, w: w - ml - 10, h: h - top - 26 };
  if (o.title) title(ctx, box, o.title);
  if (box.w < 10 || box.h < 10) return;
  const xs = s => s.x || Array.from(s.y, (_, i) => s.x0 + (i + 0.5) * s.dx);
  let ymax = -Infinity, ymin = Infinity;
  for (const s of series) for (const v of s.y) if (isFinite(v)) { ymax = Math.max(ymax, v); ymin = Math.min(ymin, v); }
  if (!isFinite(ymax)) { ymax = 0; ymin = -1; }
  const ylim = o.ylim || [Math.max(ymin, ymax - (o.range ?? 50)), ymax + (o.pad ?? 3)];
  if (ylim[1] - ylim[0] < 1e-6) { ylim[0] -= 1; ylim[1] += 1; }
  const xr = o.x;
  const { X, Y } = axes(ctx, box, xr, ylim, { ...o, grid: true });
  ctx.save(); ctx.beginPath(); ctx.rect(box.x, box.y - 1, box.w, box.h + 1); ctx.clip();
  for (const b of o.bands || []) { ctx.fillStyle = b.color; ctx.fillRect(X(b.x0), box.y, X(b.x1) - X(b.x0), box.h); }
  for (const s of series) {
    const x = xs(s);
    ctx.beginPath(); let started = false;
    for (let i = 0; i < s.y.length; i++) {
      let v = s.y[i];
      if (!isFinite(v) || v < ylim[0] - 200) {
        if (!o.floorGaps) { started = false; continue; }
        v = ylim[0] - 1;                                    // an empty bin has no power: the curve drops to the floor
      }
      const px = X(x[i]), py = Y(Math.max(v, ylim[0] - 1));
      if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
    }
    if (s.fill) {
      ctx.lineTo(X(x[x.length - 1]), box.y + box.h); ctx.lineTo(X(x[0]), box.y + box.h); ctx.closePath();
      ctx.fillStyle = paint(s.fill); ctx.fill();
    } else {
      ctx.strokeStyle = paint(s.color); ctx.lineWidth = s.width || 1.5; ctx.setLineDash(s.dash || []); ctx.lineJoin = 'round'; ctx.stroke(); ctx.setLineDash([]);
    }
  }
  for (const v of o.vlines || []) {
    ctx.strokeStyle = paint(v.color) || color['ink-2']; ctx.lineWidth = 1; ctx.setLineDash(v.dash || [3, 3]);
    ctx.beginPath(); ctx.moveTo(X(v.x) + 0.5, box.y); ctx.lineTo(X(v.x) + 0.5, box.y + box.h); ctx.stroke(); ctx.setLineDash([]);
    if (v.label) { ctx.font = `9px ${SANS}`; ctx.fillStyle = color['ink-3']; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillText(v.label, X(v.x) + 3, box.y + 1); }
  }
  ctx.restore();
  canvas._hover = (mx, my) => {
    if (mx < box.x || mx > box.x + box.w || my < box.y - 4 || my > box.y + box.h + 4) return null;
    const xv = xr[0] + (mx - box.x) / box.w * (xr[1] - xr[0]);
    const rows = [];
    for (const s of series) {
      if (!s.name) continue;
      const x = xs(s); let best = 0, bd = Infinity;
      for (let i = 0; i < x.length; i++) { const dd = Math.abs(x[i] - xv); if (dd < bd) { bd = dd; best = i; } }
      rows.push(`<div class="row"><span style="width:10px;height:2px;background:${paint(s.color)};display:inline-block;${s.dash ? 'border-top:1px dashed ' + paint(s.color) + ';background:none' : ''}"></span><span class="k">${esc(s.name)}</span><span class="v">${fmt(s.y[best], 1)}</span></div>`);
    }
    return `<div class="t mono">${o.xname || 'x'} ${fmt(xv, o.xdigits ?? 1)}${o.xunit ? ' ' + o.xunit : ''}</div>${rows.join('')}`;
  };
  return { ylim };
}

// one hover tooltip for every canvas that defines canvas._hover
export function attachHover(container, tip) {
  container.addEventListener('mousemove', e => {
    const c = e.target;
    if (!(c instanceof HTMLCanvasElement) || !c._hover) { tip.hidden = true; return; }
    const r = c.getBoundingClientRect();
    const html = c._hover(e.clientX - r.left, e.clientY - r.top);
    if (!html) { tip.hidden = true; return; }
    tip.innerHTML = html; tip.hidden = false;
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    tip.style.left = Math.min(window.innerWidth - tw - 8, e.clientX + 14) + 'px';
    tip.style.top = Math.max(8, e.clientY - th - 10) + 'px';
  });
  container.addEventListener('mouseleave', () => { tip.hidden = true; });
}
