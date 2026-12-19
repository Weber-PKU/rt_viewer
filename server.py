"""RT viewer: a local web service that serves the page (static/) and computes link views from stored RT runs.

Usage:  python -s server.py [--project <folder> ...] [--port 8765] [--cache-gb 6] [--no-warmup]
A project is a folder holding a .rtviewer manifest (PROJECT_FORMAT.md). Without --project the viewer reopens the
projects of the last session (~/.rtviewer/recent.json), else the campus_rt project next to this folder.
Then open http://localhost:8765/.  API: see README.md.
"""
from __future__ import annotations

import argparse
import json
import math
import mimetypes
import sys
import threading
import time
import traceback
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import engine  # noqa: E402
import projects  # noqa: E402

STATIC = HERE / "static"
VERSION = str(int(time.time()))   # static URLs carry it, so a restarted server is never hidden by the browser cache
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("font/woff2", ".woff2")
mimetypes.add_type("application/octet-stream", ".ply")


def _json_default(o):
    if isinstance(o, np.ndarray):
        return o.tolist()
    if isinstance(o, (np.floating,)):
        v = float(o)
        return v if math.isfinite(v) else None
    if isinstance(o, (np.integer, np.bool_)):
        return o.item()
    if isinstance(o, Path):
        return str(o)
    raise TypeError(type(o))


def _clean(o):
    """Replace non-finite floats by None so that the output is strict JSON."""
    if isinstance(o, float):
        return o if math.isfinite(o) else None
    if isinstance(o, dict):
        return {k: _clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_clean(v) for v in o]
    return o


def run_details(store: engine.Store, run_id: str) -> dict:
    run = store.run(run_id)
    links = []
    for l in run.links:
        m = run.metrics.get(l["id"], {})
        links.append({**l, "stored": {k: m.get(k) for k in ("path_gain_db", "panel_power_db", "et2_loss_db", "spatial_pr",
                                                           "ds_ns", "k_factor_db", "has_los", "n_paths")}})
    mats = {}
    for oid, o in sorted(run.objects.items()):
        key = engine.material_key(o["material"])
        mats.setdefault(key, {"key": key, "bound_as": o["material"], "objects": [], **{
            k: o.get(k) for k in ("eps_r", "sigma", "thickness_m", "S", "K_x", "pattern", "alpha_r")}})
        mats[key]["objects"].append({"id": oid, "name": o["name"]})
    scene = sorted(p.name for p in (run.path / "scene").glob("*.ply")) if (run.path / "scene").exists() else []
    passes = {}
    first = next(iter(run.stations), None)
    for k in run.passes(first) if first else []:
        j = run.path / "raw" / f"{first}_pass{k}.json"
        if j.exists():
            m = json.loads(j.read_text(encoding="utf-8"))
            passes[str(k)] = {"trace": m.get("trace"), "tx_ports": m.get("tx", {}).get("ports"),
                              "rx_ports": m.get("rx_ports"), "versions": m.get("versions"),
                              "vertex_top": m.get("vertex_top"), "pack": m.get("pack"),
                              "guard_config": m.get("guard_config")}
    group = run.path.parent
    siblings = [r.id for r in store.runs.values() if r.path.parent == group]
    lib = run.lib.describe() if run.lib else None
    meta = {k: v for k, v in run.meta.items() if k not in ("materials", "job")}
    walk_h = None
    if run.walks and run.H is not None:                  # the stored channel of every walk step (time x frequency)
        ids = [i for w in run.walks.values() for i in w]
        walk_h = {"ids": ids, "H": engine.b64(np.stack([run.H_row(i) for i in ids]))}
    return {"summary": run.summary(), "info": run.info, "meta": meta, "stations": list(run.stations.values()),
            "links": links, "materials": list(mats.values()), "scene_files": scene, "passes": passes,
            "siblings": siblings, "walks": [{"bs": k[0], "traj": k[1], "links": v} for k, v in run.walks.items()],
            "system": run.system(), "defaults": engine.DEFAULTS, "walk_H": walk_h,
            "project": run.project.summary(), "library": lib}


