// The storyboard of the film: everything that is seen, scene by scene, and nothing else. README.md tells how to change it.
//
// Seconds count from the start of a scene. Places in the frame are [x, y, width, height] in pixels of 1920 x 1080, places in the world [x, y, z] in metres, east, north and
// up. Whatever changes is written as keys, [[second, value], ...], and moves softly from one to the next.
import { readFileSync } from 'node:fs';

export const film = {
  name: 'rt_viewer_film',
  project: 'demo_8s',                                                   // the simulated run that is shown
  viewer: '2.1.1',                                                      // the release of the viewer, as in its file VERSION
  fps: 24, size: [1920, 1080],
  poster: 18.2,                                                         // second of the film
};
const ADDRESSES = ['github.com/Weber-PKU/sionna-rt-weber', 'github.com/Weber-PKU/rt_viewer'];
const LONG = { opening: 19, link: 15, cases: 22, antennas: 11, simulation: 14.5, over: 1.5, export: 9, end: 7.5 }, startOf = name => Object.entries(LONG).slice(0, Object.keys(LONG).indexOf(name)).reduce((n, [, s]) => n + s, 0);

// ------------------------------------------------------------------------------------------- clocks, [second, ms of the run]
// The first runs through the street and the link: slow, and slowest where the cyclist loses sight of the station (6193 ms).
const LINK = startOf('link'), STREET = [[0, 0], [13, 2250], [LINK, 3560], [LINK + 8.4, 6090], [LINK + 9.7, 6193], [LINK + 12.8, 6290], [LINK + 17, 6340]], from = (clock, start) => clock.map(([s, ms]) => [s - start, ms]);
// A clock with a pace of its own, in ms of the run per second of the film: at(second, ms) is where it stands once, paces [[second, pace], ...] hold until the next and change within a quarter of a second.
function paced([at, ms], paces, until) {
  const STEP = 1 / 48, soft = 0.25, pace = t => { let v = paces[0][1]; for (const [s, p] of paces.slice(1)) { const u = Math.min(1, Math.max(0, (t - s) / soft + 0.5)); v += (p - v) * u * u * (3 - 2 * u); } return v; }, keys = [[at, ms]];
  for (let t = at, v = ms; t < until; t += STEP) keys.push([t + STEP, v += pace(t + STEP / 2) * STEP]); for (let t = at, v = ms; t > paces[0][0]; t -= STEP) keys.unshift([t - STEP, v -= pace(t - STEP / 2) * STEP]); return keys;
}
// The time that the recorded run had simulated, over the time that it took: its own log, the whole of it from second a to second b.
const LOG = JSON.parse(readFileSync(new URL('run_at_work.json', import.meta.url), 'utf8')).projects[0].summary.map(line => { const [, h, m, done] = line.match(/^\[(\d+):(\d+)\].*?\((\d+) \//); return [60 * h + +m, +done]; });
const progress = (a, b) => [[a - 1, 0], ...LOG.map(([min, done]) => [a + (b - a) * (min - LOG[0][0]) / (LOG.at(-1)[0] - LOG[0][0]), done]), [b + 1, LOG.at(-1)[1]]];

const KINDS = ['los', 'specular', 'diffraction'], RAYS = { most: 40, width: 0.9, opacity: [0.45, 1], kinds: KINDS }, TILE_RAYS = { ...RAYS, width: 0.8 };
const SERVER = { alias: 'my_server', cards: [0, 1] };                   // where the simulation of the film is to run

// Four users: each tile is meant for 3.8 s, one after the other, and runs at the true speed of the run meanwhile, the others slowly and paler. At the end all four stand there in full colour.
const MEANT = i => [1.2 + 3.9 * i, 5 + 3.9 * i], meant = i => { const [a, b] = MEANT(i), last = 16.7, keys = [[0.7, 0], [1.3, i ? 0.5 : 0], [a - 0.3, i ? 0.5 : 0], [a + 0.3, 0], [b - 0.2, 0], [b + 0.4, i < 3 ? 0.5 : 0], [last, i < 3 ? 0.5 : 0], [last + 0.6, 0]]; return keys.filter(([s], k) => !k || s > keys[k - 1][0]); };
const own = (i, ms, after, before = 80) => paced([MEANT(i)[0], ms], [[-0.5, before], [MEANT(i)[0], 1000], [MEANT(i)[1], after]], LONG.cases + 1);
// The power of a link over the last 1.2 s, small, at the upper right of a tile.
const curve = (low, high) => ({ chart: 'power', plate: true, range: [low, high], window: [1200, 0], future: false, ticks: false, place: [656, 16, 288, 120] });
const tile = (i, link, low, high, camera, more = {}) => ({ from: 0.1 * i - 0.1, to: LONG.cases + 0.8, fade: 0.7, size: [960, 540], zoom: 1.5, place: [960 * (i % 2), 540 * Math.floor(i / 2), 960, 540], edges: [i % 2 ? 12 : 0, i > 1 ? 12 : 0, i % 2 ? 0 : 12, i > 1 ? 0 : 12], link, rays: TILE_RAYS, parts: { scene: { place: [0, 0, 960, 540] }, curve: curve(low, high) }, pale: meant(i), camera, ...more });
const TILES = [['bicycle', 'On a bicycle', '{gain} dB, {sight}'], ['floor', '3rd floor, inside', '{gain} dB, through the wall'], ['car', 'In a car', '{gain} dB, {sight}'], ['hidden', 'Out of sight', '{gain} dB']];

// Four antennas, side by side: the panel, the beam that it forms for the cyclist, and what the cyclist receives. The last one is the third, turned after its beam was formed.
const PANELS = [{ rows: 2, cols: 2 }, { rows: 4, cols: 8 }, { rows: 8, cols: 32 }, { rows: 8, cols: 32, turn: -30 }], COME = [1.3, 3.2, 5.1, 7], columnAt = i => 30 + 470 * i, PALE = i => [[COME[i] - 0.1, 0.6], [COME[i] + 0.6, 0]], ABOVE = { from: [-6, 61, 57], to: [-7, 10, 0] };

// Five users and their channels, from the one who stands to the fastest: number, words, height of the row.
const ROWS = [[0, 'standing'], [4, 'indoor'], [1, 'walking'], [2, 'cycling'], [3, 'in a car']], RANGE = [[-116, -92], [-108, -82], [-98, -72], [-95, -76], [-104, -92]], rowAt = k => 88 + 184 * k;
// The strip of the simulated time, wide, and where the axis of the time lies in Export.
const WIDE = [120, 968, 1680, 48], AXIS = [76, 646, 849, 128];

// What the propagation is computed with, at the thing itself: the thing, its value at 3.5 GHz and where the value comes from. All four are those of the run that is shown (run.json, propagation/ of the engine).
const SOURCES = [['brick', 'Brick wall', 'permittivity 3.91, conductivity 0.029 S/m', 'ITU-R P.2040', [-340, -500]], ['leaves', 'Tree in leaf', '1.3 dB per metre', 'ITU-R P.833 model, published measurements', [60, -200]],
  ['house', 'Into a building', '12.7 dB', '3GPP TR 38.901', [40, -290]], ['station', 'Antenna element', '8 dBi, 65\u00b0 wide', '3GPP TR 38.901', [120, -190]]];

export const scenes = [
  // ------------------------------------------------------------------------------------------- the title, where values come from, and the street, in which rays appear and which turns into its model
  { name: 'opening', length: LONG.opening, time: STREET, stills: [2, 6, 12, 14.2, 18.2],
    views: {
      street: { to: LINK + 16.4, fade: 0, level: 1, link: ['J', 2], rays: RAYS, under: [-18.03, 15.4, [[LINK + 7, 0], [LINK + 8.6, 1], [LINK + 12.9, 1], [LINK + 15, 0]]], clip: [[LINK + 6.2, 60], [LINK + 8.4, 4.5], [LINK + 12.9, 4.5], [LINK + 15, 60]],
        street: { from: [-8.5, -12], soft: 80, panel: [[4.6, 0], [5.2, 1]] }, grow: [[14.4, 0], [16.2, 1]], wave: [[15.5, 0], [16.8, 80], [17.8, 100], [19.6, 285], [19.7, 1e6]],
        camera: [{ at: 0, from: [6, 122, 46], to: [-2, 26, 0] }, { at: 4.4, from: [6, 120, 45], to: [-2, 26, 0] }, { at: 12.6, from: [5.9, 116.5, 43.4], to: [-2.2, 25.6, 0.2] }, { at: 15.6, from: [5, 86, 24], to: [-6, 21, 2] }, { at: 19.2, from: [4, 58, 12], to: [-12, 15, 5] }, { at: LINK + 6, from: [2.4, 52, 10], to: [-15, 15, 5] },
          { at: LINK + 8.8, to: [-13.5, 8, 3], far: 60, az: 90, el: 89.4 }, { at: LINK + 12.6, to: [-13.5, 8, 3], far: 60, az: 90, el: 89.4 }, { at: LINK + 15.2, from: [1, 47, 9], to: [-17, 15, 5] }, { at: LINK + 17, from: [0.5, 46.6, 9], to: [-17.5, 15, 5] }],
        points: { edge: [-18.03, 15.4, 3.63], los: { ray: 'los', share: 0.45 }, specular: { ray: 'specular', apart: 90, share: 0.6, since: 3000, pin: true }, diffraction: { bend: [11.04, 8.41, 5.04], share: 0.45 }, bounce: [-20.7, 22.4, 0], bent: { ray: 'diffraction', apart: 60, share: 1, since: 6194 },
          brick: [-20, 81, 14.6], leaves: [10.6, 69.8, 13], house: [27, 61.5, 15] },
        areas: { brick: { points: [[-20, 44, 2], [-20, 44, 17.6], [-20, 96, 17.6], [-20, 96, 2]] }, leaves: { center: [10.6, 69.8, 11.3], radii: [4.5, 4.5, 4.4] }, house: { points: [[22, 59, 0], [22, 66, 0], [22, 59, 12], [22, 66, 12], [27, 59, 20.5], [27, 84, 20.5], [27, 84, 0], [34, 59, 25], [34, 84, 25]] }, antenna: { center: [-8.5, -12, 10], radii: [2, 2, 2] } },
        place: [[LINK, [0, 0, 1920, 1080]], [LINK + 1.4, [-330, 0, 1920, 1080]], [LINK + 14.4, [-330, 0, 1920, 1080]], [LINK + 16, [0, 0, 960, 540]]], window: [[LINK, [0, 0, 1920, 1080]], [LINK + 1.4, [0, 0, 1320, 1080]], [LINK + 14.4, [0, 0, 1320, 1080]], [LINK + 16, [0, 0, 966, 546]]],
        edges: [[LINK, [0, 0, 0, 0]], [LINK + 1.4, [0, 0, 190, 0]], [LINK + 14.4, [0, 0, 190, 0]], [LINK + 14.9, [0, 0, 170, 110]], [LINK + 15.5, [0, 0, 90, 90]], [LINK + 16, [0, 0, 12, 12]]], pale: [[3.9, 0.06], [4.6, 0]], blur: [[3.9, 2.4], [4.6, 0]] },
    },
    guides: [
      { say: 'sionna-rt-weber + RT Viewer', line: 'Living radio channels for a world in motion', at: [960, 540], middle: true, style: 'centre large glow', from: -1, to: 4.45 },
      { spot: ['street', ['brick', 'leaves', 'house', 'antenna']], from: 5, to: 12.9 }, ...SOURCES.map(([on, label, number, under, off]) => ({ label, number, under, on: ['street', on], off, style: 'source', from: 5.1, to: 12.8 })),
      { say: 'Every value has a source.', at: [960, 900], middle: true, style: 'calm', plate: true, from: 10.6, to: 12.9 },
      { ring: ['street', 'station'], r: 26, from: 13.2, to: 16 }, { label: 'Base station (BS)', on: ['street', 'station'], off: [80, -120], from: 13.2, to: 16 }, { ring: ['street', 'user'], r: 26, from: 13.6, to: 16 }, { label: 'User (UE)', on: ['street', 'user'], off: [110, 40], from: 13.6, to: 16 },
      { label: 'Line of sight', kind: 'los', on: ['street', 'los'], still: true, off: [-330, 40], from: 16.1, to: 19.1 }, { label: 'Reflection', kind: 'specular', on: ['street', 'specular'], still: true, off: [150, -110], from: 16.6, to: 19.1 }, { label: 'Diffraction', kind: 'diffraction', on: ['street', 'diffraction'], still: true, off: [-190, 120], from: 17.1, to: 19.1 },
      { key: KINDS, from: 19.2, to: startOf('antennas') - 0.1 }, { clock: 'street', from: 13.8, to: LINK + 14.6 },
    ] },

  // ------------------------------------------------------------------------------------------- one link and its channel: all charts are there from the beginning, each comes to full strength in its turn and stays; and from above how the edge of a stair hides the station
  { name: 'link', length: LONG.link, time: from(STREET, LINK), stills: [3, 7.4, 9, 11.5],
    views: {
      charts: { from: 0.8, to: 14.9, fade: 0.7, size: [560, 940], place: [1335, 40, 560, 940], link: ['J', 2], rays: RAYS,
        parts: { beam: { chart: 'beam', title: 'Beam', range: [-92, -58], ticks: false, place: [0, 0, 560, 290] }, delay: { chart: 'delay', title: 'Delay', range: [-128, -70], span: [0, 600], place: [0, 325, 560, 290], shown: [[3.8, 0.35], [4.4, 1]] },
          power: { chart: 'power', title: 'Power', range: [-104, -68], window: [[0, [1500, 60]], [7.4, [1500, 60]], [9, [330, 25]]], future: false, marks: { drop: 6193 }, place: [0, 650, 560, 290], shown: [[7.6, 0.35], [8.4, 1]] } } },
    },
    guides: [
      { label: 'The strongest direction', on: ['charts', 'beam.peak'], at: [1345, 316], style: 'small', plate: false, from: 2, to: 4.1 },
      { label: 'The direct path comes first', kind: 'los', on: ['charts', 'delay.los'], at: [1520, 392], style: 'small', from: 4.3, to: 6.1 },
      { ring: ['street', 'edge'], r: 20, kind: 'los', from: 9.7, to: 12.9 }, { label: 'Blocked', kind: 'los', on: ['street', 'edge'], off: [70, -110], style: 'big', from: 9.75, to: 12.9 },
      { label: 'still connected', kind: 'diffraction', on: ['street', 'bent'], off: [-370, -110], style: 'big', from: 10.5, to: 12.9 },
      { join: [['street', 'station'], ['street', 'edge']], kind: 'los', dash: true, from: 9.75, to: 12.9 }, { label: 'off the ground', kind: 'specular', on: ['street', 'bounce'], off: [70, -6], style: 'small', from: 10.9, to: 12.9 },
      { join: [['street', 'edge'], ['charts', 'power.drop']], by: [1290, 672], quiet: true, from: 10.1, to: 12.9 },
    ] },

  // ------------------------------------------------------------------------------------------- four users of the same run, each at a time of its own
  { name: 'cases', length: LONG.cases, stills: [2.4, 6, 7.7, 11, 19],
    views: {
      bicycle: tile(0, ['J', 2], -103, -70, [{ at: -0.2, from: [1, 47, 9], to: [-17, 15, 5] }, { at: 22.8, from: [-5, 46, 10], to: [-24, 15, 4] }], { from: 0.4, level: 2, clip: 60, time: own(0, 2700, 80) }),
      floor: tile(1, ['J', 4], -128, -90, [{ at: 1, to: [22, 16.5, 6], far: 60, az: 44, el: 38 }, { at: 5.6, to: [23, 16.5, 7], far: 53, az: 45, el: 36 }, { at: 7.6, to: [30.2, 21.4, 8.2], far: 14, az: 48, el: 15 }, { at: 22.8, to: [32.6, 21.8, 8.2], far: 12.5, az: 51, el: 13.5 }], { person: true, open: [[4.6, 27], [5.9, 8.95]], time: own(1, 1330, 90) }),
      car: tile(2, ['J', 3], -98, -75, [{ at: 0, from: [16.5, -11.5, 9.5], to: [-10, -4.6, 3.6] }, { at: 22.8, from: [14, -10.5, 8], to: [-9, -4.4, 3.4] }], { along: true, time: own(2, 3500, 68) }),
      hidden: tile(3, ['S', 0], -98, -80, [{ at: 0, from: [21, -24, 37], to: [-9, -86, 1] }, { at: 22.8, from: [17, -29, 34], to: [-9, -86, 1] }], { time: own(3, 2500, 120) }),
    },
    guides: TILES.flatMap(([of, label, value], i) => [{ label, value, of, at: [24 + 960 * (i % 2), 22 + 540 * Math.floor(i / 2)], from: 0.9 + 0.1 * i, to: 21.8 }, { label: '', value: 't = {tick} ms', of, at: [944 + 960 * (i % 2), 524 + 540 * Math.floor(i / 2)], right: true, bottom: true, style: 'time', from: 0.9 + 0.1 * i, to: 21.8 }]) },

  // ------------------------------------------------------------------------------------------- other antennas on paths that are there already
  { name: 'antennas', length: LONG.antennas, time: [[0, 4500], [11.8, 6180]], stills: [9],
    views: Object.fromEntries(PANELS.flatMap((antenna, i) => [
      [`beam${i}`, { from: -0.1, to: 11.8, fade: 0.7, level: 3, pale: PALE(i), size: [450, 560], zoom: 1.25, place: [columnAt(i), 332, 450, 560], edges: [26, 26, 26, 26], link: ['J', 2], antenna, lobe: { than: PANELS[0], weights: antenna.turn ? PANELS[2] : null, grow: [[COME[i], 0], [COME[i] + 0.9, 1]] }, rays: { most: 12, width: 0.6, opacity: [0.15, 0.3], kinds: KINDS }, camera: [{ at: 0, ...ABOVE }, { at: 11.8, from: [-6, 58, 54], to: [-7, 10, 0] }], points: { street: [-2, 30, 0] } }],
      [`panel${i}`, { still: true, only: 'panel', rays: { most: 0 }, from: -0.1, to: 11.8, fade: 0.7, pale: PALE(i), level: 3, size: [450, 180], zoom: 1, place: [columnAt(i), 150, 450, 180], edges: i < 2 ? [80, 30, 80, 0] : [0, 0, 0, 0], parts: { scene: { place: [-775, -410, 2000, 1000] } }, link: ['J', 2], time: [[0, 4500]], antenna, camera: [{ at: 0, from: [6.3, 13.7, 4.7], to: [-8.5, -12, 10] }] }]])),
    guides: [
      { say: 'Trace once. Change antennas anytime.', at: [960, 22], middle: true, plate: false, from: 0.4, to: 10.8 },
      ...['2 × 2', '4 × 8', '8 × 32', '8 × 32, turned 30°'].map((label, i) => ({ label, at: [columnAt(i) + 225, 108], middle: true, style: 'big', plate: false, from: 0.5, to: 10.8 })),
      ...PANELS.map((_, i) => ({ label: '{more} dB', of: `beam${i}`, at: [columnAt(i) + 225, 908], middle: true, style: 'figure', plate: false, from: COME[i] + 0.8, to: 10.8 })),
      ...['A broad beam', 'Narrower', 'A needle', 'Misses the cyclist'].map((label, i) => ({ label, at: [columnAt(i) + 225, 836], middle: true, from: COME[i] + 0.6, to: 10.8 })),
      { label: 'station', on: ['beam0', 'station'], off: [26, -40], line: false, style: 'small', from: 0.7, to: 10.8 }, { label: 'cyclist', on: ['beam0', 'user'], off: [-52, 24], line: false, style: 'small', from: 0.7, to: 10.8 },
      { label: 'What the cyclist receives, compared with 2 × 2', at: [960, 1004], middle: true, style: 'note', plate: false, from: 1.9, to: 10.8 },
    ] },

  // ------------------------------------------------------------------------------------------- a simulation is set up, and runs
  { name: 'simulation', length: LONG.simulation, time: progress(9.1, 13.5), stills: [2.8, 4.6, 6.6, 9.6, 10.4, 12, 14.1],
    views: {
      setup: { page: 'simulation', server: SERVER, moving: true, search: { station: 'J', users: [4, 3, 1, 2, 0], from: 9.1, to: 13.5 }, from: -0.3, to: LONG.simulation + 1.2, fade: 0.8, level: 4, step: 'stations', picked: 'J', crowns: false, draft: { stations: ['N', 'J', 'S'], window: [0, 1000], at: { J: [-9, -37, 112] } },
        camera: [{ at: -0.3, from: [-6, 66, 60], to: [-3, 11, 0] }, { at: 1.5, from: [-6, 128, 92], to: [16, 14, 0] }, { at: 7.7, from: [-4, 121, 87], to: [16, 12, 0] }, { at: 9.9, from: [2, 86, 66], to: [6, 6, 0] }, { at: 15.7, from: [3, 80, 62], to: [6, 6, 0] }],
        do: [{ at: 1.7, for: 0.8, drag: 'map: J', to: [-8.5, -12] }, { at: 3.5, for: 0.7, drag: 'map: turn', to: { station: 'J', az: 60 } }, { at: 5.2, for: 0.9, drag: 'strip: 12.5 %', to: 'strip: 100 %' }],
        parts: { map: { place: [0, 0, 1920, 1080] }, strip: { place: [60, 960, 1180, 76], shown: [[1.1, 0], [1.6, 1], [8.3, 1], [8.7, 0]] }, takes: { place: [[7, [1320, 40, 560, 440]], [7.5, [1320, 40, 560, 170]]], shown: [[1.1, 0], [1.6, 1], [8.5, 1], [9, 0]] } } },
      start: { page: 'simulation', server: SERVER, clear: true, from: 7, to: 9, level: 5, step: 'run', size: [560, 92], place: [1320, 226, 560, 92], draft: { name: 'street_8s', stations: ['N', 'J', 'S'], window: [0, 8000] }, do: [{ at: 8, click: 'start: Save and start', last: true }], parts: { start: { place: [0, 0, 560, 90] } } },
      work: { page: 'simulation', clear: true, wide: true, moving: true, from: 8.3, to: LONG.simulation + LONG.over + 0.3, fade: 0.5, level: 5, recorded: 'run_at_work.json', open: [1], draft: { stations: ['N', 'J', 'S'], window: [0, 8000] },
        parts: { back: { place: [80, 822, 1760, 238], shown: [[14.4, 1], [15, 0]] }, 'server run': { place: [WIDE[0], 846, WIDE[2], 100], shown: [[14.4, 1], [14.8, 0]] }, doctor: { place: [1500, 850, 300, 40], shown: [[13.6, 0], [13.9, 1], [14.4, 1], [14.8, 0]] }, strip: { place: [[14.6, WIDE], [15.7, AXIS]] } } },
    },
    guides: [
      { label: '{percent} %', of: 'work', at: [960, 840], middle: true, style: 'figure2', plate: false, from: 8.7, to: 14.5 }, { label: 'time-lapse', at: [356, 866], style: 'small', plate: false, from: 8.7, to: 14.5 },
      { label: '0 s', at: [120, 1020], style: 'small', plate: false, from: 8.7, to: 14.5 }, { label: 'simulated time', at: [960, 1020], middle: true, style: 'small', plate: false, from: 8.7, to: 14.5 }, { label: '8 s', at: [1800, 1020], right: true, style: 'small', plate: false, from: 8.7, to: 14.5 },
      { label: 'Several GPUs', on: [1318, 176], off: [-110, -22], right: true, from: 7.2, to: 8.8 },
    ] },
  // The strip of the time that was simulated becomes the axis on which the time to export is chosen.
  { name: 'over', length: LONG.over, stills: [0.7], views: {}, guides: [] },

  // ------------------------------------------------------------------------------------------- the channels for one's own work
  { name: 'export', length: LONG.export, time: paced([0.6, 5900], [[-2, 0.001], [0.6, 72]], 11), stills: [2.6, 6, 8.6],
    views: {
      pick: { page: 'export', from: -0.7, to: LONG.export - 0.1, fade: 0.5, level: 4, link: ['J', 2], exported: 'export_at_work.json', share: [[-2, 0], [3.6, 0], [8, 1]], press: ['per PRB', 'Whole run'],
        do: [{ at: 1, click: 'links: Strongest per user' }, { at: 2.1, for: 0.8, drag: 'stretch: 73.75 %', to: 'stretch: 81.25 %' }, { at: 3.5, click: 'go: Export', last: true }],
        parts: { links: { place: [50, 40, 640, 510] }, stretch: { place: [50, 566, 901, 290] }, exports: { place: [50, 872, 901, 188], shown: [[3.8, 0], [4.1, 1]] }, go: { place: [50, 872, 901, 178], shown: [[3.7, 1], [4, 0]] } } },
      ...Object.fromEntries(ROWS.map(([u], k) => [`channel${u}`, { from: 0.5 + 0.12 * k, to: LONG.export - 0.1, level: 7, size: [780, 210], place: [1110, rowAt(k), 780, 210], link: ['J', u], rays: { most: 0, kinds: KINDS }, parts: { channel: { chart: 'channel', range: RANGE[u], ticks: false, place: [0, 0, 780, 210] } } }])),
    },
    guides: [{ label: 'H', value: '{shape}', of: 'pick', at: [1110, 40], plate: false, from: 3, to: 8.7 }, { label: '', value: 'time \u00d7 frequency \u00d7 antennas', at: [1874, 40], right: true, plate: false, from: 3, to: 8.7 },
      ...ROWS.map(([u, words], k) => ({ label: `UE ${u}`, under: [words, '{speed} m/s'], of: `channel${u}`, at: [986, rowAt(k) + 26], plate: false, from: 0.6 + 0.12 * k, to: 8.7 })),
      { label: 'antenna', at: [1078, rowAt(4) + 40], style: 'small upright', plate: false, from: 1.4, to: 8.7 }, { label: 'frequency', at: [1492, rowAt(4) + 164], middle: true, style: 'small', plate: false, from: 1.4, to: 8.7 }] },

  // ------------------------------------------------------------------------------------------- back to the street
  { name: 'end', length: LONG.end, time: [[0, 4500], [7.5, 5900]], stills: [1.4, 7.4],
    views: {
      home: { from: -0.05, to: 99, fade: 0.6, level: 8, link: ['J', 2], rays: RAYS, clip: 60, street: { from: [-8.5, -12], soft: 80 }, wave: [[-0.3, 285], [1.1, 110], [1.8, 85], [3.1, 0]], raysShown: [[2, 1], [3.2, 0.8]], camera: [{ at: -0.3, from: [4, 58, 12], to: [-8, 16, 4] }, { at: 3.1, from: [4.6, 68, 16], to: [5, 17, 3] }, { at: 7.5, from: [5, 74, 18], to: [12, 20, 3] }], pale: [[2.3, 0], [3, 0.06]], blur: [[2.3, 0], [3, 1.4]] },
    },
    guides: [{ say: 'Open source', line: 'Built on NVIDIA Sionna RT', links: ADDRESSES, at: [960, 540], middle: true, style: 'centre large glow bright', from: 2.3, to: 99 }] },
];
