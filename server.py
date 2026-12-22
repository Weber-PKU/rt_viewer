"""RT viewer: a local web service that serves the page (static/) and computes link views from stored RT runs.

Usage:  python -s server.py [--projects-root <folder>] [--project <folder> ...] [--port 8765] [--cache-gb 6] [--no-warmup]
A project is a folder holding a .rtviewer manifest (PROJECT_FORMAT.md). --projects-root opens every project inside a
folder, also those that arrive while the viewer runs (reload the page). Without either option the viewer reopens the
projects of the last session (~/.rtviewer/recent.json).
Then open http://localhost:8765/.  API: see README.md.

Requests are accepted from the page itself only: the Host header must name this server (a loopback name when it
listens on loopback), a browser Origin must be the same, and every POST carries a JSON body. Opening a project runs
its rtlib, so with --host other than loopback, opening and closing projects from the page needs
--allow-remote-projects. With --key-file every request needs the key in that file: open the page once as
http://<server>:<port>/?key=<key>, and the browser keeps it as a cookie.
"""
from __future__ import annotations

import argparse
import hmac
import ipaddress
import json
import math
import mimetypes
import sys
import threading
import time
import traceback
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlencode, urlparse

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import engine  # noqa: E402
import projects  # noqa: E402
import tools  # noqa: E402
import track  # noqa: E402

STATIC = HERE / "static"
STAMP = str(int(time.time()))     # static URLs carry it, so a restarted server is never hidden by the browser cache
MAX_BODY = 1 << 20
LOOPBACK_NAMES = {"localhost", "127.0.0.1", "::1", "[::1]"}
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("font/woff2", ".woff2")
mimetypes.add_type("application/octet-stream", ".ply")
mimetypes.add_type("model/gltf-binary", ".glb")


class HttpError(Exception):
    def __init__(self, code, msg):
        super().__init__(msg)
        self.code = code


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


def is_loopback(host: str) -> bool:
    if host in LOOPBACK_NAMES:
        return True
    try:
        return ipaddress.ip_address(host.strip("[]")).is_loopback
    except ValueError:
        return False


def layer_gain_db(run, link_id) -> float:
    """engine.layer_gain of a link's stored channel (H.npy, the run's antennas) in dB."""
    import torch
    H = np.asarray(run.H_row(link_id))
    q = 2 if run.system()["ue"]["polarization"] in ("VH", "cross") else 1
    return float(engine.db(engine.layer_gain(torch.as_tensor(H.reshape(1, H.shape[0], q, -1)))[0].item(), 1e-300))


def run_details(store: engine.Store, run_id: str) -> dict:
    run = store.run(run_id)
    links = []
    for l in run.links:
        m = run.metrics.get(l["id"], {})
        links.append({**l, "stored": {k: m.get(k) for k in ("path_gain_db", "panel_power_db", "et2_loss_db", "spatial_pr",
                                                           "ds_ns", "k_factor_db", "has_los", "n_paths")}})
        if run.walks and run.H is not None:                  # the SNR along a walk: one layer over all ports, as the Metrics card
            links[-1]["stored"]["layer_gain_db"] = layer_gain_db(run, l["id"])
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
    _, runs = store.snapshot()
    siblings = [r.id for r in runs if r.path.parent == group]
    lib = run.lib.describe() if run.lib else None
    meta = {k: v for k, v in run.meta.items() if k not in ("materials", "job")}
    sysd = run.system()
    walk_h = None
    if run.walks and run.H is not None:                  # the stored channel of every walk step (RBG centres, t = 0)
        ids = [i for w in run.walks.values() for i in w]
        walk_h = {"ids": ids, "H": engine.b64(np.stack([run.H_row(i) for i in ids])),
                  "freqs_rbg_hz": engine.rbg_centres(int(sysd["num_prb"]), float(sysd["scs_hz"]),
                                                     int(sysd["rbg_size"])).tolist()}
    return {"summary": run.summary(), "info": run.info, "meta": meta, "stations": list(run.stations.values()),
            "links": links, "materials": list(mats.values()), "scene_files": scene, "passes": passes,
            "siblings": siblings, "walks": [{"bs": k[0], "traj": k[1], "links": v} for k, v in run.walks.items()],
            "system": sysd, "defaults": engine.DEFAULTS, "walk_H": walk_h,
            "project": run.project.summary(), "library": lib, "notes": run.notes}


