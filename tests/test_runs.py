"""Runs from the page (runs.py, computers.py): what a page may name, the list of runs while servers are slow or away, starting, steering and
fetching, and who may do it. The engine is the real one; fake_ssh.py stands in for a server. What needs a graphics card, a run that
really starts, was tried by hand on one (docs/DEVELOPMENT.md)."""
from __future__ import annotations

import http.client
import json
import os
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

import computers
import engine
import newrun
import reader
import runs
import server
import tools
from conftest import STATIC
from test_bench import offered, site  # noqa: F401  (fixtures)

FAKE = Path(__file__).resolve().parent / "fake_ssh.py"
HOST = {"alias": "host", "projects": "~/p", "remote": "below"}


@pytest.fixture
def home(site, tmp_path, monkeypatch):
    """The home of the server, with an engine and a site below it, and settings of the viewer's own."""
    home = tmp_path / "home"
    for d in ("below/sionna-rt-weber/src/sionna/rt/sim/data", "below/mysite", "p"):
        (home / d).mkdir(parents=True)
    (home / "below/sionna-rt-weber/CODE_VERSION").write_text("abc1234\n")
    shutil.copy(reader.SIM / "data/exportspec.py", home / "below/sionna-rt-weber/src/sionna/rt/sim/data")
    for k, v in {"FAKE_SERVER": str(home), "RTV_ENGINE_HERE": str(reader.SIM.resolve()), "RT_PROJECTS": str(tmp_path / "here")}.items():
        monkeypatch.setenv(k, v)
    monkeypatch.setattr(computers, "ssh", lambda: [sys.executable, str(FAKE)])
    monkeypatch.setattr(computers, "KEPT", tmp_path / "settings/computers.json")
    monkeypatch.setattr(tools, "PYTHON", Path(sys.executable))
    for d in (runs._STATES, runs._CARDS, runs._TASKS):
        d.clear()
    return home


def calls(home):
    return [json.loads(f.read_text(encoding="utf-8")) for f in sorted((home / "calls").glob("*.json"))]


def put(folder: Path, name: str, status: str, state: str, **more):
    """A project as the engine's pipeline leaves it, with a run of one instant that was never finished."""
    run = folder / name / "runs/s" / name
    run.mkdir(parents=True)
    now = time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime())
    (folder / name / "STATUS").write_text(f"{status} 2026-12-22 10:00:00 +0000\n")
    (folder / name / "job.json").write_text(json.dumps({"name": name, "site": "s"}))
    (folder / name / "pipeline.json").write_text(json.dumps({"name": name, "site": "s", "site_root": None, "folder": ".", "cards": [1], "tries": 6, "started": f"then {name}", **more}))
    (run / "progress.json").write_text(json.dumps({"state": state, "stage": "launch", "done": 40, "total": 100, "unit": "ms", "elapsed_s": 9, "left_s": None, "updated": now, "bytes": 5e6, "warnings": [], "sessions": 1, "cards": [1]}))
    (run / "summary.log").write_text("one\ntwo\n")
    return folder / name


def ended(t: runs.Task, seconds=60) -> runs.Task:
    end = time.monotonic() + seconds
    while t.state == "running" and time.monotonic() < end:
        time.sleep(0.02)
    assert t.state != "running", t.told()
    return t


def heard(store, seconds=30, enough=lambda c: c["projects"] is not None or c["error"]):
    """The list, once every computer has been heard or has failed."""
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        told = runs.listing(store, True)
        if all(enough(c) for c in told["computers"]):
            return told
        time.sleep(0.05)
    raise AssertionError(told)


