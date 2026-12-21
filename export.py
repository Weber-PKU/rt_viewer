"""Export of a run's channels and paths (the project panel's Export tab).

An export runs in a background thread of the viewer process and writes one folder under the project:
<project>/exports/<YYYYmmdd-HHMMSS>_<name>/ with
    export.json          what was asked and what was done: run, links, ticks, settings as resolved, frequency grid,
                         port order, diffuse handling, code versions, timing
    H_link<id>.npy       complex64 [T, F, K]: the panel channel of a link at each exported tick (T), frequency (F: RBG
                         or PRB centres) and port (K: UE slant major, then base-station slant, then element), the same
                         synthesis as the viewer's channel views (engine.channel_sums)
    paths_link<id>.npz   (tracked runs, optional) the stored per-ms paths of the link at each exported tick: tick,
                         pass, chain, a, tau, fd, k_t, k_r, types, objects
Diffuse paths: "none" leaves the diffuse pass out; "preview" uses the paths the run stores for viewing (tracked runs:
the preview at the nearest preview tick, which is not the full diffuse pass); "full" re-solves the diffuse pass from
the run's scatterer set at every exported tick with rtflow's tools/track_export.py (sionna-rt-weber; RTV_RTFLOW,
default ../sionna_rt_weber/rtflow), run here as a subprocess in an environment with sionna-rt 2.2.1+weber.3 and a GPU
(RTV_WEBER3_PYTHON, default the venv sionna_weber3) inside the site folder that holds the scene and world
(RTV_CAMPUS_RT, default ../campus_rt). That script synthesises every pass with rtlib.synth, which
gives the same H as this viewer (bit-identical for the stored passes). server_commands() writes the same export as
commands for a server.
"""
from __future__ import annotations

import json
import math
import os
import subprocess
import sys
import threading
import time
import traceback
from pathlib import Path

import numpy as np

import engine

CAMPUS_RT = Path(os.environ.get("RTV_CAMPUS_RT", Path(__file__).resolve().parent.parent / "campus_rt"))      # the site
RTFLOW = Path(os.environ.get("RTV_RTFLOW", Path(__file__).resolve().parent.parent / "sionna_rt_weber" / "rtflow"))  # tools
WEBER3_PY = Path(os.environ.get("RTV_WEBER3_PYTHON", Path.home() / "venvs" / "sionna_weber3" /
                                ("Scripts/python.exe" if os.name == "nt" else "bin/python")))


def full_available() -> dict:
    """Whether a full diffuse export can run here, and why not."""
    script = RTFLOW / "tools" / "track_export.py"
    why = None
    if not WEBER3_PY.exists():
        why = f"no Python with sionna-rt weber.3 at {WEBER3_PY} (set RTV_WEBER3_PYTHON)"
    elif not script.exists():
        why = f"no rtflow export script at {script} (set RTV_RTFLOW)"
    elif not (CAMPUS_RT / ".rtsite").exists():
        why = f"no site folder (.rtsite) at {CAMPUS_RT} (set RTV_CAMPUS_RT)"
    return {"ok": why is None, "reason": why, "python": str(WEBER3_PY), "campus_rt": str(CAMPUS_RT), "rtflow": str(RTFLOW)}

_JOBS: dict[str, "Job"] = {}
_LOCK = threading.Lock()


class Job:
    def __init__(self, jid: str, spec: dict, out: Path):
        self.id, self.spec, self.out = jid, spec, out
        self.status, self.done, self.total, self.error = "queued", 0, 0, None
        self.cancel = False
        self.t0 = time.time(); self.t_end = None

    def summary(self) -> dict:
        return {"id": self.id, "status": self.status, "done": self.done, "total": self.total, "error": self.error,
                "out": str(self.out), "elapsed_s": round((self.t_end or time.time()) - self.t0, 1), "name": self.spec.get("name")}


