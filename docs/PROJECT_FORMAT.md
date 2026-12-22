# RT viewer projects (`.rtviewer`, version 1)

The viewer opens projects. A project is a folder that holds RT runs and a manifest named `.rtviewer`, which tells the viewer where the runs are, which formats they follow, and which rtlib reads them. Whoever produces the data (a person, a simulation pipeline or another agent) writes the runs and the manifest, and the viewer only reads them. The two sides therefore agree on this file, on the run formats it names and on the rtlib interface below, and nothing else.

## The manifest

`.rtviewer` is a UTF-8 JSON object in the project folder. A standard project written by the engine has:

```json
{
 "rtviewer": 1,
 "layout": 1,
 "kind": "static",
 "name": "static_32",
 "description": "Eight user points, each traced to four stations",
 "maintainer": "rtflow (sionna-rt-weber)",
 "runs": ["runs"],
 "formats": {"campus_rt.rt_run/1": "docs/RUN_FORMAT.md"},
 "library": {"rtlib": "."},
 "default_run": "campus_pku/static_32"
}
```

| Field | Required | Type | Meaning |
|---|---|---|---|
| `rtviewer` | yes | 1 | Manifest version. |
| `runs` | yes | list of strings | Folders, relative to the project folder, searched recursively for run folders. |
| `library.rtlib` | yes | string | The folder that holds the `rtlib` package which reads these runs, relative to the project folder. |
| `formats` | no | object: format id → path | The run formats used, each with its specification document. |
| `name` | no | string | Shown in the Project menu and used as the project key in run ids. Default: the folder name. |
| `description`, `maintainer` | no | string | What the project holds, and who answers questions about the data. |
| `default_run` | no | string | The run opened first, as a path relative to a runs folder. |
| `kind` | no | `tracked` or `static` | Shown next to the project's name. Without it the viewer looks at the runs. |
| `layout` | no | 1 | The project follows the standard layout ([Project layout](https://github.com/Weber-PKU/sionna-rt-weber/blob/weber/main/doc/source/simulation/project.md)); `sim/cli.py pack` writes it and `sim/cli.py check` checks it. |

A manifest with a missing or mistyped field is refused with the field named.

## Run folders and formats

A run folder holds a `run.json` whose `format` field names its format. The viewer lists the runs whose format it reads and skips the others; the skipped folders and the reasons are shown in the Project menu and the server log, so the viewer never guesses a layout. It reads these formats:

| Format | Specification | Files the viewer uses |
|---|---|---|
| `campus_rt.rt_run/4` | [Run formats](https://github.com/Weber-PKU/sionna-rt-weber/blob/weber/main/doc/source/simulation/run_format.md) | a tracked world, read in the same page by the time of its window: `run.json`, `links.json`, `stations.json`, `objects.json`, `scene/`, `scene/agents/*.ply`, `world/agents.json`, `world/traj.npz`, `chains/`, `paths/`, `preview/`, read through `rtlib.trackrun.TrackRun` (the viewer decodes blocks itself with `TrackRun.link_store` and `rtlib.trackstore`) |
| `campus_rt.rt_run/2` | [Run formats](https://github.com/Weber-PKU/sionna-rt-weber/blob/weber/main/doc/source/simulation/run_format.md) | as `/1`, plus the transmission pass `raw/<bs>_pass3.npz/.json` (V/H ports, read like the first pass) |
| `campus_rt.rt_run/1` | [Run formats](https://github.com/Weber-PKU/sionna-rt-weber/blob/weber/main/doc/source/simulation/run_format.md) | `run.json`, `stations.json`, `links.json`, `objects.json`, `scene/*.ply`, `raw/<bs>_pass<k>.npz/.json` (read through `rtlib.rawpaths.RawPaths.load`), and the optional caches `metrics.json` and `H.npy` |

Inside the viewer a run is named `<project key>:<path below its runs folder>`, for example `static_32:campus_pku/static_32`. The project key is the manifest `name` made safe for URLs; when a project of that name is already open, the key gets a suffix derived from the folder path, so it stays the same across sessions. Two runs folders of one project that hold the same relative run path cannot both be listed; the second is skipped with the reason.

What the viewer checks, and relies on, in a `campus_rt.rt_run/1` run:

- `run.json` has `frequency_hz`, and every pass sidecar (`raw/<bs>_pass<k>.json`) has the same carrier.
- Station names and link ids are unique, every link names an existing station, positions and orientations are three numbers.
- The rows of `raw/<bs>_pass<k>` follow the order of that station's links in `links.json`, and the sidecar's `rx_positions` lists their positions; a station whose rows are not at their links' positions is refused.
- A packed pass records `pack.format` in its sidecar, and only pack format 1 is read.
- `H.npy`, if present, has one row per link in increasing link id, shape [links, RBGs, ports]; a file of another shape is ignored with a note.
- Links of a walk carry `traj` (the walk) and `step` (their order in it).

## The realistic view

A project may hold a folder `visual/` beside its runs. The viewer then offers *Realistic*, and it reads only what `visual/scene.json` names: the rotation from the axes of the files to those of the run (`axes.gltf_to_scene`), the direction of the sun, the trees with their models and places, the list of files with their SHA-256, and the attribution, which *Details and checks* shows. The files are glTF (`.glb`): `ground`, `buildings`, `trees/<model>_<lod>` and `agents/<class>`. A body model stands on its origin and faces +x. Materials named `tint_*` get a colour for each body, parts named `wheel_*` turn, and `agents/pedestrian.glb` stands in a neutral pose, because the viewer makes it walk.

## The rtlib interface

The physics belongs to the project. The viewer imports the project's own rtlib under a private module name, so a project keeps the rtlib its runs were written for and two projects pinned to different rtlib versions can be open side by side. Imports inside rtlib must therefore be relative (`from .devices import ArraySpec`). The viewer uses:

| Module | What | Used for |
|---|---|---|
| `devices` | `ArraySpec(num_rows, num_cols, vertical_spacing, horizontal_spacing, pattern, polarization)` with `from_dict`, `to_dict`, `element()`, `num_slants` | antennas of the run and of the settings |
| `rawpaths` | `RawPaths.load(stem)` returning `a [n, R, T, p]`, `tau`, `k_t`, `k_r`, `doppler`, `types`, `valid`, `meta`, `objects`, `vtx_idx`, `vtx`, `num_rx`; the constructor `RawPaths(a, tau, k_t, k_r, doppler, types, valid, meta)` | reading the passes; the omni metrics of a selection |
| `synth` | `port_weights(traced, traced_orientation, real, real_orientations, k, direction)`, `element_positions(array, orientation, frequency_hz)`, `synthesize(...)` | per-path antenna terms, array phases, and the tests' reference |
| `metrics` | `propagation_metrics(raw)`, `panel_metrics(H)`, `snr_db(power_db, p_tot_dbm, noise_dbm_hz, nf_db, iot_db, bw_hz)` | the metrics of the page |

A project whose rtlib lacks one of these is refused when it is opened. Runs of `campus_rt.rt_run/4` also need `trackrun.TrackRun` (with `link_store`, `chains`) and `trackstore`; without them the run is listed but fails when opened, with the reason. The page shows the rtlib path, `__version__` and git commit of every run.

The private module name isolates rtlib only. Its dependencies are those of the viewer's Python environment and are shared by all open projects: sionna-rt, mitsuba, drjit, torch and numpy (their versions are shown with the rtlib). When `metrics.panel_metrics` fails, the viewer shows the other metrics and warns that eType II loss and participation ratio are unavailable.

## Trust

Opening a project imports its rtlib, which runs with the permissions of the viewer. The viewer therefore opens projects only on request of its own page on this computer or of its command line, and from the page only those whose rtlib lies inside the project folder; a project whose `library.rtlib` points elsewhere must be given with `server.py --project <folder>`. Open only folders you trust.

## Versions

Producers keep three rules.

1. A change in what a file means or how it is laid out gets a new format id (`campus_rt.rt_run/2`) and its own specification document. Old runs keep their id, so their meaning stays fixed.
2. An encoding that `RawPaths.load` decodes to the same arrays, such as pack format 1 for diffuse passes, keeps the format id and is recorded in the pass metadata (`pack`). The viewer reads only the pack formats it knows, and its provenance check reads that record to set its tolerance.
3. The manifest version changes only if the manifest fields change incompatibly.

## Working together

- **Show new data.** Write the run folders under a runs folder of the project. The viewer rescans when the page reloads its run list (`/api/runs`); a run whose files changed is read again, and a removed run disappears. A new project is opened from the page (Project, +, then the folder path) or with `server.py --project <folder>`, and closed from the same menu.
- **Point someone at a view.** Share the page address, which carries the run, the link and the reference run: `http://localhost:8765/?run=pilot_8s:campus_pku/pilot_8s&link=23&tick=4500` (add `&view=export` or `&view=overview` for the other views).
- **Use the numbers in a script.** Request `POST /api/link` (see [API.md](API.md)) and read the JSON, or export JSON or CSV from the page.
- **Ask.** Questions about the data go to the project's `maintainer`, and questions about the viewer to this repository's issues.