# ------------------------------------------------------------------------------------------- what a page may name
@pytest.mark.parametrize("told", [{"alias": "-oProxyCommand=x"}, {"alias": "a b"}, {"alias": "a;b"}, {"alias": ""}, {"projects": "~/p; rm -rf x"}, {"projects": "~/$(id)"}, {"projects": "p"}, {"projects": "~/a/../../b"}, {"projects": "~/-x"}, {"projects": ""},
                                  {"projects": "~/a b"}, {"projects": "~other/p"}, {"remote": "/etc"}, {"remote": "../x"}, {"remote": "a'b"}, {"remote": "`id`"}, {"remote": "a\nb"}, {"remote": "-x"}, {"projects": "~/p\n"[:-1] + "\nx"}])
def test_names_that_a_shell_could_take_for_more_are_refused(told):
    with pytest.raises(engine.BadRequest):
        computers.Computer.of({**HOST, **told})


def test_usual_names_are_taken():
    c = computers.Computer.of({"alias": "me@host-1.lab", "projects": " ~/rt_projects/ ", "remote": "~/try/v2.1/"})
    assert (c.alias, c.projects, c.remote, c.engine_folder) == ("me@host-1.lab", "~/rt_projects", "try/v2.1", "~/try/v2.1/sionna-rt-weber")
    assert computers.Computer.of({"here": True, "projects": "D:/my runs"}) == computers.Computer(None, "D:/my runs")


def test_an_export_on_a_server_finds_the_engine_that_made_the_run(home):
    computers.keep(computers.Computer.of(HOST))
    assert [computers.engine_of(*x) for x in (("host", "/home/me/p/run"), ("host", "~/p/run"), ("host", "/home/me/q/run"), ("other", "/home/me/p/run"))] == ["~/below/sionna-rt-weber"] * 2 + ["~/sionna-rt-weber"] * 2


def test_only_the_name_of_the_server_is_an_argument_of_ssh(home):
    """Everything else goes in as JSON, and the line that the server's shell sees is always the same."""
    c = computers.Computer.of(HOST)
    c.ask(["status", "~/p", "--json"], file={"path": "jobs/track/it's $(id).json", "text": "{}"})
    assert calls(home) == [[*computers.SSH_OPTIONS, "--", "host", computers.THERE]] and "BatchMode=yes" in computers.SSH_OPTIONS
    assert (home / "below/mysite/jobs/track/it's $(id).json").read_text() == "{}"


# ------------------------------------------------------------------------------------------- the list
def test_runs_of_every_computer_in_use(home, tmp_path):
    put(home / "p", "rests", "PAUSED", "paused"), put(home / "p", "broke", "FAILED run did not complete after 6 attempts", "failed")
    put(tmp_path / "mine", "halted", "STOPPED", "stopped")
    store = engine.Store((), 0.1)
    store.roots = [tmp_path / "mine"]
    computers.keep(computers.Computer.of(HOST))
    mine, there = heard(store)["computers"]
    assert mine["computer"]["here"] and [p["name"] for p in mine["projects"]] == ["halted"] and there["name"] == "host" and there["engine"] == "abc1234"
    by = {p["name"]: p for p in there["projects"]}
    assert {k: p["state"] for k, p in by.items()} == {"rests": "paused", "broke": "failed"} and by["rests"]["can"] == ["resume"] and by["rests"]["progress"]["share"] == 0.4 and by["rests"]["summary"] == ["one", "two"]
    assert not any(p["fetch"] or p["here"] for p in by.values())
    look = runs.listing(store, False)                                         # who may only look: this computer, and nothing to do
    assert [c["name"] for c in look["computers"]] == ["this computer"] and look["computers"][0]["projects"][0]["can"] == [] and look["tasks"] == []
    computers.keep(computers.Computer.of(HOST), on=False)
    assert len(runs.listing(store, True)["computers"]) == 1 and (home / "p/rests/STATUS").exists()


