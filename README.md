# RT viewer

A local web page for inspecting Sionna RT runs link by link and frame by frame. It shows the scene in 3D, the stations and their orientation, the paths by mechanism, and the channel that the selected paths produce through the real panel. Every view is computed from the stored paths (`raw/<bs>_pass<k>`) when it is asked for, so antenna, frequency grid, motion and path selection can all be changed without tracing again.

The viewer is a program of its own and keeps no data. It opens *projects*: folders that hold RT runs and a `.rtviewer` manifest naming the runs folders, their formats and the rtlib that reads them ([PROJECT_FORMAT.md](PROJECT_FORMAT.md)). The campus_rt simulation (`../campus_rt`, runs in the format of `campus_rt/RUN_FORMAT.md`) is one such project.

## Start

From this folder, with the `eiwmac` environment (numpy, torch with CUDA, mitsuba, sionna-rt):

```
python -s server.py --project ../campus_rt --port 8765
```

Then open <http://localhost:8765/>. Without `--project` the server reopens the projects of the last session (`~/.rtviewer/recent.json`), else `../campus_rt`. Further projects can be opened from the page (Project, +, then the folder path). Options: `--project` (repeatable), `--cache-gb` (memory for loaded stations, default 6), `--host`, `--no-warmup`.

At start the server compiles the antenna-pattern kernels on the smallest run (about 3 s). Opening a run loads its stations in the background, the station of the current link first. A diffuse pass takes 2–5 s per station to load and about 0.3 GB in memory, a v04_example run about 1.5 GB in all. After that, a link change at the run's settings answers in 0.2–1 s for 100,000–200,000 paths. A change of the path selection takes about as long, because every view is recomputed from the selected paths. The address bar keeps the run, the link and the reference run (`?run=…&link=…&ref=…&mode=side|split`), so a view can be reopened or shared.

## What the page shows

**Header.** The project (`Project`, with + to open another project folder), the run (`Run`), the comparison (`Compare`) and export.

Comparison works against a saved reference and is off until one is saved. *Save reference* freezes the current run, parameters and path selection. Then change anything, such as the run (dry against live trunks), a parameter (another panel or orientation) or the path selection (diffuse off), and the page compares the current state with the reference while all panels keep showing the current state. The reference chip names what differs (`differs: run, paths`). The reference is always evaluated on the current link, so stepping through the links compares the two states link by link. *Replace* saves the current state as the new reference and × drops it. Off / *Side by side* / *Split* act on the 3D scene only and start at Off: *Side by side* splits the scene into two synchronised views, the reference on the left, and *Split* shows the reference left and the current state right of a draggable divider. Whatever the scene shows, with a reference saved every channel view shows the reference and the current state side by side on one colour scale or one y-axis, and *Over frames* draws the reference dashed on the same axis. The metrics become a table Ref, Current and Δ (current − reference). Parameter groups that differ from the reference are marked ≠ ref, and the *Paths* card states the reference's selection. The scene draws the buildings of the current run for both.