class Handler(BaseHTTPRequestHandler):
    store: engine.Store = None
    bind_host = "127.0.0.1"
    allow_remote_projects = False
    key: str | None = None                                # access key every request must carry (--key-file)
    body_read = False
    server_version = "rt-viewer/" + projects.VERSION

    def log_message(self, fmt, *args):  # quiet: only errors are printed
        pass

    # ---------------------------------------------------------------- helpers
    def _send(self, code, body: bytes, ctype="application/json", cache=False):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "max-age=3600" if cache else "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, obj, code=200):
        self._send(code, json.dumps(_clean(obj), default=_json_default, allow_nan=False).encode())

    def _error(self, code, msg):
        self._read_rest()
        self._json({"error": msg}, code)

    def _read_rest(self):
        """Take in a body that was refused unread: closing with bytes still waiting makes Windows cut the connection, and the
        client may then lose the answer that says why. A body over the limit stays unread."""
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return
        if self.command == "POST" and not self.body_read and 0 < n <= MAX_BODY:
            self.body_read = True
            self.rfile.read(n)

    def _client_gone(self) -> bool:
        """True when the page has closed the connection (it sent a newer request): the result is not wanted."""
        import select
        import socket
        try:
            r, _, _ = select.select([self.connection], [], [], 0)
            return bool(r) and self.connection.recv(1, socket.MSG_PEEK) == b""
        except OSError:
            return True

    def _check_origin(self):
        """Same-origin requests only: a Host naming this server and, from a browser, the same Origin."""
        host = self.headers.get("Host") or ""
        name = host.rsplit(":", 1)[0] if not host.endswith("]") else host
        if is_loopback(self.bind_host) and not is_loopback(name):
            raise HttpError(403, f"host {host!r} not accepted: this server answers localhost only")
        origin = self.headers.get("Origin")
        if origin and origin != "null" and urlparse(origin).netloc != host:
            raise HttpError(403, f"cross-origin request from {origin} refused")
        if origin == "null":
            raise HttpError(403, "request from an opaque origin refused")

    def _body(self):
        ctype = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if ctype != "application/json":
            raise HttpError(415, "POST bodies must be JSON (Content-Type: application/json)")
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            raise HttpError(400, "invalid Content-Length") from None
        if n < 0 or n > MAX_BODY:
            raise HttpError(413, f"body larger than {MAX_BODY} bytes")
        self.body_read = True
        try:
            b = json.loads(self.rfile.read(n) or b"{}")
        except (json.JSONDecodeError, UnicodeDecodeError) as e:
            raise HttpError(400, f"body is not valid JSON: {e}") from None
        if not isinstance(b, dict):
            raise HttpError(400, "body must be a JSON object")
        return b

    @staticmethod
    def _need(d, k):
        if k not in d or d[k] in (None, ""):
            raise HttpError(400, f"missing parameter {k!r}")
        return d[k]

    def _check_key(self) -> bool:
        """With an access key set: True for a request carrying it as a cookie. An address with ?key=<key> stores the cookie
        and is sent on without the key (answered here: False); anything else is refused."""
        if self.key is None:
            return True
        ok = lambda x: hmac.compare_digest(str(x).encode(), self.key.encode())
        try:
            c = SimpleCookie(self.headers.get("Cookie") or "").get(f"rtv_key_{self.server.server_address[1]}")
        except CookieError:
            c = None
        u = urlparse(self.path)
        q = parse_qs(u.query)
        if self.command == "GET" and ok((q.pop("key", None) or [""])[0]):
            self.send_response(303)
            self.send_header("Set-Cookie", f"rtv_key_{self.server.server_address[1]}={self.key}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800")
            self.send_header("Location", "/" + ("?" + urlencode(q, doseq=True) if q else ""))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return False
        if c is None or not ok(c.value):
            raise HttpError(401, "this viewer needs its access key: open the link that carries ?key=...")
        return True

    def _handle(self, fn):
        try:
            self._check_origin()
            return fn() if self._check_key() else None
        except HttpError as e:
            return self._error(e.code, str(e))
        except engine.BadRequest as e:
            return self._error(400, str(e))
        except engine.NotFound as e:
            return self._error(404, str(e))
        except (engine.DataError, projects.ProjectError) as e:
            return self._error(422, str(e))
        except (ConnectionAbortedError, BrokenPipeError, ConnectionResetError, engine.Cancelled):
            return None                                   # the page cancelled the request (a newer one replaced it)
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            return self._error(500, repr(e))

    # ---------------------------------------------------------------- routes
    def do_GET(self):
        self._handle(self._get)

    def do_POST(self):
        self._handle(self._post)

    def _get(self):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        if u.path in ("/", "/index.html"):
            page = (HERE / "VERSION").read_text(encoding="utf-8").strip()      # of the files on disk: the page is read from there
            html = (STATIC / "index.html").read_text(encoding="utf-8").replace('"/static/', f'"/static/{STAMP}/')
            html = html.replace("{{version}}", page)
            return self._send(200, html.encode(), "text/html; charset=utf-8")
        if u.path == "/track":                               # the address of the first tracked-world page
            self.send_response(302)
            self.send_header("Location", "/" + ("?" + u.query if u.query else ""))
            self.send_header("Content-Length", "0")
            self.end_headers()
            return None
        if u.path.startswith("/static/"):
            rel = unquote(u.path[len("/static/"):])
            if rel.split("/", 1)[0].isdigit():
                rel = rel.split("/", 1)[1] if "/" in rel else ""
            return self._file(STATIC / rel, root=STATIC, cache=rel.startswith("vendor/"))
        if u.path == "/api/runs":
            self.store.open_roots()
            self.store.rescan()
            prs, runs = self.store.snapshot()
            return self._json({"projects": [p.summary() for p in prs], "runs": [r.summary() for r in runs],
                               "viewer": {"version": projects.VERSION}})
        if u.path == "/api/about":                           # this viewer and the export tools it uses
            return self._json({"version": projects.VERSION, "formats": sorted(projects.SUPPORTED_FORMATS), "tools": tools.info(),
                               "environment": {d: v for d, v in projects.environment().items()}})
        if u.path == "/api/projects":
            prs, _ = self.store.snapshot()
            return self._json({"open": [p.summary() for p in prs], "recent": projects.recent(),
                               "can_open": self._may_open()})
        if u.path == "/api/track/mesh":                      # one agent part of a /4 run (scene/agents/<part>.ply)
            run = track.service(self.store).run(self._need(q, "run"))
            part = Path(self._need(q, "part")).name
            if not part.endswith(".ply"):
                part += ".ply"
            return self._file(run.path / "scene" / "agents" / part, root=run.path / "scene" / "agents", cache=True)
        if u.path == "/api/track/motion":                    # the movement of the world over the run's window, for smooth drawing
            run = track.service(self.store).run(self._need(q, "run"))
            return self._json(run.poses().motion(run.t0, run.t1))
        if u.path.startswith("/api/visual/"):                # /api/visual/<run>/<file>: visual/ of the project; models name others beside them
            run, _, name = u.path.removeprefix("/api/visual/").partition("/")
            root = visual_folder(self.store.run(unquote(run)))
            if root is None:
                raise HttpError(404, "this project has no realistic view")
            return self._file(root / unquote(name), root=root, cache=True)
        if u.path == "/api/run":
            rid = self._need(q, "id")
            run = self.store.run(rid)
            tracked = getattr(run, "kind", None) == "track"
            if not tracked:
                self.store.preload(run, q.get("bs"))
            return self._json({**(run.details() if tracked else run_details(self.store, rid)), "visual": visual_of(run)})
        if u.path == "/api/scene":
            run = self.store.run(self._need(q, "run"))
            name = Path(self._need(q, "file")).name
            if not name.endswith(".ply"):
                raise HttpError(404, "only the .ply files of the radio mesh are served")
            return self._file(run.path / "scene" / name, root=run.path / "scene", cache=True)
        if u.path == "/api/exports":                         # the exports of a run's project, running ones included
            import export
            return self._json({"exports": export.listing(self.store, self._need(q, "run"))})
        if u.path.startswith("/api/new/"):
            return self._new_get(u.path.removeprefix("/api/new/"), q)
        if u.path == "/api/run/overview":                    # power of every link over the window (tracked runs)
            return self._json(run_overview(self.store.run(self._need(q, "id"))))
        if u.path == "/api/run/health":                      # tracked runs: monitor summary, time per stage, sizes
            run = self.store.run(self._need(q, "id"))
            return self._json(run_health(run))
        if u.path == "/api/status":
            c = self.store.raw_cache.snapshot()
            return self._json({"cache_mib": c["used"] / 2 ** 20, "budget_mib": c["budget"] / 2 ** 20,
                               "stations": [list(k) for k in c["keys"]], "loading": [list(k) for k in self.store.loading_keys()],
                               "links_cached": len(self.store.link_cache)})
        raise HttpError(404, "not found")

    # Simulation: prepare a job, try one instant of it, follow the runs under way
    def _new_get(self, what: str, q: dict):
        import newrun
        if what == "options":
            return self._json({**newrun.options(self.store), "trial": {"problem": self._trial_problem()}})
        if what == "world":                                  # the movement of a world
            return self._json(newrun.world(self._need(q, "id")))
        if what == "mesh":                                   # one mesh of a scene of the site
            return self._file(newrun.mesh(self._need(q, "folder"), self._need(q, "file")), cache=True)
        if what == "crowns":                                 # the tree crowns of a scene, for the map
            return self._json({"crowns": newrun.crowns(self._need(q, "folder"), q.get("file"))})
        if what == "progress":
            import progress
            return self._json({"runs": progress.runs(self.store)})
        raise HttpError(404, "not found")

    def _new_post(self, what: str, b: dict):
        import newrun
        job = self._need(b, "job")
        if what == "describe":
            return self._json(newrun.describe(job))
        if what == "save":
            if not self._trusted():
                raise HttpError(403, "saving a job is off for a server that others reach without a key (start it with --key-file)")
            return self._json(newrun.save(self.store, job, b.get("server") or {}))
        if what == "trial":
            import trial
            if why := self._trial_problem():
                raise HttpError(403, why)
            return self._json(trial.run(self.store, job, b.get("t_ms") or 0, self._need(b, "rays"), self._need(b, "links")))
        raise HttpError(404, "not found")

    def _trusted(self) -> bool:
        """Whether whoever asks may write jobs and use the GPU: someone at this computer, or with the access key."""
        return is_loopback(self.bind_host) or self.key is not None

    def _trial_problem(self) -> str | None:
        import trial
        if not self._trusted():
            return "trying an instant is off for a server that others reach without a key (start it with --key-file)"
        return trial.problem()

    def _may_open(self) -> bool:
        return is_loopback(self.bind_host) or self.allow_remote_projects

    def _post(self):
        u = urlparse(self.path)
        b = self._body()
        if u.path == "/api/link":
            t0 = time.time()
            try:
                link = int(self._need(b, "link"))
            except (TypeError, ValueError):
                raise HttpError(400, f"link must be an integer, got {b.get('link')!r}") from None
            out = engine.compute_link(self.store, self._need(b, "run"), link, b.get("settings") or {},
                                      want_h=bool(b.get("want_h", True)), cancelled=self._client_gone, tick=b.get("tick"))
            out["timing"]["server_s"] = time.time() - t0
            return self._json(out)
        if u.path == "/api/track/world":                     # agents and UEs at a tick of a tracked run
            return self._json(track.service(self.store).world_at(self._need(b, "run"), self._need(b, "tick")))
        if u.path == "/api/track/series":                    # power over time of a link (a background job; poll with from)
            return self._json(track.service(self.store).series(self._need(b, "run"), self._need(b, "link"),
                                                               b.get("kind") or "total", b.get("keys"), int(b.get("from") or 0),
                                                               b.get("settings")))
        if u.path.startswith("/api/new/"):
            return self._new_post(u.path.removeprefix("/api/new/"), b)
        if u.path in ("/api/projects/open", "/api/projects/close") and not self._may_open():
            raise HttpError(403, "opening and closing projects is off for a server reachable from other hosts "
                                 "(start it with --allow-remote-projects)")
        if u.path == "/api/projects/open":                   # body {path}: a folder holding a .rtviewer manifest
            path = self._need(b, "path")
            if not isinstance(path, str):
                raise HttpError(400, "path must be a string")
            try:
                pr = self.store.open_project(path)
            except (projects.ProjectError, OSError) as e:
                raise HttpError(400, str(e)) from None
            projects.remember(pr.path)
            return self._json({"project": pr.summary(), "runs": [r.summary() for r in pr.runs.values()]})
        if u.path == "/api/projects/close":                  # body {key}
            pr = self.store.close_project(self._need(b, "key"))
            projects.forget(pr.path)
            return self._json({"ok": True})
        if u.path in ("/api/export/stop", "/api/export/resume", "/api/export/discard"):
            import export
            fn = {"stop": export.stop, "resume": export.resume, "discard": export.discard}[u.path.rsplit("/", 1)[1]]
            return self._json(fn(self.store, self._need(b, "run"), self._need(b, "id")))
        if u.path in ("/api/export/plan", "/api/export/start", "/api/export/server", "/api/export/test"):
            import export
            spec = self._need(b, "spec")
            if not isinstance(spec, dict) or "run" not in spec:
                raise HttpError(400, "spec must be an object with a run")
            if u.path == "/api/export/plan":
                return self._json(export.plan(self.store, spec))
            if u.path == "/api/export/test":
                return self._json(export.measure(self.store, spec))
            if u.path == "/api/export/server":
                return self._json(export.server_commands(self.store, spec))
            run = self.store.run(spec["run"])
            return self._json(export.start(self.store, spec, run.project.path).summary())
        if u.path == "/api/preload":
            self.store.preload(self.store.run(self._need(b, "run")), b.get("bs"))
            return self._json({"ok": True})
        raise HttpError(404, "not found")

    def _file(self, path: Path, root: Path | None = None, cache=False):
        path = path.resolve()
        if root is not None and root.resolve() not in path.parents:
            raise HttpError(403, "outside the served folder")
        if not path.is_file():
            raise HttpError(404, "no such file")
        ctype = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        self._send(200, path.read_bytes(), ctype, cache=cache)