def _ticks(run, spec) -> list:
    if getattr(run, "kind", None) != "track":
        return [None]
    t0 = int(spec.get("t0_ms", run.t0)); t1 = int(spec.get("t1_ms", run.t1))
    step = max(1, int(spec.get("step_ms", 1)))
    lo, hi = max(t0, run.t0), min(t1, run.t1)
    if hi < lo:
        raise engine.BadRequest(f"time range {t0}-{t1} ms lies outside the run's window {run.t0}-{run.t1} ms")
    return list(range(lo, hi + 1, step))


def _links(run, spec) -> list:
    ids = spec.get("links", "all")
    if getattr(run, "kind", None) == "track":
        all_ids = [l["id"] for l in run.links]
    else:
        all_ids = sorted(run.link)
    if ids == "all" or ids is None:
        return all_ids
    out = [int(i) for i in ids]
    bad = sorted(set(out) - set(all_ids))
    if bad:
        raise engine.BadRequest(f"the run has no links {bad[:5]}")
    return out


def estimate(store, spec: dict) -> dict:
    """Size of an export before it runs: ticks, links, frequencies, ports, bytes of H."""
    run = store.run(spec["run"])
    ticks, links = _ticks(run, spec), _links(run, spec)
    s = engine.merge(engine.DEFAULTS, spec.get("settings") or {})
    b, u, f = s["bs"], s["ue"], s["freq"]
    sysd = run.system() if hasattr(run, "system") else {}
    rows = b.get("num_rows") or sysd.get("panel", {}).get("num_rows", 4)
    cols = b.get("num_cols") or sysd.get("panel", {}).get("num_cols", 8)
    S = 2 if (b.get("polarization") or sysd.get("panel", {}).get("polarization", "V")) in ("VH", "cross") else 1
    Q = 2 if (u.get("polarization") or "V") in ("VH", "cross") else 1
    num_prb = f.get("num_prb") or sysd.get("num_prb", 106)
    rbg = f.get("rbg_size") or sysd.get("rbg_size", 8)
    F = num_prb if spec.get("freq", "rbg") == "prb" else math.ceil(num_prb / rbg)
    K = Q * S * rows * cols
    return {"ticks": len(ticks), "links": len(links), "F": int(F), "K": int(K),
            "bytes_H": int(8 * len(ticks) * len(links) * F * K)}


def start(store, spec: dict, project_dir: Path) -> Job:
    run = store.run(spec["run"])
    ticks, links = _ticks(run, spec), _links(run, spec)
    name = "".join(c if c.isalnum() or c in "-_" else "_" for c in (spec.get("name") or "export"))[:40]
    out = Path(project_dir) / "exports" / f"{time.strftime('%Y%m%d-%H%M%S')}_{name}"
    jid = out.name
    if spec.get("diffuse") == "full":
        if not tracked_run(run):
            raise engine.BadRequest("full diffuse export is for tracked runs (campus_rt.rt_run/4)")
        fa = full_available()
        if not fa["ok"]:
            raise engine.BadRequest(fa["reason"])
    job = Job(jid, spec, out)
    job.total = len(ticks) * len(links)
    with _LOCK:
        _JOBS[jid] = job
    if spec.get("diffuse") == "full":
        threading.Thread(target=_run_full, args=(job, run, ticks, links), daemon=True).start()
        return job
    threading.Thread(target=_run, args=(store, job, run, ticks, links), daemon=True).start()
    return job


def tracked_run(run) -> bool:
    return getattr(run, "kind", None) == "track"


def script_spec(spec: dict, ticks, links) -> dict:
    s = spec.get("settings") or {}
    return {"links": links, "t0_ms": ticks[0], "t1_ms": ticks[-1], "step_ms": int(spec.get("step_ms", 1)),
            "freq": spec.get("freq", "rbg"), "diffuse": spec.get("diffuse", "full"), "paths": bool(spec.get("paths")),
            "settings": {k: s.get(k) for k in ("bs", "ue", "freq", "tau_ref") if s.get(k) is not None}}


