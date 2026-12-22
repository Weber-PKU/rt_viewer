"""The page's Simulation view: prepare a job step by step, see what it means and takes, save it, get the commands.

Everything about a job (its fields, their limits, what is risky, hours and disk) is the engine's: this module runs its
command line (tools.py) in the site folder and passes the answers on. What the page draws, it reads from the folders that
the engine names: the meshes of the scene and the movement of a world. A saved job is started by runs.py, or by hand with the
commands from here. One instant can be tried (trial.py).
"""
from __future__ import annotations

import json
import os
import re
import shlex
import shutil
from pathlib import Path
from urllib.parse import urlencode

import computers
import engine
import reader
import tools
import track

_FOLDERS: set[Path] = set()                             # mesh folders of valid scenes that the engine has named: only those are served


def options(store) -> dict:
    """What the site offers, every field a job can hold, and where it can run (for the commands). Without a site: only `problem`, which says so, and
    `servers`, for runs can be followed and fetched all the same."""
    try:
        tools.site()
    except engine.DataError as e:
        reader.load()
        return {"problem": str(e), "servers": _servers(store)}
    out = json.loads(tools.ask("options"))
    return {**out, "servers": _servers(store), "meshes": _meshes(out.get("scene_folder"))}


def describe(job, gpus=0) -> dict:
    """What a job means and takes: problems, advice, estimate on the graphics cards `gpus`, its stations, users, buildings and links, and the
    meshes of its scene. A job with problems shows no scene, so that nothing it names is opened."""
    out = json.loads(tools.ask("describe", "-", "--fit", "--gpu", ",".join(map(str, cards(gpus))), job=checked(job)))
    if out["problems"]:
        out["scene_folder"] = None
    return {**out, "meshes": _meshes(out["scene_folder"])}


def world(name: str) -> dict:
    """The movement of a world of the site (track.World.motion)."""
    w = next((w for w in json.loads(tools.ask("options"))["worlds"] if w["id"] == name), None)
    if w is None:
        raise engine.NotFound(f"the site has no world {name!r}")
    return track.World.generated(_ours(w["folder"], f"World {name}")).motion()


# ----------------------------------------------------------------------------------------------- users that are not there yet
_NAME, MOST_BODIES, MOST_USERS = re.compile(r"[A-Za-z0-9][\w-]{0,59}", re.ASCII), 50, 2000


def new_world(name, based_on, bodies) -> dict:
    """Make a world with everything that the world `based_on` has and more `bodies`, each as the engine's `world --add` takes it: {id}.
    What the engine cannot make, such as a body that touches another one, leaves nothing behind."""
    if not isinstance(bodies, list) or not 0 < len(bodies) <= MOST_BODIES or not all(isinstance(b, dict) for b in bodies):
        raise engine.BadRequest(f"Add 1 to {MOST_BODIES} bodies to the world.")
    worlds = tools.site() / "channels" / _about_site()["site"] / "worlds"
    name, based_on = _new_name(name, "world"), _new_name(based_on, "world")
    file, data = worlds / f"{name}.yaml", worlds / name
    _ours(worlds, "The worlds of the site")
    if file.exists() or data.exists():
        raise engine.BadRequest(f"There is a world {name} already: choose another name.")
    if not (worlds / f"{based_on}.yaml").is_file():
        raise engine.BadRequest(f"The world {based_on} came without its description ({based_on}.yaml), so nobody can be added to it. Take another one.")
    try:
        tools.ask("world", name, "--from", based_on, *(f"--add={json.dumps(b)}" for b in bodies), timeout=600)
    except BaseException:
        file.unlink(missing_ok=True)
        shutil.rmtree(data, ignore_errors=True)
        raise
    return {"id": name}


def drop_users(count, indoor, seed) -> dict:
    """Make a users file of `count` users that the engine draws by the rule of 3GPP TR 38.901, the share `indoor` of them inside: {file}."""
    count = engine._num(count, "the number of users", 1, MOST_USERS, integer=True)
    indoor, seed = engine._num(indoor, "the share of users inside", 0, 1), engine._num(seed, "the draw", 0, 2 ** 31, integer=True)
    file = f"channels/{_about_site()['site']}/drop_{count}_{round(100 * indoor)}in_{seed}.json"                 # the same numbers draw the same users
    if not (tools.site() / file).exists():
        tools.ask("users", "--drop", str(count), "--indoor", str(indoor), "--seed", str(seed), "--out", file, timeout=600)
    return {"file": file}