def visual_folder(run) -> Path | None:
    """The folder of the realistic view of a run's project, or None if it brings none."""
    d = Path(run.project.path) / "visual"
    return d if (d / "scene.json").is_file() else None


def visual_of(run) -> dict | None:
    """What the page needs to know about the realistic view before opening it: whose work it shows. None without the view."""
    d = visual_folder(run)
    return d and {"attribution": json.loads((d / "scene.json").read_text(encoding="utf-8")).get("attribution") or ""}


def run_health(run) -> dict:
    """What the run's own records say about it: sizes on disk, time per stage and, for tracked runs, the monitor."""
    path = Path(run.path)
    sizes = {}
    for d in ("paths", "chains", "preview", "raw", "snapshots", "scene", "world"):
        q = path / d
        if q.is_dir():
            sizes[d] = sum(f.stat().st_size for f in q.rglob("*") if f.is_file())
    info = json.loads((path / "run.json").read_text()) if (path / "run.json").exists() else {}
    out = {"run": run.id, "format": info.get("format"), "sizes": sizes, "seconds": info.get("seconds"),
           "seconds_total": info.get("seconds_total", info.get("seconds_total_last_session")),
           "sessions": info.get("sessions"), "gpu_peak_mib": info.get("gpu_peak_mib"),
           "complete": info.get("complete"), "sionna_rt": info.get("sionna_rt"), "code_version": info.get("code_version"),
           "host": info.get("host"), "created": info.get("created")}
    for key, rel in (("progress", "progress.json"), ("check", "check/check.json")):   # tools/track_run.py, track_check.py
        f = path / rel
        if f.exists():
            try:
                out[key] = json.loads(f.read_text())
            except ValueError:
                out[key] = None
    mon = path / "monitor.jsonl"
    if mon.exists():
        rows = [json.loads(x) for x in mon.read_text().splitlines() if x.strip()]
        gap = [r for r in rows if r.get("check") == "store_gap"]
        lvs = [r for r in rows if r.get("check") == "launch_vs_solved"]
        links = len(json.loads((path / "links.json").read_text())) if (path / "links.json").exists() else None
        out["monitor"] = {
            "store_gap": {"checks": len(gap), "alarms": sum(len(r.get("alarm", [])) for r in gap),
                          "worst": max((r["share_max"] for r in gap), default=None),
                          "median_of_medians": float(np.median([r["share_median"] for r in gap])) if gap else None},
            "launch_vs_solved": {"checks": len(lvs), "worst": max((r["missed_share_max"] for r in lvs), default=None),
                                 "median_of_max": float(np.median([r["missed_share_max"] for r in lvs])) if lvs else None},
            "links": links, "miss_alarm": info.get("miss_alarm")}
    return out


