"""Exports of a run (the page's Export view).

Tracked runs are exported by one tool, rtflow's tools/track_export.py (sionna-rt-weber): here the request is checked
with the tool's own rules (rtlib/exportspec.py), the tool is started as a subprocess, and its progress is reported. The
same request can be turned into commands for the server that holds the run. The full diffuse pass needs sionna-rt
2.2.1+weber.3 and a GPU, so that request runs in its own environment; any other runs in the viewer's.

A static run holds one snapshot; its channel is what the page shows, so it is computed by the viewer (engine.py) and
written in the same form (docs/EXPORT_FORMAT.md in rtflow).

Time. A small piece of the export can be run first (measure(): the tool's --test), which gives the time, the size of the
path tables and one channel to look at. Finished exports and measurements also leave their speed in
~/.rtviewer/export_times.json, so later requests of the same kind are estimated from experience.

An export that was stopped or interrupted keeps its files and its checkpoint; resume() goes on from there.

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
import tempfile
import threading
import time
import traceback
from pathlib import Path

import numpy as np

import engine
import projects

TIMES = projects.RECENT.parent / "export_times.json"          # speeds of earlier exports on this computer
HERE = Path(__file__).resolve().parent
RTFLOW = Path(os.environ.get("RTV_RTFLOW", HERE.parent / "sionna_rt_weber" / "rtflow"))
WEBER3_PY = Path(os.environ.get("RTV_WEBER3_PYTHON", Path.home() / "venvs" / "sionna_weber3" /
                                ("Scripts/python.exe" if os.name == "nt" else "bin/python")))
TOOL = RTFLOW / "tools" / "track_export.py"
TYPICAL = {"none": (5.0, 0.012), "preview": (5.0, 0.03), "full": (45.0, 0.6)}     # start (s), per link and tick (s), 128 ports
TABLE_BYTES = {"none": 2.5e5, "preview": 5e5, "full": 6e6}                        # path tables per link and tick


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
    """What an export would hold, what it takes in time and on disk (and how that is known), and what stands in its way."""
    run, p = resolve(store, spec)
    out = {k: v for k, v in p.items() if k not in ("settings", "ids")} if isinstance(p, dict) else p.summary()
    free = shutil.disk_usage(run.project.path).free
    out["free_bytes"] = free
    if not is_tracked(run):
        out.update(seconds=round(1 + 0.05 * out["links"]), known="typical", bytes_paths=0, blocked=None)
    else:
        out.update(_cost(run, p, spec))
        out["blocked"] = full_problem() if out["diffuse"] == "full" else None
    if out["bytes_H"] + (out["bytes_paths"] or 0) > 0.95 * free:
        out["blocked"] = f"the disk has {free / 2 ** 30:.0f} GB free"
    return out


# ----------------------------------------------------------------------------------------------- time and size
_TESTS: dict[str, dict] = {}                # request (without what the speed does not depend on) -> its measurement
_TIMES_LOCK = threading.Lock()


def _key(run, spec: dict) -> str:
    """Requests with one speed: the time range, step and layout do not matter, nor do the links while each costs its own
    time (with the full diffuse pass the links of a station share the cost)."""
    r = {k: v for k, v in _request(spec).items() if k not in ("t0_ms", "t1_ms", "step_ms", "layout", "episode_ms", "split", "user_ports")}
    if r.get("diffuse") != "full":
        r.pop("links", None)
    return json.dumps([run.uid, r], sort_keys=True)


def _kind(out: dict) -> dict:
    return {"diffuse": out["diffuse"], "paths": bool(out["paths"]), "ports": out["K"] if out["channels"] else 0}


def _experience() -> list:
    try:
        return json.loads(TIMES.read_text())
    except (OSError, ValueError):
        return []


def _remember(kind: dict, load_s: float, link_tick_s: float, path_bytes=None):
    with _TIMES_LOCK:
        rows = _experience() + [{**kind, "load_s": round(load_s, 2), "link_tick_s": link_tick_s, "path_bytes": path_bytes,
                                 "when": time.strftime("%Y-%m-%d %H:%M")}]
        try:
            TIMES.parent.mkdir(parents=True, exist_ok=True)
            TIMES.write_text(json.dumps(rows[-200:], indent=0))
        except OSError:
            pass                                     # experience is a convenience


def _cost(run, p, spec: dict) -> dict:
    """seconds and bytes_paths of a tracked export, and `known`: "test" (this request was tried), "earlier" (exports of the
    same kind on this computer) or "typical"."""
    s = p.summary()
    n, kind, t = s["links"] * s["ticks"], _kind(s), _TESTS.get(_key(run, spec))
    if t and t["status"] == "done":
        r = t["result"]
        per = r["link_tick_s"]
        mean = sum(per.values()) / len(per)
        loop = sum(per.get(l["station"], mean) for l in p.links) * s["ticks"]
        blocks = (p.ticks[-1] - run.t0) // run.block_ms - (p.ticks[0] - run.t0) // run.block_ms + 1
        return {"seconds": round(r["load_s"] + loop + r["decode_s"] * blocks * s["links"]), "known": "test",
                "bytes_paths": int(r["path_bytes"] * n) if p.paths and r["path_bytes"] else 0, "sample": r["sample"], "test": "done"}
    scale = lambda k: 0.004 + 6e-5 * k                      # reading the paths, and the sum over the ports
    rows = [r for r in _experience() if r["diffuse"] == kind["diffuse"] and r["paths"] == kind["paths"]][-5:]
    med = lambda x: sorted(x)[len(x) // 2]
    if rows:
        load = med([r["load_s"] for r in rows])
        rate = med([r["link_tick_s"] * (1 if kind["diffuse"] == "full" else scale(kind["ports"]) / scale(r["ports"])) for r in rows])
    else:
        load, rate = TYPICAL[kind["diffuse"]]
        rate *= 1 if kind["diffuse"] == "full" else scale(kind["ports"]) / scale(128)
    sizes = [r["path_bytes"] for r in rows if r.get("path_bytes")]
    return {"seconds": round(load + rate * n), "known": "earlier" if rows else "typical", "experience": len(rows),
            "bytes_paths": int((med(sizes) if sizes else TABLE_BYTES[kind["diffuse"]]) * n) if p.paths else 0,
            "test": t["status"] if t else None, "test_error": t.get("error") if t else None}


def measure(store, spec: dict) -> dict:
    """Try a small piece of the export in the background (once per kind of request); plan() then uses the result."""
    run, p = resolve(store, spec)
    if not is_tracked(run):
        raise engine.BadRequest("a static export takes seconds; there is nothing to try")
    if p.diffuse == "full" and full_problem():
        raise engine.BadRequest(full_problem())
    key = _key(run, spec)
    with _LOCK:
        t = _TESTS.get(key)
        if t is None or t["status"] == "error":
            for old in _TESTS.values():                      # the choices moved on: an unfinished older trial is not wanted
                if old["status"] == "running" and old.get("process"):
                    old["process"].kill()
            t = _TESTS[key] = {"status": "running"}
            threading.Thread(target=_measure, args=(t, run, _request(spec), _kind(p.summary())), daemon=True).start()
    return {"status": t["status"]}


def _measure(t: dict, run, request: dict, kind: dict):
    d = Path(tempfile.mkdtemp(prefix="rtv_export_"))
    try:
        (d / "request.json").write_text(json.dumps(request))
        py = WEBER3_PY if request.get("diffuse") == "full" else sys.executable
        t["process"] = subprocess.Popen([str(py), "-s", str(TOOL), str(run.path), str(d / "request.json"), str(d), "--test"],
                                        stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, errors="replace")
        err = t["process"].communicate()[1]
        if t["process"].returncode != 0:
            raise RuntimeError((err.strip().splitlines() or ["the trial ended early"])[-1])
        r = json.loads((d / "test.json").read_text())
        per = list(r["link_tick_s"].values())
        _remember(kind, r["load_s"], sum(per) / len(per), r["path_bytes"])
        t.update(status="done", result=r)
    except Exception as e:  # noqa: BLE001 -- shown next to the estimate
        t.update(status="error", error=str(e))
    finally:
        t.pop("process", None)
        shutil.rmtree(d, ignore_errors=True)


# ----------------------------------------------------------------------------------------------- jobs
_JOBS: dict[str, "Job"] = {}
_LOCK = threading.Lock()


class Job:
    """One export run by this viewer; the record itself is the folder's export.json."""

    def __init__(self, out: Path, total: int):
        self.id, self.out, self.total = out.name, out, total
        self.status, self.done, self.error, self.left_s = "running", 0, None, None
        self.t0, self.t_end, self.stop = time.time(), None, False

    def finish(self, status, error=None):
        self.status, self.error, self.t_end = status, error, time.time()

    def summary(self) -> dict:
        return {"id": self.id, "status": self.status, "done": self.done, "total": self.total, "error": self.error,
                "out": str(self.out), "left_s": self.left_s, "elapsed_s": round((self.t_end or time.time()) - self.t0, 1)}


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
    if is_tracked(run):
        (out / "request.json").write_text(json.dumps(_request(spec), indent=1))
        return _launch(job, _run_tool, run, info["diffuse"], _kind(info))
    return _launch(job, _run_static, store, run, spec, p)


