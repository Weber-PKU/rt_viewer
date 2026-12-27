"""RT viewer: a local web service that serves the page (static/) and computes link views from stored RT runs.

Usage:  python -s server.py [--projects-root <folder>] [--project <folder> ...] [--port 8765] [--cache-gb 6] [--no-warmup]
A project is a folder holding a .rtviewer manifest (docs/PROJECT_FORMAT.md). --projects-root opens every project inside a
folder, also those that arrive while the viewer runs (reload the page). Without either option the viewer reopens the
projects of the last session (~/.rtviewer/recent.json), unless others can reach it: then it shows only what is named.
Then open http://localhost:8765/.  API: docs/API.md.

Requests are accepted from the page itself only: the Host header must name this server (a loopback name when it
listens on loopback), a browser Origin must be the same, and every POST carries a JSON body. Without more the viewer
listens on this computer only. Another --host needs --key-file, and then every request needs the key in that file: open the
page once as http://<server>:<port>/?key=<key>, and the browser keeps it as a cookie. With --read-only in its place anyone who
reaches the address can look at the runs, and nothing can be started, stopped, deleted or saved. From another computer the page
opens and closes projects only with the key and --allow-remote-projects. Nothing in a project is executed.
"""
from __future__ import annotations

import argparse
import contextlib
import hmac
import io
import ipaddress
import json
import math
import mimetypes
import select
import socket
import sys
import threading
import time
import traceback
import zipfile
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlencode, urlparse

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import antennas  # noqa: E402
import materials  # noqa: E402
import engine  # noqa: E402
import projects  # noqa: E402
import tools  # noqa: E402
import track  # noqa: E402

STATIC = HERE / "static"
STAMP = str(int(time.time()))     # static URLs carry it, so a restarted server is never hidden by the browser cache
MAX_BODY = 4 << 20                  # two stations with a list of 4096 elements each
READ_S = 20                       # a request must have arrived, with its body, after this time
WRITE_S = 60                      # each MiB of an answer must have left after this time
LINGER_S = 2                      # how long the rest of a refused request is still taken in, so that the answer arrives
REQUESTS = 64                     # answered at the same time; one more is told to come back
REFUSALS = 16                     # told so at the same time; beyond that a connection is closed without a word
WORKERS = 8                       # of the requests, how many may compute, load data or run the engine's tools at the same time
TURN_S = 60                       # how long a request waits for one of these places
COSTLY = {"/api/link", "/api/antennas/build", "/api/antennas/save", "/api/preload", "/api/run", "/api/export/plan", "/api/export/server", "/api/export/test", "/api/export/start",
          "/api/new/options", "/api/new/describe", "/api/new/world", "/api/new/more", "/api/new/drop", "/api/new/save", "/api/new/brief", "/api/sim/doctor"}
# What changes files, takes a GPU for work of its own, runs code or reaches another computer: only for someone at this computer, or with the
# access key.
WRITES = {"/api/materials/save", "/api/materials/rename", "/api/materials/delete", "/api/antennas/save", "/api/antennas/rename", "/api/antennas/delete", "/api/new/save", "/api/new/more", "/api/new/drop", "/api/new/commands", "/api/new/brief", "/api/new/trial", "/api/export/test", "/api/export/start", "/api/export/stop", "/api/export/resume", "/api/export/show",
          "/api/export/discard", "/api/projects/open", "/api/projects/close", "/api/sim/cards", "/api/sim/start", "/api/sim/prepare", "/api/sim/task", "/api/sim/cancel",
          "/api/sim/pause", "/api/sim/resume", "/api/sim/stop", "/api/sim/fetch", "/api/sim/keep", "/api/sim/doctor"}      # the doctor reads every file of a project
