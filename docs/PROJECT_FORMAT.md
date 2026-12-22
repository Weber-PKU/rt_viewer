# RT viewer projects (`.rtviewer`, version 1)

A project is a folder that holds runs and a manifest named `.rtviewer`, which tells the viewer where the runs are. `sim/cli.py pack` of the engine makes one from a finished run ([Project layout](https://github.com/Weber-PKU/sionna-rt-weber/blob/weber/main/doc/source/simulation/project.md)). This page says what the viewer needs of a project, for whoever makes one another way.

## The manifest

`.rtviewer` is a UTF-8 JSON object in the project folder:

```json
{
 "rtviewer": 1,
 "name": "static_32",
 "description": "Eight user points, each traced to four stations",
 "maintainer": "who answers questions about the data",
 "kind": "static",
 "runs": ["runs"],
 "default_run": "campus_pku/static_32"
}
```

| Field | Required | Type | Meaning |
|---|---|---|---|
| `rtviewer` | yes | 1 | version of the manifest |
| `runs` | yes | list of strings | folders, relative to the project folder, which are searched for runs with all their subfolders |
| `name` | no | string | shown in the Project menu and used as the project key in run ids. Default: the folder name |
| `description`, `maintainer` | no | string | what the project holds, and who answers questions about the data |
| `default_run` | no | string | the run opened first, as a path relative to a runs folder |
| `kind` | no | `tracked` or `static` | shown next to the project's name. Without it the viewer looks at the runs |

A manifest with a missing or mistyped field is refused with the field named. Other fields, such as those that packing writes for Python readers, are left alone.

## Runs

The viewer opens every run with the reader of the engine beside it, so it reads what that engine reads: one format for a still scene and one for a moving scene, described in [Run formats](https://github.com/Weber-PKU/sionna-rt-weber/blob/weber/main/doc/source/simulation/run_format.md). A folder of another format, or a finished run that lacks one of its files, is skipped. The Project menu and the log say why.

A run is named `<project key>:<path below its runs folder>`, for example `static_32:campus_pku/static_32`. The project key is the manifest `name` made safe for addresses. When a project of that name is already open, the key gets a suffix derived from the folder path, so it stays the same across sessions. When two runs folders of one project hold the same relative path, only the first is listed.

What the viewer checks beyond the format:

- Link ids are unique, every link names an existing station, positions and orientations are three numbers.
- In a still run every pass of a station (`raw/<station>_pass<k>.json`) has the carrier of the run, and its `rx_positions` lie at the links' positions in the order of `links.json`. A station whose rows are not at their links is refused.
- A packed pass records `pack.format`, and only pack format 1 is read.

## The realistic view

A project may hold a folder `visual/` beside its runs. The viewer then offers *Realistic*, and it reads only what `visual/scene.json` names: the rotation from the axes of the files to those of the run (`axes.gltf_to_scene`), the direction of the sun, the trees with their models and places, the list of files with their SHA-256, and the attribution, which *Details and checks* shows. The files are glTF (`.glb`): `ground`, `buildings`, `trees/<model>_<lod>` and `agents/<class>`. A body model stands on its origin and faces +x. Materials named `tint_*` get a colour for each body, parts named `wheel_*` turn, and `agents/pedestrian.glb` stands in a neutral pose, because the viewer makes it walk.

## Trust

A packed project also holds the reader and the simulation code that made it, for Python on any computer. The viewer imports nothing from a project and starts nothing in it, so opening one is reading files. Deleting is limited to unfinished exports in its `exports/` folder.

## Working together

- **Show new data.** Write the run folders under a runs folder of the project and reload the page. A run whose files changed is read again, and a removed run disappears. A new project is opened from the page (Project, +, then the folder path) or with `server.py --project <folder>`.
- **Point someone at a view.** Share the page address, which carries the run, the link and the reference run: `http://localhost:8765/?run=pilot_8s:campus_pku/pilot_8s&link=23&tick=4500` (add `&view=export` or `&view=simulation` for the other views).
- **Use the numbers in a script.** Request `POST /api/link` (see [API.md](API.md)) and read the JSON, or export JSON or CSV from the page.
