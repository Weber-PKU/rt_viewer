"""The page's Simulation view: prepare a job step by step, see what it means and takes, save it, get the commands.

Everything about a job (its fields, their limits, what is risky, hours and disk) is the engine's: this module runs its
command line (tools.py) in the site folder and passes the answers on. What the page draws, it reads from the folders that
the engine names: the meshes of the scene and the movement of a world. It never starts a simulation: that is a command for
the machine with the GPU, which the page shows. One instant can be tried (trial.py).
"""
from __future__ import annotations

import json
import os
import shlex
from pathlib import Path
from urllib.parse import urlencode

import engine
import reader
import tools
import track

_FOLDERS: set[Path] = set()                             # mesh folders of valid scenes that the engine has named: only those are served


def options(store) -> dict:
    """What the site offers, every field a job can hold, and where earlier runs were made (for the commands)."""
    out = json.loads(tools.ask("options"))
    return {**out, "server": _server(store), "meshes": _meshes(out.get("scene_folder"))}


def describe(job) -> dict:
    """What a job means and takes: problems, advice, estimate, its stations, users and links, and the meshes of its scene.
    A job with problems shows no scene, so that nothing it names is opened."""
    out = json.loads(tools.ask("describe", "-", "--fit", job=checked(job)))
    if out["problems"]:
        out["scene_folder"] = None
    return {**out, "meshes": _meshes(out["scene_folder"])}


def save(store, job, server: dict) -> dict:
    """Write the job file into the site and say how to run it."""
    job = checked(job)
    tools.ask("save", "-", "--fit", job=job)
    rel = f"jobs/{'track' if 'world' in job else 'static'}/{job['name']}.json"
    return {"path": str(tools.site() / rel), "commands": commands(rel, job["name"], server or {})}


def world(name: str) -> dict:
    """The movement of a world of the site (track.World.motion)."""
    w = next((w for w in json.loads(tools.ask("options"))["worlds"] if w["id"] == name), None)
    if w is None:
        raise engine.NotFound(f"the site has no world {name!r}")
    return track.World.generated(_ours(w["folder"], f"the world {name}")).motion()


# ----------------------------------------------------------------------------------------------- what a page may name
def _own_scenes() -> Path:
    return (reader.SIM.parent / "scenes").resolve()


def _ours(path, what: str) -> Path:
    """The file or folder `path` with every link followed. It must lie in the site or among the scenes of Sionna: the command
    line may use any file of this computer, but the page may be open on another one."""
    real = Path(path).resolve()
    if not any(root in real.parents for root in (tools.site(), _own_scenes())):
        raise engine.BadRequest(f"{what} is outside the site folder and is not one of Sionna's scenes: use the engine's command line for it")
    return real


def checked(job) -> dict:
    """The job, if every file it names is one that a page may name; BadRequest otherwise."""
    if not isinstance(job, dict):
        raise engine.BadRequest("job must be an object")
    root, scene, site = tools.site(), _text(job, "scene", "file"), _text(job, "site") or _about_site()["site"]
    export = _text(job, "scene", "rt_dir") or reader.load().module("fields").default("scene.rt_dir")
    named = {"scene": root / "modeling" / site / (_text(job, "scene", "version") or "") / export,
             "world.id": root / "channels" / site / "worlds" / (_text(job, "world", "id") or "")}
    named.update({".".join(p): root / _text(job, *p) for p in (("probes",), ("stations_file",), ("foliage", "crowns")) if _text(job, *p)})
    if scene and not (scene.isidentifier() and (_own_scenes() / scene).is_dir()):
        named["scene.file"] = root / scene
    for what, path in named.items():
        _ours(path, what)
    return job


def _about_site() -> dict:
    return json.loads((tools.site() / ".rtsite").read_text(encoding="utf-8"))


def _text(job: dict, *path: str) -> str | None:
    """A field of a job that holds a text, None if it is left out or holds something else (which the engine then refuses)."""
    at = job
    for key in path:
        at = at.get(key) if isinstance(at, dict) else None
    return at if isinstance(at, str) and at else None


