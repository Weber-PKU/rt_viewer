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

## Working with sionna-rt-weber

The two repositories meet in three places, and each is checked:

| Meeting point | Checked by |
|---|---|
| run formats (`campus_rt.rt_run/1`, `/2`, `/4`, `/5`) | the viewer lists only formats it reads and says why it skips a run |
| the reader `rtlib`, a copy of which travels in every project | the functions the viewer needs are looked up when a project is opened ([PROJECT_FORMAT.md](PROJECT_FORMAT.md#the-rtlib-interface)) |
| the engine (`src/sionna/rt/sim`: its command line `cli.py` and its data package `data/`) for new simulations and exports | `INTERFACE` in `sim/data/exportspec.py` against `NEEDS` in `tools.py` |

A change that the other side must follow raises `INTERFACE` and `NEEDS` together.

**Releasing.** Raise `VERSION`, run the tests, name the version in this repository's README and in the two READMEs of sionna-rt-weber, tag and release, then run `deploy.sh` for each server.

## Tests

```
python -s -m pytest tests -q -p no:cacheprovider        # about two minutes, two projects needed (below)
```

The tests read two projects, `static_32` and `pilot_8s`, from `../rt_projects` (`RTVIEWER_TEST_PROJECTS` for another folder). They are not public, because they contain our scene. Without them only `test_dsp.py` runs.

| File | Checks |
|---|---|
| `test_engine.py` | the channel equals `rtlib.synth.synthesize` within 3e-6 for other panels, polarisations, orientations, speeds and grids, and equals the stored `H.npy` at the run's settings; a changed station polarisation or orientation leaves the diffuse pass out |
| `test_cases.py` | single answers: empty selections, links without paths, pruning, slant pairs, the SNR against a singular value decomposition, refused settings, runs with damaged files |
| `test_track.py` | tracking runs against the reader; an export equals the page's channel; stopping, continuing and restarting give the same files; an export whose viewer is gone |
| `test_steps.py` | a run solved every half millisecond, curves stored with a run against its blocks, the stored SNR against the metrics, New simulation |
| `test_server.py` | status codes, same-origin rules, the access key, manifests, versions and tools that do not fit, checks before an export starts |
| `test_dsp.py` | the page's beam-domain code against numpy |

## Files

| File | Content |
|---|---|
| `server.py` | HTTP server (standard library): static files, the API, the same-origin rules |
| `projects.py` | the `.rtviewer` manifest, the per-project rtlib import and its checks, recent projects |
| `track.py` | tracking runs (`campus_rt.rt_run/4` and `/5`): world poses, decoded blocks and previews with their caches, a link at a time as engine paths, curves over time |
| `tools.py` | where the engine is, whether it fits, how its command line is called, and the site folder |
| `newrun.py` | New simulation: passes the page's job to the engine, writes the commands |
| `engine.py` | run discovery and checks, station cache, per-link paths, antenna terms, channel sum, metrics, shares, spectra, drawn paths |
| `export.py` | exports: plans, trials, jobs; it starts the engine's `cli.py export` for tracking runs and writes static ones itself |
| `VERSION`, `serve.sh`, `deploy.sh`, `start_viewer.cmd` | version, and starting it on a server or on Windows |
| `static/index.html`, `static/css/app.css` | page layout and style |
| `static/js/main.js`, `static/js/state.js` | the start of the page, its views and opening a run; the state all modules share |
| `static/js/request.js` | asks the server for the current link and draws the answer everywhere |
| `static/js/links.js`, `params.js`, `cards.js`, `timeline.js`, `channelviews.js`, `overtime.js` | the parts of Explore, one file each |
| `static/js/world.js`, `reference.js`, `projectmenu.js`, `saveview.js`, `controls.js` | a tracking run in the scene, comparing, the project menu, saving images and numbers, small form controls |
| `static/js/dsp.js` | the computations of the channel views (beam domain, antenna grids), also run by the tests |
| `static/js/exportview.js`, `static/js/overview.js`, `static/js/newrun.js` | the Export, Overview and New simulation views |
| `static/js/scene3d.js` | the 3D scene (three.js) |
| `static/js/charts.js`, `static/js/util.js` | canvas charts, palettes and helpers |
| `static/vendor/` | third-party files, see its README |
| `tests/` | the checks above (`conftest.py` builds the synthetic runs) |
| `screenshots/` | the running page |
