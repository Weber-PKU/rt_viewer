"""Exports of a run (the page's Export view).

Tracked runs are exported by one tool, the engine's `cli.py export` (tools.py says where the engine is): here the request
is checked with the engine's own rules (sim/data/exportspec.py), the tool is started as a subprocess, and its progress is
reported. The same request can be turned into commands for the server that holds the run. The full diffuse pass needs our
build of Sionna RT and a GPU, so that request runs in its own environment; any other runs in the viewer's.

A static run holds one snapshot; its channel is what the page shows, so it is computed by the viewer (engine.py) and
written in the same form (EXPORT_FORMAT.md of the engine).

Time. A small piece of the export can be run first (measure(): the tool's --test), which gives the time, the size of the
path tables and one channel to look at. Finished exports and measurements also leave their speed in
~/.rtviewer/export_times.json, so later requests of the same kind are estimated from experience.

An export that was stopped or interrupted keeps its files and its checkpoint; resume() goes on from there.

Every export is a folder <project>/exports/<time>_<name>/ with an export.json, so the list of exports is read from the
project and survives a restart of the viewer.

A running export holds a lock on its folder (sim/data/exportlock.py), so an export started by another viewer, or by this one
before it was restarted, is still seen as running; it can be watched and stopped, and is never started twice. What an export
came to is said by its folder alone: this module remembers only the ones it is running now. Starting, continuing and discarding
take turns on a lock of the exports folder, and an export is renamed before it is deleted (discard).
"""
from __future__ import annotations

import contextlib
import json
import os
import secrets
import shlex
import shutil
import signal
import socket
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
import tools

TIMES = projects.RECENT.parent / "export_times.json"          # speeds of earlier exports on this computer
BUSY = 3                                                      # exit code of the tool: another process writes the folder
UNFINISHED = ("stopped", "interrupted", "error")              # states of an export that can be continued or discarded
ASIDE = ".discarded-"                                         # begins the name of a folder that is being deleted
TURN_S = 20                                                   # how long starting, continuing and discarding wait for each other, and for a tool to take its folder
TYPICAL = {"none": (5.0, 0.012), "preview": (5.0, 0.03), "full": (45.0, 0.6)}     # start (s), per link and tick (s), 128 ports
TABLE_BYTES = {"none": 2.5e5, "preview": 5e5, "full": 6e6}                        # path tables per link and tick


def is_tracked(run) -> bool:
    return getattr(run, "kind", None) == "track"


def _holder(out: Path) -> dict | None:
    """The process writing an export folder now ({pid, host}), or None."""
    try:
        return tools.data("exportlock").holder(out)
    except engine.DataError:
        return None


def _request(spec: dict) -> dict:
    return {k: v for k, v in spec.items() if k not in ("run", "name")}


def _command(run, out: Path, diffuse: str) -> list[str]:
    """The export of a tracking run as a command; the full diffuse pass is solved anew, so it needs the ray tracer."""
    return tools.command("export", run.path, out / "request.json", out, tracing=diffuse == "full")


def _name(spec: dict) -> str:
    return "".join(c if c.isalnum() or c in "-_" else "_" for c in (spec.get("name") or "export"))[:40]


def resolve(store, spec: dict):
    run = store.run(spec["run"])
    if not is_tracked(run):
        return run, _static_plan(store, run, spec)
    xs = tools.data()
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
        out["blocked"] = tools.tracer_problem() if out["diffuse"] == "full" else None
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
    if p.diffuse == "full" and tools.tracer_problem():
        raise engine.BadRequest(tools.tracer_problem())
    key = _key(run, spec)
    with _LOCK:
        t = _TESTS.get(key)
        if t is None or t["status"] == "error":
            for k, old in list(_TESTS.items()):              # the choices moved on: an unfinished older trial is not wanted
                if old["status"] == "running":
                    old["cancelled"] = True                  # forgotten, not failed: coming back to it tries again
                    _TESTS.pop(k)
                    if old.get("process"):
                        old["process"].kill()
            t = _TESTS[key] = {"status": "running"}
            threading.Thread(target=_measure, args=(t, run, _request(spec), _kind(p.summary())), daemon=True).start()
    return {"status": t["status"]}