def test_a_server_that_does_not_answer_holds_nobody_up(home, tmp_path):
    store = engine.Store((), 0.1)
    store.roots = [tmp_path]
    for alias in ("slow", "away", "bare", "host"):
        computers.keep(computers.Computer.of({**HOST, "alias": alias}))
    took = []
    for _ in range(20):
        t0 = time.monotonic()
        runs.listing(store, True)
        took.append(time.monotonic() - t0)
        time.sleep(0.02)
    assert max(took) < 0.5
    by = {c["name"]: c for c in heard(store)["computers"]}
    assert "cannot be reached: ssh: connect to host away port 22: Connection timed out" in by["away"]["error"] and "Try “ssh away” in a terminal" in by["away"]["error"]
    assert "Python 3" in by["bare"]["error"] and by["host"]["projects"] == by["slow"]["projects"] == []
    w = runs._STATES[computers.Computer.of({**HOST, "alias": "away"})]
    for fails, waits in ((1, 10), (2, 20), (6, 60)):                           # it is asked less and less often
        w.fails, w.tried = fails, time.monotonic() - waits + 1
        assert not w.look(5)["asking"]
    asked = sum("slow" in x for x in calls(home))
    assert asked == 1, "one question at a time"


def test_what_was_heard_before_stays_while_a_server_is_away():
    told = iter([{"projects": [1]}])
    w = computers.Watch(lambda: next(told))
    w._ask(), w._ask()
    assert w.answer == {"projects": [1]} and w.error
    since = time.monotonic()
    w.put({"projects": [2]})
    w.put({"projects": ["asked before"]}, since - 1)
    assert w.answer == {"projects": [2]} and not w.error


def test_the_question_that_was_asked_last_counts():
    """A look in the background begins, somebody pauses the run, the look ends, and then the pause is answered: the list shows the pause."""
    slow, go = threading.Event(), threading.Event()

    def look():
        slow.set(), go.wait(10)
        return "before the pause"
    w = computers.Watch(look)
    w.look(0)
    assert slow.wait(10)
    asked = time.monotonic()                                                   # the pause, while the look is under way
    go.set()
    while w.asking:
        time.sleep(0.01)
    assert w.answer == "before the pause"
    w.put("paused", asked)
    assert w.answer == "paused" and w.look(1e9)["age_s"] < 1

    def fails():
        raise engine.DataError("away")
    w.question, late = fails, time.monotonic() + 1e3
    w.put("stopped", late)                                                     # and a look that began before it and fails says nothing against it
    w._ask()
    assert w.answer == "stopped" and not w.error


def test_without_a_site_runs_elsewhere_are_followed_all_the_same(home, tmp_path, monkeypatch):
    """A viewer that only looks after runs on a server. What takes a site says that there is none."""
    folder = str(put(home / "p", "rests", "PAUSED", "paused").resolve())
    monkeypatch.setenv("RTV_SITE", str(tmp_path / "no site"))
    monkeypatch.delenv("RT_PROJECTS")
    c = computers.Computer.of(HOST)
    assert [p["name"] for p in runs._heard(c, c.ask(runs._status(c)))["projects"]] == ["rests"] and runs.doctor(c, folder)["verdict"] == "ATTENTION"
    assert "nothing is running" in runs.steer(c, folder, "pause")["says"]
    told = newrun.options(engine.Store((), 0.1))
    assert set(told) == {"problem", "servers"} and "no site folder" in told["problem"] and told["servers"]["fetched_to"].endswith("rt_projects")
    asked = len(calls(home))
    for start in (lambda: runs.prepare(c), lambda: runs.start("jobs/track/x.json", c, [0])):
        with pytest.raises(engine.DataError, match="no site folder"):
            start()
    assert len(calls(home)) == asked


def test_a_server_without_an_engine_has_no_runs_yet(home):
    c = computers.Computer.of({**HOST, "remote": ""})
    assert runs._heard(c, c.ask(runs._status(c))) == {"engine": None, "projects": []} and runs._cards(c) == {"engine": None, "ready": False, "cards": None}
    with pytest.raises(engine.DataError, match="no engine in ~/sionna-rt-weber yet"):
        c.sim("cards")
    old = home / "below/sionna-rt-weber/src/sionna/rt/sim/data/exportspec.py"
    old.write_text("INTERFACE = 4\n")
    assert runs._cards(computers.Computer.of(HOST))["ready"] is False


