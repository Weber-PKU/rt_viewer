"""The page's Simulation view: prepare a job step by step, see what it means and takes, save it, get the commands.

Everything about a job (its fields, their limits, what is risky, hours and disk) is the engine's: this module runs its
command line (tools.py) in the site folder and passes the answers on. What the page draws, it reads from the folders that
the engine names: the meshes of the scene and the movement of a world. It never starts a simulation: that is a command for
the machine with the GPU, which the page shows. One instant can be tried (trial.py).
"""
from __future__ import annotations

import json
import os
import re
import shlex
from pathlib import Path
from urllib.parse import urlencode

import engine
import reader
import tools
import track

SERVER_PROJECTS = "~/rt_projects"                        # as the engine's doctor and brief have it
SSH_NAME = re.compile(r"\w[\w.@-]*")                     # never an option of ssh
_FOLDERS: set[Path] = set()                             # mesh folders of valid scenes that the engine has named: only those are served


def options(store) -> dict:
    """What the site offers, every field a job can hold, and where it can run (for the commands)."""
    out = json.loads(tools.ask("options"))
    return {**out, "servers": _servers(store), "meshes": _meshes(out.get("scene_folder"))}


def describe(job) -> dict:
    """What a job means and takes: problems, advice, estimate, its stations, users and links, and the meshes of its scene.
    A job with problems shows no scene, so that nothing it names is opened."""
    out = json.loads(tools.ask("describe", "-", "--fit", job=checked(job)))
    if out["problems"]:
        out["scene_folder"] = None
    return {**out, "meshes": _meshes(out["scene_folder"])}


def world(name: str) -> dict:
    """The movement of a world of the site (track.World.motion)."""
    w = next((w for w in json.loads(tools.ask("options"))["worlds"] if w["id"] == name), None)
    if w is None:
        raise engine.NotFound(f"the site has no world {name!r}")
    return track.World.generated(_ours(w["folder"], f"World {name}")).motion()


# ----------------------------------------------------------------------------------------------- what a page may name
def _own_scenes() -> Path:
    return (reader.SIM.parent / "scenes").resolve()


def _ours(path, what: str) -> Path:
    """The file or folder `path` with every link followed. It must lie in the site or among the scenes of Sionna: the command
    line may use any file of this computer, but the page may be open on another one."""
    real = Path(path).resolve()
    if not any(root in real.parents for root in (tools.site(), _own_scenes())):
        raise engine.BadRequest(f"{what}: this is outside the site folder and is not one of Sionna's scenes. Use the engine's command line for it.")
    return real


def checked(job) -> dict:
    """The job, if every file it names is one that a page may name; BadRequest otherwise."""
    if not isinstance(job, dict):
        raise engine.BadRequest("job must be an object")
    root, scene, site = tools.site(), _text(job, "scene", "file"), _text(job, "site") or _about_site()["site"]
    table = reader.load().module("fields")
    export = _text(job, "scene", "rt_dir") or table.default("scene.rt_dir")
    named = {"scene.version": root / "modeling" / site / (_text(job, "scene", "version") or "") / export,
             "world.id": root / "channels" / site / "worlds" / (_text(job, "world", "id") or "")}
    named.update({".".join(p): root / _text(job, *p) for p in (("probes",), ("stations_file",), ("foliage", "crowns")) if _text(job, *p)})
    if scene and not (scene.isidentifier() and (_own_scenes() / scene).is_dir()):
        named["scene.file"] = root / scene
    for what, path in named.items():
        _ours(path, table.label(what))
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
    d = _ours(folder, "Scene")
    _FOLDERS.add(d)
    return [{"url": "/api/new/mesh?" + urlencode({"folder": str(d), "file": p.name}), "key": p.stem} for p in sorted(d.glob("*.ply"))]


def mesh(folder: str, file: str) -> Path:
    """The path of one mesh, if the engine has named its folder."""
    d = Path(folder).resolve()
    if d not in _FOLDERS or Path(file).name != file or not file.endswith(".ply"):
        raise engine.NotFound("no such mesh")
    return _ours(d / file, "Mesh")


def crowns(folder: str, file: str | None = None) -> list[list[float]]:
    """The tree crowns that weaken paths in a scene, [x, y, z, rx, ry, rz] each: those of `file` (foliage.crowns of the job,
    relative to the site folder), else of crowns.json beside the scene's levels of detail, as the engine takes them. A list
    that also names trees outside the radio scene marks those that count with "radio"."""
    d = Path(folder).resolve()
    if d not in _FOLDERS:
        raise engine.NotFound("no such scene")
    f = _ours(tools.site() / file if file else d.parent / "crowns.json", "File with the crowns")
    if not f.is_file():
        return []
    trees = json.loads(f.read_text(encoding="utf-8")).get("trees") or []
    return [[*t["crown"]["center"], *t["crown"]["radii"]] for t in trees if t.get("crown") and t.get("radio", True)]


# ----------------------------------------------------------------------------------------------- saving, and what to do then
def save(job) -> dict:
    """Write the job file into the site: {path, job: its place in the site}."""
    job = checked(job)
    tools.ask("save", "-", "--fit", job=job)
    rel = f"jobs/{'track' if 'world' in job else 'static'}/{job['name']}.json"
    return {"path": str(tools.site() / rel), "job": rel}