# ----------------------------------------------------------------------------------------------- the meshes of a scene
def _meshes(folder: str | None) -> list[dict]:
    """[{url, key}] of a scene's meshes; each file is named after its material."""
    if not folder or not Path(folder).is_dir():
        return []
    d = _ours(folder, "the scene")
    _FOLDERS.add(d)
    return [{"url": "/api/new/mesh?" + urlencode({"folder": str(d), "file": p.name}), "key": p.stem} for p in sorted(d.glob("*.ply"))]


def mesh(folder: str, file: str) -> Path:
    """The path of one mesh, if the engine has named its folder."""
    d = Path(folder).resolve()
    if d not in _FOLDERS or Path(file).name != file or not file.endswith(".ply"):
        raise engine.NotFound("no such mesh")
    return _ours(d / file, "the mesh")


def crowns(folder: str, file: str | None = None) -> list[list[float]]:
    """The tree crowns that weaken paths in a scene, [x, y, z, rx, ry, rz] each: those of `file` (foliage.crowns of the job,
    relative to the site folder), else of crowns.json beside the scene's levels of detail, as the engine takes them. A list
    that also names trees outside the radio scene marks those that count with "radio"."""
    d = Path(folder).resolve()
    if d not in _FOLDERS:
        raise engine.NotFound("no such scene")
    f = _ours(tools.site() / file if file else d.parent / "crowns.json", "the file with the crowns")
    if not f.is_file():
        return []
    trees = json.loads(f.read_text(encoding="utf-8")).get("trees") or []
    return [[*t["crown"]["center"], *t["crown"]["radii"]] for t in trees if t.get("crown") and t.get("radio", True)]


# ----------------------------------------------------------------------------------------------- saving
def _server(store) -> dict:
    """{alias, projects} of the last server an open project was made on."""
    out = {"alias": "", "projects": "~/rt_projects"}
    for p in store.snapshot()[0]:
        try:
            s = json.loads((Path(p.path) / "PROVENANCE.json").read_text(encoding="utf-8")).get("server") or {}
        except (OSError, ValueError):
            continue
        if s.get("alias") and s.get("project_dir"):
            out = {"alias": s["alias"], "projects": s["project_dir"].rsplit("/", 1)[0]}
    return out


def commands(rel: str, name: str, server: dict) -> str:
    """Shell lines (Git Bash, from the site folder) that copy the tools and the job to the server, start it, follow it and
    fetch the finished project."""
    host, root = str(server.get("alias") or "SERVER"), str(server.get("projects") or "~/rt_projects")
    gpu = int(server.get("gpu") or 0)
    scripts = reader.SIM.parents[3] / "scripts"
    scripts = Path(os.path.relpath(scripts, tools.site())).as_posix() if scripts.drive == tools.site().drive else scripts.as_posix()
    where = _about_site().get("name", tools.site().name)
    q = lambda s: s if s.startswith("~/") and shlex.quote(s[2:]) == s[2:] else shlex.quote(s)
    run = f"cd ~/{where} && setsid nohup bash ~/sionna-rt-weber/scripts/pipeline.sh {rel} {q(root)} {gpu} > /dev/null 2>&1 < /dev/null &"
    return "\n".join([
        f"cd {shlex.quote(tools.site().as_posix())}",
        "# 1. tools and site to the server (needed again only after a change; it copies what is committed), then this job",
        f"bash {scripts}/sync_server.sh {shlex.quote(host)}",
        f"scp {rel} {shlex.quote(host)}:{where}/{rel}",
        f"# 2. start it on GPU {gpu}",
        f"ssh {shlex.quote(host)} {shlex.quote(run)}",
        "# 3. how far it is",
        f"ssh {shlex.quote(host)} {shlex.quote(f'cat {q(root)}/{name}/STATUS; tail -n 1 {q(root)}/{name}/runs/*/{name}/summary.log')}",
        "# 4. when STATUS says DONE: bring the project here",
        f"bash {scripts}/fetch_project.sh {shlex.quote(host)} {q(root)}/{name}"])