# ------------------------------------------------------------------------------------------- steering
def test_only_runs_that_the_computer_told_of_can_be_steered(home):
    c = computers.Computer.of(HOST)
    folder = str(put(home / "p", "rests", "PAUSED", "paused").resolve())
    said = runs.steer(c, folder, "pause")
    assert said["ok"] is False and said["code"] == 1 and "nothing is running" in said["says"]
    for bad in (str(home), str(home / "p"), "-x", folder + "/..", ""):
        with pytest.raises(engine.NotFound):
            runs.steer(c, bad, "stop")
        with pytest.raises(engine.NotFound):
            runs.doctor(c, bad)
    with pytest.raises(engine.BadRequest):
        runs.steer(c, folder, "discard")
    assert runs.doctor(c, folder)["verdict"] == "ATTENTION"


# ------------------------------------------------------------------------------------------- starting
@pytest.fixture
def job(site, offered):
    told = {**offered["tracked"], "name": "from_page", "window": {"start_ms": 0, "stop_ms": 100}}
    told["world"]["id"] = "w"
    rel = "jobs/track/from_page.json"
    (site / rel).unlink(missing_ok=True)
    assert newrun.save(told)["job"] == rel
    yield rel
    (site / rel).unlink()


def test_a_start_here_that_the_doctor_refuses_writes_nothing(home, job, tmp_path):
    t = ended(runs.start(job, computers.Computer(None, str(tmp_path / "none")), [61]))
    assert t.state == "failed" and [s["what"] for s in t.steps] == ["Ask the doctor, and start"] and "61" in t.steps[0]["says"] and t.doctor["verdict"] == "FAILED" and not t.anyway
    assert not (tmp_path / "none").exists() and not computers.kept()


SCRIPT = """echo "to $1, below ${REMOTE:-.}, from $(basename "$PWD")"
%s
"""


@pytest.mark.parametrize("end, failed", [("echo synced engine", 4), ("echo 'a run is at work with engine old'; exit 3", 2), ("echo 'no space left'; exit 1", 2)])
def test_the_steps_on_a_server(site, home, job, tmp_path, monkeypatch, end, failed):
    (tmp_path / "sync_server.sh").write_text(SCRIPT % end)
    for part in (".rtsite", "channels", "modeling/s/v1"):                      # what the script would have brought
        (shutil.copytree if (site / part).is_dir() else shutil.copy)(site / part, home / "below/mysite" / part)
    monkeypatch.setattr(runs, "_script", lambda name: (tmp_path / name).as_posix())
    t = ended(runs.start(job, computers.Computer.of(HOST), [61]))
    assert [s["what"] for s in t.steps] == ["Reach host", "Copy the engine and the site", "Copy the job", "Ask the doctor, and start"][:failed] and t.state == "failed"
    assert [s["state"] for s in t.steps] == ["done"] * (failed - 1) + ["failed"]
    there = home / "below/mysite" / job
    if failed == 4:                                                           # the doctor of the server looked at the job that was copied, and there is no such card
        assert json.loads(there.read_text()) == {**json.loads((site / job).read_text()), "server_alias": "host"} and t.doctor["name"] == "from_page" and t.steps[1]["says"] == "synced engine"
    else:
        assert not there.exists() and t.steps[1]["says"].startswith("to host, below below, from site") and t.steps[1]["do"] and ("at work" in t.steps[1]["says"]) == ("Wait until" in t.steps[1]["do"])
    assert computers.kept() == [computers.Computer.of(HOST)]                    # its runs are in the list from now on


