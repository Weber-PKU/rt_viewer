"""Simulations from the page: start a saved job on this computer or on a server, see how all runs are, pause, resume and stop them, and
bring a finished project here.

Everything that happens to a run is the engine's work (computers.py says how it is asked). A run belongs to the computer it runs on:
it goes on when the page, the viewer or the connection ends, and every viewer that looks there finds it again. What takes longer than
an answer, copying above all, is a Task: it goes through its steps in the background, and the page asks how far it is.

No function here deletes a project.
"""
from __future__ import annotations

import contextlib
import json
import os
import secrets
import shutil
import socket
import subprocess
import threading
import time
from collections import deque
from pathlib import Path

import computers
import engine
import newrun
import processtree
import reader
import tools
from computers import Computer, Watch

EVERY_HERE_S, EVERY_THERE_S, CARDS_S = 3, 5, 8           # how old an answer may be before it is asked for again
SAID_FOR_S = 600                                         # a failed task stays in the list for this long
COPY_S = 3600                                            # the longest that copying may take
_LOCK = threading.RLock()
_STATES: dict[Computer, Watch] = {}
_CARDS: dict[Computer, Watch] = {}
_TASKS: dict[str, "Task"] = {}


# ----------------------------------------------------------------------------------------------- how the runs are
def listing(store, trusted: bool, anywhere: bool = False) -> dict:
    """{computers: [{computer, name, engine, projects, age_s, asking, error}], tasks}, at once: what was heard last from every computer in use.
    Whoever may only look gets the runs of the folders that this viewer opens, and nothing to do with them. anywhere: see here()."""
    mine = here(store, anywhere)
    places = mine + ([c for c in computers.kept() if c not in mine and (anywhere or not c.here)] if trusted else [])
    opened, out = {str(p.path): p.key for p in store.snapshot()[0]}, []
    for c in places:
        now = _state(c).look(EVERY_HERE_S if c.here else EVERY_THERE_S)
        answer = now.pop("answer") or {"engine": None, "projects": None}
        projects = answer["projects"] and [_with_us(p, c, opened, trusted) for p in answer["projects"]]
        out.append({"computer": c.told(), "name": c.alias or socket.gethostname() if trusted else "this computer", **answer, "projects": projects, **now})
    brought = {(p["name"], p["started"]) for x in out if not x["computer"]["here"] for p in x["projects"] or [] if p["here"]}
    for x in out:                                         # a project that was fetched is told once, with the run it came from
        if x["computer"]["here"] and x["projects"]:
            x["projects"] = [p for p in x["projects"] if not (p["started"] and (p["name"], p["started"]) in brought)]
    return {"computers": out, "tasks": [t.told() for t in list(_TASKS.values()) if t.worth_telling()] if trusted else []}


def here(store, anywhere: bool = False) -> list[Computer]:
    """This computer, once for every folder of projects that the viewer opens. If it opens none: the engine's usual folder where any folder may be
    looked into (anywhere), and none for a viewer that others reach, which shows only what it was started for."""
    return [Computer(None, str(r)) for r in store.roots] or ([Computer(None)] if anywhere else [])


def _state(c: Computer) -> Watch:
    with _LOCK:
        return _STATES.setdefault(c, Watch(lambda: _heard(c, c.ask(_status(c), timeout=30))))


def _status(c: Computer) -> tuple:
    return ["status", c.projects, "--json"], c.projects


def _heard(c: Computer, said: dict) -> dict:
    """What a status command told, which was the last one of those that were asked. Without an engine or a folder there are no runs yet."""
    answer = said["answers"][-1]
    return {"engine": said["engine"], "projects": [] if answer is None else c.parsed(said, answer)["projects"]}


def _with_us(p: dict, c: Computer, opened: dict, trusted: bool) -> dict:
    """A run as the page needs it: with its place on this computer, if it has one, the project it is open as, and what may be done."""
    place = Path(p["folder"]) if c.here else _brought(p)
    return {**p, "here": place and str(place), "open": opened.get(str(place)) if place else None, "can": p["can"] if trusted else [],
            "fetch": trusted and not c.here and p["state"] == "done" and p["kind"] == "project"}


def _brought(p: dict) -> Path | None:
    """Where a project of a server lies here, if it was brought: the same name, and started at the same moment."""
    with contextlib.suppress(OSError, ValueError, engine.DataError):
        folder = newrun.fetched_to().resolve() / _last(p["folder"])
        if (folder / ".rtviewer").exists() and p["started"] and json.loads((folder / "pipeline.json").read_text(encoding="utf-8")).get("started") == p["started"]:
            return folder
    return None


