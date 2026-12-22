# Development

## How the channel is computed

For each path, `rtlib.synth.port_weights` maps the traced port matrix to the real station element and user element, and `rtlib.synth.element_positions` adds the synthetic-array phase of every panel element at the run's carrier. These are the per-path terms of `rtlib.synth.synthesize`. The engine (`engine.py`) then sums the paths on the GPU in chunks over paths and frames, because `synthesize` would hold a paths × frames × frequencies array (several GB for 100,000 diffuse paths and 100 frames). It computes only what the views use: the RBG centres for the metrics, the PRBs for the views (frames thinned when frames × PRBs × ports exceeds 700,000), and one element for time × frequency. A request whose outputs would exceed 1.5 GB on the GPU is refused with the reason. At the run's settings the result equals `H.npy` (see Tests).

The paths fall into four exclusive classes, so their shares add up to one. A path is *diffuse* if it has a diffuse interaction, *diffraction* if it has a diffraction and no diffuse interaction, *specular* if it has only specular reflections, and *line of sight* if it has none. Transmission through thin sheets, traced in a third pass, counts as specular.

The first pass was traced with V/H ports at both ends, so any panel, polarisation and orientation of the station and any user element and orientation apply to it. The diffuse pass was traced at the station's real orientation with the station's polarisation (V in runs before 2026-12-21, ±45° by default since). Its array geometry and element gain may change, but Sionna's diffuse model depends on the incident polarisation (LESSONS 16). When the station's polarisation or orientation (compared modulo 360°) differs from the traced one, the whole diffuse pass, recognised by its trace settings, is therefore left out of the panel channel. The page says so, and the panel shares then cover the first pass only. Any other failure to apply the antennas to a pass is reported as an error, never as an exclusion.

The carrier phase uses one reference delay per link, kept over all frames (LESSONS 7). *Absolute* (the default) uses zero, as `H.npy` does. *LOS delay* uses the line-of-sight distance divided by c, which removes the steep phase ramp over frequency and is the same for every run over that link.