def test_a_start_against_the_doctors_advice_is_offered_and_asked_for(home, job, tmp_path, monkeypatch):
    """Where the doctor advises to wait. What it calls FAILED is never offered."""
    asked, c = [], computers.Computer(None, str(tmp_path / "none"))

    def sim(self, *words, **how):
        asked.append(words)
        ok = "--anyway" in words
        return {"ok": ok, "code": 0 if ok else 1, "says": "started" if ok else "too little memory is free. Wait.", "project": "p", "doctor": {"verdict": verdict, "points": []}}
    monkeypatch.setattr(computers.Computer, "sim", sim)
    for verdict, offered_ in (("FAILED", False), ("ATTENTION", True)):
        t = ended(runs.start(job, c, [0, 1]))
        assert t.state == "failed" and t.anyway is offered_ and t.steps[0]["says"].startswith("too little")
    assert ended(runs.start(job, c, [0, 1], anyway=True)).state == "done" and computers.kept() == [c]
    assert "--anyway" not in asked[0] and asked[-1] == ("start", job, "--gpu", "0,1", f"--projects={tmp_path / 'none'}", "--json", "--anyway")


def test_a_server_that_cannot_be_reached_ends_a_start_at_once(home, job):
    t = ended(runs.start(job, computers.Computer.of({**HOST, "alias": "away"}), [0]))
    assert t.state == "failed" and len(t.steps) == 1 and "terminal" in t.steps[0]["says"] and not computers.kept()


def test_a_start_is_not_made_twice_and_copying_can_be_given_up(home, job, tmp_path, monkeypatch):
    (tmp_path / "sync_server.sh").write_text("echo begun; sleep 60; echo done")
    monkeypatch.setattr(runs, "_script", lambda name: (tmp_path / name).as_posix())
    t = runs.start(job, computers.Computer.of(HOST), [0])
    assert runs.start(job, computers.Computer.of(HOST), [0]) is t
    end = time.monotonic() + 20
    while not (len(t.steps) == 2 and t.steps[1]["says"] == "begun") and time.monotonic() < end:
        time.sleep(0.02)
    assert t.told()["can_cancel"]
    t.cancel()
    assert ended(t, 10).state == "failed" and t.steps[-1]["says"] == "Cancelled." and not (home / "below/mysite/jobs").exists()


@pytest.mark.parametrize("when", ["before it starts", "while it starts"])
def test_giving_up_at_the_wrong_moment_leaves_nothing_at_work(home, tmp_path, monkeypatch, when):
    """Cancel is pressed after the last look at it, and before the script is known as the one to end."""
    ready, go, real = threading.Event(), threading.Event(), runs.processtree.start
    (tmp_path / "long.sh").write_text("echo begun; sleep 60; echo done")

    def slow(*words, **how):
        if when == "while it starts":
            ready.set()
            time.sleep(0.5)
        return real(*words, **how)
    monkeypatch.setattr(runs.processtree, "start", slow)

    def work(t):
        with t.step("Copy") as s:
            if when == "before it starts":
                ready.set(), go.wait(10)
            if t.run(s, [computers.bash(), (tmp_path / "long.sh").as_posix()], {})[0]:
                raise engine.DataError("it ended early")
    t = runs.Task("fetch", "x", computers.Computer.of(HOST), work)
    assert ready.wait(10)
    t.cancel(), go.set()
    assert ended(t, 15).state == "failed" and t.steps[-1]["says"] == "Cancelled."


# ------------------------------------------------------------------------------------------- fetching
@pytest.mark.parametrize("said, code, verdict, taken", [
    ("SOUND  project ready", 0, "SOUND", True), ("ATTENTION  project ready", 2, "ATTENTION", True), ("a warning of some library\nSOUND  project ready", 0, "SOUND", True), ("SOUND  project ready\n" + "  ok  a line\n" * 300, 0, "SOUND", True),
    ("FAILED  project ready", 1, "FAILED", True),                               # as it was there: whoever fetches it wants to see why
    ("FAILED  project ready", 1, "SOUND", False), ("Traceback (most recent call last):\nKeyError: 'x'", 1, "SOUND", False), ("no Python with NumPy found: set PY", 1, "SOUND", False),
    ("Traceback (most recent call last):\nKeyError: 'x'", 1, "FAILED", False), ("SOUND  project ready", 137, "SOUND", False), ("", 0, "SOUND", False)])
