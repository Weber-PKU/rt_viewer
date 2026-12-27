# API

The page uses this interface, and scripts can too. The server listens on `http://localhost:8765` by default and accepts requests from its own page or from programs, not from other web sites.

All responses are JSON. Arrays are `{dtype, shape, b64}`: little-endian float32, with complex values as a trailing [re, im] axis. POST bodies are JSON (`Content-Type: application/json`, at most 4 MiB). Errors carry `{error}` with status 400 (invalid request or settings), 401 (the access key is missing), 403 (another host or origin, or the viewer is read only), 404 (unknown run, link or path), 408 (the request did not arrive within 20 s), 413 (body too large), 415 (not JSON), 422 (the run's files are inconsistent or unsupported) or 503 (too many requests at the same time: 64 are answered, 8 of them may compute or load data).

| Request | Returns |
|---|---|
| `GET /api/runs` | `viewer` (`version`, `read_only`: null, or why this viewer starts, saves and deletes nothing, and `problem`: null, or why it has no engine to read runs with), `projects` (key, name, kind, path, number of runs, skipped run folders with reasons) and `runs`: id (`<project key>:<site>/<group>/<run>`), project, path, format, name, note, group, links, stations, created, sionna_rt, scene, frequency_hz, and `track` for a moving scene, then with its `time` |
| `GET /api/projects` | the open projects, the recently opened folders (none where the page may not open any), and `can_open` (whether the page may open and close projects) |
| `POST /api/projects/open` | body `{path}`: open the project folder (its `.rtviewer`), or rescan it if open |
| `POST /api/projects/close` | body `{key}` |
| `GET /api/run?id=<run>[&station=<station>]` | `summary`, `info` (run.json), `meta` (meta.json without the job and materials), `project`, `stations`, `links` (with the stored metrics), `materials` (properties and objects per material), `scene_files`, `passes` (trace settings, ports, versions, vertex_top and pack per pass), `siblings` (runs of the same group), `system`, `defaults`, `notes`. Starts loading the run's stations in the background, `station` first. For a tracked run the same fields, with the links at the start of the window, and `track` (time, agents, UEs, UE tracks, passes). A link whose user is not in the scene at a time has `present` false in `/api/link`, and no paths |
| `POST /api/track/world` | body `{run, tick}` (ms, whole or not): the agents and the UEs present at that time of a tracked run, with their poses. `z` of an agent is the height of the floor it is on |
| `POST /api/track/series` | body `{run, link, kind, keys, from}`: the state of the curves of a link over time (`total`, `paths`, `snr` or `curves`; what the run stores is ready at once) and its samples from index `from` as base64 float32; poll until `status` is `done` |
| `GET /api/track/mesh?run=<run>&part=<name>` | a PLY of `scene/agents/` |
| `GET /api/scene?run=<run>&file=<name>.ply` | the PLY file of the radio mesh (other files of `scene/` are not served) |
| `POST /api/link` | body `{run, link, settings, want_h}` (and `tick` for a tracked run), see below |
| `GET /api/antennas` | the designer: `presets` (each with its settings and ready-made choices), `patterns` and `polarizations` of elements in words, all as the engine's `presets.py` has them, `most_elements`, `own`, the antennas kept under a name (empty in a viewer that is read only), and `at`, a number that grows with every such list. An antenna has `name`, `rev`, which changes with what is kept under the name, and `preset` with `params` or `antenna` with `outline`, or `problem`, why it cannot be used |
| `POST /api/antennas/build` | body `{preset, params, carrier_hz}`: `antenna`, as `settings.bs` takes it, and `outline`, boxes `{center, size}` in metres to draw behind it |
| `POST /api/antennas/save` | body `{name, for: "station" or "user", carrier_hz}` with `{preset, params}` or `{antenna, outline}`: keeps an antenna for every project, over one of the same name only with `replace: true`. The antenna is kept as `check_antenna` of the engine returns it, and without an orientation. Returns `own`, `at` and `item`, its `name` and `rev` |
| `POST /api/antennas/rename`, `/delete` | body `{name, to}` and `{name}`, both with `rev` if it must still be the antenna that was seen. Return `own` and `at`, and `rename` also `item` |
| `GET /api/materials` | sets of changed materials kept under a name: `own` (empty in a viewer that is read only) and `at`, as for antennas. A set has `name`, `rev`, `materials`, as `material_overrides` of a job takes them, and `carrier_hz`, for which it was made, or `problem` |
| `POST /api/materials/save`, `/rename`, `/delete` | body `{name, materials, carrier_hz}`, and otherwise as for antennas |
| `POST /api/preload` | body `{run, station}`: load a run's stations in the background |
| `GET /api/about` | this viewer's version, its environment, and `tools`: the engine it uses (path, commit, interface) with `problem` when they do not fit |
| `GET /api/track/motion?run=<run>` | the movement of a tracking run's world: `state` [steps, rows, 8] (x, y, z, yaw and their rates per second) and `present` every `step_ms`, `agents` (id, class, asset, and for a person inside `building` and `floor`, 1 for the ground floor) and `users` (id, row, mount). The rows of `state` are the agents, then the users who walk without a body |
| `GET /api/visual/<run>/<name>` | a file of the realistic view, from `visual/` of the project (404 without one; `visual` in `/api/run` is then null, else `{attribution}`) |
| `GET /api/new/options` | Simulation: the engine's `options` (site, stations, worlds, users files, production settings, `buildings` with their boxes and floors, `cars` with their size and loss, `site_presets`, the kinds of stations to place, `bands` with their carrier and `materials` with their values in each band, and `fields`, the table of every job field), `meshes` of the scene, `servers` (`last`: that of an open project, `names` that ssh knows, `here`: the folder for projects on this computer, `fetched_to`), and `trial`: `problem` (why this viewer cannot try an instant, or null), else its `computer` and `card`. Without a site folder: only `problem`, `servers` and `trial` |
| `GET /api/new/world?id=<world>` | the movement of a world of the site, as `/api/track/motion` |
| `GET /api/new/mesh?folder=&file=`, `GET /api/new/crowns?folder=[&file=]` | a mesh of a scene that `options` or `describe` named, and the tree crowns that weaken paths in it |
| `POST /api/new/describe` | body `{job, cards: [0]}`: the engine's `describe` (`problems`, `advice`, `estimate` for these graphics cards, `stations`, `users`, `links`, `buildings` with their `walls`, `wall_db`, `indoors`) and `meshes`, which are empty while there are problems. The files a job names must lie in the site folder, links followed, or be a scene of Sionna. This holds for `save` and `trial` too. A problem or advice is a sentence that ends with the fields it is about in square brackets |
| `POST /api/new/more` | body `{name, from, add: [body, ...]}`: makes the world `name` with everything that the world `from` has and more people and cars, each as the engine's `world --add` takes it. Returns `id`. If the engine refuses, nothing is left behind |
| `POST /api/new/drop` | body `{count, indoor, seed}`: a users file of so many users, drawn by the rule of 3GPP TR 38.901, the share `indoor` of them inside. Returns `file` |
| `POST /api/new/save` | body `{job}`: writes the job file into the site and returns its `path` and `job`, its place in the site |
| `POST /api/new/commands` | body `{job, server: {alias, here, projects, remote, cards}}` with the `job` that `save` returned: `blocks` of shell commands, `copy`, `start`, `look` and `fetch` for a server, or `run` and `look` for this computer (`here`) |
| `POST /api/new/brief` | the same body: `text`, the engine's page for an AI agent that sees the job through |
| `POST /api/new/trial` | body `{job, t_ms, rays, links: [[station, user], ...], tag}`: traces one instant and returns `run`, an id to ask `/api/link` for, with `links`, `seconds`, `missing_share` and `warnings`. Closing the connection gives the trial up: the process that traces is ended |
| `GET /api/new/trial?tag=<tag>` | `stage`: what the trial with this tag is doing, in words |
| `GET /api/sim/runs` | the runs of every computer in use, at once, as they were heard of last. `computers`: `computer` (as below), `name`, `engine` (its commit), `age_s`, `asking`, `error`, and `projects`, null until the first answer: the records of the engine's `status --json`, each with `here` (its folder on this computer, or null), `open` (the key it is open as) and `fetch` (whether it can be fetched). `tasks`: what is being copied or started |
| `POST /api/sim/doctor` | body `{computer, folder}`: the report of the engine's `doctor --json` on one of these runs. It reads every file, so it needs the right to write and one of the 8 places for costly requests |
| `POST /api/sim/cards` | body `{computer}`: `cards` as the engine's `cards --json` gives them, `ready` (whether the engine there can be asked), `problem` (why this computer cannot simulate), and `age_s`, `asking`, `error` as above |
| `POST /api/sim/start` | body `{job, computer, cards: [0], anyway}` with the `job` that `save` returned: starts it and returns a task |
| `POST /api/sim/prepare` | body `{computer}`: only copies engine and site to a server; a task |
| `POST /api/sim/fetch` | body `{computer, folder}`: brings a finished project here; a task |
| `GET /api/sim/task?id=<id>`, `POST /api/sim/cancel` | how far a task is: `state` (running, done, failed), `steps` (`what`, `state`, `says`, `do`, `share`, `s`), `doctor`, `anyway` (whether it may be started all the same), `result`; and giving one up while it copies, body `{id}` |
| `POST /api/sim/pause`, `/resume`, `/stop` | body `{computer, folder}`, for `resume` also `cards` and `anyway`: the engine's answer, `{ok, says, code, doctor}` |
| `POST /api/sim/keep` | body `{computer, on}`: put a server on the list of those in use, or take it off |
| `GET /api/run/overview?id=<run>` | tracking runs: mean path gain of every link and its course over the run, as the page's path gain without the diffuse paths |
| `GET /api/run/health?id=<run>` | sizes, time per stage, the acceptance check (`check`) and, for tracking runs, a summary of the monitor |
| `GET /api/status` | loaded stations, stations being loaded, cache use and budget |

A `computer` is `{alias, projects, remote}`, a server by its name for ssh, the folder of its projects and the folder below its home that holds the engine and the site (empty: the home); or `{here: true, projects}`. Names and paths are checked, and a run can only be named by a folder that its computer has told of. All of `/api/sim/` except `runs` needs the right to write. A viewer that others reach names only the folders given with `--projects-root` on its own computer, unless it was started with `--allow-remote-projects`.

`settings` overrides any part of the defaults (`defaults` in `/api/run`, `DEFAULTS` in `engine.py`). `null` means "as in the run". An invalid or unknown field is named in the 400 answer.

```
bs:           num_rows, num_cols, vertical_spacing, horizontal_spacing (wavelengths), pattern, polarization, or
              elements [{position, orientation_deg, pattern, polarization, port, gain_db, phase_deg}] and unit ("m", "wavelength");
              orientation_deg [azimuth, downtilt, roll]
ue:           the same; orientation_deg [yaw, pitch, roll]
stations:     {name: antenna} for stations with an antenna of their own, which take nothing from bs
motion:       speed_kmh (3), heading_deg (0)
freq:         num_prb (1-275), scs_khz (15, 30, 60, 120), rbg_size
time:         span_ms (100), step_ms (1)        span 0 gives the single instant t = 0; at most 2001 frames
noise:        p_tot_dbm (44), nf_db (9), iot_db (20), noise_dbm_hz (-174)
tau_ref:      "absolute" | "los"
filters:      classes [los, specular, diffraction, diffuse], depths (null = all), materials_off [], prune_channel
draw:         n (100), rel_db (-40), basis ("panel" | "omni"), diffuse_points
port:         user, station (the pair of ports in views that show one, counted from 0)
```

The antennas are those of an export request, checked by the same code of the engine ([Antennas](https://github.com/Weber-PKU/sionna-rt-weber/blob/weber/main/doc/source/simulation/antennas.md)). Ports count the first feeds of all elements, then the second ones. The ports of one *feed* are, for elements with two polarisations, those of one of them.

The response of `/api/link`:

| Field | Content |
|---|---|
| `link`, `station`, `stored_metrics` | the link, its station and its row of `metrics.json` |
| `settings`, `resolved` | the merged settings, and what they resolve to: `bs_array` and `ue_array` (an array, or its `elements` in metres), `station_antenna` and `user_antenna` (`ports`, `elements`, `aperture_m`, `far_field_m`, and `feeds`, the number of ports of each feed), orientations, velocity, carrier and wavelength, frequencies of the PRBs and RBGs, SCS, frame times with the effective span and step, reference delay, the clamped ports, the power basis (pair of ports, ranking basis), the time over which the frames hold |
| `diffuse_excluded`, `excluded_passes`, `warnings`, `no_power` | whether the diffuse pass was left out of the channel and why; the other warnings (coarser step, metrics unavailable, frames beyond 0.25 m); whether no selected path enters the channel |
| `misfit` | why the diffuse pass was left out, or null: the engine's sentence `why`, how many `elements` `of` the station's do not fit, and which ones by `polarization` and by `orientation` |
| `far_field` | for `station` and `user`: `aperture_m`, `need_m` (2D²/λ), `nearest`, the path whose wave begins nearest (`distance_m`, `i`, `pass`, `cls`, `types`, `at`, the interaction it begins at or null for the whole path, and its `material`), and `error_deg`, by how much the phase of the outermost element is off for it. Only paths with at least 1 % of the power between all ports count. `without_points`: how many of these could not be judged because their points are not stored, and their share of the power |
| `classes`, `materials`, `counts` | path counts by class, interaction count, material and pass: all paths and those in the effective selection; `total.filtered` counts the paths that pass the filters before pruning |
| `shares` | per basis (`panel`, `omni`): shares by class, interaction count and material over all paths, the share held by the effective selection, the total power; all null for a link without power |
| `spectra` | per view (`delay`, `aod_az`, `aoa_az`, `aod_el`, `aoa_el`, `doppler`): bin range, label, and power per class and bin `[4, bins]` for both bases, effective selection only; `delay.overflow` is the share of the selected power beyond the window, `doppler.unknown` the share of paths without a stored shift |
| `metrics` | `omni`: `propagation_metrics` of the effective selection. `panel`, per frame, null where it has no power: panel power, eType II loss and participation ratio of the chosen user port and the station ports of one feed, the SNR over all ports, and `port_pair_db` [frame][user feed][station feed], the mean power between them |
| `paths` | `rays` (the drawn paths: points, class, interaction types and materials, delay, power in both bases and relative to the strongest, departure and arrival angles, Doppler (`fd_hz`: in a tracked run the solved shift, null where the run stores none), and for its polarisation the traced matrix `m` [user port][station port] with the unit directions `kt` and `kr`), `scatter` (diffuse scatter points and their relative power), the ranking basis and why it fell back to omni, counts of selected, drawable and drawn paths and points |
| `channel` | `H` [frames, PRBs, ports] with the indices and times of the frames it holds, `tf` [frames, PRBs] for the chosen pair of ports, `port_power_db` [frames, user port, station port], and the layout: `user_ports`, `station_ports`, `user_feeds`, `station_feeds`, and `rows`, `cols` (null for a list of elements). Ports run over the user's first, then the station's |
| `H0` | the channel at the RBG centres and t = 0 [RBGs, ports], the counterpart of `H.npy` |
| `timing` | seconds spent loading, on the antenna terms, on the channel and on the paths |

## Exports

The body of the first four is `{spec}`: the run id (`run`), a `name` for the folder, and the request of an export as described at the top of `sim/data/exportspec.py` of the engine (see [Export files](https://github.com/Weber-PKU/sionna-rt-weber/blob/weber/main/doc/source/simulation/export.md)). The body of the last three is `{run, id}`.

| Request | Returns |
|---|---|
| `POST /api/export/plan` | shape, axes, frequency and antenna facts (`station_antennas` by name, `user_antenna`), `station_gain` and `links_computed` (more than `links` when the power of every station is asked for, or when `join_sectors` writes the links to the sectors of a site as one), size and time of the export, how the time is known (`test`, `earlier`, `typical`), and `blocked` when this computer cannot do it. A request that cannot be carried out is answered with 400 and the reason |
| `POST /api/export/test` | tries a small piece in the background. `plan` then uses the result |
| `POST /api/export/start` | starts the export and returns its state |
| `POST /api/export/server` | `text`: the same export as commands for the server that made the run |
| `POST /api/export/stop`, `/resume`, `/discard` | stop an export, go on from its last checkpoint, or delete an unfinished one. The files in its folder say what an export has come to, also when another viewer or a command has gone on with it |
| `GET /api/export/download?run=<run>&id=<id>` | a finished export as one zip, not compressed |
| `POST /api/export/show` | opens the folder of an export on the screen of the viewer's computer, for a page on that computer only |
| `GET /api/exports?run=<run>` | the exports of the run's project, newest first, with state and progress. `at_hand` says whether `show` is possible. `elsewhere` marks one that another process writes |