READ_ONLY = "this viewer is read only, because others reach it without a key (start it with --key-file)"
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
    _, runs = store.snapshot()
    siblings = [r.id for r in runs if r.path.parent == group]
    meta = {k: v for k, v in run.meta.items() if k not in ("materials", "job")}
    return {"summary": run.summary(), "info": run.info, "meta": meta, "stations": list(run.stations.values()),
            "links": links, "materials": list(mats.values()), "scene_files": scene, "passes": passes,
            "siblings": siblings, "system": run.system(), "defaults": engine.DEFAULTS,
            "project": run.project.summary(), "notes": run.notes}


class _Timed(io.RawIOBase):
    """Reads what a connection sends until a fixed moment, however slowly the bytes arrive."""

    def __init__(self, connection, seconds: float):
        self.connection, self.until = connection, time.monotonic() + seconds

    def readable(self):
        return True

    def readinto(self, buffer):
        left = self.until - time.monotonic()
        if left <= 0:
            raise TimeoutError
        self.connection.settimeout(left)
        try:
            return self.connection.recv_into(buffer)
        finally:
            self.connection.settimeout(WRITE_S)


class _Counted:
    """Where a zip is written to: a connection, or nothing, to learn its length. It cannot go back, so zipfile writes in one go."""

    def __init__(self, to=None):
        self.to, self.n = to, 0

    def write(self, data) -> int:
        if self.to is not None:
            self.to.write(data)
        self.n += len(data)
        return len(data)

    def flush(self):
        pass