*Export* saves the scene or the channel views as PNG, the current link data as JSON (arrays base64-encoded float32, layout in the file's `note`; current and reference), or the drawn paths, the metrics per frame and the omni metrics as CSV.

**Run** (left). Scene and export variant, material library and overrides, both solver passes, Sionna RT, mitsuba and drjit versions, code version, run time, GPU peak and creation time, from `run.json` and the pass metadata.

**Links** (left). Filters by station, line of sight, road, id or id range (`60-90`) and 2D distance, sorted by id, distance or stored path gain. Links missing in the reference run are greyed. The arrow keys or the round buttons step through the filtered list, and clicking a user in the scene selects its link without moving the view.

**Parameters** (left), grouped and collapsible. A group whose setting differs from the run shows its summary in violet. *Reset* returns the parameters to the run's values and leaves the path selection and the open groups as they are.
- *Base station*: panel rows and columns, element spacing, element pattern, polarisation, and an orientation override (azimuth, downtilt, roll).
- *User*: element pattern and polarisation, and an orientation override. By default each link uses the user orientation it was traced with.
- *Motion*: speed and heading (0° is +x).
- *Frequency grid*: number of PRBs, subcarrier spacing and RBG size. The carrier stays at 3.5 GHz, because the materials were evaluated there.
- *Frames*: time span and step, and the phase reference (see below).
- *Noise model*: transmit power, noise figure and interference allowance of `rtlib.metrics.snr_db` (defaults 30 dBm, 7 dB, 20 dB).
- *Ports*: the element shown in time × frequency, and the slants shown when the user or the panel is dual-polarised.

**Scene** (centre). 3D by default (left drag orbits, right drag pans, wheel zooms) or a plan view. The grip on its bottom edge resizes it (double-click resets), and the page remembers the height. Buildings are coloured by material. The display button at the bottom left opens *Clip*, which cuts everything above a height, *Opacity*, the building opacity, so that rays in the street stay visible, *Rays*, the opacity range of the rays (default 0.25–0.90: the strongest drawn ray gets the upper value and the weakest the lower one), and *Thickness*, which scales every ray width. Each station is drawn as a mast with its panel (enlarged 8 times, one dot per element), the boresight arrow showing azimuth and downtilt, and the 3 dB cone of the 38.901 element (65°). The user is a violet sphere with its antenna: the rod is the element's local z axis (the axis of a V element), the small arrow its local x axis, and the grey arrow on the ground the heading. *Link* / *Path* set what a click selects first. In *Link* mode (default) a click selects the nearest user within 12 px even under rays and keeps the view; in *Path* mode it selects the ray under the pointer. Hovering a ray shows its interaction sequence, delay and power; clicking it pins it in the *Path* card. The locate button resets the view to the station and the user of the current link. The top-left corner shows the path gain of the selected paths and the link's line-of-sight state and distance. The layers button hides other users, other stations or the beam cone.

**Timeline** (centre). Play, playback rate (ms of channel time per second, or steps per second on a walk), and a scrubber. The frames come from one snapshot through the Doppler shift of every path, for the speed and heading set in *Motion*, which holds over about 0.25 m. The scrubber turns orange beyond that distance and the read-out warns. The current frame drives the user position, the antenna-domain, beam-domain and antenna × frequency views and the panel metrics.

**Channel views** (centre). The 4 × 8 panel channel synthesised from the selected paths, element order as in Sionna (column by column, top row first). They sit in their own panel, which scrolls while the scene and the timeline stay in place. Each card has an enlarge button and a hover read-out.
- *Antenna domain*: magnitude or phase (relative to element 1) of the 4 × 8 panel at the centre PRB.
- *Beam domain*: power of the 2D DFT of the panel, oversampled 1, 2, 4 or 8 times per dimension (default 1) and averaged over the PRBs.
- *Antenna × frequency*: magnitude per element and PRB.
- *Time × frequency*: magnitude of one element over all frames and PRBs, with the current frame marked.
- *Power delay profile*: power per delay bin, one line per mechanism and the total shaded.
- *Angular spectrum*: power per 2° of azimuth of departure or arrival (AoD, AoA) or elevation of departure or arrival (EoD, EoA), per mechanism. Departure charts mark the boresight and the ±32.5° edges of the element beam.
- *Doppler spectrum*: power per Doppler bin for the set speed and heading.
- *Over frames*: panel power, SNR, eType II loss or participation ratio per frame.

**Metrics** (right). At the current frame: panel power (mean element power at the RBG centres), SNR (`snr_db`), eType II loss and participation ratio (`rtlib.metrics.panel_metrics`, 4 × 8 panels only). From the selected paths, for an isotropic V transmitter and both receive ports (`rtlib.metrics.propagation_metrics`, as in `metrics.json`): path gain, delay spread, K-factor, ASD, ASA, ZSD and ZSA. Then the path counts by mechanism and the values stored in `metrics.json` for this link.

**Paths** (right). Toggles by mechanism, by number of interactions and by material. Turning a material off removes every path that touches it. The drawing keeps the strongest N rays within a threshold below the strongest one. Rays are coloured by mechanism or by power. With *Width by power* a ray holding the average power of the drawn rays is 1.3 px wide, and the width grows with the square root of its power share, between 0.8 and 3 px, so that many rays of similar power stay thin; opacity already follows power. *Reset* restores the default selection and drawing. Diffuse paths can be drawn as their scatter points. *Prune the channel too* applies the strongest-N and threshold rule to the channel and metrics as well. Interaction points are stored for every first-pass path but only for the strongest diffuse paths of each link (`vertex_top`, 2,000 in v04_example), so the remaining diffuse paths enter the channel without being drawable.

**Contribution** (right). Power shares by mechanism and by number of interactions over all paths of the link, so that a mechanism switched off shows how much it carried. Every row has a check box that includes or excludes the mechanism, interaction count or material, the same selection as the chips of the *Paths* card. For materials the card shows the power of the paths touching each material. A path touching two materials counts in both, so these shares overlap and do not add up to one. *Panel* weighs every path with the real panel element and user antenna, which is what the scheduler sees (LESSONS 31). *Omni* uses isotropic antennas. The note gives the share of the power that the selection holds. *Reset* includes every mechanism, interaction count and material again.

## How the channel is computed

For each path, `rtlib.synth.port_weights` maps the traced port matrix to the real station element and user element, and `rtlib.synth.element_positions` adds the synthetic-array phase of every panel element. These are the per-path terms of `rtlib.synth.synthesize`. The engine (`engine.py`) then sums the paths on the GPU in chunks over paths and frames, because `synthesize` would hold a paths × frames × frequencies array (several GB for 100,000 diffuse paths and 100 frames). It computes only what the views use: the RBG centres for the metrics, the PRBs for the views (frames thinned when frames × PRBs × ports exceeds 700,000), and one element for time × frequency. At the run's settings the result equals `H.npy` (see Tests).

The paths fall into four exclusive classes, so their shares add up to one. A path is *diffuse* if it has a diffuse interaction, *diffraction* if it has a diffraction and no diffuse interaction, *specular* if it has only specular reflections, and *line of sight* if it has none. Refraction, off in every run so far, would count as specular.

The first pass was traced with V/H ports at both ends, so any panel, polarisation and orientation of the station and any user element and orientation apply to it. The diffuse pass was traced at the station's real orientation with a V element. Its array geometry and element gain may change, but Sionna's diffuse model depends on the incident polarisation (LESSONS 16). When the station's polarisation or orientation differs from the traced one, the diffuse pass is therefore left out of the panel channel. The page says so in the scene, the *Paths* card and the *Contribution* card, and the panel shares then cover the first pass only.

The carrier phase uses one reference delay per link, kept over all frames (LESSONS 7). *Absolute* (the default) uses zero, as `H.npy` does. *LOS delay* uses the line-of-sight distance divided by c, which removes the steep phase ramp over frequency and is the same for every run over that link.

Links that carry `traj` and `step` belong to a walk, and their frames are the stored positions. For such a link the timeline steps through the walk, each step a trace of its own, and one reference delay holds for the whole walk (the line-of-sight delay of its first step when *LOS delay* is chosen). Time × frequency then shows the stored channel of every step (`H.npy`, RBG centres) and *Over frames* the stored metrics along the walk, both at the run's settings. The run's settings (panel, user element, PRBs, SCS, RBG size) come from `run.json` and `stations.json`.

## API

All responses are JSON. Arrays are `{dtype, shape, b64}`: little-endian float32, with complex values as a trailing [re, im] axis.

| Request | Returns |
|---|---|
| `GET /api/runs` | `projects` (key, name, path, formats, rtlib path, version and commit) and `runs`: id (`<project>:<site>/<group>/<run>`), project, path, format, name, note, group, links, stations, created, sionna_rt, scene |
| `GET /api/projects` | the open projects and the recently opened folders |
| `POST /api/projects/open` | body `{path}`: open the project folder (its `.rtviewer`), or rescan it if open; error 400 with the reason otherwise |
| `POST /api/projects/close` | body `{key}` |
| `GET /api/run?id=<run>[&bs=<station>]` | `info` (run.json), `meta` (meta.json without the job), `project`, `library` (rtlib path, version, commit), `stations`, `links` (with the stored metrics), `materials` (properties and objects per material), `scene_files`, `passes` (trace settings, ports, versions, vertex_top per pass), `siblings` (runs of the same group), `walks`, `system`, `defaults`. Starts loading the run's stations in the background, `bs` first. |
| `GET /api/scene?run=<run>&file=<name>.ply` | the PLY file of the radio mesh |
| `POST /api/link` | body `{run, link, settings, want_h}`, see below |
| `POST /api/preload` | body `{run, bs}`: load a run's stations in the background |
| `GET /api/status` | loaded stations, cache use and budget |

`settings` overrides any part of the defaults (`defaults` in `/api/run`, `DEFAULTS` in `engine.py`). `null` means "as in the run".

```
bs:      num_rows, num_cols, vertical_spacing, horizontal_spacing (wavelengths), pattern, polarization,
         orientation_deg [azimuth, downtilt, roll]
ue:      pattern, polarization, orientation_deg [yaw, pitch, roll]
motion:  speed_kmh (3), heading_deg (0)
freq:    num_prb, scs_khz, rbg_size
time:    span_ms (100), step_ms (1)             span 0 gives the single instant t = 0
noise:   p_tot_dbm (30), nf_db (7), iot_db (20), noise_dbm_hz (-174)
tau_ref: "absolute" | "los"
filters: classes [los, specular, diffraction, diffuse], depths (null = all), materials_off [], prune_channel
draw:    n (100), rel_db (-40), basis ("panel" | "omni"), diffuse_points
port:    q (user slant), s (station slant), m (element of the time x frequency view)
```

The response of `/api/link`:

| Field | Content |
|---|---|
| `link`, `station`, `stored_metrics` | the link, its station and its row of `metrics.json` |
| `settings`, `resolved` | the merged settings, and what they resolve to: arrays, orientations, velocity, frequencies of the PRBs and RBGs, frame times, reference delay, the time over which the frames hold |
| `diffuse_excluded`, `excluded_passes`, `warnings` | whether the diffuse pass was left out of the channel and why; frames beyond 0.25 m |
| `classes`, `materials`, `counts` | path counts by class, interaction count, material and pass, all paths and selected |
| `shares` | per basis (`panel`, `omni`): shares by class, interaction count and material over all paths, the share held by the selection, the total power |
| `spectra` | per view (`delay`, `aod_az`, `aoa_az`, `aod_el`, `aoa_el`, `doppler`): bin range, label, and power per class and bin `[4, bins]` for both bases, selected paths only |
| `metrics` | `omni`: `propagation_metrics` of the selection. `panel`: panel power, SNR, eType II loss and participation ratio per frame |
| `paths` | `rays` (the drawn paths: points, class, interaction types and materials, delay, power in both bases and relative to the strongest, departure and arrival angles, Doppler), `scatter` (diffuse scatter points and their relative power), counts of selected, drawable and drawn paths |
| `channel` | `H` [frames, PRBs, ports] and the frame indices it holds, `tf` [frames, PRBs] for one element, the port layout (Q, S, rows, cols) |
| `H0` | the channel at the RBG centres and t = 0 [RBGs, ports], the counterpart of `H.npy` |
| `timing` | seconds spent loading, on the antenna terms, on the channel and on the paths |

## Tests

```
python -s -m pytest tests -q -s                                   # dev/rf_test of ../campus_rt
VIEWER_TEST_RUNS=all python -s -m pytest tests -q -s              # every run of the project
RTVIEWER_TEST_PROJECT=<folder> python -s -m pytest tests -q -s    # another project
```

`tests/test_engine.py` holds two separate checks of the channel, plus two of the bookkeeping.

1. *Engine.* On the same loaded paths, the engine equals `rtlib.synth.synthesize` within 3e-6 at the run's settings and at other panels, elements, polarisations, orientations, speeds, frequency grids and reference delays. Its complex64 sum, used for the frames and views, must agree within 2e-5. This check depends neither on the Sionna version nor on the pack format. Measured: 4e-8 (complex64 3e-6) on every run, including links of 155,000 paths.
2. *Provenance.* At the run's settings, the channel at the 14 RBG centres and t = 0 equals `H.npy` for every link. The tolerance is 1e-4 when the run was traced with the local sionna-rt version and its raw files are not packed, and 3e-3 otherwise; the test prints which case applied and why (`VIEWER_TEST_TOL` overrides it). On this machine (sionna-rt 2.2.0), `dev/rf_test` reproduces `H.npy` to 5e-8. The v04_example runs, traced with 2.0.1 and packed, reproduce it to a median of 1e-4 and at most 1.4e-3. A complex128 recomputation gives the same numbers, so the difference comes from the Sionna version that evaluates the antenna patterns.
3. The class and interaction shares add up to one in both power bases.
4. A changed station orientation or polarisation leaves the diffuse pass out; another element pattern or array size does not.

The channel at t = 0 (`H0`, the counterpart of `H.npy`) is summed in complex128, the frames and views in complex64.

## Files

| File | Content |
|---|---|
| `server.py` | HTTP server (standard library): static files and the API |
| `projects.py` | the `.rtviewer` manifest, the per-project rtlib import, recent projects |
| `engine.py` | run discovery, station cache, per-link paths, antenna terms, channel sum, metrics, shares, spectra, drawn paths |
| `PROJECT_FORMAT.md` | the project convention shared with the producers of the data |
| `static/index.html`, `static/css/app.css` | page layout and style |
| `static/js/main.js` | page state, requests, panels, channel views, timeline, export |
| `static/js/scene3d.js` | the 3D scene (three.js) |
| `static/js/charts.js`, `static/js/util.js` | canvas charts, palettes and helpers |
| `static/vendor/` | three.js r160 with its controls, PLY loader and line addons; Inter and JetBrains Mono (SIL OFL) |
| `tests/test_engine.py` | the checks above |
| `screenshots/` | the running page |