def _launch(job: Job, target, *args) -> Job:
    with _LOCK:
        _JOBS[str(job.out)] = job
    threading.Thread(target=target, args=(job, *args), daemon=True).start()
    return job


def _folder(store, run_id: str, jid: str) -> tuple:
    """(run, folder) of an export of the run's project; refuses anything that is not directly in its exports folder."""
    run = store.run(run_id)
    root = (Path(run.project.path) / "exports").resolve()
    out = (root / str(jid)).resolve()
    if out.parent != root or not (out / "request.json").exists() and not (out / "export.json").exists():
        raise engine.NotFound(f"no export {jid}")
    return run, out


def _state(out: Path) -> str:
    """running, done, stopped, interrupted, error or unknown."""
    with _LOCK:
        job = _JOBS.get(str(out))
    if job is not None:
        return job.status
    r = _record(out)
    return {"running": "interrupted"}.get(r.get("status"), r.get("status")) or ("done" if r.get("finished") else "unknown")


def stop(store, run_id: str, jid: str) -> dict:
    """Stop a running export; what it has written stays, and resume() goes on from its last checkpoint."""
    _, out = _folder(store, run_id, jid)
    with _LOCK:
        job = _JOBS.get(str(out))
    if job is None or job.status != "running":
        raise engine.BadRequest("this export is not running")
    job.stop = True
    return job.summary()