def test_only_a_copy_that_the_doctor_has_looked_at_takes_its_place(home, tmp_path, monkeypatch, said, code, verdict, taken):
    (tmp_path / "said.txt").write_text(said, newline="\n")
    (tmp_path / "fetch_project.sh").write_text(f'mkdir -p "$RT_PROJECTS/ready"; echo x > "$RT_PROJECTS/ready/STATUS"; echo "fetched to $RT_PROJECTS/ready"; cat "{(tmp_path / "said.txt").as_posix()}"; exit {code}', newline="\n")
    monkeypatch.setattr(runs, "_script", lambda name: (tmp_path / name).as_posix())
    monkeypatch.setattr(runs, "_known", lambda c, folder: {"name": "ready", "folder": folder, "state": "done", "verdict": verdict, "bytes": 10})
    t, place = ended(runs.fetch(computers.Computer.of(HOST), "/home/me/p/ready")), tmp_path / "here/ready"
    assert (t.state, place.exists(), [d.name for d in (tmp_path / "here").iterdir()]) == (("done", True, ["ready"]) if taken else ("failed", False, [])), t.told()
    assert said.split("\n")[-1].strip() in t.steps[-1]["says"] or taken


@pytest.fixture
def finished(home, tmp_path, monkeypatch):
    """A finished project on the server, and an ssh for the engine's script that goes there."""
    if not (STATIC / ".rtviewer").exists():
        pytest.skip("no finished project")
    folder = home / "p/ready"
    shutil.copytree(STATIC, folder)
    (folder / "STATUS").write_text("DONE SOUND (see DOCTOR.md) 2026-12-22 10:00:00 +0000\n")
    (folder / "pipeline.json").write_text(json.dumps({"name": "ready", "site": "campus_pku", "started": "at ten", "cards": [0]}))
    shim = tmp_path / "bin"
    shim.mkdir()
    (shim / "ssh").write_text(f'#!/usr/bin/env bash\nexec "{Path(sys.executable).as_posix()}" "{FAKE.as_posix()}" --shell "{Path(computers.bash()).as_posix()}" "$@"\n', newline="\n")
    (shim / "ssh").chmod(0o755)
    monkeypatch.setenv("PATH", f"{shim}{os.pathsep}{os.environ['PATH']}")
    return str(folder.resolve()).replace("\\", "/") if os.name != "nt" else str(folder.resolve())


@pytest.mark.skipif(os.name == "nt", reason="the paths of this server are those of Windows, which the check refuses; tried by hand from Windows to Linux")
def test_a_finished_project_is_fetched_whole(finished, tmp_path):
    c, store = computers.Computer.of(HOST), engine.Store((), 0.1)
    t = ended(runs.fetch(c, finished), 120)
    assert t.state == "done", [s["says"] for s in t.steps]
    assert t.result == str((tmp_path / "here/ready").resolve()) and [p.name for p in (tmp_path / "here").iterdir()] == ["ready"]
    store.roots = [tmp_path / "here"]
    computers.keep(c)
    store.open_roots()
    mine, there = heard(store)["computers"]
    assert mine["projects"] == [] and there["projects"][0]["here"] == t.result and there["projects"][0]["open"]           # told once, and it can be opened
    again = ended(runs.fetch(c, finished))
    assert again.state == "failed" and "already" in again.steps[0]["says"]                                                   # nothing here is ever written over


def test_fetching_takes_the_place_of_nothing(home, tmp_path):
    (tmp_path / "here/x").mkdir(parents=True)
    with pytest.raises(engine.DataError, match="already"):
        runs._room_for(tmp_path / "here/x", 10)
    with pytest.raises(engine.DataError, match="this disk has"):
        runs._room_for(tmp_path / "here/y", 10 ** 18)
    put(home / "p", "rests", "PAUSED", "paused")
    with pytest.raises(engine.BadRequest, match="Only a finished"):
        runs.fetch(computers.Computer.of(HOST), str((home / "p/rests").resolve()))


