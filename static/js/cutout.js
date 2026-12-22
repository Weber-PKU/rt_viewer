// Smaller versions of a picture whose shapes are cut out by its alpha (leaves). Averaging alone blurs the gaps between
// leaves until a sprig becomes a blob or vanishes. Here every version keeps the share of its area that is leaf: in each
// cell of the picture the alpha is scaled so that as much of it lies above the cut-off as in the original.
//
// rgba: 8-bit sRGB pixels; cell: edge in pixels of the squares that are looked at one by one (a picture may hold several
// leaves); returns [{data, width, height}], the original first, each half the size of the one before.
export function coverageChain(rgba, width, height, cell = 256, cutoff = 0.5) {
  const toLinear = Float32Array.from({ length: 256 }, (_, i) => (i / 255) ** 2.2), n = width * height, levels = Math.floor(Math.log2(Math.min(cell, width, height)));
  let w = width, h = height, px = new Float32Array(n * 4);            // colour times alpha, and alpha, in linear light
  for (let i = 0; i < n; i++) { const a = rgba[i * 4 + 3] / 255; for (let k = 0; k < 3; k++) px[i * 4 + k] = toLinear[rgba[i * 4 + k]] * a; px[i * 4 + 3] = a; }
  const cols = Math.ceil(width / cell), rows = Math.ceil(height / cell), area = shares(px, w, h, cols, rows, cutoff), out = [{ data: new Uint8Array(rgba), width, height }];
  for (let l = 1; l < levels; l++) {
    [px, w, h] = halve(px, w, h);
    out.push({ data: finish(px, w, h, cols, rows, area, cutoff), width: w, height: h });
  }
  return out;
}
const cellOf = (x, y, w, h, cols, rows) => Math.min(rows - 1, Math.floor(y / h * rows)) * cols + Math.min(cols - 1, Math.floor(x / w * cols));

// Share of each cell that lies above the cut-off.
function shares(px, w, h, cols, rows, cutoff) {
  const all = new Float32Array(cols * rows), over = new Float32Array(cols * rows);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = cellOf(x, y, w, h, cols, rows); all[c]++; if (px[(y * w + x) * 4 + 3] > cutoff) over[c]++; }
  return over.map((v, c) => v / all[c]);
}
function halve(px, w, h) {
  const W = Math.max(1, w >> 1), H = Math.max(1, h >> 1), out = new Float32Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let k = 0; k < 4; k++) {
    const at = (i, j) => px[(Math.min(h - 1, 2 * y + j) * w + Math.min(w - 1, 2 * x + i)) * 4 + k];
    out[(y * W + x) * 4 + k] = (at(0, 0) + at(1, 0) + at(0, 1) + at(1, 1)) / 4;
  }
  return [out, W, H];
}
// Pixels to use: alpha scaled cell by cell, and the colour of leaves also where there is none, so that no edge turns pale.
function finish(px, w, h, cols, rows, area, cutoff) {
  const alphas = area.length ? Array.from(area, () => []) : [], tone = Array.from(area, () => [0, 0, 0, 0]);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = cellOf(x, y, w, h, cols, rows), i = (y * w + x) * 4; alphas[c].push(px[i + 3]); for (let k = 0; k < 4; k++) tone[c][k] += px[i + k]; }
  const scale = alphas.map((a, c) => { const keep = Math.round(area[c] * a.length); if (!keep) return 1; a.sort((p, q) => q - p); const edge = (a[keep - 1] + (a[keep] ?? 0)) / 2; return edge > 0 ? Math.min(8, cutoff / edge) : 1; });
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = cellOf(x, y, w, h, cols, rows), i = (y * w + x) * 4, a = px[i + 3], from = a > 0.02 ? [px[i], px[i + 1], px[i + 2], a] : tone[c];
    for (let k = 0; k < 3; k++) out[i + k] = Math.round(255 * Math.min(1, from[k] / (from[3] || 1)) ** (1 / 2.2));
    out[i + 3] = Math.round(255 * Math.min(1, a * scale[c]));
  }
  return out;
}