def _new_name(name, what: str) -> str:
    if not isinstance(name, str) or not _NAME.fullmatch(name):
        raise engine.BadRequest(f"The name of the {what} may hold letters, digits, - and _.")
    return name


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
    last = {"alias": "", "projects": computers.PROJECTS, "remote": ""}
    for p in store.snapshot()[0]:
        try:
            s = json.loads((Path(p.path) / "PROVENANCE.json").read_text(encoding="utf-8")).get("server") or {}
        except (OSError, ValueError):
            continue
        if s.get("alias") and str(s.get("project_dir") or "").startswith(("/", "~/")):              # else it was made on another kind of computer
            last = {"alias": s["alias"], "projects": s["project_dir"].rsplit("/", 1)[0], "remote": ""}
    if used := [c for c in computers.kept() if not c.here]:
        last = {k: used[-1].told()[k] for k in last}
    return {"last": last, "names": _ssh_names(), "here": str(store.roots[0]) if store.roots else computers.PROJECTS, "fetched_to": str(fetched_to()), "shell": "Git Bash" if os.name == "nt" else "a terminal"}


def _ssh_names() -> list[str]:
    """The names in the ssh configuration of whoever started this viewer; no patterns."""
    try:
        text = (Path.home() / ".ssh/config").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return []
    named = [w for line in text.splitlines() if line.strip().lower().startswith("host ") for w in line.split()[1:]]
    return [n for n in dict.fromkeys(named) if not set(n) & set("*?!")]


def fetched_to() -> Path:
    """Where fetch_project.sh puts a project (its own rule). Without a site: beside the viewer, where a site would be."""
    return Path(os.environ.get("RT_PROJECTS") or (tools.site(required=False) or tools.HERE).parent / "rt_projects")


def saved_job(rel) -> str:
    """The place of a saved job in the site, as `save` told it."""
    if not isinstance(rel, str) or not rel.startswith("jobs/") or not (tools.site() / rel).is_file():
        raise engine.NotFound("this job is not saved in the site")
    _ours(tools.site() / rel, "The job")
    return rel


def cards(told) -> list[int]:
    """The graphics cards that a page chose, by the numbers of nvidia-smi."""
    told = told if isinstance(told, list) else [told]
    chosen = [engine._num(c, "the graphics card", 0, 63, integer=True) for c in told]
    if not chosen or len(set(chosen)) < len(chosen):
        raise engine.BadRequest("Choose at least one graphics card, and each only once.")
    return chosen


def commands(rel: str, server: dict) -> dict[str, str]:
    """Shell lines that run a saved job, one block for each thing to do: {copy, start, look, fetch} for a server, {run, look} for this
    computer. A block can be pasted as it is, from any folder. They are the steps of runs.py, written out."""
    rel, at, gpu, q = saved_job(rel), computers.Computer.of(server), ",".join(map(str, cards(server.get("cards", 0)))), shlex.quote
    scripts, name, enter = (reader.SIM.parents[3] / "scripts").as_posix(), Path(rel).stem, f"cd {q(tools.site().as_posix())} && "
    if at.here:
        sim = f"{q(tools.PYTHON.as_posix())} -s {q((reader.SIM / 'cli.py').as_posix())}"
        root = _for_shell(_written(at))
        return {"run": f"{enter}{sim} start {q(rel)} --gpu {gpu} --projects {root}", "look": f"{sim} doctor {root}/{q(name)}"}
    below = f"~/{at.remote}/" if at.remote else "~/"
    there, sim = f"{below}{tools.site_name()}", f"{below}sionna-rt-weber/scripts/sim"
    start = f"cd {there} && {sim} start {q(rel)} --gpu {gpu} --projects {at.projects}"
    remote = f"REMOTE={q(at.remote)} " if at.remote else ""
    return {"copy": f"{enter}{remote}bash {q(scripts + '/sync_server.sh')} {q(at.alias)} && scp {q(rel)} {q(f'{at.alias}:{there[2:]}/{rel}')}",
            "start": f"ssh {q(at.alias)} {q(start)}",
            "look": f"ssh {q(at.alias)} {q(f'{sim} doctor {at.projects}/{q(name)}')}",
            "fetch": f"{enter}bash {q(scripts + '/fetch_project.sh')} {q(at.alias)} {q(f'{at.projects}/{name}')}"}


def _written(at: computers.Computer) -> str:
    """The folder for projects as a command names it: on this computer with / also on Windows, whose shell here is Git Bash."""
    return Path(at.projects).as_posix() if at.here and not at.projects.startswith("~/") else at.projects


def _for_shell(path: str) -> str:
    """A path within a command. A ~ at its beginning stands outside the quotes, for the shell to fill in."""
    return "~/" + shlex.quote(path[2:]) if path.startswith("~/") else shlex.quote(path)


def brief(rel: str, server: dict) -> str:
    """The engine's page for an AI agent that is to start a saved job, watch it and bring back the result."""
    rel, at = saved_job(rel), computers.Computer.of(server)
    return tools.ask("brief", rel, *(["--here"] if at.here else ["--server", at.alias, *(["--remote", at.remote] if at.remote else [])]),
                     "--gpu", ",".join(map(str, cards(server.get("cards", 0)))), "--projects", _written(at))
