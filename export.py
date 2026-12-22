"""Exports of a run (the Run panel's Export tab).

Tracked runs are exported by one tool, rtflow's tools/track_export.py (sionna-rt-weber): here the request is checked
with the tool's own rules (rtlib/exportspec.py), the tool is started as a subprocess, and its progress is reported. The
same request can be turned into commands for the server that holds the run. The full diffuse pass needs sionna-rt
2.2.1+weber.3 and a GPU, so that request runs in its own environment; any other runs in the viewer's.

A static run holds one snapshot; its channel is what the page shows, so it is computed by the viewer (engine.py) and
written in the same form (docs/EXPORT_FORMAT.md in rtflow).

Every export is a folder <project>/exports/<time>_<name>/ with an export.json, so the list of exports is read from the
project and survives a restart of the viewer.

Environment variables: RTV_RTFLOW (rtflow folder, default ../sionna_rt_weber/rtflow), RTV_WEBER3_PYTHON (Python with the
custom build, default the venv sionna_weber3).
"""
from __future__ import annotations

import importlib
import json
import os
import shlex
import shutil
import subprocess
import sys
import threading
import time
import traceback
from pathlib import Path

import numpy as np

import engine
import projects

HERE = Path(__file__).resolve().parent
RTFLOW = Path(os.environ.get("RTV_RTFLOW", HERE.parent / "sionna_rt_weber" / "rtflow"))
WEBER3_PY = Path(os.environ.get("RTV_WEBER3_PYTHON", Path.home() / "venvs" / "sionna_weber3" /
                                ("Scripts/python.exe" if os.name == "nt" else "bin/python")))
TOOL = RTFLOW / "tools" / "track_export.py"
START_S = 5.0                       # start of the tool: imports, chain tables
LINK_TICK_S = lambda K: 0.006 + 7e-5 * K        # per link and tick, stored passes, K ports (2026-12-21: 8.5 ms at 32, 15 ms at 128)
FULL_START_S, FULL_LINK_TICK_S = 45.0, 0.6      # full diffuse pass: scene and scatterers; about 1e5 to 1e6 scatterers


def is_tracked(run) -> bool:
    return getattr(run, "kind", None) == "track"


def _xs():
    """The request rules of the installed tool (its rtlib/exportspec.py)."""
    try:
        lib = projects.load_rtlib(RTFLOW)
        return importlib.import_module(f"{lib.name}.exportspec")
    except (projects.ProjectError, ImportError) as e:
        raise engine.DataError(f"no export tool at {RTFLOW}: {e} (set RTV_RTFLOW)") from e


def _request(spec: dict) -> dict:
    return {k: v for k, v in spec.items() if k not in ("run", "name")}


def _name(spec: dict) -> str:
    return "".join(c if c.isalnum() or c in "-_" else "_" for c in (spec.get("name") or "export"))[:40]


def full_problem() -> str | None:
    """Why the full diffuse pass cannot be solved on this computer (None: it can)."""
    return None if WEBER3_PY.exists() else f"this computer has no Python with sionna-rt weber.3 at {WEBER3_PY}"


def resolve(store, spec: dict):
    run = store.run(spec["run"])
    if not is_tracked(run):
        return run, _static_plan(run, spec)
    xs = _xs()
    try:
        return run, xs.plan(run.info, run.links, list(run.stations.values()), run.objects, _request(spec))
    except xs.ExportError as e:
        raise engine.BadRequest(str(e)) from None


def plan(store, spec: dict) -> dict:
    """What an export would hold, its size and rough time, and what stands in its way here."""
    run, p = resolve(store, spec)
    out = p if isinstance(p, dict) else p.summary()
    n = out["links"] * out["ticks"]
    full = is_tracked(run) and out["diffuse"] == "full"
    out["seconds"] = round(FULL_START_S + FULL_LINK_TICK_S * n if full else START_S + LINK_TICK_S(out["K"]) * n if is_tracked(run) else 1 + 0.05 * n)
    out["blocked"] = full_problem() if full else None
    free = shutil.disk_usage(run.project.path).free
    if out["bytes_H"] > 0.95 * free:
        out["blocked"] = f"needs {out['bytes_H'] / 2 ** 30:.0f} GB, the disk has {free / 2 ** 30:.0f} GB free"
    return out


# ----------------------------------------------------------------------------------------------- jobs
_JOBS: dict[str, "Job"] = {}
_LOCK = threading.Lock()


class Job:
    """One export started by this viewer; the record itself is the folder's export.json."""

    def __init__(self, out: Path, total: int):
        self.id, self.out, self.total = out.name, out, total
        self.status, self.done, self.error = "running", 0, None
        self.t0, self.t_end, self.cancel = time.time(), None, False

    def finish(self, status, error=None):
        self.status, self.error, self.t_end = status, error, time.time()

    def summary(self) -> dict:
        return {"id": self.id, "status": self.status, "done": self.done, "total": self.total, "error": self.error,
                "out": str(self.out), "elapsed_s": round((self.t_end or time.time()) - self.t0, 1)}


