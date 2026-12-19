# RT viewer projects (`.rtviewer`, version 1)

The viewer opens projects. A project is a folder that holds RT runs and a manifest named `.rtviewer`, which tells the viewer where the runs are, which formats they follow, and which rtlib reads them. Whoever produces the data (a person, a simulation pipeline or another agent) writes the runs and the manifest, and the viewer only reads them. The two sides therefore agree on this file and on the run formats it names, and nothing else.

## The manifest

`.rtviewer` is a UTF-8 JSON file in the project folder. The campus_rt project uses:

```json
{
 "rtviewer": 1,
 "name": "campus_rt",
 "description": "Sionna RT runs of the PKU campus: stage-3 probes and example runs",
 "maintainer": "campus_rt (coordinator of the simulation)",
 "runs": ["rt_runs"],
 "formats": {"campus_rt.rt_run/1": "RUN_FORMAT.md"},
 "library": {"rtlib": "."},
 "default_run": "campus_pku/v04_example/t12_dry"
}
```

| Field | Required | Meaning |
|---|---|---|
| `rtviewer` | yes | Manifest version, 1. |
| `runs` | yes | Folders, relative to the project folder, searched recursively for run folders. |
| `library.rtlib` | yes | The folder that holds the `rtlib` package which reads these runs, relative to the project folder. |
| `formats` | no | The run formats used, each with its specification document (relative path). |
| `name` | no | Shown in the Project menu; also the key of the project in run ids. Default: the folder name. |
| `description`, `maintainer` | no | What the project holds, and who answers questions about the data. |
| `default_run` | no | The run opened first, as a path relative to a runs folder. |

## Run folders and formats

A run folder holds a `run.json` whose `format` field names its format. The viewer lists the runs whose format it reads and skips the others with a note in the server log, so it never guesses a layout. It reads one format at present:

| Format | Specification | Files the viewer uses |
|---|---|---|
| `campus_rt.rt_run/1` | `campus_rt/RUN_FORMAT.md` | `run.json`, `stations.json`, `links.json`, `objects.json`, `scene/*.ply`, `raw/<bs>_pass<k>.npz/.json` (read through `rtlib.rawpaths.RawPaths.load`), and the optional caches `metrics.json` and `H.npy` |

Inside the viewer a run is named `<project name>:<path below its runs folder>`, for example `campus_rt:campus_pku/v04_example/t12_dry`.

## Versions

The physics belongs to the project. The viewer imports each project's own rtlib under a private module name and takes from it the path decoding (`RawPaths.load`), the antenna and array terms (`rtlib.synth`) and the metrics (`rtlib.metrics`). A project therefore keeps the rtlib its runs were written for, two projects pinned to different rtlib versions can be open side by side, and the page shows the rtlib path, `__version__` and git commit of every run.

Producers keep three rules.

1. A change in what a file means or how it is laid out gets a new format id (`campus_rt.rt_run/2`) and its own specification document. Old runs keep their id, so their meaning stays fixed.
2. An encoding that `RawPaths.load` decodes to the same arrays, such as pack format 1 for diffuse passes, keeps the format id and is recorded in the pass metadata (`pack`). The viewer's provenance check reads that record to set its tolerance.
3. The manifest version changes only if the manifest fields change incompatibly.

## Working together

- **Show new data.** Write the run folders under a runs folder of the project. The viewer rescans when the page reloads its run list (`/api/runs`). A new project is opened from the page (Project, +, then the folder path) or with `server.py --project <folder>`.
- **Point someone at a view.** Share the page address, which carries the run, the link and the reference run: `http://localhost:8765/?run=campus_rt:campus_pku/v04_example/t12_dry&link=101&ref=campus_rt:campus_pku/v04_example/t12_live`.
- **Use the numbers in a script.** Request `POST /api/link` (see README.md) and read the JSON, or export JSON or CSV from the page.
- **Ask.** Questions about the data go to the project's `maintainer`, and questions about the viewer to this repository's README.