def _run_full(job: Job, run, ticks, links):
    """rtflow's tools/track_export.py in the weber.3 environment, inside the site folder; progress from its progress.json."""
    try:
        job.status = "running"
        job.out.mkdir(parents=True, exist_ok=True)
        (job.out / "spec.json").write_text(json.dumps(script_spec(job.spec, ticks, links), indent=1))
        log = open(job.out / "export.log", "w")
        p = subprocess.Popen([str(WEBER3_PY), "-s", str(RTFLOW / "tools" / "track_export.py"), str(run.path),
                              str(job.out / "spec.json"), str(job.out)], cwd=str(CAMPUS_RT), stdout=log,
                             stderr=subprocess.STDOUT, env={**os.environ, "RT_SITE_ROOT": str(CAMPUS_RT)})
        while p.poll() is None:
            if job.cancel:
                p.kill(); job.status = "cancelled"; job.t_end = time.time(); return
            try:
                pr = json.loads((job.out / "progress.json").read_text())
                job.done, job.total = pr["done"], pr["total"]
            except (OSError, ValueError, KeyError):
                pass
            time.sleep(1.0)
        log.close()
        if p.returncode != 0:
            tail = (job.out / "export.log").read_text(errors="replace").strip().splitlines()[-3:]
            raise RuntimeError(f"track_export.py exited with {p.returncode}: {' / '.join(tail)}")
        job.done = job.total
        job.status = "done"; job.t_end = time.time()
    except Exception as e:                                   # reported to the panel
        job.status = "error"; job.error = f"{type(e).__name__}: {e}"; job.t_end = time.time()


def server_commands(store, spec: dict) -> dict:
    """The same export as commands for a server that holds the run (TRACK_PIPELINE.md)."""
    run = store.run(spec["run"])
    ticks, links = _ticks(run, spec), _links(run, spec)
    sp = script_spec({**spec, "diffuse": spec.get("diffuse") or "full"}, ticks, links)
    prov = {}
    pf = Path(run.project.path) / "PROVENANCE.json"
    if pf.exists():
        prov = json.loads(pf.read_text())
    name = "".join(c if c.isalnum() or c in "-_" else "_" for c in (spec.get("name") or "export"))[:40]
    info = json.loads((Path(run.path) / "run.json").read_text())
    srv = prov.get("server") or {}
    rdir = srv.get("run_dir") or f"/data1/weber/rt_projects/{info['name']}/runs/{info.get('site', 'campus_pku')}/{info['name']}"
    alias = srv.get("alias", "sionna48")
    out = f"{Path(rdir).parent.parent.parent.as_posix()}/exports/{time.strftime('%Y%m%d-%H%M%S')}_{name}"
    js = json.dumps(sp)
    lines = [f"# on {alias} (run written by code {info.get('code_version')}); tools in ~/rtflow, site ~/campus_rt; run at {rdir}" +
             ("" if srv else " (assumed: this project records no server folder)"),
             "# the script refuses if the checkout's scene or world differ from the run's copies",
             f"mkdir -p {out} && cat > {out}/spec.json <<'EOF'", js, "EOF",
             f"cd ~/campus_rt && CUDA_VISIBLE_DEVICES=1 ~/venvs/sionna_weber3/bin/python -s ~/rtflow/tools/track_export.py {rdir} {out}/spec.json {out}",
             "# then, locally in Git Bash:",
             f"scp -r {alias}:{out} \"{Path(run.project.path).as_posix()}/exports/\""]
    return {"text": "\n".join(lines)}


def jobs() -> list:
    with _LOCK:
        return [j.summary() for j in sorted(_JOBS.values(), key=lambda j: j.t0, reverse=True)]


def cancel(jid: str):
    with _LOCK:
        j = _JOBS.get(jid)
    if j is None:
        raise engine.NotFound(f"no export {jid}")
    j.cancel = True
    return j.summary()


