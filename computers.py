"""The computers on which simulations run: this one, and servers by the names that ssh knows them by.

What happens there is the engine's: its command line answers in JSON (`sim start`, `pause`, `resume`, `stop`, `status`, `cards`, `doctor`;
"Steering runs from another program" in the engine's manual), and this module only carries questions and answers. To a server they go over
ssh, as JSON to a program that is always the same (there.py). The names and paths that a page gives are checked here, before anything is
done with them.

A server may be slow or away. What is shown again and again is therefore asked in the background (Watch), and a page gets the last
answer at once, with its age.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
import time
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

import engine
import projects
import reader
import tools

PROJECTS = "~/rt_projects"                               # as the engine has it
SSH_NAME = re.compile(r"\w[\w.@-]*")                     # never an option of ssh
PART = r"[\w.+@][\w.+@-]*"                               # of a path that the engine's scripts hand to the server's shell: nothing that it would read as more
FOLDER, BELOW_HOME = re.compile(rf"(~|/{PART})(/{PART})*"), re.compile(rf"{PART}(/{PART})*")
SSH_OPTIONS = ["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=3"]
THERE = "python3 -c 'import json, sys; ask = json.loads(sys.stdin.readline()); exec(ask[\"program\"])'"
KEPT = projects.SETTINGS / "computers.json"
_LOCK = threading.RLock()


class Unreachable(engine.DataError):
    """The computer does not answer. The text says why, and what to do."""


@dataclass(frozen=True)
class Computer:
    alias: str | None                                    # its name for ssh; None: this computer
    projects: str = PROJECTS                             # the folder with the projects on it
    remote: str = ""                                     # a server: the folder below its home that holds the engine and the site

    @classmethod
    def of(cls, told) -> "Computer":
        """From what a page sends: {alias or here, projects, remote}."""
        told = told if isinstance(told, dict) else {}
        alias, folder, remote = (str(told.get(k) or "").strip() for k in ("alias", "projects", "remote"))
        if not told.get("here") and not SSH_NAME.fullmatch(alias):
            raise engine.BadRequest("Name the server as you do after ssh: letters, digits, and . _ - @ within the name.")
        if not folder or "\0" in folder:
            raise engine.BadRequest("Name the folder for the projects.")
        if told.get("here"):
            return cls(None, folder)
        folder, remote = folder.rstrip("/"), remote.removeprefix("~/").rstrip("/")
        _check(folder, FOLDER, "The folder for the projects begins with ~/ or /")
        if remote:
            _check(remote, BELOW_HOME, "The folder for the engine and the site lies below the home of the server")
        return cls(alias, folder, remote)

    @property
    def here(self) -> bool:
        return self.alias is None

    @property
    def name(self) -> str:
        return self.alias or "this computer"

    def told(self) -> dict:
        """As a page sends it."""
        return {"here": self.here, "alias": self.alias or "", "projects": self.projects, "remote": self.remote}

    # ------------------------------------------------------------------------------------------- asking its engine
    def ask(self, *commands: list, timeout: float = 60, file: dict | None = None, tracing: bool = False) -> dict:
        """{engine, site, interface, answers} of there.py. commands: words for `sim`, or (words, a folder without which there is nothing
        to ask); tracing: with the Python that has the ray tracer, which a server uses in any case."""
        listed = [{"words": [str(w) for w in c[0]], "folder": c[1]} if isinstance(c, tuple) else {"words": [str(w) for w in c], "folder": None} for c in commands]
        if self.here:
            return {"engine": reader.load().commit, "site": None, "interface": reader.NEEDS, "answers": [_ask_here(c, timeout, tracing) for c in listed]}
        given = {"program": (Path(__file__).resolve().parent / "there.py").read_text(encoding="utf-8"), "remote": self.remote, "site": tools.site_name(required=False), "file": file, "commands": listed}
        try:
            r = subprocess.run([*ssh(), *SSH_OPTIONS, "--", self.alias, THERE], input=json.dumps(given) + "\n", capture_output=True, encoding="utf-8", errors="replace", timeout=timeout)
        except FileNotFoundError:
            raise Unreachable("This computer has no ssh. Install OpenSSH, and start the viewer again.") from None
        except subprocess.TimeoutExpired:
            raise Unreachable(f"{self.alias} did not answer within {timeout:.0f} s. It is asked again.") from None
        said = next((x for x in reversed(r.stdout.splitlines()) if x.startswith("{")), None)
        if said is None:
            raise Unreachable(self._why_not(r))
        return json.loads(said)

    def _why_not(self, r) -> str:
        last = (r.stderr.strip().splitlines() or ["it said nothing"])[-1].strip()
        if r.returncode == 255:
            return f"{self.alias} cannot be reached: {last.rstrip('.')}. Try “ssh {self.alias}” in a terminal: it must connect without asking anything."
        return f"{self.alias} answers, but cannot run what the viewer needs, Python 3: {last}"

    def sim(self, *words, timeout: float = 60, tracing: bool = False) -> dict:
        """The JSON answer of one command of `sim`; DataError with its words if there is none."""
        said = self.ask(list(words), timeout=timeout, tracing=tracing)
        return self.parsed(said, said["answers"][0])

    def parsed(self, said: dict, answer: dict | None) -> dict:
        """One of the answers as the object it is. The commands that steer answer in JSON also where they refuse."""
        if said["interface"] is None:
            raise engine.DataError(f"{self.alias} has no engine in {self.engine_folder} yet.")
        if said["interface"] < reader.NEEDS:
            raise engine.DataError(f"The engine of {self.alias} in {self.engine_folder} is older than this viewer needs.")
        try:
            return json.loads(answer["out"])
        except (ValueError, TypeError):
            words = (answer or {}).get("err", "").strip().splitlines() or ["the engine said nothing"]
            raise engine.DataError(words[-1]) from None

    @property
    def engine_folder(self) -> str:
        return f"~/{self.remote}/sionna-rt-weber" if self.remote else "~/sionna-rt-weber"


def _check(folder: str, form: re.Pattern, how: str) -> None:
    if not form.fullmatch(folder) or ".." in PurePosixPath(folder).parts:
        raise engine.BadRequest(f"{how}, and is written with letters, digits, and . _ - + @ only.")


def _ask_here(c: dict, timeout: float, tracing: bool) -> dict | None:
    if c["folder"] and not Path(c["folder"]).expanduser().is_dir():
        return None
    if tracing and (why := tools.tracer_problem()):
        raise engine.DataError(f"A run cannot be started here: {why}.")
    try:
        r = subprocess.run(tools.command(*c["words"], tracing=tracing), cwd=tools.site(required=False) or Path.home(), env=tools.site_environment(required=False), stdin=subprocess.DEVNULL,
                           capture_output=True, encoding="utf-8", errors="replace", timeout=timeout)
    except subprocess.TimeoutExpired:
        raise Unreachable(f"The engine did not answer within {timeout:.0f} s.") from None
    return {"code": r.returncode, "out": r.stdout, "err": r.stderr}


# ----------------------------------------------------------------------------------------------- the programs for it
def _of_git(name: str) -> str | None:
    """A program of Git for Windows, whose shell runs the engine's scripts; the bash that Windows itself has is another computer (WSL)."""
    git = shutil.which("git")
    found = [p / name for p in (Path(git).resolve().parents if git else ())] + [Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "Git" / name]
    return next((str(p) for p in found if p.is_file()), None)