class Handler(BaseHTTPRequestHandler):
    store: engine.Store = None
    bind_host = "127.0.0.1"
    allow_remote_projects = False
    key: str | None = None                                # access key every request must carry (--key-file)
    body_read = False
    working = False                                       # holds one of the server's places for costly requests
    server_version = "rt-viewer/" + projects.VERSION

    def setup(self):
        super().setup()
        self.rfile.close()
        self.rfile = io.BufferedReader(_Timed(self.connection, READ_S))

    def log_message(self, fmt, *args):  # quiet: only errors are printed
        pass

    # ---------------------------------------------------------------- helpers
    def _send(self, code, body: bytes, ctype="application/json", cache=False):
        self._end_turn()                                  # a slow reader keeps no place
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "max-age=3600" if cache else "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        for i in range(0, len(body), 1 << 20):
            self.wfile.write(body[i:i + (1 << 20)])

    def _json(self, obj, code=200):
        self._send(code, json.dumps(_clean(obj), default=_json_default, allow_nan=False).encode())

    def _error(self, code, msg):
        with contextlib.suppress(OSError):                # nobody may be there any more
            self._json({"error": msg}, code)
            if self.headers.get("Content-Length") and not self.body_read:
                self._let_go()

    def _let_go(self):
        """After the answer to a request whose body was refused unread: say that nothing follows, and drop for a moment what
        still arrives. Closing at once makes Windows cut the connection, and the client may lose the answer that says why."""
        self.connection.shutdown(socket.SHUT_WR)
        until = time.monotonic() + LINGER_S
        while (left := until - time.monotonic()) > 0:
            self.connection.settimeout(left)
            if not self.connection.recv(1 << 16):
                return

    def _take_turn(self):
        """Wait for one of the server's places for costly requests; `_send` gives it back."""
        if urlparse(self.path).path not in COSTLY:
            return
        until = time.monotonic() + TURN_S
        while not self.server.places.acquire(timeout=0.2):
            if self._client_gone():
                raise engine.Cancelled()
            if time.monotonic() > until:
                raise HttpError(503, "the viewer is busy with other requests; try again in a moment")
        self.working = True

    def _end_turn(self):
        if self.working:
            self.working = False
            self.server.places.release()

    def _client_gone(self) -> bool:
        """True when the page has closed the connection (it sent a newer request): the result is not wanted."""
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
        try:
            text = self.rfile.read(n)
        except TimeoutError:
            raise HttpError(408, f"the request did not arrive within {READ_S} s") from None
        self.body_read = True
        try:
            b = json.loads(text or b"{}")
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

    def _handle(self, answer, body: bool):
        """Answer a request, or say why not. Nothing of its body is read before it is known who asks and what for."""
        try:
            self._check_origin()
            if not self._check_key():
                return None
            if urlparse(self.path).path in WRITES and not self._trusted():
                raise HttpError(403, READ_ONLY)
            given = (self._body(),) if body else ()
            self._take_turn()
            return answer(*given)
        except HttpError as e:
            return self._error(e.code, str(e))
        except engine.BadRequest as e:
            return self._error(400, str(e))
        except engine.NotFound as e:
            return self._error(404, str(e))
        except (engine.DataError, projects.ProjectError) as e:
            return self._error(422, str(e))
        except (ConnectionAbortedError, BrokenPipeError, ConnectionResetError, TimeoutError, engine.Cancelled):
            return None                                   # the page cancelled the request (a newer one replaced it), or takes no answer
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            return self._error(500, repr(e))
        finally:
            self._end_turn()

    # ---------------------------------------------------------------- routes
    def do_GET(self):
        self._handle(self._get, body=False)

    def do_POST(self):
        self._handle(self._post, body=True)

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
                               "viewer": {"version": projects.VERSION, "read_only": None if self._trusted() else READ_ONLY, "problem": tools.problem()}})
        if u.path == "/api/about":                           # this viewer and the export tools it uses
            return self._json({"version": projects.VERSION, "tools": tools.info(),
                               "environment": projects.environment()})
        if u.path == "/api/antennas":                        # the designer: presets, kinds of elements, own antennas
            return self._json({**antennas.offered(), **({} if self._trusted() else {"own": []})})
        if u.path == "/api/materials":                       # sets of changed materials for Simulation
            return self._json(materials.own() if self._trusted() else {"own": [], "at": 0})
        if u.path == "/api/projects":
            prs, _ = self.store.snapshot()
            return self._json({"open": [p.summary() for p in prs], "recent": projects.recent() if self._may_open() else [],
                               "can_open": self._may_open()})
        if u.path == "/api/track/mesh":                      # one part of a body (scene/agents/<part>.ply)
            run = track.service(self.store).run(self._need(q, "run"))
            part = Path(self._need(q, "part")).name
            if not part.endswith(".ply"):
                part += ".ply"
            return self._file(run.path / "scene" / "agents" / part, root=run.path / "scene" / "agents", cache=True)
        if u.path == "/api/track/motion":                    # the movement of the world over the run's window, for smooth drawing
            run = track.service(self.store).run(self._need(q, "run"))
            return self._json(run.world().motion(run.t0, run.t1))
        if u.path.startswith("/api/visual/"):                # /api/visual/<run>/<file>: visual/ of the project; models name others beside them
            run, _, name = u.path.removeprefix("/api/visual/").partition("/")
            root = visual_folder(self.store.run(unquote(run)))
            if root is None:
                raise HttpError(404, "this project has no realistic view")
            return self._file(root / unquote(name), root=root, cache=True)
        if u.path == "/api/run":
            rid = self._need(q, "id")
            run = self.store.run(rid)
            if not run.moving:
                self.store.preload(run, q.get("station"))
            return self._json({**(run.details() if run.moving else run_details(self.store, rid)), "visual": visual_of(run), "crowns": crowns_of(run)})
        if u.path == "/api/scene":
            run = self.store.run(self._need(q, "run"))
            name = Path(self._need(q, "file")).name
            if not name.endswith(".ply"):
                raise HttpError(404, "only the .ply files of the radio mesh are served")
            return self._file(run.path / "scene" / name, root=run.path / "scene", cache=True)
        if u.path == "/api/exports":                         # the exports of a run's project, running ones included
            import export
            return self._json({"exports": export.listing(self.store, self._need(q, "run")), "at_hand": self._at_hand()})
        if u.path == "/api/export/download":                  # a finished export, as one zip
            import export
            return self._zip(*export.files(self.store, self._need(q, "run"), self._need(q, "id")))
        if u.path.startswith("/api/new/"):
            return self._new_get(u.path.removeprefix("/api/new/"), q)
        if u.path == "/api/sim/runs":                        # the runs of every computer in use, as they were heard of last
            import runs
            return self._json(runs.listing(self.store, self._trusted(), self._may_open()))
        if u.path == "/api/sim/task":
            import runs
            return self._json(runs.task(self._need(q, "id")).told())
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

    # Simulation: prepare a job, and try one instant of it
    def _new_get(self, what: str, q: dict):
        import newrun
        if what == "options":
            return self._json(self._options())
        if what == "trial":                                  # what the trial that a page has asked for is doing
            import trial
            return self._json({"stage": trial.SERVER.stage(self._need(q, "tag"))})
        if what == "world":                                  # the movement of a world
            return self._json(newrun.world(self._need(q, "id")))
        if what == "mesh":                                   # one mesh of a scene of the site
            return self._file(newrun.mesh(self._need(q, "folder"), self._need(q, "file")), cache=True)
        if what == "crowns":                                 # the tree crowns of a scene, for the map
            return self._json({"crowns": newrun.crowns(self._need(q, "folder"), q.get("file"))})
        raise HttpError(404, "not found")

    def _new_post(self, what: str, b: dict):
        import newrun
        if what == "more":                                   # a world with more people and cars in it
            return self._json(newrun.new_world(self._need(b, "name"), self._need(b, "from"), self._need(b, "add")))
        if what == "drop":                                   # a file of users, drawn by the rule of TR 38.901
            return self._json(newrun.drop_users(self._need(b, "count"), b.get("indoor", 0.8), b.get("seed", 0)))
        job = self._need(b, "job")                           # the job itself or, once it is saved, its place in the site
        if what == "describe":
            return self._json(newrun.describe(job, b.get("cards", 0)))
        if what == "save":
            return self._json(newrun.save(job))
        if what == "commands":
            return self._json({"blocks": newrun.commands(job, b.get("server"))})
        if what == "brief":
            return self._json({"text": newrun.brief(job, b.get("server"))})
        if what == "trial":
            import trial
            if why := self._trial_problem():
                raise HttpError(403, why)
            return self._json(trial.run(self.store, job, b.get("t_ms") or 0, self._need(b, "rays"), self._need(b, "links"), str(b.get("tag") or ""), self._client_gone))
        raise HttpError(404, "not found")

    def _sim_post(self, what: str, b: dict):
        """Runs: start, steer and fetch them, and ask the doctor about one. All of it is among WRITES."""
        import computers
        import newrun
        import runs
        if what == "cancel":
            runs.task(self._need(b, "id")).cancel()
            return self._json({"ok": True})
        c = computers.Computer.of(self._need(b, "computer"))
        self._may_use(c)
        gpus = newrun.cards(b["cards"]) if b.get("cards") not in (None, []) else None
        if what == "cards":
            return self._json(runs.cards(c))
        if what == "keep":
            computers.keep(c, b.get("on") is not False)
            return self._json({"ok": True})
        if what == "prepare":
            return self._json(runs.prepare(c).told())
        if what == "start":
            return self._json(runs.start(self._need(b, "job"), c, newrun.cards(gpus or []), b.get("anyway") is True).told())
        folder = str(self._need(b, "folder"))
        if what == "doctor":
            return self._json(runs.doctor(c, folder))
        if what == "fetch":
            return self._json(runs.fetch(c, folder).told())
        if what in ("pause", "resume", "stop"):
            return self._json(runs.steer(c, folder, what, gpus, b.get("anyway") is True))
        raise HttpError(404, "not found")

    def _may_use(self, c) -> None:
        """From another computer, a page may name no folder of this one that the viewer does not open anyway (--allow-remote-projects lifts it)."""
        import runs
        if c.here and not self._may_open() and c not in runs.here(self.store):
            raise HttpError(403, "from another computer, runs are started and seen only in the folders that this viewer opens with --projects-root (start it with --allow-remote-projects for others)")
        if not c.here and not self._trusted():
            raise HttpError(403, READ_ONLY)

    def _options(self) -> dict:
        """What a new simulation can choose from. Names of computers, folders and jobs are for those who may use them."""
        import computers
        import newrun
        import trial
        out, why = newrun.options(self.store), self._trial_problem()
        if not self._trusted():
            out["servers"] = {**out["servers"], "last": {"alias": "", "projects": computers.PROJECTS, "remote": ""}, "names": [], "here": "", "fetched_to": ""}
            out["names"] = []
        return {**out, "trial": {"problem": why, **({} if why else trial.where())}}

    def _trusted(self) -> bool:
        """Whether whoever asks may write jobs and use the GPU: someone at this computer, or with the access key."""
        return is_loopback(self.bind_host) or self.key is not None

    def _at_hand(self) -> bool:
        """Whether whoever asks sits at this computer, so that a folder can be opened on their screen."""
        import export
        return self._trusted() and is_loopback(self.client_address[0]) and export.has_screen()

    def _trial_problem(self) -> str | None:
        import trial
        return trial.problem() if self._trusted() else READ_ONLY

    def _may_open(self) -> bool:
        return is_loopback(self.bind_host) or self.allow_remote_projects and self._trusted()

    def _post(self, b: dict):
        u = urlparse(self.path)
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
        if u.path == "/api/antennas/build":                  # a preset with its settings, for a carrier
            return self._json(antennas.build(b))
        if u.path in ("/api/antennas/save", "/api/antennas/rename", "/api/antennas/delete"):
            return self._json(getattr(antennas, u.path.rsplit("/", 1)[1])(b))
        if u.path in ("/api/materials/save", "/api/materials/rename", "/api/materials/delete"):
            return self._json(getattr(materials, u.path.rsplit("/", 1)[1])(b))
        if u.path == "/api/track/world":                     # agents and UEs at a tick of a tracked run
            return self._json(track.service(self.store).world_at(self._need(b, "run"), self._need(b, "tick")))
        if u.path == "/api/track/series":                    # power over time of a link (a background job; poll with from)
            return self._json(track.service(self.store).series(self._need(b, "run"), self._need(b, "link"),
                                                               b.get("kind") or "total", b.get("keys"), int(b.get("from") or 0),
                                                               b.get("settings")))
        if u.path.startswith("/api/new/"):
            return self._new_post(u.path.removeprefix("/api/new/"), b)
        if u.path.startswith("/api/sim/"):
            return self._sim_post(u.path.removeprefix("/api/sim/"), b)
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
        if u.path == "/api/export/show":                     # body {run, id}: its folder, on the screen of this computer
            import export
            if not self._at_hand():
                raise HttpError(403, "a folder is opened only for somebody at the computer of the viewer; download the export instead")
            return self._json(export.show(self.store, self._need(b, "run"), self._need(b, "id")))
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
            self.store.preload(self.store.run(self._need(b, "run")), b.get("station"))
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

    def _zip(self, name: str, files: list):
        """Files as one zip, written while it is sent: nothing is stored on the way, however large it is. Channels hardly get smaller,
        so they are not compressed, and the size is known before: the browser shows how far it is, and that a broken one is incomplete."""
        sizes = [f.stat().st_size for f, _ in files]
        frame = _Counted()
        with zipfile.ZipFile(frame, "w") as z:                # the same names, with nothing in them
            for _, inside in files:
                z.open(zipfile.ZipInfo(inside), "w", force_zip64=True).close()
        length = frame.n + sum(sizes)
        self.send_response(200)
        self.send_header("Content-Type", "application/zip")
        self.send_header("Content-Disposition", f'attachment; filename="{name}.zip"')
        if length < zipfile.ZIP64_LIMIT and len(files) < zipfile.ZIP_FILECOUNT_LIMIT:      # beyond that, the list at the end is longer
            self.send_header("Content-Length", str(length))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        with zipfile.ZipFile(_Counted(self.wfile), "w") as z:
            for (f, inside), size in zip(files, sizes):
                info = zipfile.ZipInfo(inside, time.localtime(f.stat().st_mtime)[:6])
                with f.open("rb") as src, z.open(info, "w", force_zip64=True) as to:
                    while block := src.read(min(size, 1 << 20)):
                        to.write(block)
                        size -= len(block)