def resume(store, run_id: str, jid: str) -> dict:
    run, out = _folder(store, run_id, jid)
    if not is_tracked(run) or _state(out) not in ("stopped", "interrupted", "error") or not (out / "request.json").exists():
        raise engine.BadRequest("this export cannot be continued")
    info = plan(store, {**json.loads((out / "request.json").read_text()), "run": run_id})
    if info["blocked"]:
        raise engine.BadRequest(info["blocked"])
    job = Job(out, info["links"] * info["ticks"])
    return _launch(job, _run_tool, run, info["diffuse"], _kind(info)).summary()


def discard(store, run_id: str, jid: str) -> dict:
    """Delete an export that was not finished. A finished export is never deleted from the page."""
    _, out = _folder(store, run_id, jid)
    if _state(out) not in ("stopped", "interrupted", "error"):
        raise engine.BadRequest("only an unfinished export can be discarded here")
    shutil.rmtree(out)
    with _LOCK:
        _JOBS.pop(str(out), None)
    return {"ok": True}


def _record(out: Path) -> dict:
    try:
        return json.loads((out / "export.json").read_text())
    except (OSError, ValueError):
        return {}


def _mark(out: Path, **kw):
    """Update a folder's export.json (the tool writes it; the viewer adds what the tool cannot say: stopped, failed early)."""
    (out / "export.json").write_text(json.dumps({"format": "rtflow.export/2", **_record(out), **kw}, indent=1))


def _run_tool(job: Job, run, diffuse: str, kind: dict):
    try:
        py = WEBER3_PY if diffuse == "full" else sys.executable
        with open(job.out / "export.log", "a") as log:
            p = subprocess.Popen([str(py), "-s", str(TOOL), str(run.path), str(job.out / "request.json"), str(job.out)],
                                 stdout=log, stderr=subprocess.STDOUT)
            while p.poll() is None:
                if job.stop:
                    p.kill(); p.wait()
                    _mark(job.out, status="stopped", finished=time.strftime("%Y-%m-%d %H:%M:%S %z"))
                    return job.finish("stopped")
                try:
                    g = json.loads((job.out / "progress.json").read_text())
                    job.done, job.left_s = g["done"], g.get("left_s")
                except (OSError, ValueError, KeyError):
                    pass
                time.sleep(0.3)
        rec = _record(job.out)
        if p.returncode != 0 or rec.get("status") != "done":
            tail = (job.out / "export.log").read_text(errors="replace").strip().splitlines()[-1:]
            err = rec.get("error") or f"the export tool ended with code {p.returncode}: {' '.join(tail)}"
            _mark(job.out, status="error", error=err)
            return job.finish("error", err)
        job.done = job.total
        tm = rec.get("timing") or {}
        if tm.get("link_ticks", 0) >= 500:                    # a short export says little about a long one
            n = rec["ticks"]["count"] * len(rec["links"])
            tables = sum((job.out / f).stat().st_size for fs in (rec["files"].get("paths") or {}).values() for f in fs)
            _remember(kind, tm["load_s"], tm["link_tick_s"], tables / n if tables else None)
        job.finish("done")
    except Exception as e:  # noqa: BLE001 -- reported in the page
        traceback.print_exc()
        job.finish("error", f"{type(e).__name__}: {e}")