def _measure(t: dict, run, request: dict, kind: dict):
    d = Path(tempfile.mkdtemp(prefix="rtv_export_"))
    try:
        (d / "request.json").write_text(json.dumps(request))
        t["process"] = subprocess.Popen([*_command(run, d, request.get("diffuse")), "--test"],
                                        stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, errors="replace")
        if t.get("cancelled"):
            t["process"].kill()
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
_JOBS: dict[str, "Job"] = {}                                  # the exports this viewer is running now, by folder
_LOCK = threading.Lock()


class Job:
    """One export while this viewer runs it. What it came to is in the folder's export.json (`status`: the same, for whoever holds the job)."""

    def __init__(self, out: Path, total: int):
        self.id, self.out, self.total = out.name, out, total
        self.status, self.done, self.error, self.left_s = "running", 0, None, None
        self.t0, self.stop = time.time(), False
        self.begun = threading.Event()                        # it holds the lock of its folder, or has ended

    def finish(self, status, error=None):
        self.status, self.error = status, error
        with _LOCK:
            _JOBS.pop(str(self.out), None)
        self.begun.set()

    def summary(self) -> dict:
        return {"id": self.id, "status": self.status, "done": self.done, "total": self.total, "error": self.error,
                "out": str(self.out), "left_s": self.left_s, "elapsed_s": round(time.time() - self.t0, 1)}


@contextlib.contextmanager
def _alone(root: Path):
    """Nobody else starts, continues or discards an export in this exports folder while the block runs, in any viewer. The lock
    lies beside the exports, because a folder that is deleted cannot hold it."""
    until = time.monotonic() + TURN_S
    while (lock := tools.data("exportlock").acquire(root)) is None:
        if time.monotonic() > until:
            raise engine.BadRequest("another viewer is starting or discarding an export of this project; try again")
        time.sleep(0.05)
    try:
        yield
    finally:
        lock.close()


def start(store, spec: dict, project_dir: Path) -> Job:
    run, p = resolve(store, spec)
    info = plan(store, spec)
    if info["blocked"]:
        raise engine.BadRequest(info["blocked"])
    root = Path(project_dir) / "exports"
    root.mkdir(parents=True, exist_ok=True)
    with _alone(root):
        base = f"{time.strftime('%Y%m%d-%H%M%S')}_{_name(spec)}"
        out, k = root / base, 2
        while out.exists():
            out, k = root / f"{base}-{k}", k + 1
        out.mkdir()
        job = Job(out, info["links"] * info["ticks"])
        if is_tracked(run):
            (out / "request.json").write_text(json.dumps(_request(spec), indent=1))
            return _launch(job, _run_tool, run, info["diffuse"], _kind(info))
        return _launch(job, _run_static, store, run, spec, p)


def _launch(job: Job, target, *args) -> Job:
    """Run an export in the background; returns once it holds the lock of its folder, from where everybody can see it."""
    with _LOCK:
        _JOBS[str(job.out)] = job
    threading.Thread(target=target, args=(job, *args), daemon=True).start()
    job.begun.wait(TURN_S)
    return job


def _folder(store, run_id: str, jid: str) -> tuple:
    """(run, folder) of an export of the run's project; refuses anything that is not directly in its exports folder."""
    run = store.run(run_id)
    root = (Path(run.project.path) / "exports").resolve()
    out = (root / str(jid)).resolve()
    if out.parent != root or out.name.startswith(".") or not (out / "request.json").exists() and not (out / "export.json").exists():
        raise engine.NotFound(f"no export {jid}")
    return run, out


def _state(out: Path) -> str:
    """running, done, stopped, interrupted, error or unknown. Running is what holds the folder's lock, whoever started it; for
    the rest the folder's own record counts."""
    if _holder(out):
        return "running"
    r = _record(out)
    if r.get("status") == "done":
        return "done"
    with _LOCK:
        if str(out) in _JOBS:                                 # on its way to the lock
            return "running"
    if not r and (out / "request.json").exists():
        return "interrupted"                                  # cut off before its first record
    return {"running": "interrupted"}.get(r.get("status"), r.get("status")) or ("done" if r.get("finished") else "unknown")