def _run(store, job: Job, run, ticks, links):
    try:
        job.status = "running"
        job.out.mkdir(parents=True, exist_ok=True)
        spec = job.spec
        tracked = getattr(run, "kind", None) == "track"
        svc = None
        if tracked:
            import track
            svc = track.service(store)
        diffuse = spec.get("diffuse", "none")
        if diffuse not in ("none", "preview"):
            raise engine.BadRequest("diffuse must be 'none', 'preview' or 'full'")
        want_paths = bool(spec.get("paths", False)) and tracked
        freq_kind = spec.get("freq", "rbg")
        meta = {"format": "rt_viewer.export/1", "run": spec["run"], "run_path": str(run.path), "links": links,
                "ticks_ms": ticks if tracked else None, "freq": freq_kind, "diffuse": diffuse,
                "settings_asked": spec.get("settings") or {}, "files": {}, "started": time.strftime("%Y-%m-%d %H:%M:%S")}
        import torch
        dev = engine.device()
        for lid in links:
            H = None; prow = {k: [] for k in ("tick", "pass", "chain", "a", "tau", "fd", "k_t", "k_r", "types", "objects")}
            for ti, tick in enumerate(ticks):
                if job.cancel:
                    job.status = "cancelled"; return
                if tracked:
                    link = svc.link_at(run, lid, tick)
                else:
                    link = run.link[lid]
                s = engine.merge(engine.DEFAULTS, spec.get("settings") or {})
                s["time"] = {**s["time"], "span_ms": 0.0}
                if tracked:
                    s["motion"] = {"speed_kmh": link["speed_mps"] * 3.6, "heading_deg": link["heading_deg"]}
                    s["tau_ref_link"] = None
                classes = [c for c in s["filters"]["classes"] if diffuse != "none" or c != "diffuse"]
                s["filters"] = {**s["filters"], "classes": classes}
                rs = engine.resolve(run, link, s)
                lp = svc.link_paths(run, link, tick) if tracked else store.link_paths(run, link["id"])
                with engine.GPU_LOCK:
                    A, excluded, notes = engine.coefficients(store, lp, rs)
                    sel = engine.selection(lp, run, s["filters"]) & np.isfinite(np.abs(A[:, 0, 0]))
                    freqs = rs.freqs_prb if freq_kind == "prb" else rs.freqs_rbg
                    res = engine.channel_sums(lp, A, rs, sel, dev, {"H0": (freqs, [0.0], None, True)})
                    h = res["H0"][0].cpu().numpy().astype(np.complex64)          # [F, K]
                if H is None:
                    H = np.zeros((len(ticks),) + h.shape, np.complex64)
                    meta.setdefault("F", int(h.shape[0])); meta.setdefault("K", int(h.shape[1]))
                    meta.setdefault("freqs_hz", [float(x) for x in freqs])
                    meta.setdefault("resolved", {"bs": rs.settings["bs"], "ue": rs.settings["ue"], "freq": rs.settings["freq"],
                                                 "tau_ref": rs.settings.get("tau_ref"), "tau_ref_s_first_link_tick": rs.tau_ref})
                H[ti] = h
                if want_paths:
                    for n in (1, 3):
                        r = svc.tick_rows(run, lid, n, tick)
                        if r is None:
                            continue
                        m = len(r["chain"])
                        prow["tick"].append(np.full(m, tick)); prow["pass"].append(np.full(m, n))
                        for k in ("chain", "a", "tau", "fd", "k_t", "k_r", "types", "objects"):
                            prow[k].append(np.asarray(r[k]))
                job.done += 1
            np.save(job.out / f"H_link{lid}.npy", H)
            meta["files"][str(lid)] = {"H": f"H_link{lid}.npy"}
            if want_paths and prow["tick"]:
                np.savez_compressed(job.out / f"paths_link{lid}.npz",
                                    **{k: (np.concatenate(v) if v[0].ndim == 1 else np.concatenate(v, 0)) for k, v in prow.items()})
                meta["files"][str(lid)]["paths"] = f"paths_link{lid}.npz"
        meta["port_order"] = "UE slant major, then base-station slant, then panel element (row major), as rtlib.synth"
        meta["finished"] = time.strftime("%Y-%m-%d %H:%M:%S"); meta["seconds"] = round(time.time() - job.t0, 1)
        (job.out / "export.json").write_text(json.dumps(meta, indent=1, default=lambda o: o.tolist() if hasattr(o, "tolist") else str(o)))
        job.status = "done"; job.t_end = time.time()
    except Exception as e:                                   # reported to the panel
        job.status = "error"; job.error = f"{type(e).__name__}: {e}"; job.t_end = time.time()
        traceback.print_exc()
