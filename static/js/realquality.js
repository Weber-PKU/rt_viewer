// Realistic view: what each quality level draws, and a first guess of the level from the graphics card.
//
// pixels: device pixels per CSS pixel, at most; samples: of each pixel at edges; still, moving: edge of the shadow maps for
// what stands (drawn once) and for what moves (drawn for every frame, 0: none); near, mid: distance in metres up to which a
// tree is drawn in full and in middle detail; view: how far one sees before the haze takes over; occlusion: soft shade in
// corners and under trees; wind: leaves sway while the world plays.
export const LEVELS = {
  low: { pixels: 0.85, samples: 0, still: 2048, moving: 0, near: 0, mid: 40, view: 450, occlusion: false, wind: false },
  medium: { pixels: 1.25, samples: 4, still: 4096, moving: 1024, near: 70, mid: 200, view: 1100, occlusion: false, wind: true },
  high: { pixels: 2, samples: 4, still: 8192, moving: 2048, near: 120, mid: 320, view: 2600, occlusion: true, wind: true },
};
const KEY = 'rtv.realistic';

// The level chosen by hand, else a guess: a graphics card of its own gets Medium, anything else Low.
export function firstLevel(gl) {
  const kept = localStorage.getItem(KEY);
  if (LEVELS[kept]) return kept;
  const ext = gl.getExtension('WEBGL_debug_renderer_info'), name = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
  return guess(name);
}
export function guess(renderer) {
  if (/swiftshader|llvmpipe|software|basic render/i.test(renderer)) return 'low';
  if (/nvidia|geforce|quadro|rtx|gtx|radeon (rx|pro)|arc\s?\(?tm\)?\s?a\d|apple m\d+ (pro|max|ultra)/i.test(renderer)) return 'medium';
  return 'low';
}
export function keepLevel(level) { localStorage.setItem(KEY, level); }

const BLEND = 0.15;                                               // half the width of the change from one level of detail to the next, as a share of its distance
// The level of detail at distance s, and how far the change to the next one has gone (0 to 1): [level, next]. limits: the
// distances at which one level takes over from the other.
export function levelAt(s, limits) {
  for (let l = 0; l < limits.length; l++) {
    const x = (s - limits[l] * (1 - BLEND)) / (2 * BLEND * limits[l] || 1);
    if (limits[l] > 0 && x < 1) return [l, Math.max(0, x)];
  }
  return [limits.length, 0];
}
