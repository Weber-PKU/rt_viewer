"""Try one instant of a job: the engine's trial server, kept running beside this viewer (INTERFACE.md of the engine, "Trial").

The engine's `cli.py trial --serve` keeps the scene on the GPU and answers one request per line: a job, a time, the number
of rays and the links wanted. Its answer names a folder with that one instant in the format of a still run. The viewer opens
that folder with the engine's reader, outside every project, and then shows it like any other run.

A trial takes the GPU for some seconds, so it is offered only to who may use this computer: on localhost, or with the access
key (server.py). A full simulation is never started from here.
"""
from __future__ import annotations

import itertools
import json
import queue
import subprocess
import tempfile
import threading
from pathlib import Path
from types import SimpleNamespace

import numpy as np

import engine
import projects
import tools

MAX_RAYS = 256_000_000                                   # of one trial, as the engine allows
WAIT_S = 600                                              # the first trial also loads the scene and compiles
KEEP = 4                                                  # answers that stay open, the newest ones


def problem() -> str | None:
    """Why this computer cannot try an instant (None: it can)."""
    if not _has_gpu():
        return "this computer has no NVIDIA GPU"
    return tools.tracer_problem()


def _has_gpu() -> bool:
    try:
        return subprocess.run(["nvidia-smi", "-L"], capture_output=True, timeout=10).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


class Server:
    """The trial process: started at the first request, again when it has left (it frees the GPU after ten idle minutes)."""

    def __init__(self):
        self.lock = threading.Lock()                      # one trial at a time, as the process answers them
        self.process = None
        self.answers: queue.Queue = queue.Queue()
        self.log = None

    def _start(self):
        self.answers = queue.Queue()
        self.log = tempfile.TemporaryFile(mode="w+", encoding="utf-8", errors="replace")
        self.process = subprocess.Popen(tools.command("trial", "--serve", tracing=True), cwd=tools.site(), env=tools.site_environment(),
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=self.log, text=True, encoding="utf-8", bufsize=1)
        threading.Thread(target=self._read, args=(self.process, self.answers), daemon=True).start()

    @staticmethod
    def _read(process, answers):
        for line in process.stdout:
            try:
                answers.put(json.loads(line))
            except ValueError:
                pass                                      # a library that prints; answers are JSON objects
        answers.put(None)                                 # the process has ended

    def _send(self, line: str):
        """Give a line to the process, started first where there is none; it may have left since the last request."""
        for fresh in (self.process is None, True):
            if fresh:
                self.stop()
                self._start()
            try:
                self.process.stdin.write(line)
                return self.process.stdin.flush()
            except OSError:
                if fresh:
                    raise engine.DataError(f"the trial did not start: {self._last_words()}") from None

    def ask(self, request: dict) -> dict:
        with self.lock:
            self._send(json.dumps(request) + "\n")
            while True:
                try:
                    answer = self.answers.get(timeout=WAIT_S)
                except queue.Empty:
                    self.stop()
                    raise engine.DataError(f"the trial did not answer within {WAIT_S // 60} minutes and was stopped") from None
                if answer is None:
                    self.stop()                           # its output has ended; wait until it is gone, so that the next request starts it anew
                    raise engine.DataError(f"the trial ended without an answer: {self._last_words()}")
                if answer.get("id") == request["id"]:     # not the answer of a request that was given up
                    return answer

    def _last_words(self) -> str:
        self.log.seek(0)
        lines = [x for x in self.log.read().strip().splitlines() if x.strip()]
        return lines[-1][:500] if lines else "it said nothing"

    def stop(self):
        if self.process is not None:
            self.process.kill()
            self.process.wait()
            self.process = None


SERVER = Server()
_IDS = itertools.count(1)


def run(store: engine.Store, job: dict, t_ms: float, rays: int, links: list) -> dict:
    """Try one instant and open the answer: {run: the id to ask /api/link for, links, seconds, missing_share, warnings}."""
    if why := problem():
        raise engine.BadRequest(why)
    if not isinstance(job, dict):
        raise engine.BadRequest("job must be an object")
    if not isinstance(links, list) or not links or not all(isinstance(x, list) and len(x) == 2 for x in links):
        raise engine.BadRequest("links must be a list of [station, user]")
    rays = engine._num(rays, "rays", 1e4, MAX_RAYS, integer=True)
    answer = SERVER.ask({"id": next(_IDS), "job": job, "t_ms": engine._num(t_ms, "t_ms", 0), "rays": rays, "links": links})
    if not answer.get("ok"):
        raise engine.BadRequest(str(answer.get("error") or "the trial failed"))
    r = _open(store, Path(answer["run"]))
    return {"run": r.id, "links": _links(store, r), "stations": list(r.stations.values()), "seconds": answer.get("seconds"),
            "missing_share": answer.get("missing_share"), "warnings": answer.get("warnings") or []}


def _open(store: engine.Store, folder: Path) -> engine.Run:
    """The folder of an answer as a run of its own, read with the engine's data package; the oldest answers are let go."""
    owner = SimpleNamespace(key="trial", lib=projects.load_reader(tools.SIM / "data"), path=folder)
    r = engine.Run(owner, folder.parent, folder)
    with store.lock:
        store.trials[r.id] = r
        old = [store.trials.pop(k) for k in list(store.trials)[:-KEEP]]
    store._purge({x.uid for x in old})
    return r


def _links(store: engine.Store, r: engine.Run) -> list[dict]:
    """What to say about each link of a trial: path gain (all paths, V transmitter, both receive ports), paths, line of sight."""
    out = []
    for link in r.links:
        lp = store.link_paths(r, link["id"])
        gain = float(lp.omni.sum())
        out.append({"id": link["id"], "station": link["bs"], "ue": link.get("ue"), "position": link["position"], "paths": lp.n,
                    "gain_db": float(engine.db(np.asarray(gain))) if gain > 0 else None, "los": bool((lp.cls == 0).any())})
    return out