def visual_folder(run) -> Path | None:
    """The folder of the realistic view of a run's project, or None if it brings none."""
    d = Path(run.project.path) / "visual"
    return d if (d / "scene.json").is_file() else None


def visual_of(run) -> dict | None:
    """What the page needs to know about the realistic view before opening it: whose work it shows. None without the view."""
    d = visual_folder(run)
    return d and {"attribution": json.loads((d / "scene.json").read_text(encoding="utf-8")).get("attribution") or ""}


def crowns_of(run) -> dict | None:
    """The tree crowns that weakened the paths of this run: {season, crowns: [[x, y, z, rx, ry, rz], ...]}. None if it did not count any."""
    f = Path(run.path) / "propagation" / "foliage.json"
    if not f.is_file():
        return None
    kept = json.loads(f.read_text(encoding="utf-8"))
    return {"season": kept.get("season"), "crowns": [[*c, *r] for c, r in zip(kept["center"], kept["radii"])]}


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
            except (ValueError, OSError):                 # Windows refuses a file that is being replaced at this moment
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
    """Mean path gain of every link (first and third pass; V transmitter, both receive ports, as the page's path gain) and its
    course over the window in `bins` steps, from the run's check record (check/series.npz); {"links": {}} for a run without it."""
    f = Path(run.path) / "check" / "series.npz"
    if not run.moving or not f.exists():
        return {"links": {}}
    with np.load(f) as z:
        P, ids = z["power_v"].astype(np.float64), z["link"]
    edges = np.unique(np.linspace(0, P.shape[1], min(bins, P.shape[1]) + 1).astype(int))
    m = np.add.reduceat(P, edges[:-1], axis=1) / np.diff(edges)
    db = lambda x: np.where(x > 0, 10 * np.log10(np.maximum(x, 1e-300)), np.nan)
    step_ms = run.us / 1000
    return {"t_ms": (run.t0 + (edges[:-1] + edges[1:] - 1) / 2 * step_ms).tolist(),
            "links": {str(int(i)): {"mean_db": round(float(db(P[k].mean())), 1), "db": np.round(db(m[k]), 1).tolist()}
                      for k, i in enumerate(ids)}}