Links that carry `traj` and `step` belong to a walk, and their frames are the stored positions. For such a link the timeline steps through the walk, each step a trace of its own, at 1, 2 or 5 steps per second, and one reference delay holds for the whole walk (the line-of-sight delay of its first step when *LOS delay* is chosen). The read-out gives the distance walked along the steps. Time × frequency then shows the stored channel of every step (`H.npy`, at the run's own RBG grid) and *Over frames* the stored metrics along the walk, both at the run's settings; the SNR there uses each side's noise model over its run's bandwidth.

Before a station is used, the viewer checks its pass files against the run: the carrier, the pack format (format 1 or unpacked), the port descriptions, and the row order, by comparing each row's receiver position in the pass sidecar with the link that row is assigned to. A station that fails is refused with the reason, so a misaligned producer cannot show the rays of another user.

**Path gain** is the power for a V-polarised isotropic transmitter, summed over both receive ports (`engine.v_port`). A diffuse pass traced with ±45° ports has no V port and cannot be mixed into one, so its two slants are taken with equal shares.

**SNR** is that of one layer over all ports (`engine.layer_gain`): per resource-block group the largest eigenvalue of H Hᴴ, averaged over the groups. For a user with one port this is maximum-ratio transmission. The training datasets of an export combine a user's two ports the same way.

## Polarisation in the page

A path was traced with V and H ports at both ends, so its 2 × 2 matrix gives the arriving field for any station antenna. `/api/link` sends the matrix and the two directions with every drawn path, and `static/js/polar.js` computes the rest in the page, which is why it follows a slider without a request. It works with vectors in the world frame. An element at a given orientation has the field direction f in the direction of a path, the arriving field E is the sum of the traced ports with the station element's share in each, and the element of the user receives f · E. `tests/test_polar.py` checks the ellipse with hand-made fields and the received power against the engine's path powers.

## The realistic view

`static/js/realistic.js` and its parts are loaded when the view is first opened, and three.js r160 draws it. What costs time is done once. The shadows of everything that stands are drawn into one large map at the start, materials without a texture are merged, and all trees of one model and level of detail are one draw call. Each frame then only chooses the trees by distance and view, moves the bodies, and draws the bodies' shadows into a second, small map. That map belongs to a second light that gives no light, and every material multiplies both shadows into the sun (`realparts.js`, `dress`). Leaves are cut out of a picture by its alpha. Its smaller versions keep the share of each region that is leaf (`cutout.js`), so a sprig neither turns into a blob nor vanishes far away, and at Medium and High an edge covers as many samples of a pixel as it should. Where one level of detail takes over from the next, a tree is drawn in both, each in its share of the pixels. Bodies follow the cubic by which the world itself is stored (`motion.js`), and people walk in the vertex shader in step with the way they have covered.

Nothing is drawn while nothing moves. To measure, open the view in a browser window of its own, because a hidden tab gets only a few frames per second, and run in its console:

```js
const v = (await import(document.querySelector('script[type=module]').src.replace('main.js', 'shape.js'))).realView();
v.setLevel('medium'); await v.measure()      // median and 95th percentile of the frame time, draw calls, triangles
```

## Working with sionna-rt-weber

The two repositories meet in these places, and each is checked:

| Meeting point | Checked by |
|---|---|
| run formats (`campus_rt.rt_run/1`, `/2`, `/4`, `/5`) | the viewer lists only formats it reads and says why it skips a run |
| the reader `rtlib`, a copy of which travels in every project | the functions the viewer needs are looked up when a project is opened ([PROJECT_FORMAT.md](PROJECT_FORMAT.md#the-rtlib-interface)) |
| the engine (`src/sionna/rt/sim`: its command line `cli.py` and its data package `data/`) for new simulations and exports | `INTERFACE` in `sim/data/exportspec.py` against `NEEDS` in `tools.py` |

The trial server and the files a running simulation writes (`progress.json`, `summary.log`) follow `INTERFACE.md` of the engine, and so does the folder `visual/`.

A change that the other side must follow raises `INTERFACE` and `NEEDS` together.

**Releasing.** Raise `VERSION`, run the tests, name the version in this repository's README and in the two READMEs of sionna-rt-weber, tag and release, then run `deploy.sh` for each server.

## Tests

```
python -s -m pytest tests -q -p no:cacheprovider        # about four minutes, two projects and the engine needed (below)
```

The tests read two projects, `static_32` and `pilot_8s`, from `../rt_projects` (`RTVIEWER_TEST_PROJECTS` for another folder). They are not public, because they contain our scene. Without them only `test_dsp.py` runs. The engine is the one next to the viewer, or `RTV_ENGINE`.

Without an NVIDIA GPU the tests run on the processor. On Windows, LLVM then sometimes fails to link a kernel and Dr.Jit ends the process ("could not resolve symbol"), which says nothing about the viewer. Run the file again.

| File | Checks |
|---|---|
| `test_engine.py` | the channel equals `rtlib.synth.synthesize` within 3e-6 for other panels, polarisations, orientations, speeds and grids, and equals the stored `H.npy` at the run's settings; a changed station polarisation or orientation leaves the diffuse pass out |
| `test_cases.py` | single answers: empty selections, links without paths, pruning, slant pairs, the SNR against a singular value decomposition, refused settings, runs with damaged files |
| `test_track.py` | tracking runs against the reader; an export equals the page's channel; stopping, continuing and restarting give the same files; an export whose viewer is gone |
| `test_steps.py` | a run solved every half millisecond, curves stored with a run against its blocks, the stored SNR against the metrics |
| `test_polar.py` | ellipses of hand-made fields, path powers computed in the page against the engine, power of every pair of ports |
| `test_bench.py` | Simulation: what the site offers, the job a draft stands for, movement in the page against the stored world, the trial client with `fake_trial.py` in place of a GPU, progress |
| `test_visual.py` | which projects offer the realistic view, what is served from their folder, the first guess of the quality |
| `test_server.py` | status codes, same-origin rules, the access key and what works without one, slow and too many requests, manifests, versions and tools that do not fit, checks before an export starts |
| `test_dsp.py` | the page's beam-domain code against numpy |

## Files

| File | Content |
|---|---|
| `server.py` | HTTP server (standard library): static files, the API, the same-origin rules |
| `projects.py` | the `.rtviewer` manifest, the per-project rtlib import and its checks, recent projects |
| `track.py` | tracking runs (`campus_rt.rt_run/4` and `/5`): world poses, decoded blocks and previews with their caches, a link at a time as engine paths, curves over time |
| `tools.py` | where the engine is, whether it fits, how its command line is called, and the site folder |
| `newrun.py` | Simulation: passes the page's job to the engine, reads meshes and worlds for the map, writes the commands |
| `trial.py` | keeps the engine's trial server and opens its answers as runs outside every project |
| `progress.py` | simulations under way in the opened folders |
| `engine.py` | run discovery and checks, station cache, per-link paths, antenna terms, channel sum, metrics, shares, spectra, drawn paths |
| `export.py` | exports: plans, trials, jobs; it starts the engine's `cli.py export` for tracking runs and writes static ones itself |
| `VERSION`, `serve.sh`, `deploy.sh`, `start_viewer.cmd` | version, and starting it on a server or on Windows |
| `static/index.html`, `static/css/app.css` | page layout and style |
| `static/js/main.js`, `tabs.js`, `run.js`, `state.js` | the start of the page (imported by no other module), its three views, opening a run, and the state all modules share |
| `static/js/request.js` | asks the server for the current link and draws the answer everywhere |
| `static/js/links.js`, `params.js`, `cards.js`, `timeline.js`, `channelviews.js`, `overtime.js` | the parts of Explore, one file each |
| `static/js/world.js`, `reference.js`, `projectmenu.js`, `saveview.js`, `controls.js` | a tracking run in the scene, comparing, the project menu, saving images and numbers, small form controls |
| `static/js/dsp.js` | the computations of the channel views (beam domain, antenna grids), also run by the tests |
| `static/js/exportview.js`, `overview.js` | the Export view, and the window with the details and checks of a run |
| `static/js/polar.js`, `polarview.js` | polarisation: the computations, and its card and signs in the scene |
| `static/js/bench.js`, `benchsteps.js`, `benchscene.js` | Simulation: the frame, the content of the steps, the map |
| `static/js/draft.js`, `fields.js`, `trialview.js`, `progressview.js`, `bodies.js` | the draft and its job file, controls made from the engine's field table, one tried instant, runs under way, plain shapes of people and vehicles |
| `static/js/shape.js`, `realistic.js`, `realparts.js`, `realtrees.js`, `realactors.js`, `realquality.js`, `cutout.js` | Rays, Plan or Realistic, and the realistic view |
| `static/js/motion.js`, `theme.js` | movement between two sent moments, light and dark and every colour |
| `static/js/scene3d.js` | the 3D scene (three.js) |
| `static/js/charts.js`, `static/js/util.js` | canvas charts, helpers |
| `static/vendor/` | third-party files, see its README |
| `tests/` | the checks above (`conftest.py` builds the synthetic runs) |
| `screenshots/` | the running page |