def stop(store, run_id: str, jid: str) -> dict:
    """Stop a running export; what it has written stays, and resume() goes on from its last checkpoint."""
    _, out = _folder(store, run_id, jid)
    with _LOCK:
        job = _JOBS.get(str(out))
    if job is not None:
        job.stop = True
        return job.summary()
    who = _holder(out)                                        # started by another viewer, or by this one before a restart
    if who is None:
        raise engine.BadRequest("this export is not running")
    if who.get("host") != socket.gethostname() or not who.get("pid"):
        raise engine.BadRequest(f"this export runs on {who.get('host') or 'another computer'}; stop it there")
    os.kill(int(who["pid"]), signal.SIGTERM)
    for _ in range(50):
        if _holder(out) is None:
            return {"id": out.name, "status": _close(out, status="stopped")}
        time.sleep(0.1)
    raise engine.BadRequest("the export did not stop; try again")


def resume(store, run_id: str, jid: str) -> dict:
    run, out = _folder(store, run_id, jid)
    if not is_tracked(run) or not (out / "request.json").exists():
        raise engine.BadRequest("this export cannot be continued")
    info = plan(store, {**json.loads((out / "request.json").read_text()), "run": run_id})
    if info["blocked"]:
        raise engine.BadRequest(info["blocked"])
    with _alone(out.parent):
        if (now := _state(out)) not in UNFINISHED:
            raise engine.BadRequest("this export is running" if now == "running" else "this export cannot be continued")
        return _launch(Job(out, info["links"] * info["ticks"]), _run_tool, run, info["diffuse"], _kind(info)).summary()


def discard(store, run_id: str, jid: str) -> dict:
    """Delete an export that was not finished. A finished export is never deleted from the page."""
    _, out = _folder(store, run_id, jid)
    with _alone(out.parent):
        if _state(out) not in UNFINISHED:
            raise engine.BadRequest("only an unfinished export can be discarded here")
        _set_aside(out)
    for d in out.parent.glob(ASIDE + "*"):                    # also one whose deletion was cut off before
        shutil.rmtree(d, ignore_errors=True)
    return {"ok": True}


def _set_aside(out: Path) -> Path:
    """Rename an unfinished export, so that nobody finds it any more, and make sure that nobody has begun to write it or has
    finished it meanwhile: a tool started by hand takes no turns. Then it gets its name back."""
    aside = out.parent / f"{ASIDE}{out.name}-{secrets.token_hex(4)}"
    try:
        _rename(out, aside)
    except OSError:                                           # Windows: a file in it is open
        raise engine.BadRequest("a file of this export is in use; try again") from None
    lock = tools.data("exportlock").acquire(aside)
    if lock is not None:
        lock.close()
    if lock is None or _record(aside).get("status") == "done":
        _rename(aside, out)
        raise engine.BadRequest("this export has been continued elsewhere meanwhile and was not discarded")
    return aside


def _rename(a: Path, b: Path):
    """os.replace, with some patience: on Windows a reader may hold a file open for a moment."""
    for _ in range(20):
        try:
            return os.replace(a, b)
        except PermissionError:
            time.sleep(0.05)
    os.replace(a, b)


def _record(out: Path) -> dict:
    try:
        return json.loads((out / "export.json").read_text())
    except (OSError, ValueError):
        return {}


def _mark(out: Path, **kw):
    """Update a folder's export.json (the tool writes it; the viewer adds what the tool cannot say: stopped, failed early).
    Only for who holds the folder's lock."""
    tmp = out / "export.json.tmp"
    tmp.write_text(json.dumps({"format": "rtflow.export/2", **_record(out), **kw}, indent=1))
    _rename(tmp, out / "export.json")


def _close(out: Path, **kw) -> str:
    """Write how an export ended (`status`, `error`) once its process is gone; the state it is in then. Another process may have
    gone on with it in between, or have finished it: then its word counts."""
    lock = tools.data("exportlock").acquire(out)
    if lock is None:
        return "running"
    try:
        if _record(out).get("status") != "done":
            _mark(out, finished=time.strftime("%Y-%m-%d %H:%M:%S %z"), **kw)
        return _record(out)["status"]
    finally:
        lock.close()


def _progress(out: Path) -> dict:
    try:
        return json.loads((out / "progress.json").read_text())
    except (OSError, ValueError):
        return {}