class Handler(BaseHTTPRequestHandler):
    store: engine.Store = None
    server_version = "rt-viewer/1"

    def log_message(self, fmt, *args):  # quiet: only errors are printed
        pass

    # ---------------------------------------------------------------- helpers
    def _send(self, code, body: bytes, ctype="application/json", cache=False):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "max-age=3600" if cache else "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, obj, code=200):
        self._send(code, json.dumps(_clean(obj), default=_json_default, allow_nan=False).encode())

    def _error(self, code, msg):
        self._json({"error": msg}, code)

    def _client_gone(self) -> bool:
        """True when the page has closed the connection (it sent a newer request): the result is not wanted."""
        import select
        import socket
        try:
            r, _, _ = select.select([self.connection], [], [], 0)
            return bool(r) and self.connection.recv(1, socket.MSG_PEEK) == b""
        except OSError:
            return True

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}")

    # ---------------------------------------------------------------- routes
    def do_GET(self):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        try:
            if u.path in ("/", "/index.html"):
                html = (STATIC / "index.html").read_text(encoding="utf-8").replace('"/static/', f'"/static/{VERSION}/')
                return self._send(200, html.encode(), "text/html; charset=utf-8")
            if u.path.startswith("/static/"):
                rel = unquote(u.path[len("/static/"):])
                if rel.split("/", 1)[0].isdigit():
                    rel = rel.split("/", 1)[1] if "/" in rel else ""
                return self._file(STATIC / rel, root=STATIC, cache=rel.startswith("vendor/"))
            if u.path == "/api/runs":
                self.store.rescan()
                return self._json({"projects": [p.summary() for p in self.store.projects.values()],
                                   "runs": [r.summary() for r in self.store.runs.values()]})
            if u.path == "/api/projects":
                return self._json({"open": [p.summary() for p in self.store.projects.values()], "recent": projects.recent()})
            if u.path == "/api/run":
                run = self.store.run(q["id"])
                self.store.preload(run, q.get("bs"))
                return self._json(run_details(self.store, q["id"]))
            if u.path == "/api/scene":
                run = self.store.run(q["run"])
                return self._file(run.path / "scene" / Path(q["file"]).name, root=run.path / "scene", cache=True)
            if u.path == "/api/status":
                c = self.store.raw_cache
                return self._json({"cache_mib": c.used / 2 ** 20, "budget_mib": c.budget / 2 ** 20,
                                   "stations": [list(k) for k in c.d], "loading": [list(k) for k in self.store.loading],
                                   "links_cached": len(self.store.link_cache.d)})
            return self._error(404, "not found")
        except KeyError as e:
            return self._error(404, f"unknown {e}")
        except (ConnectionAbortedError, BrokenPipeError, ConnectionResetError):
            return None
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            return self._error(500, repr(e))

    def do_POST(self):
        u = urlparse(self.path)
        try:
            b = self._body()
            if u.path == "/api/link":
                t0 = time.time()
                out = engine.compute_link(self.store, b["run"], int(b["link"]), b.get("settings") or {},
                                          want_h=b.get("want_h", True), cancelled=self._client_gone)
                out["timing"]["server_s"] = time.time() - t0
                return self._json(out)
            if u.path == "/api/projects/open":                   # body {path}: a folder holding a .rtviewer manifest
                try:
                    pr = self.store.open_project(b["path"])
                except (projects.ProjectError, OSError) as e:
                    return self._error(400, str(e))
                projects.remember(pr.path)
                return self._json({"project": pr.summary(), "runs": [r.summary() for r in pr.runs.values()]})
            if u.path == "/api/projects/close":                  # body {key}
                pr = self.store.projects[b["key"]]
                self.store.close_project(b["key"])
                projects.forget(pr.path)
                return self._json({"ok": True})
            if u.path == "/api/preload":
                self.store.preload(self.store.run(b["run"]), b.get("bs"))
                return self._json({"ok": True})
            return self._error(404, "not found")
        except KeyError as e:
            return self._error(404, f"unknown {e}")
        except (ConnectionAbortedError, BrokenPipeError, ConnectionResetError, engine.Cancelled):
            return None                                   # the page cancelled the request (a newer one replaced it)
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            return self._error(500, repr(e))

    def _file(self, path: Path, root: Path | None = None, cache=False):
        path = path.resolve()
        if root is not None and root.resolve() not in path.parents:
            return self._error(403, "outside the served folder")
        if not path.is_file():
            return self._error(404, "no such file")
        ctype = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        self._send(200, path.read_bytes(), ctype, cache=cache)


def warmup(store: engine.Store):
    """Compile the antenna-pattern kernels and initialise CUDA on the smallest run, so the first link is fast."""
    try:
        runs = sorted(store.runs.values(), key=lambda r: sum(f.stat().st_size for f in (r.path / "raw").glob("*.npz")))
        if runs:
            r = runs[0]
            t0 = time.time()
            engine.compute_link(store, r.id, r.links[0]["id"])
            print(f"warm-up on {r.id} done in {time.time() - t0:.1f}s", flush=True)
    except Exception:  # noqa: BLE001
        traceback.print_exc()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--project", action="append", default=[], help="project folder holding a .rtviewer manifest (repeatable)")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--cache-gb", type=float, default=6.0, help="memory for loaded station passes")
    ap.add_argument("--no-warmup", action="store_true")
    a = ap.parse_args()
    store = engine.Store((), a.cache_gb)
    folders = a.project or projects.recent() or [p for p in [HERE.parent / "campus_rt"] if (p / projects.MANIFEST).exists()]
    for f in folders:
        try:
            pr = store.open_project(f)
            projects.remember(pr.path)
            print(f"project {pr.key} ({pr.path}): {len(pr.runs)} runs, rtlib {pr.lib.path} "
                  f"{pr.lib.version or ''} {pr.lib.commit or ''}", flush=True)
        except (projects.ProjectError, OSError) as e:
            print(f"cannot open project {f}: {e}", flush=True)
    Handler.store = store
    if not a.no_warmup:
        threading.Thread(target=warmup, args=(store,), daemon=True).start()
    srv = ThreadingHTTPServer((a.host, a.port), Handler)
    srv.daemon_threads = True
    print(f"RT viewer on http://{'localhost' if a.host in ('127.0.0.1', '0.0.0.0') else a.host}:{a.port}/", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