def _last(folder: str) -> str:
    """The name of a folder on another computer. It is mostly, but not always, the name of the run in it."""
    return folder.replace("\\", "/").rstrip("/").rsplit("/", 1)[-1]


def _known(c: Computer, folder) -> dict:
    """The run in `folder`, if the computer itself has told of it: a page can name no other folder."""
    watch = _state(c)
    for fresh in (False, True):
        if fresh or watch.answer is None:
            asked = time.monotonic()
            watch.put(_heard(c, c.ask(_status(c), timeout=30)), asked)
        if p := next((p for p in watch.answer["projects"] if p["folder"] == folder), None):
            return p
    raise engine.NotFound(f"There is no such run on {c.name}.")


def doctor(c: Computer, folder: str) -> dict:
    """The engine's doctor on one run. A large finished project takes some seconds, since every file is read."""
    return c.sim("doctor", _known(c, folder)["folder"], "--json", timeout=600)


# ----------------------------------------------------------------------------------------------- the graphics cards
def cards(c: Computer) -> dict:
    """{cards, engine, problem, ready, age_s, asking, error}, at once. ready: whether the engine there can be asked at all; problem: why
    this computer cannot run a simulation."""
    with _LOCK:
        watch = _CARDS.setdefault(c, Watch(lambda: _cards(c)))
    now = watch.look(CARDS_S)
    return {**now, **(now.pop("answer") or {"cards": None, "engine": None, "ready": True}), "problem": tools.tracer_problem() if c.here else None}


def _cards(c: Computer) -> dict:
    said = c.ask(["cards", "--projects", c.projects, "--json"], timeout=30)
    ready = said["interface"] is not None and said["interface"] >= reader.NEEDS
    return {"engine": said["engine"], "ready": ready, "cards": c.parsed(said, said["answers"][0])["cards"] if ready else None}


# ----------------------------------------------------------------------------------------------- pause, resume, stop
def steer(c: Computer, folder: str, what: str, gpus: list[int] | None = None, anyway: bool = False) -> dict:
    """The engine's answer to pause, resume or stop: {ok, says, code, doctor}. The list knows the new state at once."""
    if what not in ("pause", "resume", "stop"):
        raise engine.BadRequest("A run can be paused, resumed and stopped.")
    words = [what, _known(c, folder)["folder"], "--json"]
    if what == "resume":
        words += [*(["--gpu", ",".join(map(str, gpus))] if gpus else []), *(["--anyway"] if anyway else [])]
    asked = time.monotonic()
    said = c.ask(words, _status(c), timeout=180, tracing=what == "resume")
    with contextlib.suppress(engine.DataError):
        _state(c).put(_heard(c, said), asked)
    return c.parsed(said, said["answers"][0])


# ----------------------------------------------------------------------------------------------- what takes longer
class Failed(Exception):
    """A step did not succeed; it says why itself."""