def _run_tool(job: Job, run, diffuse: str, kind: dict):
    try:
        with open(job.out / "export.log", "a") as log:
            p = subprocess.Popen(_command(run, job.out, diffuse), stdout=log, stderr=subprocess.STDOUT)
            while p.poll() is None:
                if job.stop:
                    p.kill(); p.wait()
                    return job.finish(_close(job.out, status="stopped"))
                if not job.begun.is_set() and _holder(job.out):
                    job.begun.set()
                g = _progress(job.out)
                job.done, job.left_s = g.get("done", job.done), g.get("left_s", job.left_s)
                time.sleep(0.3 if job.begun.is_set() else 0.05)
        if p.returncode == BUSY:                              # another process has the folder: its export goes on, untouched
            return job.finish("running")
        rec = _record(job.out)
        if p.returncode != 0 or rec.get("status") != "done":
            tail = (job.out / "export.log").read_text(errors="replace").strip().splitlines()[-1:]
            err = rec.get("error") or f"the export tool ended with code {p.returncode}: {' '.join(tail)}"
            return job.finish(_close(job.out, status="error", error=err), err)
        job.done = job.total
        tm = rec.get("timing") or {}
        if tm.get("link_ticks", 0) >= 500:                    # a short export says little about a long one
            n = rec["ticks"]["count"] * len(rec["links"])
            tables = sum((job.out / f).stat().st_size for fs in (rec["files"].get("paths") or {}).values() for f in fs)
            _remember(kind, tm["load_s"], tm["link_tick_s"], tables / n if tables else None)
        job.finish("done")
    except Exception as e:  # noqa: BLE001 -- reported in the page
        traceback.print_exc()
        err = f"{type(e).__name__}: {e}"
        with contextlib.suppress(OSError):                    # a full disk takes no record: the export then counts as interrupted
            _close(job.out, status="error", error=err)
        job.finish("error", err)


def _size(f: Path) -> int:
    try:
        return f.stat().st_size if f.is_file() and f.name != "export.lock" else 0
    except OSError:                                           # a temporary file that is gone again
        return 0


def listing(store, run_id: str) -> list:
    """The exports of the run's project, newest first: export.json of each folder, with the state of running ones."""
    run = store.run(run_id)
    root = Path(run.project.path) / "exports"
    out = []
    for d in sorted((x for x in root.iterdir() if x.is_dir() and not x.name.startswith(".")), key=lambda x: x.name, reverse=True) if root.is_dir() else []:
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
                "bytes": sum(_size(f) for f in d.iterdir()), "seconds": r.get("seconds")}
        try:                                                  # how far an unfinished one got
            st = json.loads((d / "state.json").read_text())
            item.update(done=st["done"], total=item["ticks"] * item["links"])
        except (OSError, ValueError, KeyError, TypeError):
            pass
        item["resumable"] = is_tracked(run) and item["status"] in UNFINISHED and (d / "request.json").exists()
        if job is not None:
            s = job.summary()
            item.update(elapsed_s=s["elapsed_s"], left_s=s["left_s"], done=s["done"] or item.get("done", 0), total=s["total"])
        elif item["status"] == "running":                     # another process writes it
            g = _progress(d)
            item.update(done=g.get("done", item.get("done", 0)), total=g.get("total", item.get("total")), left_s=g.get("left_s"), elsewhere=True)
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
    q, sim, n = shlex.quote, tools.SERVER_SIM, tools.NEEDS
    lines = [f"# on {srv['alias']}; set GPU to a card that is free. Running these lines again goes on where an export stopped",
             f"GPU={srv.get('gpu') or 0}; PY=~/venvs/sionna_weber3/bin/python; OUT={q(out)}",
             f'grep -qE "^INTERFACE = ({n}|[{n + 1}-9]|[1-9][0-9])" {sim}/data/exportspec.py || echo "the engine there is older than this viewer: sync it first (rtflow/scripts/sync_server.sh)"',
             "mkdir -p $OUT && cat > $OUT/request.json <<'EOF'", json.dumps(_request(spec)), "EOF",
             f"CUDA_VISIBLE_DEVICES=$GPU setsid nohup $PY -s {sim}/cli.py export {q(srv['run_dir'])} $OUT/request.json $OUT "
             "> $OUT/export.log 2>&1 < /dev/null &",
             "# how far it is: cat $OUT/progress.json   (the file is gone when the export is done: export.json then says done)",
             "# then on this computer (Git Bash)",
             f"scp -r {srv['alias']}:{q(out)} {q(Path(run.project.path).as_posix() + '/exports/')}"]
    return {"text": "\n".join(lines)}