def listing(store, run_id: str) -> list:
    """The exports of the run's project, newest first: export.json of each folder, with the state of running ones."""
    run = store.run(run_id)
    root = Path(run.project.path) / "exports"
    out = []
    for d in sorted((x for x in root.iterdir() if x.is_dir()), key=lambda x: x.name, reverse=True) if root.is_dir() else []:
        r = _record(d)
        d = d.resolve()
        with _LOCK:
            job = _JOBS.get(str(d))
        ticks = r.get("ticks") or {}
        item = {"id": d.name, "path": str(d), "status": _state(d), "error": r.get("error") if r.get("status") == "error" else None,
                "warnings": r.get("warnings") or [], "request": r.get("request"),
                "links": len(r["links"]) if isinstance(r.get("links"), list) else None,
                "ticks": ticks.get("count") if ticks else len(r.get("ticks_ms") or []) or None,
                "start_ms": ticks.get("start_ms"), "stop_ms": ticks.get("stop_ms"),
                "diffuse": r.get("diffuse"), "layout": r.get("layout"), "shape": r.get("shape"),
                "bytes": sum(f.stat().st_size for f in d.iterdir() if f.is_file()), "seconds": r.get("seconds")}
        try:                                                  # how far an unfinished one got
            st = json.loads((d / "state.json").read_text())
            item.update(done=st["done"], total=item["ticks"] * item["links"])
        except (OSError, ValueError, KeyError, TypeError):
            pass
        item["resumable"] = is_tracked(run) and item["status"] in ("stopped", "interrupted", "error") and (d / "request.json").exists()
        if job is not None:
            s = job.summary()
            item.update({k: s[k] for k in ("error", "elapsed_s", "left_s")})
            if s["status"] == "running":
                item.update(done=s["done"] or item.get("done", 0), total=s["total"])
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
    Q, N = rs.ue_elem.num_slants, rs.bs_array.num_ports
    freqs = rs.freqs_prb if spec.get("freq") == "prb" else rs.freqs_rbg
    return {"links": len(ids), "ticks": 1, "F": F, "K": K, "shape": [1, F, Q, N], "axes": ["tick", "frequency", "user port", "station port"],
            "facts": _xs().facts(freqs, len(rs.freqs_prb), rs.scs_hz, int(s["freq"]["rbg_size"] or run.system()["rbg_size"]),
                                 rs.bs_array, rs.ue_elem, run.frequency_hz),
            "bytes_H": 8 * len(ids) * F * K, "channels": True, "paths": False, "layout": "links", "diffuse": spec.get("diffuse", "none"), "ids": ids, "settings": s,
            "stations": sorted({run.link[i]["bs"] for i in ids})}


def _run_static(job: Job, store, run, spec: dict, p: dict):
    try:
        s, files, rs = p["settings"], {}, None
        for lid in p["ids"]:
            if job.stop:
                _mark(job.out, status="stopped", request=_request(spec))
                return job.finish("stopped")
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
            np.save(job.out / f"H_link{lid}.npy", H.cpu().numpy().astype(np.complex64).reshape(p["shape"]))
            files[str(lid)] = f"H_link{lid}.npy"
            job.done += 1
        _mark(job.out, status="done", request=_request(spec), run={"name": run.info.get("name"), "path": str(run.path)},
              layout="links", shape=p["shape"], axes=p["axes"], diffuse=p["diffuse"], warnings=[],
              links=[{"id": i, "station": run.link[i]["bs"]} for i in p["ids"]], ticks={"count": 1},
              grid={"at": spec.get("freq", "rbg"), "freqs_hz": [float(x) for x in freqs]},
              antennas={"station": rs.bs_array.to_dict(), "ue": rs.ue_elem.to_dict(), "tau_ref": s["tau_ref"],
                        "port_order": _xs().PORT_ORDER},
              files={"H": files}, finished=time.strftime("%Y-%m-%d %H:%M:%S %z"), seconds=round(time.time() - job.t0, 1))
        job.finish("done")
    except Exception as e:  # noqa: BLE001 -- reported in the panel
        err = str(e) if isinstance(e, engine.BadRequest) else f"{type(e).__name__}: {e}"
        _mark(job.out, status="error", error=err, request=_request(spec))
        job.finish("error", err)
