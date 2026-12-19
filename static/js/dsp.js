// Pure computations of the channel views (no DOM), shared by the page and the tests (tests/test_dsp.py runs them in node).
//
// H is the decoded channel of a response: Float32Array of [frames, PRBs, ports, 2] (real, imaginary). Ports run
// UE slant, BS slant, element; elements in Sionna's order, column by column, top row first (column c, row r is
// element c * rows + r). In the panel's own frame column c lies along +y and row 0 is the top (+z).

// One frame of one slant pair: {get(f, m) -> [re, im]}.
export function framePort(H, j, F, K, off) {
  return (f, m) => { const b = ((j * F + f) * K + off + m) * 2; return [H[b], H[b + 1]]; };
}

// True when the frame carries no power at any port of the pair.
export function isEmpty(H, j, F, K, off, M) {
  for (let f = 0; f < F; f++) for (let m = 0; m < M; m++) {
    const b = ((j * F + f) * K + off + m) * 2;
    if (H[b] !== 0 || H[b + 1] !== 0) return false;
  }
  return true;
}

// Magnitude (dB) or phase (relative to element 1, wrapped to [-pi, pi)) of the panel at PRB f: rows x cols, row 0 on top.
export function antennaGrid(H, j, F, K, off, rows, cols, f, mode) {
  const get = framePort(H, j, F, K, off);
  const data = new Float32Array(rows * cols);
  const [re0, im0] = get(f, 0), ph0 = Math.atan2(im0, re0);
  for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) {
    const [re, im] = get(f, c * rows + r);
    let v;
    if (mode === 'phase') { v = Math.atan2(im, re) - ph0; v = ((v + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI; }
    else v = 10 * Math.log10(re * re + im * im + 1e-300);
    data[r * cols + c] = v;
  }
  return { data, rows, cols };
}

// Index of bin i after an fftshift of n bins: the spatial frequency (i - floor(n/2)) / n.
export const shiftSource = (i, n) => (i + Math.ceil(n / 2)) % n;
export const binFreq = (i, n) => (i - Math.floor(n / 2)) / n;
// Axis range [lo, hi] whose n cells are centred on binFreq(i, n).
export const binRange = n => [(-Math.floor(n / 2) - 0.5) / n, (n - 1 - Math.floor(n / 2) + 0.5) / n];

// Power (dB) of the 2D DFT of the panel, oversampled O times per dimension and averaged over the PRBs.
// u: cycles per element along the panel's +y (columns); v: cycles per element upwards (+z). A path leaving at local
// direction k peaks at u = d_h k_y, v = d_v k_z (spacings in wavelengths). Row 0 of the result is the most negative v.
export function beamDomain(H, j, F, K, off, rows, cols, O = 1) {
  const NU = O * cols, NV = O * rows;
  const pw = new Float64Array(NU * NV);
  const cu = new Float64Array(NU * cols), su = new Float64Array(NU * cols), cv = new Float64Array(NV * rows), sv = new Float64Array(NV * rows);
  for (let u = 0; u < NU; u++) for (let c = 0; c < cols; c++) { const a = -2 * Math.PI * u * c / NU; cu[u * cols + c] = Math.cos(a); su[u * cols + c] = Math.sin(a); }
  for (let v = 0; v < NV; v++) for (let n = 0; n < rows; n++) { const a = -2 * Math.PI * v * n / NV; cv[v * rows + n] = Math.cos(a); sv[v * rows + n] = Math.sin(a); }
  const Ar = new Float64Array(rows * NU), Ai = new Float64Array(rows * NU);
  for (let f = 0; f < F; f++) {
    const base = ((j * F + f) * K + off) * 2;
    for (let n = 0; n < rows; n++) {                           // n: height index, 0 = bottom row
      const r = rows - 1 - n;
      for (let u = 0; u < NU; u++) {
        let sr = 0, si = 0;
        for (let c = 0; c < cols; c++) {
          const m = c * rows + r, re = H[base + 2 * m], im = H[base + 2 * m + 1], wr = cu[u * cols + c], wi = su[u * cols + c];
          sr += re * wr - im * wi; si += re * wi + im * wr;
        }
        Ar[n * NU + u] = sr; Ai[n * NU + u] = si;
      }
    }
    for (let v = 0; v < NV; v++) for (let u = 0; u < NU; u++) {
      let sr = 0, si = 0;
      for (let n = 0; n < rows; n++) { const wr = cv[v * rows + n], wi = sv[v * rows + n], re = Ar[n * NU + u], im = Ai[n * NU + u]; sr += re * wr - im * wi; si += re * wi + im * wr; }
      pw[v * NU + u] += sr * sr + si * si;
    }
  }
  const data = new Float32Array(NU * NV);
  for (let v = 0; v < NV; v++) for (let u = 0; u < NU; u++)
    data[v * NU + u] = 10 * Math.log10(pw[shiftSource(v, NV) * NU + shiftSource(u, NU)] / F + 1e-300);
  return { data, rows: NV, cols: NU };
}

// Magnitude (dB) per element and PRB: [M, F].
export function antFreq(H, j, F, K, off, M) {
  const data = new Float32Array(M * F);
  for (let m = 0; m < M; m++) for (let f = 0; f < F; f++) { const b = ((j * F + f) * K + off + m) * 2; data[m * F + f] = 10 * Math.log10(H[b] * H[b] + H[b + 1] * H[b + 1] + 1e-300); }
  return { data, rows: M, cols: F };
}

// Index of the value of xs nearest to x (xs increasing); -1 for an empty array.
export function nearest(xs, x) {
  let j = -1, bd = Infinity;
  for (let k = 0; k < xs.length; k++) { const d = Math.abs(xs[k] - x); if (d < bd) { bd = d; j = k; } }
  return j;
}

// Cumulative distance along a polyline of [x, y, z] points.
export function arcLength(points) {
  const out = [0];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    out.push(out[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
  }
  return out;
}