def start(store, spec: dict, project_dir: Path) -> Job:
    run, p = resolve(store, spec)
    info = plan(store, spec)
    if info["blocked"]:
        raise engine.BadRequest(info["blocked"])
    root = Path(project_dir) / "exports"
    base = f"{time.strftime('%Y%m%d-%H%M%S')}_{_name(spec)}"
    out, k = root / base, 2
    while out.exists():
        out, k = root / f"{base}-{k}", k + 1
    out.mkdir(parents=True)
    job = Job(out, info["links"] * info["ticks"])
    with _LOCK:
        _JOBS[str(out)] = job
    target, args = (_run_tool, (job, run, _request(spec), info)) if is_tracked(run) else (_run_static, (store, job, run, spec, p))
    threading.Thread(target=target, args=args, daemon=True).start()
    return job


def _mark(out: Path, **kw):
    """Update a folder's export.json (the tool writes it; the viewer adds what the tool cannot say: killed, failed early)."""
    f = out / "export.json"
    try:
        rec = json.loads(f.read_text())
    except (OSError, ValueError):
        rec = {"format": "rtflow.export/1"}
    rec.update(kw)
    f.write_text(json.dumps(rec, indent=1))


def _run_tool(job: Job, run, request: dict, info: dict):
    try:
        (job.out / "request.json").write_text(json.dumps(request, indent=1))
        py = WEBER3_PY if info["diffuse"] == "full" else sys.executable
        with open(job.out / "export.log", "w") as log:
            p = subprocess.Popen([str(py), "-s", str(TOOL), str(run.path), str(job.out / "request.json"), str(job.out)],
                                 stdout=log, stderr=subprocess.STDOUT)
            while p.poll() is None:
                if job.cancel:
                    p.kill(); p.wait()
                    for f in [*job.out.glob("*.np[yz]"), *job.out.glob("*.pt")]:       # half-written data; the record stays
                        f.unlink(missing_ok=True)
                    _mark(job.out, status="cancelled", finished=time.strftime("%Y-%m-%d %H:%M:%S %z"))
                    return job.finish("cancelled")
                try:
                    job.done = json.loads((job.out / "progress.json").read_text())["done"]
                except (OSError, ValueError, KeyError):
                    pass
                time.sleep(0.3)
        rec = json.loads((job.out / "export.json").read_text()) if (job.out / "export.json").exists() else {}
        if p.returncode != 0 or rec.get("status") != "done":
            tail = (job.out / "export.log").read_text(errors="replace").strip().splitlines()[-1:]
            err = rec.get("error") or f"the export tool ended with code {p.returncode}: {' '.join(tail)}"
            _mark(job.out, status="error", error=err)
            return job.finish("error", err)
        job.done = job.total
        job.finish("done")
    except Exception as e:  # noqa: BLE001 -- reported in the panel
        traceback.print_exc()
        job.finish("error", f"{type(e).__name__}: {e}")


def cancel(jid: str) -> dict:
    with _LOCK:
        j = next((j for j in _JOBS.values() if j.id == jid), None)
    if j is None:
        raise engine.NotFound(f"no running export {jid}")
    j.cancel = True
    return j.summary()


def listing(store, run_id: str) -> list:
    """The exports of the run's project, newest first: export.json of each folder, with the state of running ones."""
    run = store.run(run_id)
    root = Path(run.project.path) / "exports"
    out = []
    for d in sorted((x for x in root.iterdir() if x.is_dir()), key=lambda x: x.name, reverse=True) if root.is_dir() else []:
        try:
            r = json.loads((d / "export.json").read_text())
        except (OSError, ValueError):
            r = {}
        with _LOCK:
            job = _JOBS.get(str(d))
        ticks = r.get("ticks") or {}
        item = {"id": d.name, "path": str(d), "status": r.get("status") or ("done" if r.get("finished") else "unknown"),
                "error": r.get("error"), "warnings": r.get("warnings") or [], "request": r.get("request"),
                "links": len(r["links"]) if isinstance(r.get("links"), list) else None,
                "ticks": ticks.get("count") if ticks else len(r.get("ticks_ms") or []) or None,
                "start_ms": ticks.get("start_ms"), "stop_ms": ticks.get("stop_ms"),
                "diffuse": r.get("diffuse"), "layout": r.get("layout"), "shape": r.get("shape"),
                "bytes": sum(f.stat().st_size for f in d.iterdir() if f.is_file()), "seconds": r.get("seconds")}
        if job is not None:
            s = job.summary()
            item.update(status=s["status"], error=s["error"] or item["error"], done=s["done"], total=s["total"],
                        elapsed_s=s["elapsed_s"])
        elif item["status"] == "running":                 # the viewer that ran it is gone
            item["status"] = "interrupted"
        out.append(item)
    return out


