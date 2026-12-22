"""Try one instant of a job: the engine's trial server, kept running beside this viewer ("Trying one instant from another program"
in the engine's manual, https://github.com/Weber-PKU/sionna-rt-weber/blob/weber/main/doc/source/simulation/developing.md).

The engine's `cli.py trial --serve` keeps the scene on the GPU and answers one request per line: a job, a time, the number
of rays and the links wanted. Its answer names a folder with that one instant in the format of a still run. The viewer opens
that folder with the engine's reader, outside every project, and then shows it like any other run.

Before the answer the engine says what it is doing, and the page shows it. A trial that nobody waits for any more is ended with its
process, since a launch cannot be stopped in any other way; the next one starts a new process.

A trial takes the GPU for some seconds, so it is offered only to who may use this computer: on localhost, or with the access
key (server.py). A full simulation is never started from here.
"""
from __future__ import annotations

import itertools
import json
import os
import queue
import socket
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import numpy as np

import engine
import newrun
import tools

MAX_RAYS = 256_000_000                                   # of one trial, as the engine allows
WAIT_S = 600                                              # the first trial also loads the scene and compiles
LOOK_S = 0.3                                              # how often a waiting request looks whether anybody still wants it
KEEP = 4                                                  # answers that stay open, the newest ones


def problem() -> str | None:
    """Why this computer cannot try an instant (None: it can)."""
    return tools.tracer_problem() if card() else "this computer has no NVIDIA graphics card, or the viewer was started without it"


def where() -> dict:
    """What a trial runs on: {computer, card}."""
    return {"computer": socket.gethostname(), "card": card()}


def card() -> str | None:
    """The name of the graphics card that a trial gets: the first one this viewer may use (CUDA_VISIBLE_DEVICES), None without any."""
    try:
        told = subprocess.run(["nvidia-smi", "--query-gpu=index,uuid,name", "--format=csv,noheader"], capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.TimeoutExpired):
        return None
    cards = [line.split(", ", 2) for line in told.splitlines() if line.count(", ") >= 2]
    first = os.environ.get("CUDA_VISIBLE_DEVICES", "0").split(",")[0].strip()
    return next((name for index, uuid, name in cards if first == index or len(first) > 4 and uuid.startswith(first)), None)


class Server:
    """The trial process: started at the first request, again when it has left (it frees the GPU after ten idle minutes)."""

    def __init__(self):
        self.lock = threading.Lock()                      # one trial at a time, as the process answers them
        self.process = None
        self.answers: queue.Queue = queue.Queue()
        self.log = None
        self.now = ("", "")                               # who asked for the trial under way, and what is being done

    def stage(self, tag: str) -> str:
        """What is being done for the page that calls itself `tag`; nothing to say while no trial is under way."""
        who, doing = self.now
        return doing if who == tag or not doing else "waiting for another trial on this card"

    def _start(self):
        self.now = (self.now[0], "starting")
        self.answers = queue.Queue()
        self.log = tempfile.TemporaryFile(mode="w+", encoding="utf-8", errors="replace")
        self.process = subprocess.Popen(tools.command("trial", "--serve", tracing=True), cwd=tools.site(),
                                        env={**tools.site_environment(), "CUDA_DEVICE_ORDER": "PCI_BUS_ID"},          # cards counted as nvidia-smi does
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

    def ask(self, request: dict, tag: str = "", unwanted=lambda: False) -> dict:
        """The answer to a request. unwanted(): whether nobody waits for it any more; the process then ends (engine.Cancelled)."""
        while not self.lock.acquire(timeout=LOOK_S):
            if unwanted():
                raise engine.Cancelled()
        try:
            self.now = (tag, "tracing")
            self._send(json.dumps(request) + "\n")
            return self._answer(request["id"], unwanted)
        finally:
            self.now = ("", "")
            self.lock.release()

    def _answer(self, number: int, unwanted) -> dict:
        until = time.monotonic() + WAIT_S
        while True:
            try:
                answer = self.answers.get(timeout=LOOK_S)
            except queue.Empty:
                if unwanted():
                    self.stop()
                    raise engine.Cancelled() from None
                if time.monotonic() > until:
                    self.stop()
                    raise engine.DataError(f"the trial did not answer within {WAIT_S // 60} minutes and was stopped") from None
                continue
            if answer is None:
                self.stop()                               # its output has ended; wait until it is gone, so that the next request starts it anew
                raise engine.DataError(f"the trial ended without an answer: {self._last_words()}")
            if answer.get("id") != number:                # lines about nothing we asked
                continue
            if "stage" not in answer:
                return answer
            self.now = (self.now[0], answer["stage"])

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


def run(store: engine.Store, job: dict, t_ms: float, rays: int, links: list, tag: str = "", unwanted=lambda: False) -> dict:
    """Try one instant and open the answer: {run: the id to ask /api/link for, links, seconds, missing_share, warnings}. tag, unwanted:
    see Server."""
    if why := problem():
        raise engine.BadRequest(why)
    job = newrun.checked(job)
    if not isinstance(links, list) or not links or not all(isinstance(x, list) and len(x) == 2 for x in links):
        raise engine.BadRequest("links must be a list of [station, user]")
    rays = engine._num(rays, "rays", 1e4, MAX_RAYS, integer=True)
    answer = SERVER.ask({"id": next(_IDS), "job": job, "t_ms": engine._num(t_ms, "t_ms", 0), "rays": rays, "links": links}, tag, unwanted)
    if not answer.get("ok"):
        raise engine.BadRequest(str(answer.get("error") or "the trial failed"))
    r = _open(store, Path(answer["run"]))
    return {"run": r.id, "links": _links(store, r), "stations": list(r.stations.values()), "seconds": answer.get("seconds"),
            "missing_share": answer.get("missing_share"), "warnings": answer.get("warnings") or []}


def _open(store: engine.Store, folder: Path) -> engine.Run:
    """The folder of an answer as a run of its own; the oldest answers are let go."""
    owner = SimpleNamespace(key="trial", path=folder)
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
        out.append({"id": link["id"], "station": link["station"], "ue": link["ue"], "position": link["position"], "paths": lp.n,
                    "gain_db": float(engine.db(np.asarray(gain))) if gain > 0 else None, "los": bool((lp.cls == 0).any())})
    return out
