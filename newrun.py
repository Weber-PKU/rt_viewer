"""The page's New simulation view: choose a job, see what it takes, save its file, get the commands that run it.

Everything about a job (its settings, their limits, what is risky, hours and disk) is rtflow's: this module runs
tools/job.py of sionna-rt-weber in the site folder and passes the answer on. It never starts a simulation: that is a
command for the machine with the GPU, which the page shows. The site is the folder holding .rtsite: RTV_SITE, else the one
next to this viewer.
"""
from __future__ import annotations

import json
import os
import shlex
import subprocess
import sys
from pathlib import Path

import engine
import export

HERE = Path(__file__).resolve().parent


def site() -> Path:
    named = os.environ.get("RTV_SITE")
    found = [Path(named)] if named else sorted(f.parent for f in HERE.parent.glob("*/.rtsite"))
    if not found or not (found[0] / ".rtsite").exists():
        raise engine.DataError(f"no site folder {'at ' + named if named else 'next to this viewer'}: a new simulation needs the folder that holds "
                               "the scene and the worlds (.rtsite, see docs/SITE.md of rtflow); set RTV_SITE to it")
    return found[0].resolve()


def _job_tool(*args: str, job: dict | None = None) -> str:
    export._xs()                                                           # tools too old, or none: say so
    env = {**os.environ, "RT_SITE_ROOT": str(site()), "PYTHONIOENCODING": "utf-8"}
    r = subprocess.run([sys.executable, "-s", str(export.RTFLOW / "tools" / "job.py"), *args], cwd=site(), env=env, encoding="utf-8",
                       input=None if job is None else json.dumps(job), capture_output=True, timeout=60)
    if r.returncode:
        raise engine.BadRequest((r.stderr or r.stdout).strip()[-1500:] or f"tools/job.py {args[0]} failed")
    return r.stdout


def options(store) -> dict:
    """What the site offers, where earlier runs were made (for the commands), and the runs under way in the open folders."""
    return {**json.loads(_job_tool("options")), "server": _server(store), "running": running(store)}


def describe(job) -> dict:
    return json.loads(_job_tool("describe", "-", "--fit", job=_object(job)))


def save(store, job, server: dict) -> dict:
    """Write the job file into the site and say how to run it."""
    job = _object(job)
    _job_tool("save", "-", "--fit", job=job)
    kind = "track" if "world" in job else "static"
    return {"path": str(site() / "jobs" / kind / f"{job['name']}.json"), "commands": commands(f"jobs/{kind}/{job['name']}.json", job["name"], server or {})}


def _object(job) -> dict:
    if not isinstance(job, dict):
        raise engine.BadRequest("job must be an object")
    return job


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
    tools = Path(os.path.relpath(export.RTFLOW, site())).as_posix() if export.RTFLOW.drive == site().drive else export.RTFLOW.as_posix()
    where = json.loads((site() / ".rtsite").read_text(encoding="utf-8")).get("name", site().name)
    q = lambda s: s if s.startswith("~/") and shlex.quote(s[2:]) == s[2:] else shlex.quote(s)
    run = f"cd ~/{where} && setsid nohup bash ~/rtflow/scripts/pipeline.sh {rel} {q(root)} {gpu} > /dev/null 2>&1 < /dev/null &"
    return "\n".join([
        f"cd {shlex.quote(site().as_posix())}",
        "# 1. tools and site to the server (needed again only after a change; it copies what is committed), then this job",
        f"bash {tools}/scripts/sync_server.sh {shlex.quote(host)}",
        f"scp {rel} {shlex.quote(host)}:{where}/{rel}",
        f"# 2. start it on GPU {gpu}",
        f"ssh {shlex.quote(host)} {shlex.quote(run)}",
        "# 3. how far it is",
        f"ssh {shlex.quote(host)} {shlex.quote(f'cat {q(root)}/{name}/STATUS {q(root)}/{name}/runs/*/{name}/progress.json')}",
        "# 4. when STATUS says DONE: bring the project here",
        f"bash {tools}/scripts/fetch_project.sh {shlex.quote(host)} {q(root)}/{name}"])


def running(store) -> list[dict]:
    """Simulations under way in the folders this viewer opens (it runs beside them, or they are on a shared disk)."""
    out = []
    for root in getattr(store, "roots", None) or []:
        for f in sorted(Path(root).glob("*/STATUS")):
            try:
                line = f.read_text(encoding="utf-8").strip()
                if line.startswith("DONE"):
                    continue
                p = next(iter(f.parent.glob("runs/*/*/progress.json")), None)
                g = json.loads(p.read_text(encoding="utf-8")) if p else {}
            except (OSError, ValueError):
                continue
            out.append({"name": f.parent.name, "status": line, "done": g.get("ticks_done"), "total": g.get("ticks_total"),
                        "left_s": g.get("eta_seconds"), "updated": g.get("updated")})
    return out