# ------------------------------------------------------------------------------------------- who may do it
ACTIONS = ["doctor", "cards", "start", "prepare", "cancel", "pause", "resume", "stop", "fetch", "keep"]


@pytest.fixture
def ask(home, tmp_path, monkeypatch):
    """ask(path, body, headers, open to others): (status, answer) of a viewer; `open` ones are read only."""
    store = engine.Store((), 0.1)
    store.roots = [tmp_path / "mine"]
    put(tmp_path / "mine", "halted", "STOPPED", "stopped")
    made = {}

    def viewer(shared: bool, **how):
        httpd = server.make_server(store, "127.0.0.1", 0, **how)
        if shared:
            httpd.RequestHandlerClass.bind_host = "0.0.0.0"
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        return httpd

    def go(path, body=None, headers=None, shared=False, roots=None, **how):
        store.roots = [tmp_path / "mine"] if roots is None else roots
        key = (shared, *sorted(how.items()))
        httpd = made[key] = made.get(key) or viewer(shared, **how)
        port = go.ports[key] = httpd.server_address[1]
        c = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
        c.request("GET" if body is None else "POST", path, body=None if body is None else json.dumps(body), headers={"Host": f"localhost:{port}", **({} if body is None else {"Content-Type": "application/json"}), **(headers or {})})
        r = c.getresponse()
        return r.status, json.loads(r.read())
    go.ports = {}
    yield go
    for h in made.values():
        h.shutdown(), h.server_close()


@pytest.mark.parametrize("what", ACTIONS)
def test_starting_and_steering_need_the_right_to_write(ask, home, what):
    body = {"computer": HOST, "job": "jobs/track/x.json", "folder": "/x", "id": "x"}
    status, said = ask(f"/api/sim/{what}", body, shared=True)
    assert status == 403 and "read only" in said["error"]
    status, said = ask(f"/api/sim/{what}", body, {"Origin": "http://evil.example"})
    assert status == 403 and "cross-origin" in said["error"]
    status, _ = ask(f"/api/sim/{what}", body, {"Content-Type": "text/plain"})             # what a form of another page can send without asking
    assert status == 415
    status, _ = ask(f"/api/sim/{what}", body, shared=True, key="k" * 20)
    assert status == 401
    assert calls(home) == [] and not computers.kept(), "nothing was asked of a server"


def test_who_may_only_look_sees_this_computer_only(ask, home, tmp_path):
    computers.keep(computers.Computer.of(HOST))
    end = time.monotonic() + 20
    while (told := ask("/api/sim/runs", shared=True)[1]["computers"])[0]["projects"] is None and time.monotonic() < end:
        time.sleep(0.05)
    assert len(told) == 1 and told[0]["projects"][0]["name"] == "halted" and told[0]["projects"][0]["can"] == []
    mine, folder = told[0]["computer"], told[0]["projects"][0]["folder"]
    assert ask("/api/sim/doctor", {"computer": mine, "folder": folder}, shared=True)[0] == 403           # it reads every file, for minutes
    assert ask("/api/sim/doctor", {"computer": mine, "folder": folder})[1]["verdict"] and "/api/sim/doctor" in server.COSTLY
    assert calls(home) == []