def _servers(store) -> dict:
    """Where runs can be made: the server of the last project that is open, the names that ssh knows, and this computer."""
    last = {"alias": "", "projects": SERVER_PROJECTS}
    for p in store.snapshot()[0]:
        try:
            s = json.loads((Path(p.path) / "PROVENANCE.json").read_text(encoding="utf-8")).get("server") or {}
        except (OSError, ValueError):
            continue
        if s.get("alias") and str(s.get("project_dir") or "").startswith(("/", "~/")):              # else it was made on another kind of computer
            last = {"alias": s["alias"], "projects": s["project_dir"].rsplit("/", 1)[0]}
    return {"last": last, "names": _ssh_names(), "here": str(store.roots[0]) if store.roots else SERVER_PROJECTS, "fetched_to": str(_fetched_to()), "shell": "Git Bash" if os.name == "nt" else "a terminal"}


def _ssh_names() -> list[str]:
    """The names in the ssh configuration of whoever started this viewer; no patterns."""
    try:
        text = (Path.home() / ".ssh/config").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return []
    named = [w for line in text.splitlines() if line.strip().lower().startswith("host ") for w in line.split()[1:]]
    return [n for n in dict.fromkeys(named) if not set(n) & set("*?!")]


def _fetched_to() -> Path:
    """Where fetch_project.sh puts a project (its own rule)."""
    return Path(os.environ.get("RT_PROJECTS") or tools.site().parent / "rt_projects")


def _job_of_site(rel) -> str:
    """The place of a saved job in the site, as `save` told it."""
    if not isinstance(rel, str) or not rel.startswith("jobs/") or not (tools.site() / rel).is_file():
        raise engine.NotFound("this job is not saved in the site")
    _ours(tools.site() / rel, "The job")
    return rel


def _target(server) -> tuple[str | None, str, int]:
    """(ssh name of the server or None for this computer, folder for projects, card) from what the page sends."""
    server = server if isinstance(server, dict) else {}
    alias, projects = str(server.get("alias") or "").strip(), str(server.get("projects") or "").strip()
    if server.get("here"):
        alias = None
    elif not SSH_NAME.fullmatch(alias):
        raise engine.BadRequest("Name the server as you do after ssh: letters, digits, and . _ - @ within the name.")
    if not projects:
        raise engine.BadRequest("Name the folder for the projects.")
    return alias, projects, engine._num(server.get("gpu") or 0, "GPU", 0, 63, integer=True)


def commands(rel: str, server: dict) -> dict[str, str]:
    """Shell lines that run a saved job, one block for each thing to do: {copy, start, look, fetch} for a server, {run} for this
    computer. A block can be pasted as it is, from any folder."""
    rel, (host, root, gpu) = _job_of_site(rel), _target(server)
    scripts, name = (reader.SIM.parents[3] / "scripts").as_posix(), Path(rel).stem
    q, site = shlex.quote, shlex.quote(tools.site().as_posix())
    if host is None:
        return {"run": _run_here(rel, name, root, gpu)}
    where, there = _about_site().get("name", tools.site().name), _on_server(f"{root}/{name}")
    # in braces, or ssh waits until the job is finished: "cd ... && ... &" puts the whole chain into the background
    start = f"cd ~/{where} && {{ setsid nohup bash ~/sionna-rt-weber/scripts/pipeline.sh {q(rel)} {_on_server(root)} {gpu} > /dev/null 2>&1 < /dev/null & }}"
    return {"copy": f"cd {site} && bash {q(scripts + '/sync_server.sh')} {q(host)} && scp {q(rel)} {q(f'{host}:{where}/{rel}')}",
            "start": f"ssh {q(host)} {q(start)}",
            "look": f"ssh {q(host)} {q(f'~/sionna-rt-weber/scripts/sim doctor {there}')}",
            "fetch": f"cd {site} && bash {q(scripts + '/fetch_project.sh')} {q(host)} {q(f'{root}/{name}')}"}


def _on_server(path: str) -> str:
    """A path within a command for the server. A ~ at its beginning stands outside the quotes, for the server's shell to fill in."""
    return "~/" + shlex.quote(path[2:]) if path.startswith("~/") else shlex.quote(path)


def _run_here(rel: str, name: str, root: str, gpu: int) -> str:
    """The run on this computer: the engine's pipeline on Linux; elsewhere its three commands, run, check and pack, one after the other."""
    q, enter = shlex.quote, f"cd {shlex.quote(tools.site().as_posix())} && "
    if os.name != "nt":
        return f"{enter}PY={q(str(tools.PYTHON))} bash {q((reader.SIM.parents[3] / 'scripts/pipeline.sh').as_posix())} {q(rel)} {_on_server(root)} {gpu}"
    project = Path(root).expanduser().as_posix() + f"/{name}"
    run = f"{project}/runs/{_about_site()['site']}/{name}"
    sim = f"{q(tools.PYTHON.as_posix())} -s {q((reader.SIM / 'cli.py').as_posix())}"
    return f"{enter}export CUDA_DEVICE_ORDER=PCI_BUS_ID CUDA_VISIBLE_DEVICES={gpu} && {sim} run {q(rel)} {q(run)} && {{ {sim} check {q(run)}; {sim} pack {q(project)} {q(rel)}; }}"


def brief(rel: str, server: dict) -> str:
    """The engine's page for an AI agent that is to start a saved job, watch it and bring back the result."""
    rel, (host, root, gpu) = _job_of_site(rel), _target(server)
    if host is None and os.name == "nt":
        raise engine.BadRequest("An agent can see a job through on a Linux computer only. Choose a server, or run the command under “For you” yourself.")
    return tools.ask("brief", rel, *(["--here"] if host is None else ["--server", host]), "--gpu", str(gpu), "--projects", root)