def server_commands(store, spec: dict) -> dict:
    """The same export as commands for the server that holds the run."""
    run, _ = resolve(store, spec)
    if not is_tracked(run):
        raise engine.BadRequest("a static run is exported on this computer")
    prov = {}
    f = Path(run.project.path) / "PROVENANCE.json"
    if f.exists():
        prov = json.loads(f.read_text(encoding="utf-8"))
    srv = prov.get("server") or {}
    if not srv.get("run_dir") or not srv.get("alias"):
        raise engine.BadRequest("this project does not say on which server it was made (PROVENANCE.json, server)")
    out = f"{srv['project_dir']}/exports/{time.strftime('%Y%m%d-%H%M%S')}_{_name(spec)}"
    q = shlex.quote
    lines = [f"# on {srv['alias']}; set GPU to a card that is free", f"GPU={srv.get('gpu') or 0}",
             f"mkdir -p {q(out)} && cat > {q(out)}/request.json <<'EOF'", json.dumps(_request(spec)), "EOF",
             f"CUDA_VISIBLE_DEVICES=$GPU ~/venvs/sionna_weber3/bin/python -s ~/rtflow/tools/track_export.py {q(srv['run_dir'])} "
             f"{q(out)}/request.json {q(out)}",
             "# then on this computer (Git Bash)",
             f"scp -r {srv['alias']}:{q(out)} {q(Path(run.project.path).as_posix() + '/exports/')}"]
    return {"text": "\n".join(lines)}


# ----------------------------------------------------------------------------------------------- static runs
def _static_plan(run, spec: dict) -> dict:
    ask = spec.get("links", "all")
    ids = sorted(run.link) if ask in ("all", None) else [int(i) for i in ask]
    bad = [i for i in ids if i not in run.link]
    if bad or not ids:
        raise engine.BadRequest(f"the run has no link {bad[0]}" if bad else "choose at least one link")
    if spec.get("paths") or spec.get("layout") == "dataset":
        raise engine.BadRequest("a static run exports channels only")
    s = engine.merge(engine.DEFAULTS, spec.get("settings") or {})
    f = spec.get("filters") or {}
    s["filters"] = {"classes": f.get("classes") or list(engine.CLASSES), "depths": f.get("depths"),
                    "materials_off": f.get("materials_off") or [], "prune_channel": False}
    if spec.get("diffuse", "none") == "none":
        s["filters"]["classes"] = [c for c in s["filters"]["classes"] if c != "diffuse"]
    s["time"] = {**s["time"], "span_ms": 0.0}
    rs = engine.resolve(run, run.link[ids[0]], s)
    F = len(rs.freqs_prb if spec.get("freq") == "prb" else rs.freqs_rbg)
    K = rs.ue_elem.num_slants * rs.bs_array.num_ports
    return {"links": len(ids), "ticks": 1, "F": F, "K": K, "shape": [1, F, K], "bytes_H": 8 * len(ids) * F * K,
            "layout": "links", "diffuse": spec.get("diffuse", "none"), "ids": ids, "settings": s,
            "stations": sorted({run.link[i]["bs"] for i in ids})}


def _run_static(store, job: Job, run, spec: dict, p: dict):
    try:
        s, files, rs = p["settings"], {}, None
        for lid in p["ids"]:
            if job.cancel:
                _mark(job.out, status="cancelled")
                return job.finish("cancelled")
            link = run.link[lid]
            rs = engine.resolve(run, link, s)
            lp = store.link_paths(run, lid)
            with engine.GPU_LOCK:
                A, excluded, notes = engine.coefficients(store, lp, rs)
                if excluded and "diffuse" in s["filters"]["classes"]:
                    raise engine.BadRequest(f"{notes[0]}; choose no diffuse paths or the antennas of the run")
                sel = engine.selection(lp, run, s["filters"]) & np.isfinite(np.abs(A[:, 0, 0]))
                freqs = rs.freqs_prb if spec.get("freq") == "prb" else rs.freqs_rbg
                H = engine.channel_sums(lp, A, rs, sel, engine.device(), {"H": (freqs, [0.0], None, True)})["H"]
            np.save(job.out / f"H_link{lid}.npy", H.cpu().numpy().astype(np.complex64))
            files[str(lid)] = f"H_link{lid}.npy"
            job.done += 1
        _mark(job.out, status="done", request=_request(spec), run={"name": run.info.get("name"), "path": str(run.path)},
              layout="links", shape=p["shape"], axes=["tick", "frequency", "port"], diffuse=p["diffuse"], warnings=[],
              links=[{"id": i, "station": run.link[i]["bs"]} for i in p["ids"]], ticks={"count": 1},
              grid={"at": spec.get("freq", "rbg"), "freqs_hz": [float(x) for x in freqs]},
              antennas={"station": rs.bs_array.to_dict(), "ue": rs.ue_elem.to_dict(), "tau_ref": s["tau_ref"],
                        "port_order": "UE slant major, then base-station slant, then panel element (row major)"},
              files={"H": files}, finished=time.strftime("%Y-%m-%d %H:%M:%S %z"), seconds=round(time.time() - job.t0, 1))
        job.finish("done")
    except Exception as e:  # noqa: BLE001 -- reported in the panel
        err = str(e) if isinstance(e, engine.BadRequest) else f"{type(e).__name__}: {e}"
        _mark(job.out, status="error", error=err, request=_request(spec))
        job.finish("error", err)