# ----------------------------------------------------------------------------------------------- static runs
def _static_plan(store, run, spec: dict) -> dict:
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
    if not s["filters"]["classes"] or s["filters"]["depths"] == []:
        raise engine.BadRequest("the path selection is empty: nothing to export")
    s["time"] = {**s["time"], "span_ms": 0.0}
    rs = engine.resolve(run, run.link[ids[0]], s)
    if "diffuse" in s["filters"]["classes"]:                 # said before the export starts, not after
        for bs in sorted({run.link[i]["bs"] for i in ids}):
            if 2 in run.passes(bs):
                have = store.check_pass_meta(run, bs, 2)["tx"]
                want = engine.resolve(run, next(run.link[i] for i in ids if run.link[i]["bs"] == bs), s)
                if have["ports"]["polarization"] != want.bs_array.polarization:
                    raise engine.BadRequest(f"the diffuse paths of this run hold for {have['ports']['polarization']}-polarised stations only; with "
                                            f"{want.bs_array.polarization} choose diffuse: none")
                if np.max(np.abs(engine.wrap_angle(np.asarray(have["orientation"]) - want.bs_ort))) > 1e-6:
                    raise engine.BadRequest("the diffuse paths of this run hold for the stations' own orientation only; choose diffuse: none")
    F = len(rs.freqs_prb if spec.get("freq") == "prb" else rs.freqs_rbg)
    K = rs.ue_elem.num_slants * rs.bs_array.num_ports
    Q, N = rs.ue_elem.num_slants, rs.bs_array.num_ports
    freqs = rs.freqs_prb if spec.get("freq") == "prb" else rs.freqs_rbg
    return {"links": len(ids), "ticks": 1, "F": F, "K": K, "shape": [1, F, Q, N], "axes": ["tick", "frequency", "user port", "station port"],
            "facts": tools.data().facts(freqs, len(rs.freqs_prb), rs.scs_hz, int(s["freq"]["rbg_size"] or run.system()["rbg_size"]),
                                 rs.bs_array, rs.ue_elem, run.frequency_hz),
            "bytes_H": 8 * len(ids) * F * K, "channels": True, "paths": False, "layout": "links", "diffuse": spec.get("diffuse", "none"), "ids": ids, "settings": s,
            "stations": sorted({run.link[i]["bs"] for i in ids})}


def _run_static(job: Job, store, run, spec: dict, p: dict):
    status, err, lock = "error", None, tools.data("exportlock").acquire(job.out)
    job.begun.set()
    try:
        status = _write_static(job, store, run, spec, p)
    except Exception as e:  # noqa: BLE001 -- reported in the page
        err = str(e) if isinstance(e, engine.BadRequest) else f"{type(e).__name__}: {e}"
        with contextlib.suppress(OSError):                    # a full disk takes no record: the export then counts as interrupted
            _mark(job.out, status="error", error=err, request=_request(spec))
    finally:
        lock.close()
        job.finish(status, err)


def _write_static(job: Job, store, run, spec: dict, p: dict) -> str:
    """Write the channels and the record of a static export into its folder: done, or stopped when the job was."""
    s, files, rs = p["settings"], {}, None
    links = [{"id": i, "station": run.link[i]["bs"]} for i in p["ids"]]
    _mark(job.out, status="running", request=_request(spec), links=links, ticks={"count": 1})
    for lid in p["ids"]:
        if job.stop:
            _mark(job.out, status="stopped", request=_request(spec))
            return "stopped"
        rs = engine.resolve(run, run.link[lid], s)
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
          layout="links", shape=p["shape"], axes=p["axes"], diffuse=p["diffuse"], warnings=[], links=links, ticks={"count": 1},
          grid={"at": spec.get("freq", "rbg"), "freqs_hz": [float(x) for x in freqs]},
          antennas={"station": rs.bs_array.to_dict(), "ue": rs.ue_elem.to_dict(), "tau_ref": s["tau_ref"], "port_order": tools.data().PORT_ORDER},
          files={"H": files}, finished=time.strftime("%Y-%m-%d %H:%M:%S %z"), seconds=round(time.time() - job.t0, 1))
    return "done"