class Task:
    """Steps one after the other in the background, each with what it does, what came of it and, if it failed, what to do."""

    def __init__(self, kind: str, name: str, computer: Computer, work):
        self.id, self.kind, self.name, self.computer = secrets.token_hex(8), kind, name, computer
        self.state, self.steps, self.doctor, self.anyway, self.result = "running", [], None, False, None
        self.process, self.lock, self.cancelled, self.ended = None, threading.Lock(), False, None
        with _LOCK:
            _TASKS[self.id] = self
            for old in [t for t in _TASKS.values() if t.state != "running"][:-20]:
                del _TASKS[old.id]
        threading.Thread(target=self._go, args=(work,), daemon=True).start()

    def _go(self, work) -> None:
        try:
            work(self)
            self.state = "done"
        except Failed:
            self.state = "failed"
        finally:
            self.ended = time.monotonic()

    @contextlib.contextmanager
    def step(self, what: str, do: str = ""):
        """One step; `do` is the advice if it fails."""
        step, since = {"what": what, "state": "running", "says": "", "do": "", "share": None, "s": 0.0}, time.monotonic()
        step["since"] = since
        self.steps.append(step)
        try:
            yield step
            step["state"] = "done"
        except Exception as e:  # noqa: BLE001 -- the page is to say it, whatever it is
            known = isinstance(e, (engine.DataError, engine.BadRequest, engine.NotFound))
            step.update(state="failed", says="Cancelled." if self.cancelled else str(e) if known else repr(e), do="" if self.cancelled else step["do"] or do)
            raise Failed from e
        finally:
            step["s"] = time.monotonic() - since

    def run(self, step: dict, words: list[str], env: dict, mark: str | None = None) -> tuple[int, list[str], list[str]]:
        """One of the engine's scripts, in the site folder if there is one: (exit code, its last lines, the first ones from the one on that begins with
        `mark`). The step shows the line that came last."""
        lines, marked = deque(maxlen=200), []
        with self.lock:                                   # a task that is given up at this moment starts nothing any more, or cancel() finds the process
            if self.cancelled:
                raise engine.DataError("Cancelled.")
            self.process = process = processtree.start(words, cwd=tools.site(required=False) or Path.home(), env={**os.environ, "PY": sys_python(), "PYTHONIOENCODING": "utf-8", **env},
                                                       stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, encoding="utf-8", errors="replace")
        clock = threading.Timer(COPY_S, self._end)
        clock.daemon = True
        clock.start()
        try:
            for line in process.stdout:
                if line.strip():
                    lines.append(line.rstrip())
                    step["says"] = lines[-1]
                    if len(marked) < 200 and (marked or mark and line.startswith(mark)):
                        marked.append(lines[-1])
            return process.wait(), list(lines), marked
        finally:
            clock.cancel()
            with self.lock:
                self.process = None
            processtree.forget(process)

    def cancel(self) -> None:
        """Give up copying. A run that has started is not touched: it has a Stop of its own."""
        self._end(cancelled=True)

    def _end(self, cancelled: bool = False) -> None:
        with self.lock:
            self.cancelled = self.cancelled or cancelled
            if self.process is not None:
                processtree.end(self.process)

    def go_on(self) -> None:
        if self.cancelled:
            with self.step("Cancelled"):
                raise engine.DataError("Cancelled.")

    def worth_telling(self) -> bool:
        return self.state == "running" or self.state == "failed" and time.monotonic() - self.ended < SAID_FOR_S

    def told(self) -> dict:
        steps = [{**{k: s[k] for k in ("what", "state", "says", "do", "share")}, "s": time.monotonic() - s["since"] if s["state"] == "running" else s["s"]} for s in list(self.steps)]
        return {"id": self.id, "kind": self.kind, "name": self.name, "computer": self.computer.told(), "state": self.state, "steps": steps, "doctor": self.doctor, "anyway": self.anyway,
                "result": self.result, "can_cancel": self.state == "running" and self.process is not None}


def sys_python() -> str:
    """For the engine's scripts, which run small programs of Python on this computer too."""
    return tools.command()[0]


def task(number: str) -> Task:
    if number not in _TASKS:
        raise engine.NotFound("The viewer does not know this task: it was started again since. The list of runs shows what came of it.")
    return _TASKS[number]


def _only(kind: str, name: str, c: Computer, work) -> Task:
    """A new task, or the one that does the same already."""
    with _LOCK:
        same = next((t for t in _TASKS.values() if t.state == "running" and (t.kind, t.name, t.computer) == (kind, name, c)), None)
        return same or Task(kind, name, c, work)


# ----------------------------------------------------------------------------------------------- start
def start(rel: str, c: Computer, gpus: list[int], anyway: bool = False) -> Task:
    """Start a saved job: on a server, copy the engine, the site and the job there first. The doctor is asked before anything starts."""
    rel = newrun.saved_job(rel)

    def work(t: Task):
        if not c.here:
            _bring(t, c)
            t.go_on()
            with t.step("Copy the job"):                  # with the name of the server, by which a later export finds it again
                job = json.loads((tools.site() / rel).read_text(encoding="utf-8"))
                c.ask(file={"path": rel, "text": json.dumps({**job, "server_alias": job.get("server_alias") or c.alias}, indent=1)})
        t.go_on()
        with t.step("Ask the doctor, and start") as s:
            answer = c.sim("start", rel, "--gpu", ",".join(map(str, gpus)), f"--projects={c.projects}", "--json", *(["--anyway"] if anyway else []), timeout=300, tracing=True)
            t.doctor, t.result, s["says"] = answer["doctor"], answer["project"], answer["says"]
            if answer["code"] == 1:
                t.anyway = bool(t.doctor) and t.doctor["verdict"] == "ATTENTION"
                raise engine.DataError(answer["says"])
        if c.here:
            computers.keep(c)
        _state(c).again()

    return _only("start", Path(rel).stem, c, work)


def prepare(c: Computer) -> Task:
    """Copy engine and site to a server that has none yet, so that its graphics cards can be shown."""
    if c.here:
        raise engine.BadRequest("Engine and site are on this computer already.")
    tools.site()                                          # without one here there is nothing to copy: say so before anything is asked

    def work(t: Task):
        _bring(t, c)
        if c in _CARDS:
            _CARDS[c].again()

    return _only("prepare", "", c, work)