def run_overview(run, bins: int = 240) -> dict:
    """Mean path gain of every link (first and third pass) and its course over the window in `bins` steps, from the run's
    check record (check/series.npz); {"links": {}} for a run without it. `basis`: "v" the page's path gain (V transmitter,
    both receive ports), "vv" the V-V port, which records before 2026-12-22 hold (tools/track_check.py --series adds the other)."""
    f = Path(run.path) / "check" / "series.npz"
    if getattr(run, "kind", None) != "track" or not f.exists():
        return {"links": {}}
    with np.load(f) as z:
        basis = "v" if "power_v" in z else "vv"
        P, ids = z[f"power_{basis}"].astype(np.float64), z["link"]
    edges = np.unique(np.linspace(0, P.shape[1], min(bins, P.shape[1]) + 1).astype(int))
    m = np.add.reduceat(P, edges[:-1], axis=1) / np.diff(edges)
    db = lambda x: np.where(x > 0, 10 * np.log10(np.maximum(x, 1e-300)), np.nan)
    return {"basis": basis, "t_ms": (run.t0 + (edges[:-1] + edges[1:] - 1) / 2).tolist(),
            "links": {str(int(i)): {"mean_db": round(float(db(P[k].mean())), 1), "db": np.round(db(m[k]), 1).tolist()}
                      for k, i in enumerate(ids)}}


