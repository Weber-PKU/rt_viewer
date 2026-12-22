# RT viewer

A local web page for inspecting Sionna RT runs link by link and frame by frame. It shows the scene in 3D, the stations and their orientation, the paths by mechanism, and the channel that the selected paths produce through the real panel. Every view is computed from the stored paths (`raw/<bs>_pass<k>`) when it is asked for, so antenna, frequency grid, motion and path selection can all be changed without tracing again.

The viewer is a program of its own and keeps no data. It opens *projects*: folders that hold RT runs and a `.rtviewer` manifest naming the runs folders, their formats and the rtlib that reads them ([PROJECT_FORMAT.md](PROJECT_FORMAT.md)). The runs come from [sionna-rt-weber](https://github.com/Weber-PKU/sionna-rt-weber), our build of Sionna RT, and its simulation tools ([rtflow](https://github.com/Weber-PKU/sionna-rt-weber/blob/weber/main/rtflow/README.md)), in the run formats documented there. Two kinds of project are common:
- a *site folder* such as `../campus_rt`, whose `.rtviewer` reads its runs with the current rtflow;
- a *packed project* (`rt_projects/<name>/`, written by rtflow's `pack_project.py` for each tracked run), which carries its own copy of `rtlib` and opens the same way years later.

Current version: **v1.6.1** (2026-12-21). It opens two kinds of project: **tracking** (a moving world, every path stored each millisecond) and **static** (fixed positions, one snapshot), and goes with sionna-rt-weber `weber/main`; see the [releases](https://github.com/Weber-PKU/rt_viewer/releases).

## Showcase

**3D link view and synthesized channel panels** — Link 101 (station J, 29.0 m line of sight, 204,987 paths) in `t12_live` at 3.50 GHz (4 × 8 panel, 106 PRBs). Rays are coloured by mechanism (LOS, specular, diffraction, diffuse); the left panel shows run provenance, link filters and antenna parameters, the right panel shows metrics, path filters and power shares, and the bottom pane renders antenna, beam, antenna × frequency and time × frequency views from the stored paths.

![3D link view with rays coloured by mechanism and synthesized channel views](screenshots/01_link_3d_t12_live.png)

**Reference comparison (path-selection ablation)** — Synchronised side-by-side 3D views, paired heatmaps on shared colour scales, and a `REF / CURRENT / Δ` metrics table comparing all 204,987 paths (reference) against the same link with diffuse paths switched off (6,172 paths), isolating the diffuse contribution to eType II loss (−3.76 dB to −4.48 dB) and participation ratio (3.39 to 2.95).

![Side-by-side reference comparison with diffuse paths switched off](screenshots/02_reference_compare_diffuse_off.png)

**Plan view, power colouring and diffuse scatter points** — Top-down view of the same link with rays coloured by power relative to the strongest path (−34 dB to 0 dB) and diffuse paths rendered as scatter points rather than full polylines (71 rays and 29 scatter points drawn).

![Plan view with rays coloured by relative power and diffuse paths shown as scatter points](screenshots/03_plan_power_colour_diffuse_points.png)

**Cross-run comparison (material change)** — Comparing `t12_live` (live-wood trunks, reference) against `t12_dry` (ITU dry-wood trunks, current) on link 101 with a 14 m height clip. Side-by-side power delay profiles and azimuth-of-departure spectra expose the propagation shift directly: delay spread drops from 76.8 ns to 29.2 ns and K-factor rises from 7.3 dB to 13.1 dB.

![Cross-run comparison of live-wood and dry-wood trunks with side-by-side delay and angular spectra](screenshots/06_reference_live_vs_current_dry.png)

## Start

From this folder, with the `eiwmac` environment (numpy, torch with CUDA, mitsuba, sionna-rt):

```
python -s server.py --projects-root ../rt_projects --port 8765
```

Then open <http://localhost:8765/>. `--projects-root` opens every project in a folder, and those that arrive later when the page is reloaded; `start_viewer.cmd` starts it this way. Without either option the server reopens the projects of the last session (`~/.rtviewer/recent.json`). Further projects can be opened from the page (Project, +, then the folder path). Options: `--project` (repeatable), `--cache-gb` (memory for loaded stations, default 6), `--host`, `--no-warmup`, `--allow-remote-projects`, `--key-file`.

To reach a viewer on another machine, start it there with `--host 0.0.0.0 --key-file <file>`, the file holding a random key of letters and digits, and open `http://<machine>:8765/?key=<key>` once; the browser keeps the key as a cookie. Without a key anyone who can reach the port can read the runs and start exports. The connection is not encrypted, so use it inside a network you trust, or through an SSH tunnel.

Opening a project imports its rtlib, which then runs with your permissions, so open only folders you trust. The server answers the page itself and nothing else: it listens on this computer, accepts only a `localhost` host name, refuses requests from other web origins, and takes JSON bodies only. From the page it opens projects whose rtlib lies inside the project folder; an rtlib elsewhere needs the project on the command line. With `--host` set beyond this computer, opening and closing projects from the page is off unless `--allow-remote-projects` is given.

At start the server compiles the antenna-pattern kernels on the smallest run (about 3 s). Opening a run loads its stations in the background, the station of the current link first. A diffuse pass takes 2–5 s per station to load and about 0.3 GB in memory, a v04_example run about 1.5 GB in all. After that, a link change at the run's settings answers in 0.1–0.7 s for 30,000–200,000 paths. A change of the path selection takes about as long, because every view is recomputed from the selected paths. The address bar keeps the run, the link and the reference run (`?run=…&link=…&ref=…&mode=side|split`), so a view can be reopened or shared.

## What the page shows

**Header.** Three views of a run: *Explore* (one link in detail, described below), *Export* and *Overview* (`&view=export|overview` in the address). Then the project (`Project`, with + to open another project folder or close an open one), the run (`Run`) and, in Explore, the comparison (`Compare`) and *Save view*.

Comparison works against a saved reference and is off until one is saved. *Save reference* freezes the current run, parameters and path selection. Then change anything, such as the run (dry against live trunks), a parameter (another panel or orientation) or the path selection (diffuse off), and the page compares the current state with the reference while all panels keep showing the current state. The reference chip names what differs (`differs: run, paths`); settings that act the same, such as a value set explicitly to the run's own, count as equal. The reference is always evaluated on the current link, so stepping through the links compares the two states link by link. A link is compared only if the reference run has it at the same place and station; otherwise the page says why, and the link is greyed in the list. *Replace* saves the current state as the new reference and × drops it. Off / *Side by side* / *Split* act on the 3D scene only and start at Off: *Side by side* splits the scene into two synchronised views, the reference on the left, and *Split* shows the reference left and the current state right of a draggable divider. Each side shows its own station panel, orientation, user and rays; the buildings are those of the current run. Whatever the scene shows, with a reference saved every channel view shows the reference and the current state side by side on one colour scale or one y-axis, each drawn with its own frequency grid, ports and markers, and *Over frames* draws the reference dashed on the same axis. The reference frame shown is the one at the same time as the current frame; where the reference has no frame (a shorter span), its views and metrics are empty. The metrics become a table Ref, Current and Δ (current − reference). Parameter groups that differ from the reference are marked ≠ ref, and the *Paths* card states the reference's selection.

*Save view* saves the scene or the channel views as PNG, the link data of both sides as JSON (arrays base64-encoded float32, layout in the file's `note`), or a CSV whose rows all name their side, run and link: the settings of each side, the drawn paths, the panel metrics per frame and the omni metrics.

**Run** (left). Scene and export variant, material library and overrides, both solver passes, Sionna RT, mitsuba and drjit versions, the rtlib that reads the run (path, version, commit) and the local sionna-rt, code version, run time, GPU peak and creation time, from `run.json` and the pass metadata.

**Links** (left). Filters by station, line of sight, road, id or id range (`60-90`) and 2D distance, sorted by id, distance or stored path gain. Links that the reference cannot be compared on are greyed. The arrow keys or the round buttons step through the filtered list, and clicking a user in the scene selects its link without moving the view.

**Parameters** (left), grouped and collapsible. A group whose setting differs from the run shows its summary in violet. *Reset* returns the parameters to the run's values and leaves the path selection and the open groups as they are.
- *Base station* (named after the current link's station): panel rows and columns, element spacing, element pattern, polarisation, and an orientation override (azimuth, downtilt, roll). The override starts at the traced angles, and the sliders snap back to them, so the diffuse pass can be kept.
- *User*: element pattern and polarisation, and an orientation override. By default each link uses the user orientation it was traced with.
- *Motion*: speed and heading (0° is +x).
- *Frequency grid*: number of PRBs, subcarrier spacing and RBG size. The carrier is the run's (`frequency_hz`), because the materials were evaluated there.
- *Frames*: time span and step, and the phase reference (see below). A response holds at most 2001 frames; a longer span keeps its length with a coarser step, and the page says so.
- *Noise model*: transmit power, noise figure and interference allowance of `rtlib.metrics.snr_db` (defaults 30 dBm, 7 dB, 20 dB), over the bandwidth of the PRBs.
- *Ports*: the element shown in time × frequency, and the slant pair when the user or the panel is dual-polarised. The slant pair is used everywhere: antenna views, panel metrics, and the panel power of every path in the shares, spectra and drawing.

**Scene** (centre). 3D by default (left drag orbits, right drag pans, wheel zooms) or a plan view. The grip on its bottom edge resizes it (double-click resets), and the page remembers the height. Buildings are coloured by material. The display button at the bottom left opens *Clip*, which cuts everything above a height, *Opacity*, the building opacity, so that rays in the street stay visible, *Rays*, the opacity range of the rays (default 0.40–0.95: the strongest drawn ray gets the upper value and the weakest drawn ray or point the lower one), and *Thickness*, which scales every ray width. Below them are the settings of the drawing, described under *Paths & Contribution*. Each station is drawn as a mast with its panel (enlarged 8 times, one dot per element), the boresight arrow showing azimuth and downtilt, and the 3 dB cone of the 38.901 element (65°). The user is a violet sphere with its antenna: the rod is the element's local z axis (the axis of a V element), the small arrow its local x axis, and the grey arrow on the ground the heading. *Link* / *Path* set what a click selects first. In *Link* mode (default) a click selects the nearest user within 12 px even under rays and keeps the view; in *Path* mode it selects the ray under the pointer. Hovering a ray shows its interaction sequence, delay and power; clicking it pins it in the *Path* card, and the pin follows the same path when the settings change. The locate button resets the view to the station and the user of the current link. The top-left corner shows the path gain of the selected paths and the link's line-of-sight state and distance. The layers button hides other users, other stations or the beam cone.

**Timeline** (centre). Play, playback rate (ms of channel time per second), and a scrubber. The frames come from one snapshot through the Doppler shift of every path, for the speed and heading set in *Motion*, which holds over about 0.25 m. The scrubber turns orange beyond that distance and the read-out warns. The current frame drives the user position, the antenna-domain, beam-domain and antenna × frequency views and the panel metrics. With a span of zero there is one frame and nothing to play.

**Channel views** (centre). The panel channel synthesised from the selected paths, element order as in Sionna (column by column, top row first). They sit in their own panel, which scrolls while the scene and the timeline stay in place. Each card has an enlarge button, which opens the chart with its controls, and a hover read-out. A view without power (nothing selected, or every selected path in an excluded pass) says so instead of drawing a floor.
- *Antenna domain*: magnitude or phase (relative to element 1) of the panel at the centre PRB.
- *Beam domain*: power of the 2D DFT of the panel, oversampled 1, 2, 4 or 8 times per dimension (default 1) and averaged over the PRBs. Zero frequency sits at the centre of the plot for any panel size. *u* counts cycles per element along the panel's columns, positive towards the panel's local +y (to the left when looking along the boresight); *v* counts them along the rows, positive upwards. A path leaving in local direction k peaks at u = d_h k_y and v = d_v k_z, with the spacings in wavelengths, so the usual downward paths of a raised station sit below the centre.
- *Antenna × frequency*: magnitude per element and PRB.
- *Time × frequency*: magnitude of one element over all frames and PRBs, with the current frame marked.
- *Power delay profile*: power per delay bin, one line per mechanism and the total shaded. The window covers 99.99 % of the selected power (at most 3000 ns); the subtitle gives the share beyond it when that exceeds 0.1 %.
- *Angular spectrum*: power per 2° of azimuth of departure or arrival (AoD, AoA) or elevation of departure or arrival (EoD, EoA), per mechanism. Departure charts mark the boresight, and for the 38.901 element also the ±32.5° edges of its beam.
- *Doppler spectrum*: power per Doppler bin for the set speed and heading.
- *Over frames*: panel power, SNR, eType II loss or participation ratio per frame, the part beyond 0.25 m shaded.

When frames × PRBs × ports exceed 700,000, the views keep every second (or n-th) frame, and a view between two kept frames shows the nearest one and says so in its subtitle.

**Metrics** (right). At the current frame: panel power (mean element power at the RBG centres), SNR (`snr_db`), eType II loss and participation ratio (`rtlib.metrics.panel_metrics`, 4 × 8 panels only, and only where campus_rt's `eiwmac/csi_fb.py` can be found; otherwise the page warns and shows —). From the selected paths, for an isotropic V transmitter and both receive ports (`rtlib.metrics.propagation_metrics`, as in `metrics.json`): path gain, delay spread, K-factor (— without a selected line-of-sight path), ASD, ASA, ZSD and ZSA. Then the path counts by mechanism and the values stored in `metrics.json` for this link. Without power in the selection every panel metric is —.

**Paths & Contribution** (right). One card for the selection of paths and what it contributes. Each mechanism, interaction count and material appears once, with its check box, its path count and its power share over all paths of the link, so that a mechanism switched off shows how much it carried. Turning a material off removes every path that touches it. For materials the card shows the power of the paths touching each material; a path touching two materials counts in both, so these shares overlap and do not add up to one. *Panel* weighs every path with one real panel element and the user antenna for the slant pair of *Ports*, which is what the scheduler sees (LESSONS 31). *Omni* uses isotropic antennas. The note gives the share of the power that the selection (or the pruned channel) holds. *Reset* includes everything again and restores the default drawing.

**Drawing** (display settings of the scene, below *Thickness*). The drawing keeps the strongest N paths within a threshold below the strongest one; with *Diffuse as Points* the diffuse ones among them are drawn as their scatter point, so N bounds rays and points together. Rays are coloured by mechanism or by power. With *Width by power* a ray holding the average power of the drawn rays is 1.3 px wide, and the width grows with the square root of its power share, between 0.8 and 3 px, so that many rays of similar power stay thin; opacity already follows power. *Reset* restores the default selection and drawing. *Prune the channel too* applies the strongest-N and threshold rule to all selected paths, with or without stored points, and then the channel, the metrics, the spectra, the counts and the selected share all use the paths it keeps. Interaction points are stored for every first-pass path but only for the strongest diffuse paths of each link (`vertex_top`, 2,000 in v04_example), so the remaining diffuse paths enter the channel without being drawable. When the panel power is undefined for the selected paths (the diffuse pass left out), the drawing ranks them by omni power and says so.

## Tracked worlds (`campus_rt.rt_run/4`)

A `/4` run holds one world window in which every path is tracked at 1 ms ([RUN_FORMAT_4.md](https://github.com/Weber-PKU/sionna-rt-weber/blob/weber/main/rtflow/docs/RUN_FORMAT_4.md)). It opens in the same layout as a static run, read in the mode that fits it. The address carries the run, the link and the tick (`/?run=<run>&link=<id>&tick=<ms>`); the old `/track` address redirects there.

- **Run and links.** The Run card describes the window, the files, the agents and the UEs. The link list is station × UE, with the distance at the start of the window.
- **Timeline.** World time over the window at 1 ms: the scrubber, play and rate (ms of world time per second), step buttons (±1, ±10, ±100 ms), a tick field, and the arrow keys (left and right step the time, up and down the links; Shift steps 10 ms, Ctrl 100 ms). Dragging the scrubber (or the power-over-time chart) updates the paths, the table, the metrics and the contribution as it moves: one request at a time, at least 100 ms apart, and the last position is always requested. Ticks on the scrubber mark the previews. At each tick the agents (pedestrians, cyclists, cars) and the UEs stand at their poses, read from `world/traj.npz` by the documented rule (cubic Hermite on 10 ms knots); the UE tracks of the window are drawn on the ground and the carrier of the selected UE is highlighted.
- **Metrics and channel.** The selected link at the tick goes through the code of a static link: the per-ms paths of the first (and third) pass with V/H ports at both ends, the UE orientation and velocity from the world at that tick, and the diffuse paths of the preview. So the metrics, the contribution, the spectra and the channel views are the ones of a static run, at one instant. *Motion* and *Frames* are not offered, since the world sets them. *Save reference* freezes the current Parameters: the reference is the same run at the same tick with those Parameters, so a change of antenna or frequency grid can be compared while the time moves.
- **Geometry.** Per-ms paths carry no interaction points, so the scene draws those paths of the tick that the preview nearest in time holds; the timeline and the *Paths & Contribution* card name that tick and say how many paths have no points and are counted but not drawn.
- **Diffuse.** Per-ms diffuse paths are not stored. The diffuse paths are the preview's strongest ones, at the preview tick. Their count carries a short label, "500 (preview, 57%)", with the share from `kept_power_share`; the tooltip explains that the metrics include only these diffuse paths. The counts of the other mechanisms are the complete per-ms counts.
- **Power over time.** A chart with the total power, the power per class and the strongest path of the selected link against time over the whole window, with a marker at the tick; a click or drag on it moves the time. *Strongest paths* shows the five paths with the most energy, and a pinned path adds its own curve. *SNR* shows the SNR of the Metrics card over the window, computed exactly (the same synthesis through the panel, with the current Parameters) every 10 ms in the background; it fills in about a minute for an 8 s window. The server reads the link's blocks in a background thread, so the chart fills while it works; the first view of a link costs one decode per block (about 1 s per 1 s block), later views come from the cache. *Time × frequency* and *Over frames* are not shown, because a response holds one instant.

**Overview.** What the run is, its records and its acceptance check, and a top view of the stations and user tracks.

**Export.** The whole run on the plan, with the page's own scene and timeline: play the world and see the users move, the chosen links as lines and the chosen part of every track in bold.
- **Links** (left): a table of users and stations with the mean power of every link. Tick single links, a user or a station, or click a user on the plan.
- **Time** (below): the power of the chosen links over the run. Drag a range; click to move the time.
- **What to write, Frequency, Antennas** (right): channels and path tables, the diffuse pass (none, the stored preview, or solved again in full), one file per link or a training dataset, the grid with its bandwidth and point spacing, and the antennas. The antennas start at 64 cross-polarised station ports and one cross-polarised user pair, whatever the run was made with.
- **Time and size.** The page tries a small piece of the export by itself and shows the time and size it measured, with one channel to look at. Before that it uses earlier exports of the same kind on this computer (`~/.rtviewer/export_times.json`). The full diffuse pass takes the GPU for about a minute, so it is tried only on *Try now*.
- **Exports of this project** (left): a running export can be stopped and continued; one that was cut off by a crash or a restart continues too. *Discard* deletes an unfinished one. *Same settings* fills the form from an earlier one.

*For the server* gives the same export as commands for the server that made the project; running them again continues an interrupted export. Tracking runs are exported by rtflow's `tools/track_export.py` only ([EXPORT_FORMAT.md](https://github.com/Weber-PKU/sionna-rt-weber/blob/weber/main/rtflow/docs/EXPORT_FORMAT.md)); set `RTV_RTFLOW` and `RTV_WEBER3_PYTHON` if rtflow or the Python with sionna-rt weber.3 are elsewhere.

Memory. A block holds one station's links for `block_ms`. The server decodes it once per link, pass and block and keeps it compactly (about 100 bytes per path and tick) in a cache of 1.5 GiB, so stepping through a block stays fast.

## How the channel is computed

For each path, `rtlib.synth.port_weights` maps the traced port matrix to the real station element and user element, and `rtlib.synth.element_positions` adds the synthetic-array phase of every panel element at the run's carrier. These are the per-path terms of `rtlib.synth.synthesize`. The engine (`engine.py`) then sums the paths on the GPU in chunks over paths and frames, because `synthesize` would hold a paths × frames × frequencies array (several GB for 100,000 diffuse paths and 100 frames). It computes only what the views use: the RBG centres for the metrics, the PRBs for the views (frames thinned when frames × PRBs × ports exceeds 700,000), and one element for time × frequency. A request whose outputs would exceed 1.5 GB on the GPU is refused with the reason. At the run's settings the result equals `H.npy` (see Tests).

The paths fall into four exclusive classes, so their shares add up to one. A path is *diffuse* if it has a diffuse interaction, *diffraction* if it has a diffraction and no diffuse interaction, *specular* if it has only specular reflections, and *line of sight* if it has none. Refraction, off in every run so far, would count as specular.

The first pass was traced with V/H ports at both ends, so any panel, polarisation and orientation of the station and any user element and orientation apply to it. The diffuse pass was traced at the station's real orientation with a V element. Its array geometry and element gain may change, but Sionna's diffuse model depends on the incident polarisation (LESSONS 16). When the station's polarisation or orientation (compared modulo 360°) differs from the traced one, the whole diffuse pass, recognised by its trace settings, is therefore left out of the panel channel. The page says so in the scene, the *Paths* card and the *Contribution* card, and the panel shares then cover the first pass only. Any other failure to apply the antennas to a pass is reported as an error, never as an exclusion.

The carrier phase uses one reference delay per link, kept over all frames (LESSONS 7). *Absolute* (the default) uses zero, as `H.npy` does. *LOS delay* uses the line-of-sight distance divided by c, which removes the steep phase ramp over frequency and is the same for every run over that link.

Links that carry `traj` and `step` belong to a walk, and their frames are the stored positions. For such a link the timeline steps through the walk, each step a trace of its own, at 1, 2 or 5 steps per second, and one reference delay holds for the whole walk (the line-of-sight delay of its first step when *LOS delay* is chosen). The read-out gives the distance walked along the steps. Time × frequency then shows the stored channel of every step (`H.npy`, at the run's own RBG grid) and *Over frames* the stored metrics along the walk, both at the run's settings; the SNR there uses each side's noise model over its run's bandwidth.

Before a station is used, the viewer checks its pass files against the run: the carrier, the pack format (format 1 or unpacked), the port descriptions, and the row order, by comparing each row's receiver position in the pass sidecar with the link that row is assigned to. A station that fails is refused with the reason, so a misaligned producer cannot show the rays of another user.

## API

All responses are JSON. Arrays are `{dtype, shape, b64}`: little-endian float32, with complex values as a trailing [re, im] axis. POST bodies are JSON (`Content-Type: application/json`, at most 1 MiB). Errors carry `{error}` with status 400 (invalid request or settings), 403 (another host or origin), 404 (unknown run, link or path), 413 (body too large), 415 (not JSON) or 422 (the run's files are inconsistent or unsupported).

| Request | Returns |
|---|---|
| `GET /api/runs` | `projects` (key, name, path, formats, rtlib path, version, commit and environment, skipped run folders with reasons) and `runs`: id (`<project key>:<site>/<group>/<run>`), project, path, format, name, note, group, links, stations, created, sionna_rt, scene, walk, frequency_hz |
| `GET /api/projects` | the open projects, the recently opened folders, and `can_open` (whether the page may open and close projects) |
| `POST /api/projects/open` | body `{path}`: open the project folder (its `.rtviewer`), or rescan it if open |
| `POST /api/projects/close` | body `{key}` |
| `GET /api/run?id=<run>[&bs=<station>]` | `summary`, `info` (run.json), `meta` (meta.json without the job and materials), `project`, `library` (rtlib path, version, commit, environment), `stations`, `links` (with the stored metrics), `materials` (properties and objects per material), `scene_files`, `passes` (trace settings, ports, versions, vertex_top and pack per pass), `siblings` (runs of the same group), `walks`, `walk_H` (the stored channel of the walk steps and the run's RBG frequencies), `system`, `defaults`, `notes`. Starts loading the run's stations in the background, `bs` first. For a tracked run the same fields, with the links at the start of the window, and `track` (time, agents, UEs, UE tracks, passes). |
| `POST /api/track/world` | body `{run, tick}`: the agents and the UEs present at the tick of a tracked run, with their poses |
| `POST /api/track/series` | body `{run, link, kind, keys, from}`: the state of the power-over-time job of a link (`total` or `paths`) and its samples from index `from` as base64 float32; poll until `status` is `done` |
| `GET /api/track/mesh?run=<run>&part=<name>` | a PLY of `scene/agents/` |
| `GET /api/scene?run=<run>&file=<name>.ply` | the PLY file of the radio mesh (other files of `scene/` are not served) |
| `POST /api/link` | body `{run, link, settings, want_h}` (and `tick` for a tracked run), see below |
| `POST /api/preload` | body `{run, bs}`: load a run's stations in the background |
| `GET /api/status` | loaded stations, stations being loaded, cache use and budget |

`settings` overrides any part of the defaults (`defaults` in `/api/run`, `DEFAULTS` in `engine.py`). `null` means "as in the run". Every field is checked, and an invalid one is named in the 400 answer.

```
bs:           num_rows, num_cols, vertical_spacing, horizontal_spacing (wavelengths), pattern, polarization,
              orientation_deg [azimuth, downtilt, roll]
ue:           pattern, polarization, orientation_deg [yaw, pitch, roll]
motion:       speed_kmh (3), heading_deg (0)
freq:         num_prb (1-275), scs_khz (15, 30, 60, 120), rbg_size
time:         span_ms (100), step_ms (1)        span 0 gives the single instant t = 0; at most 2001 frames
noise:        p_tot_dbm (30), nf_db (7), iot_db (20), noise_dbm_hz (-174)
tau_ref:      "absolute" | "los"
tau_ref_link: link whose line-of-sight delay is the reference (the first step of a walk), or null
filters:      classes [los, specular, diffraction, diffuse], depths (null = all), materials_off [], prune_channel
draw:         n (100), rel_db (-40), basis ("panel" | "omni"), diffuse_points
port:         q (user slant), s (station slant), m (element of the time x frequency view)
```

The response of `/api/link`:

| Field | Content |
|---|---|
| `link`, `station`, `stored_metrics` | the link, its station and its row of `metrics.json` |
| `settings`, `resolved` | the merged settings, and what they resolve to: arrays, orientations, velocity, carrier and wavelength, frequencies of the PRBs and RBGs, SCS, frame times with the effective span and step, reference delay, the clamped ports, the power basis (slant pair, ranking basis), the time over which the frames hold |
| `diffuse_excluded`, `excluded_passes`, `warnings`, `no_power` | whether the diffuse pass was left out of the channel and why; the other warnings (coarser step, metrics unavailable, frames beyond 0.25 m); whether no selected path enters the channel |
| `classes`, `materials`, `counts` | path counts by class, interaction count, material and pass: all paths and those in the effective selection; `total.filtered` counts the paths that pass the filters before pruning |
| `shares` | per basis (`panel`, `omni`): shares by class, interaction count and material over all paths, the share held by the effective selection, the total power; all null for a link without power |
| `spectra` | per view (`delay`, `aod_az`, `aoa_az`, `aod_el`, `aoa_el`, `doppler`): bin range, label, and power per class and bin `[4, bins]` for both bases, effective selection only; `delay.overflow` is the share of the selected power beyond the window |
| `metrics` | `omni`: `propagation_metrics` of the effective selection. `panel`: panel power, SNR, eType II loss and participation ratio per frame (null where the frame has no power) |
| `paths` | `rays` (the drawn paths: points, class, interaction types and materials, delay, power in both bases and relative to the strongest, departure and arrival angles, Doppler), `scatter` (diffuse scatter points and their relative power), the ranking basis and why it fell back to omni, counts of selected, drawable and drawn paths and points |
| `channel` | `H` [frames, PRBs, ports] with the indices and times of the frames it holds, `tf` [frames, PRBs] for one element, the port layout (Q, S, rows, cols) |
| `H0` | the channel at the RBG centres and t = 0 [RBGs, ports], the counterpart of `H.npy` |
| `timing` | seconds spent loading, on the antenna terms, on the channel and on the paths |

## Tests

`tests/test_track.py` checks the `/4` reader on the pilot run: the response of a link at a tick against `rtlib.trackrun`, the preview tick rule, the points from the preview, the pose rule and the power-over-time series.

```
python -s -m pytest tests -q -s -p no:cacheprovider                          # static_32 and pilot_8s of ../rt_projects, about a minute
VIEWER_TEST_RUNS=all python -s -m pytest tests -q -s -p no:cacheprovider     # every run of the project, about 5 min
RTVIEWER_TEST_PROJECT=<folder> python -s -m pytest tests -q -s               # another project
```

`tests/test_engine.py` holds two separate checks of the channel, plus two of the bookkeeping.

1. *Engine.* On the same loaded paths, the engine equals `rtlib.synth.synthesize` within 3e-6 at the run's settings and at other panels (an odd 3 × 5 one included), elements, polarisations, orientations, speeds, frequency grids and reference delays. Its complex64 sum, used for the frames and views, must agree within 2e-5. Which passes each case must leave out is decided in the test from the rule, not taken from the engine. This check depends neither on the Sionna version nor on the pack format. Measured: 4e-8 (complex64 3e-6) on every run, including links of 155,000 paths.
2. *Provenance.* At the run's settings, the channel at the 14 RBG centres and t = 0 equals `H.npy` for every link (skipped for a run without this optional cache). The tolerance is 1e-4 when the run was traced with the local sionna-rt version and its raw files are not packed, and 3e-3 otherwise; the test prints which case applied and why (`VIEWER_TEST_TOL` overrides it). On this machine (sionna-rt 2.2.0), `dev/rf_test` reproduces `H.npy` to 5e-8. The v04_example runs, traced with 2.0.1 and packed, reproduce it to a median of 1e-4 and at most 1.4e-3. Both factors were measured: a complex128 recomputation gives the same numbers, and synthesising from the packed and the unpacked diffuse files gives the same errors (at most 1.36e-3 either way), so the packing is negligible and the difference comes from the Sionna version that evaluates the antenna patterns.
3. The class and interaction shares add up to one in both power bases.
4. A changed station orientation or polarisation leaves the diffuse pass out; another element pattern or array size does not (every run).

`tests/test_cases.py` covers one response at a time: an empty selection and a zero-path link (no fake metrics, no crash), *Prune the channel too* reaching the metrics, spectra, counts and shares, the panel power of each slant pair, a selection without line of sight, the single-PRB SNR, ties of the strongest-N rule, the frame limit, the delay window, settings validation, orientation wrapping and cache release on close. Synthetic copies of `dev/rf_test` (built under `C:/tmp/rtv_test` and deleted afterwards) check a walk, a station without paths, misaligned rows, an unknown pack format and another carrier. `tests/test_server.py` checks the HTTP status codes, the same-origin rules, manifest validation, the rtlib trust and capability checks and stable project keys. `tests/test_dsp.py` runs the page's beam-domain code in node against numpy's FFT for odd and even panels.

The channel at t = 0 (`H0`, the counterpart of `H.npy`) is summed in complex128, the frames and views in complex64.

## Files

| File | Content |
|---|---|
| `server.py` | HTTP server (standard library): static files, the API, the same-origin rules |
| `projects.py` | the `.rtviewer` manifest, the per-project rtlib import and its checks, recent projects |
| `track.py` | `campus_rt.rt_run/4` runs: world poses, decoded blocks and previews with their caches, a link at a tick as engine paths, power-over-time jobs |
| `engine.py` | run discovery and checks, station cache, per-link paths, antenna terms, channel sum, metrics, shares, spectra, drawn paths |
| `PROJECT_FORMAT.md` | the project convention shared with the producers of the data |
| `static/index.html`, `static/css/app.css` | page layout and style |
| `static/js/main.js` | page state, requests, panels, channel views, timeline, export |
| `static/js/dsp.js` | the computations of the channel views (beam domain, antenna grids), also run by the tests |
| `static/js/scene3d.js` | the 3D scene (three.js) |
| `static/js/charts.js`, `static/js/util.js` | canvas charts, palettes and helpers |
| `static/vendor/` | three.js r160 with its controls, PLY loader and line addons; Inter and JetBrains Mono (SIL OFL) |
| `tests/` | the checks above (`conftest.py` builds the synthetic runs) |
| `screenshots/` | the running page |