def _bring(t: Task, c: Computer) -> None:
    """The first steps for a server: reach it, and copy engine and site with the engine's own script."""
    with t.step(f"Reach {c.alias}") as s:
        there = c.ask(timeout=30)["engine"]
        s["says"] = f"Engine {there} is there." if there else "No engine is there yet; it is copied next."
    computers.keep(c)
    t.go_on()
    with t.step("Copy the engine and the site", "Look at what it says, then press Start again: what has been copied is no harm.") as s:
        code, lines, _ = t.run(s, [computers.bash(), _script("sync_server.sh"), c.alias], {"REMOTE": c.remote} if c.remote else {})
        if code == 3:
            s["do"] = "Wait until that run is done, or name another folder under “Engine and site in”."
        if code:
            raise engine.DataError(" ".join(lines[-3:]) or f"copying ended with code {code}")


def _script(name: str) -> str:
    return (reader.SIM.parents[3] / "scripts" / name).as_posix()


# ----------------------------------------------------------------------------------------------- fetch
VERDICTS = {0: "SOUND", 2: "ATTENTION", 1: "FAILED"}      # the doctor's words on a finished project, by the exit code that goes with each


def _verdict(code: int, lines: list[str]) -> str | None:
    """What the doctor said, from the lines after "fetched to"; None if it did not come to a word, or if the exit code tells something else."""
    word = next((w for line in lines if (w := line.split(" ")[0]) in VERDICTS.values()), None)
    return word if word == VERDICTS.get(code) else None


def fetch(c: Computer, folder: str) -> Task:
    """Bring a finished project here, with the engine's script, which also checks every file of the copy."""
    p = _known(c, folder)
    if c.here:
        raise engine.BadRequest("This project is on this computer already.")
    if p["state"] != "done":
        raise engine.BadRequest("Only a finished project can be fetched.")
    computers._check(p["folder"], computers.FOLDER, "The folder of a project that is fetched begins with ~/ or /")
    into = newrun.fetched_to().resolve()
    place = into / _last(p["folder"])

    def work(t: Task):
        parts = into / f".fetching_{t.id}"                # it takes its place once it is whole and checked
        try:
            with t.step(f"Copy it to {into}", "Try again.") as s:
                _room_for(place, p["bytes"])
                parts.mkdir(parents=True)
                stop = threading.Event()
                threading.Thread(target=_measure, args=(s, parts, p["bytes"], stop), daemon=True).start()
                try:
                    code, lines, checked = t.run(s, [computers.bash(), _script("fetch_project.sh"), c.alias, p["folder"]], {"RT_PROJECTS": parts.as_posix()}, mark="fetched to ")
                finally:
                    stop.set()
                if not checked:
                    raise engine.DataError(" ".join(lines[-3:]) or f"copying ended with code {code}")
                s["says"], s["share"] = "", None
            with t.step("Check every file of the copy", "Fetch it again: a file may have been damaged on the way.") as s:
                word = _verdict(code, checked[1:])
                if word is None:
                    raise engine.DataError(f"The copy could not be checked: {lines[-1].strip() if checked[1:] else 'the doctor said nothing'}")
                if word == "FAILED" and p["verdict"] != "FAILED":
                    raise engine.DataError(" ".join(x.strip() for x in checked[1:4]))
                _take_place(parts / place.name, place)
                t.result, s["says"] = str(place), f"The doctor says {word}. It is at {place}."
        finally:
            shutil.rmtree(parts, ignore_errors=True)

    return _only("fetch", p["name"], c, work)


def _room_for(place: Path, size: int | None) -> None:
    """DataError if something is in this place already, or the disk is too full."""
    if place.exists():
        raise engine.DataError(f"There is a project in {place} already. Move it away or give that folder another name first; nothing was copied.")
    free = shutil.disk_usage(next(d for d in place.parents if d.exists())).free
    if size and free < 1.1 * size:
        raise engine.DataError(f"It needs {size / 1e9:.1f} GB, and this disk has {free / 1e9:.1f} GB left; nothing was copied.")


def _take_place(new: Path, place: Path) -> None:
    for k in range(20):                                   # on Windows a program that looks at new files may hold one for a moment
        try:
            return new.rename(place)
        except PermissionError:
            if k == 19:
                raise
            time.sleep(0.5)


def _measure(step: dict, folder: Path, total: int | None, stop: threading.Event) -> None:
    """How much of a project has arrived, while it is copied."""
    while total and not stop.wait(1):
        size = 0
        with contextlib.suppress(OSError):
            size = sum(f.stat().st_size for f in folder.rglob("*") if f.is_file())
        if not stop.is_set():
            step["share"] = min(0.99, size / total)