def warmup(store: engine.Store):
    """Compile the antenna-pattern kernels and initialise CUDA on the smallest run, so the first link is fast."""
    try:
        _, runs = store.snapshot()
        runs = [r for r in runs if getattr(r, "kind", None) != "track"]
        runs = sorted(runs, key=lambda r: sum(f.stat().st_size for f in (r.path / "raw").glob("*.npz")))
        if runs:
            r = runs[0]
            t0 = time.time()
            engine.compute_link(store, r.id, r.links[0]["id"])
            print(f"warm-up on {r.id} done in {time.time() - t0:.1f}s", flush=True)
    except Exception:  # noqa: BLE001
        traceback.print_exc()


def make_server(store, host="127.0.0.1", port=8765, allow_remote_projects=False, key=None):
    handler = type("BoundHandler", (Handler,), {"store": store, "bind_host": host,
                                                "allow_remote_projects": allow_remote_projects, "key": key})
    kind = type("Server", (ThreadingHTTPServer,), {"daemon_threads": True,
                                                   # on Windows this option lets two viewers share a port, and the older one answers
                                                   "allow_reuse_address": sys.platform != "win32"})
    srv = kind((host, port), handler)
    return srv


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--project", action="append", default=[], help="project folder holding a .rtviewer manifest (repeatable)")
    ap.add_argument("--projects-root", action="append", default=[], help="folder of project folders: open all of them (repeatable)")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--cache-gb", type=float, default=6.0, help="memory for loaded station passes")
    ap.add_argument("--no-warmup", action="store_true")
    ap.add_argument("--open", action="store_true", help="open the page in the browser once the server listens")
    ap.add_argument("--allow-remote-projects", action="store_true",
                    help="with a non-loopback --host: let the page open and close projects (runs their rtlib)")
    ap.add_argument("--key-file", help="file holding an access key every request must carry (for a non-loopback --host)")
    a = ap.parse_args()
    key = Path(a.key_file).read_text().strip() if a.key_file else None
    if key is not None and (len(key) < 16 or not key.isalnum()):
        ap.error("the access key must be at least 16 letters and digits")
    store = engine.Store((), a.cache_gb)
    store.roots = [Path(r).resolve() for r in a.projects_root]
    opened = [p.path for p in store.open_roots()]
    folders = a.project or ([] if a.projects_root else projects.recent())
    for f in folders:
        try:
            pr = store.open_project(f, allow_outside_lib=bool(a.project))   # the command line is a trust decision
            opened.append(pr.path)
            lib = pr.lib.describe()
            print(f"project {pr.key} ({pr.path}): {len(pr.runs)} runs, {len(pr.skipped)} skipped, rtlib {lib['path']} "
                  f"{lib['version'] or ''} {lib['commit'] or ''}", flush=True)
        except (projects.ProjectError, OSError) as e:
            print(f"cannot open project {f}: {e}", flush=True)
    if opened:
        projects.remember_all(opened)
    try:
        srv = make_server(store, a.host, a.port, a.allow_remote_projects, key)
    except OSError as e:
        sys.exit(f"cannot listen on port {a.port}: {e}. A viewer may already run there: close it first, or choose another --port")
    if a.open:
        import webbrowser
        threading.Timer(0.3, webbrowser.open, (f"http://localhost:{a.port}/",)).start()
    if not a.no_warmup:
        threading.Thread(target=warmup, args=(store,), daemon=True).start()
    print(f"RT viewer v{projects.VERSION} on http://{'localhost' if is_loopback(a.host) else a.host}:{a.port}/", flush=True)
    if not is_loopback(a.host):
        print(("listening beyond this computer, access key required" if key else
               "warning: listening beyond this computer; anyone who can reach it can read the runs and start exports")
              + ("" if a.allow_remote_projects else " (opening projects from the page is off)"), flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