def ssh() -> list[str]:
    """The ssh that the engine's scripts use too, so that both know the same names and keys."""
    return [(_of_git("usr/bin/ssh.exe") if os.name == "nt" else None) or "ssh"]


def bash() -> str:
    found = _of_git("bin/bash.exe") if os.name == "nt" else shutil.which("bash")
    if not found:
        raise engine.DataError("Copying to and from a server needs Git Bash (git-scm.com), which was not found." if os.name == "nt" else "Copying to and from a server needs bash.")
    return found


# ----------------------------------------------------------------------------------------------- which ones are in use
def kept() -> list[Computer]:
    """Those on which runs were started from this viewer, or whose runs somebody wanted to see."""
    try:
        told = json.loads(KEPT.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    out = []
    for x in told if isinstance(told, list) else []:
        try:
            out.append(Computer.of(x))
        except engine.BadRequest:
            pass
    return list(dict.fromkeys(out))


def engine_of(alias: str, project: str) -> str:
    """The folder of the engine on a server that holds a project: as it was chosen when runs were started there, else below the home."""
    root = project.rsplit("/", 1)[0]
    c = next((c for c in kept() if c.alias == alias and (root == c.projects or c.projects.startswith("~/") and root.endswith(c.projects[1:]))), Computer(alias))
    return c.engine_folder


def keep(computer: Computer, on: bool = True) -> None:
    """Remember a computer, or forget it. Nothing changes on the computer itself."""
    with _LOCK:
        others = [c for c in kept() if c != computer]
        KEPT.parent.mkdir(parents=True, exist_ok=True)
        new = KEPT.with_suffix(".new")
        new.write_text(json.dumps([c.told() for c in [*others, *([computer] if on else [])]], indent=1), encoding="utf-8")
        os.replace(new, KEPT)


# ----------------------------------------------------------------------------------------------- asked again and again
class Watch:
    """The last answer to a question that is asked in the background, never twice at the same time."""

    def __init__(self, question):
        self.question, self.lock = question, threading.Lock()
        self.answer, self.at, self.since, self.error, self.fails, self.tried, self.asking = None, None, -1e9, None, 0, -1e9, False      # at: when the answer came; since: when it was asked for

    def look(self, every_s: float) -> dict:
        """{answer, age_s, error, asking}, at once. The question is asked again if the last time is every_s ago; a computer that does not
        answer is left in peace for longer and longer, up to a minute."""
        with self.lock:
            wait = min(every_s * 2 ** self.fails, max(60, every_s))
            if not self.asking and time.monotonic() - self.tried > wait:
                self.asking = True
                threading.Thread(target=self._ask, daemon=True).start()
            return self._now()

    def _now(self) -> dict:
        return {"answer": self.answer, "age_s": None if self.at is None else time.monotonic() - self.at, "error": self.error, "asking": self.asking}

    def _ask(self) -> None:
        since = time.monotonic()
        try:
            self.put(self.question(), since)
        except Exception as e:  # noqa: BLE001 -- whatever it is, the page is to say it
            with self.lock:
                if since >= self.since:
                    self.error, self.fails = str(e) if isinstance(e, engine.DataError) else repr(e), self.fails + 1
        finally:
            with self.lock:
                self.asking, self.tried = False, time.monotonic()

    def put(self, answer, since: float | None = None) -> None:
        """An answer. since: when it was asked for. Answers may come in another order than their questions, and the one that was asked for last
        counts: it says what came of a pause or a stop, also if an older question is answered meanwhile."""
        with self.lock:
            since = time.monotonic() if since is None else since
            if since >= self.since:
                self.answer, self.at, self.since, self.error, self.fails = answer, time.monotonic(), since, None, 0

    def again(self) -> None:
        """Ask at the next look."""
        with self.lock:
            self.tried, self.fails = -1e9, 0