def test_a_viewer_that_others_reach_shows_only_what_it_was_started_for(ask, home, tmp_path, monkeypatch):
    """Started for single projects, it names no run of the folders that the owner uses otherwise, with a key or without."""
    for k in ("HOME", "USERPROFILE"):
        monkeypatch.setenv(k, str(tmp_path / "me"))
    folder = put(tmp_path / "me/rt_projects", "private", "STOPPED", "stopped")
    usual, other = computers.Computer(None), computers.Computer(None, str(tmp_path / "mine"))
    computers.keep(usual), computers.keep(other)                                # runs were started there from this computer's own page
    monkeypatch.setattr(server.projects, "recent", lambda: [str(tmp_path / "me/secret")])
    for how in ({}, {"key": "k" * 20}):
        ask("/api/sim/runs", shared=True, roots=[], **how)                      # only so that its port is known, which names the cookie
        cookie = {"Cookie": f"rtv_key_{ask.ports[(True, *sorted(how.items()))]}={'k' * 20}"} if how else {}
        asked = lambda path, body=None: ask(path, body, cookie, shared=True, roots=[], **how)
        assert asked("/api/sim/runs") == (200, {"computers": [], "tasks": []}) and asked("/api/projects")[1]["recent"] == []
        status, said = asked("/api/sim/doctor", {"computer": usual.told(), "folder": str(folder)})
        assert status == 403 and ("--projects-root" if how else "read only") in said["error"]
    offered_, own = (ask("/api/new/options", shared=shared, roots=[])[1] for shared in (True, False))        # no names of computers, folders and jobs for who may only look
    assert offered_["names"] == offered_["servers"]["names"] == [] and offered_["servers"]["here"] == offered_["servers"]["fetched_to"] == "" and own["servers"]["fetched_to"]
    assert len(ask("/api/sim/runs", roots=[])[1]["computers"]) == 2 and ask("/api/projects", roots=[])[1]["recent"]         # on this computer nothing has changed


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
@pytest.mark.parametrize("how, checks", [("", 10), ("--read-only", 1), ("--no-site", 2)], ids=["all", "read only", "no site"])
def test_the_steps_in_a_browser(home, tmp_path, monkeypatch, how, checks):
    """What the page makes of all this (runs_check.mjs), with a run that looks as if it were at work: its lock is held here."""
    going, ready = put(home / "p", "going", "RUNNING", "running"), put(home / "p", "ready", "DONE SOUND", "done")
    put(home / "p", "rests", "PAUSED", "paused")
    (ready / ".rtviewer").write_text(json.dumps({"rtviewer": 1, "name": "ready", "runs": ["runs"], "default_run": "s/ready"}))
    run = ready / "runs/s/ready/run.json"
    run.write_text(json.dumps({"complete": True, "name": "ready"}))
    file = going / "runs/s/going/progress.json"
    file.write_text(json.dumps({**json.loads(file.read_text()), "updated": time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime(time.time() - 610))}))
    computers.keep(computers.Computer.of(HOST)), computers.keep(computers.Computer.of({**HOST, "alias": "away"}))
    (tmp_path / "sync_server.sh").write_text("echo begun; sleep 100")
    monkeypatch.setattr(runs, "_script", lambda name: (tmp_path / name).as_posix())
    if how == "--no-site":
        monkeypatch.setenv("RTV_SITE", str(tmp_path / "no site"))
    put(tmp_path / "mine", "halted", "STOPPED", "stopped")
    store = engine.Store((), 0.1)
    if not (STATIC / ".rtviewer").exists():
        pytest.skip("the page needs an open project")
    store.open_project(STATIC)
    store.roots = [tmp_path / "mine"]
    httpd = server.make_server(store, "127.0.0.1", 0)
    if how == "--read-only":
        httpd.RequestHandlerClass.bind_host = "0.0.0.0"
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    writing = reader.load().module("exportlock").writing
    try:
        with writing(going, "pipeline.lock", tidy=False), writing(going / "runs/s/going", "run.lock"):
            r = subprocess.run([shutil.which("node"), str(FAKE.with_name("runs_check.mjs")), f"http://localhost:{httpd.server_address[1]}/", *([how] if how else [])], capture_output=True, text=True, encoding="utf-8", timeout=170)
    finally:
        httpd.shutdown(), httpd.server_close()
    if r.returncode == 2:
        pytest.skip(r.stderr.strip()[-200:])
    found = [json.loads(line) for line in r.stdout.splitlines()]
    assert r.returncode == 0 and len(found) == checks, "\n".join([*(json.dumps(x, ensure_ascii=False) for x in found if not x["ok"]), r.stderr])