def warmup(store: engine.Store):
    """Compile the antenna-pattern kernels and initialise CUDA on the smallest run, so the first link is fast."""
    try:
        _, runs = store.snapshot()
        runs = [r for r in runs if not r.moving]
        runs = sorted(runs, key=lambda r: sum(f.stat().st_size for f in (r.path / "raw").glob("*.npz")))
        if runs:
            r = runs[0]
            t0 = time.time()
            engine.compute_link(store, r.id, r.links[0]["id"])
            print(f"warm-up on {r.id} done in {time.time() - t0:.1f}s", flush=True)
    except Exception:  # noqa: BLE001
        traceback.print_exc()


class Server(ThreadingHTTPServer):
    """One thread for each request, REQUESTS at most."""
    daemon_threads = True
    request_queue_size = REQUESTS                         # a page asks for its files all at once: they wait while Python is busy, and none is refused
    allow_reuse_address = sys.platform != "win32"         # on Windows this option lets two viewers share a port, and the older one answers

    def __init__(self, address, handler):
        self.threads, self.places = threading.BoundedSemaphore(REQUESTS), threading.BoundedSemaphore(WORKERS)
        self.refusing = threading.BoundedSemaphore(REFUSALS)
        super().__init__(address, handler)

    def process_request(self, request, client_address):
        if not self.threads.acquire(blocking=False):
            if self.refusing.acquire(blocking=False):
                return threading.Thread(target=self._turn_away, args=(request,), daemon=True).start()
            return self.shutdown_request(request)
        try:
            super().process_request(request, client_address)
        except BaseException:                             # no thread was started that would give the place back
            self.threads.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.threads.release()

    def _turn_away(self, request):
        """Say that there is no place, after a short wait for the request: an answer to what is not read yet may get lost."""
        body = b'{"error": "the viewer answers too many requests already; try again in a moment"}'
        try:
            with contextlib.suppress(OSError):
                request.settimeout(0.5)
                request.recv(1 << 16)
                request.sendall(b"HTTP/1.0 503 Service Unavailable\r\nContent-Type: application/json\r\nRetry-After: 1\r\n"
                                b"Content-Length: %d\r\n\r\n%s" % (len(body), body))
            self.shutdown_request(request)
        finally:
            self.refusing.release()


