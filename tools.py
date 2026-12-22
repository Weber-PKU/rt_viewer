"""The simulation engine as the viewer uses it: where it is, whether it fits, and how its command line is called.

The engine is sionna.rt.sim in our build of Sionna RT (sionna-rt-weber, src/sionna/rt/sim). The viewer takes two things from it:

    sim/cli.py    the command line: options, describe and save for a new simulation, export, and the trial server
    sim/data/     the reader and the rules of jobs and exports; it works as a folder of its own, and every packed project
                  carries a copy of it as rtlib/

Projects are always read with the rtlib they carry. The engine found here serves what goes beyond a stored run: new
simulations, exports and trials. Without it the viewer still shows every project, and says what is missing when asked for more.

Environment variables: RTV_ENGINE, the sim folder (default: in sionna_rt_weber or sionna-rt-weber next to this viewer);
RTV_ENGINE_PYTHON, the Python with our build of Sionna RT, for what needs its ray tracer (default: the environment
sionna_weber3 in ~/venvs); RTV_SITE, the site folder (default: the folder next to this viewer that holds .rtsite).
"""
from __future__ import annotations

import importlib
import json
import os
import subprocess
import sys
from pathlib import Path

import engine
import projects

HERE = Path(__file__).resolve().parent
REPOSITORY = "github.com/Weber-PKU/sionna-rt-weber"
FOLDERS = ("sionna_rt_weber", "sionna-rt-weber")               # next to this folder: our name, and the name `git clone` gives
SERVER_SIM = "~/sionna-rt-weber/src/sionna/rt/sim"             # the engine on a server, after rtflow/scripts/sync_server.sh
NEEDS = 4                                                      # INTERFACE of sim/data/exportspec.py this viewer was written for


def _find() -> Path:
    if os.environ.get("RTV_ENGINE"):
        return Path(os.environ["RTV_ENGINE"])
    found = [p for f in FOLDERS if (p := HERE.parent / f / "src/sionna/rt/sim").is_dir()]
    return (found or [HERE.parent / FOLDERS[0] / "src/sionna/rt/sim"])[0]


SIM = _find()
PYTHON = Path(os.environ.get("RTV_ENGINE_PYTHON", Path.home() / "venvs" / "sionna_weber3" /
                             ("Scripts/python.exe" if os.name == "nt" else "bin/python")))


def data(module: str = "exportspec"):
    """A module of the engine's sim/data. An engine that is missing, or older than this viewer, is refused with what to do."""
    try:
        lib = projects.load_reader(SIM / "data")
        spec = importlib.import_module(f"{lib.name}.exportspec")
    except (projects.ProjectError, ImportError) as e:
        raise engine.DataError(f"this needs the simulation engine, and there is none at {SIM}: clone {REPOSITORY} next to this "
                               f"viewer, or set RTV_ENGINE to its folder src/sionna/rt/sim ({e})") from e
    have = getattr(spec, "INTERFACE", 1)
    if have < NEEDS:
        raise engine.DataError(f"the engine at {SIM} is older than this viewer needs (interface {have}, needed {NEEDS}): "
                               "update sionna-rt-weber")
    return spec if module == "exportspec" else importlib.import_module(f"{lib.name}.{module}")


def info() -> dict:
    """Which engine this viewer uses and whether it fits, for the page (Overview)."""
    out = {"path": str(SIM), "needs": NEEDS, "interface": None, "commit": None, "problem": None}
    try:
        out["interface"] = data().INTERFACE
        out["commit"] = projects.load_reader(SIM / "data").commit
    except engine.DataError as e:
        out["problem"] = str(e)
    return out


def command(*args, tracing: bool = False) -> list[str]:
    """The engine's command line with these arguments; tracing: in the environment that has its ray tracer."""
    return [str(PYTHON if tracing else sys.executable), "-s", str(SIM / "cli.py"), *map(str, args)]


def tracer_problem() -> str | None:
    """Why this computer cannot trace rays with our build (None: it can)."""
    return None if PYTHON.exists() else f"this computer has no Python with our build of Sionna RT at {PYTHON}"


# ----------------------------------------------------------------------------------------------- the site
def site() -> Path:
    """The site folder: it holds the scene, the worlds and the job files."""
    named = os.environ.get("RTV_SITE")
    found = [Path(named)] if named else sorted(f.parent for f in HERE.parent.glob("*/.rtsite"))
    if not found or not (found[0] / ".rtsite").exists():
        raise engine.DataError(f"no site folder {'at ' + named if named else 'next to this viewer'}: a new simulation needs the "
                               "folder that holds the scene and the worlds (it has a file .rtsite); set RTV_SITE to it")
    return found[0].resolve()


def site_environment() -> dict:
    return {**os.environ, "RT_SITE_ROOT": str(site()), "PYTHONIOENCODING": "utf-8"}


def ask(*args: str, job: dict | None = None) -> str:
    """What a quick command of the engine prints, run in the site folder; the job, if any, goes in on stdin."""
    data()                                                     # no engine, or one too old: say so
    r = subprocess.run(command(*args), cwd=site(), env=site_environment(), encoding="utf-8",
                       input=None if job is None else json.dumps(job), capture_output=True, timeout=60)
    if r.returncode:
        raise engine.BadRequest((r.stderr or r.stdout).strip()[-1500:] or f"sim/cli.py {args[0]} failed")
    return r.stdout
