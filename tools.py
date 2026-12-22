"""What the viewer asks the simulation engine to do beyond reading runs: new simulations, exports and trials.

The engine is sionna.rt.sim in our build of Sionna RT (sionna-rt-weber, src/sionna/rt/sim); reader.py finds it and reads runs
with its sim/data. This module calls its command line, sim/cli.py: options, describe, save and brief for a new simulation,
export, and the trial server. How runs are started and followed is in computers.py and runs.py.

Environment variables: RTV_ENGINE, the sim folder (default: in sionna_rt_weber or sionna-rt-weber next to this viewer);
RTV_ENGINE_PYTHON, the Python with our build of Sionna RT, for what needs its ray tracer (default: the environment
sionna_weber3 in ~/venvs); RTV_SITE, the site folder (default: the folder next to this viewer that holds .rtsite).
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import engine
import reader

HERE = Path(__file__).resolve().parent
PYTHON = Path(os.environ.get("RTV_ENGINE_PYTHON", Path.home() / "venvs" / "sionna_weber3" /
                             ("Scripts/python.exe" if os.name == "nt" else "bin/python")))


def problem() -> str | None:
    """Why this viewer has no engine that fits, and so reads no runs (None: it has)."""
    try:
        reader.load()
    except engine.DataError as e:
        return str(e)
    return None


def info() -> dict:
    """Which engine this viewer uses and whether it fits, for the page (Details and checks)."""
    out = {"path": str(reader.SIM), "needs": reader.NEEDS, "interface": None, "commit": None, "problem": problem()}
    if out["problem"] is None:
        out.update(interface=reader.load().module("exportspec").INTERFACE, commit=reader.load().commit)
    return out


def command(*args, tracing: bool = False) -> list[str]:
    """The engine's command line with these arguments; tracing: in the environment that has its ray tracer."""
    return [str(PYTHON if tracing else sys.executable), "-s", str(reader.SIM / "cli.py"), *map(str, args)]


def tracer_problem() -> str | None:
    """Why this computer cannot trace rays with our build (None: it can)."""
    return None if PYTHON.exists() else f"this computer has no Python with our build of Sionna RT at {PYTHON}"


# ----------------------------------------------------------------------------------------------- the site
def site(required: bool = True) -> Path | None:
    """The site folder: it holds the scene, the worlds and the job files. Without one: None, or DataError where it is required."""
    named = os.environ.get("RTV_SITE")
    found = [Path(named)] if named else sorted(f.parent for f in HERE.parent.glob("*/.rtsite"))
    if not found or not (found[0] / ".rtsite").exists():
        if not required:
            return None
        raise engine.DataError(f"no site folder {'at ' + named if named else 'next to this viewer'}: a new simulation needs the "
                               "folder that holds the scene and the worlds (it has a file .rtsite); set RTV_SITE to it")
    return found[0].resolve()


def site_name(required: bool = True) -> str:
    """What the site folder is called on a server (scripts/sync_server.sh). Without a site: "", or DataError where it is required."""
    if (folder := site(required)) is None:
        return ""
    about = json.loads((folder / ".rtsite").read_text(encoding="utf-8"))
    return about.get("name", about["site"])


def site_environment(required: bool = True) -> dict:
    root = site(required)
    return {**os.environ, "PYTHONIOENCODING": "utf-8", **({"RT_SITE_ROOT": str(root)} if root else {})}


def ask(*args: str, job: dict | None = None, timeout: float = 60) -> str:
    """What a quick command of the engine prints, run in the site folder; the job, if any, goes in on stdin."""
    reader.load()                                              # no engine, or one too old: say so
    r = subprocess.run(command(*args), cwd=site(), env=site_environment(), encoding="utf-8",
                       input=None if job is None else json.dumps(job), capture_output=True, timeout=timeout)
    if r.returncode:
        raise engine.BadRequest((r.stderr or r.stdout).strip()[-1500:] or f"sim/cli.py {args[0]} failed")
    return r.stdout