def make_server(store, host="127.0.0.1", port=8765, allow_remote_projects=False, key=None):
    return Server((host, port), type("BoundHandler", (Handler,), {"store": store, "bind_host": host,
                                                                  "allow_remote_projects": allow_remote_projects, "key": key}))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--project", action="append", default=[], help="project folder holding a .rtviewer manifest (repeatable)")
    ap.add_argument("--projects-root", action="append", default=[], help="folder of project folders: open all of them (repeatable)")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--host", default="127.0.0.1", help="address to listen on; one that others reach needs --key-file or --read-only")
    ap.add_argument("--cache-gb", type=float, default=6.0, help="memory for loaded station passes")
    ap.add_argument("--no-warmup", action="store_true")
    ap.add_argument("--open", action="store_true", help="open the page in the browser once the server listens")
    ap.add_argument("--allow-remote-projects", action="store_true",
                    help="with a non-loopback --host and a key: let the page open and close projects, in any folder of this computer")
    who = ap.add_mutually_exclusive_group()
    who.add_argument("--key-file", help="file holding an access key every request must carry (for a non-loopback --host)")
    who.add_argument("--read-only", action="store_true", help="with a non-loopback --host: no key; whoever reaches the address can look at "
                                                              "the runs, and nothing can be started, stopped, deleted or saved")
    a = ap.parse_args()
    if not is_loopback(a.host) and not a.key_file and not a.read_only:
        ap.error(f"others can reach {a.host}: give --key-file with an access key, or --read-only to let everyone look at the runs")
    if a.read_only and (is_loopback(a.host) or a.allow_remote_projects):
        ap.error("--read-only is for a --host that others reach, and without --allow-remote-projects")
    if not is_loopback(a.host) and not (a.project or a.projects_root or a.allow_remote_projects):
        ap.error(f"others can reach {a.host}: say what they are to see, with --projects-root or --project")
    key = Path(a.key_file).read_text().strip() if a.key_file else None
    if key is not None and (len(key) < 16 or not key.isalnum()):
        ap.error("the access key must be at least 16 letters and digits")
    store = engine.Store((), a.cache_gb)
    store.roots = [Path(r).resolve() for r in a.projects_root]
    opened = [p.path for p in store.open_roots()]
    folders = a.project or ([] if a.projects_root or not is_loopback(a.host) else projects.recent())      # others see only what is named
    for f in folders:
        try:
            pr = store.open_project(f)
            opened.append(pr.path)
            print(f"project {pr.key} ({pr.path}): {len(pr.runs)} runs, {len(pr.skipped)} skipped", flush=True)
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
        print("listening beyond this computer: " + ("access key required" if key else "anyone who reaches it can look at the runs, read only")
              + ("" if a.allow_remote_projects else "; projects are opened from the command line only"), flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
