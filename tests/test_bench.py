"""The Simulation page: what the site offers and what a job means (newrun.py), the draft and its job file (draft.js), the
movement between two sent moments (motion.js), one tried instant (trial.py, with fake_trial.py in place of the GPU) and the runs
under way (progress.py)."""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import time
from pathlib import Path

import numpy as np
import pytest

import engine
import newrun
import progress
import tools
import track
import trial
from conftest import BASE_RUN, PROJECT, TRACKED

pytestmark = pytest.mark.skipif(not (TRACKED / ".rtviewer").exists(), reason="no pilot track run")
SRC = TRACKED / "runs/campus_pku/pilot_8s"
JS = Path(__file__).resolve().parents[1] / "static" / "js"
NODE = shutil.which("node")
needs_node = pytest.mark.skipif(NODE is None, reason="node not installed")


def run_js(module: str, body: str, given=None):
    src = f"import * as M from '{(JS / module).as_uri()}';\nlet s = ''; for await (const c of process.stdin) s += c;\nconst given = JSON.parse(s);\n" \
          f"globalThis.sessionStorage = {{ v: {{}}, getItem(k) {{ return this.v[k] ?? null; }}, setItem(k, x) {{ this.v[k] = x; }} }};\n" \
          f"console.log(JSON.stringify((() => {{ {body} }})()));\n"
    r = subprocess.run([NODE, "--input-type=module", "-e", src], input=json.dumps(given), capture_output=True, text=True, encoding="utf-8", timeout=60)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


@pytest.fixture(scope="module")
def site(tmp_path_factory):
    """A site with one world, two stations and one users file."""
    d = tmp_path_factory.mktemp("bench") / "site"
    (d / "modeling/s/v1/rt/simple").mkdir(parents=True)
    (d / "channels/s/worlds/w").mkdir(parents=True)
    shutil.copytree(SRC / "world", d / "channels/s/worlds/w/data")
    agents = d / "channels/s/worlds/w/data/agents.json"
    agents.write_text(json.dumps({**json.loads(agents.read_text(encoding="utf-8")), "scene_version": "v1"}), encoding="utf-8")
    shutil.copy(SRC / "scene/scene.xml", d / "modeling/s/v1/rt/simple/s.xml")
    for f in list((SRC / "scene").glob("*.ply"))[:2]:
        shutil.copy(f, d / "modeling/s/v1/rt/simple")
    (d / ".rtsite").write_text(json.dumps({"site": "s", "name": "mysite", "scene": {"version": "v1"}}))
    stations = [{"name": n, "position": [x, 0, 10], "orientation": [0, 0.2, 0]} for n, x in (("A", 0), ("B", 50))]
    probes = [{"id": i, "ue": i, "ue_seed": i, "station": s, "position": [i, 5, 1.5]} for i in range(4) for s in ("A", "B")]
    (d / "channels/s/links_v1.json").write_text(json.dumps({"base_stations": stations, "links": len(probes), "probes": probes}))
    old = os.environ.get("RTV_SITE")
    os.environ["RTV_SITE"] = str(d)
    yield d
    os.environ.pop("RTV_SITE") if old is None else os.environ.__setitem__("RTV_SITE", old)


@pytest.fixture(scope="module")
def offered(site):
    return newrun.options(engine.Store((), 0.1))


# ------------------------------------------------------------------------------------------- the site and a job
def test_what_the_site_offers(site, offered):
    assert [w["id"] for w in offered["worlds"]] == ["w"] and len(offered["worlds"][0]["users"]) == 16
    assert [s["name"] for s in offered["station_list"]] == ["A", "B"] and offered["interface"] >= 4
    assert {f["path"] for f in offered["fields"]} >= {"discovery_ms", "solve_ms", "pass1.max_depth", "foliage.model", "stations", "points"}
    assert all({"path", "kind", "for", "default", "what", "good", "expert"} <= set(f) for f in offered["fields"])
    m = offered["meshes"]
    assert len(m) == 2 and m[0]["url"].startswith("/api/new/mesh?")


def test_only_meshes_the_engine_named_are_served(site, offered):
    folder = Path(offered["scene_folder"]).resolve()
    f = next(folder.glob("*.ply"))
    assert newrun.mesh(str(folder), f.name) == f
    for bad in ((str(folder.parent), f.name), (str(folder), "../" + f.name), (str(folder), "s.xml"), (str(site), ".rtsite")):
        with pytest.raises(engine.NotFound):
            newrun.mesh(*bad)
    with pytest.raises(engine.NotFound):
        newrun.crowns(str(site))


def test_the_map_shows_the_crowns_the_engine_takes(site, offered):
    folder = Path(offered["scene_folder"]).resolve()
    assert newrun.crowns(str(folder)) == []
    crown = {"center": [1, 2, 9], "radii": [3, 3, 4]}
    (folder.parent / "crowns.json").write_text(json.dumps({"trees": [{"crown": crown}, {"crown": crown}]}))
    assert newrun.crowns(str(folder)) == [[1, 2, 9, 3, 3, 4]] * 2
    (site / "mine.json").write_text(json.dumps({"trees": [{"crown": crown, "radio": True}, {"crown": crown, "radio": False}]}))
    assert len(newrun.crowns(str(folder), "mine.json")) == 1
    (site.parent / "outside.json").write_text('{"trees": []}')
    assert newrun.crowns(str(folder), "none.json") == []
    with pytest.raises(engine.BadRequest, match="outside the site"):
        newrun.crowns(str(folder), "../outside.json")


def link_folder(link: Path, target: Path):
    """A link to a folder; on Windows a junction, which needs no rights."""
    if os.name == "nt":
        import _winapi
        _winapi.CreateJunction(str(target), str(link))
    else:
        link.symlink_to(target, target_is_directory=True)


@pytest.fixture(scope="module")
def outside(site):
    """A valid scene beside the site, reachable from inside it through a link."""
    d = site.parent / "outside"
    shutil.copytree(site / "modeling/s/v1", d)
    link_folder(site / "modeling/s/linked", d)
    link_folder(site / "channels/s/worlds/linked", site / "channels/s/worlds/w")          # stays inside: allowed
    return d


@pytest.mark.parametrize("named", [
    {"scene": {"file": "OUTSIDE/rt/simple/s.xml"}}, {"scene": {"file": "../outside/rt/simple/s.xml"}}, {"scene": {"version": "linked"}},
    {"scene": {"version": "../../../outside"}}, {"scene": {"version": "v1", "rt_dir": "../../../../outside/rt"}}, {"site": "../.."},
    {"world": {"id": "../../../../../outside"}}, {"stations_file": "OUTSIDE/stations.json"}, {"foliage": {"crowns": "../outside/crowns.json"}}, {"probes": "../probes.json"}])
def test_the_page_names_no_file_outside_the_site(site, offered, outside, named):
    """Neither by a path nor through a link; nothing of such a job is opened, saved, tried or served afterwards."""
    fill = lambda v: {k: fill(x) for k, x in v.items()} if isinstance(v, dict) else v.replace("OUTSIDE", outside.as_posix())
    job, known = {**offered["tracked"], "name": "far", "world": {"id": "w"}, **fill(named)}, set(newrun._FOLDERS)
    for ask in (lambda: newrun.describe(job), lambda: newrun.save(engine.Store((), 0.1), job, {}), lambda: newrun.checked(job)):
        with pytest.raises(engine.BadRequest, match="outside the site"):
            ask()
    assert newrun._FOLDERS == known and not (site / "jobs/track/far.json").exists()


def test_scenes_of_the_site_and_of_sionna_may_be_named(site, outside, monkeypatch, tmp_path):
    monkeypatch.setattr(newrun, "_own_scenes", lambda: tmp_path)
    (tmp_path / "street").mkdir()
    for job in ({"scene": {"file": "street"}}, {"scene": {"file": "modeling/s/v1/rt/simple/s.xml"}}, {"scene": {"version": "v1"}, "world": {"id": "linked"}}):
        assert newrun.checked(job) is job
    with pytest.raises(engine.BadRequest, match="object"):
        newrun.checked(["no", "job"])


def test_a_scene_is_served_only_once_its_job_is_right(site, offered):
    shutil.copytree(site / "modeling/s/v1", site / "modeling/s/v2")
    folder = str((site / "modeling/s/v2/rt/simple").resolve())
    job = {**offered["static"], "name": "new", "scene": {"version": "v2"}, "points": [[1, 2, 1.5]], "probes": None}
    bad = newrun.describe({**job, "points": "here"})
    assert bad["problems"] and bad["meshes"] == [] and bad["scene_folder"] is None
    with pytest.raises(engine.NotFound):
        newrun.crowns(folder)
    good = newrun.describe(job)
    assert not good["problems"] and len(good["meshes"]) == 2 and newrun.crowns(folder) is not None


def test_a_job_is_described_saved_and_refused(site, offered):
    job = {**offered["tracked"], "name": "mine", "discovery_ms": 40, "solve_ms": 2}
    job["world"]["id"] = "w"
    d = newrun.describe(job)
    assert not d["problems"], d["problems"]
    assert d["job"]["preview_ms"] % d["job"]["diffuse_discovery_ms"] == 0 and len(d["advice"]) == 1 and d["estimate"]["seconds"] > 60
    assert d["links"] == 32 and [s["name"] for s in d["stations"]] == ["A", "B"] and len(d["meshes"]) == 2
    r = newrun.save(engine.Store((), 0.1), job, {"alias": "host", "projects": "/data/p", "gpu": 1})
    assert json.loads(Path(r["path"]).read_text(encoding="utf-8"))["solve_ms"] == 2
    assert "sionna-rt-weber/scripts/pipeline.sh jobs/track/mine.json /data/p 1" in r["commands"] and "ssh host" in r["commands"] and "summary.log" in r["commands"]
    with pytest.raises(engine.BadRequest, match="exists"):
        newrun.save(engine.Store((), 0.1), job, {})
    assert "divide" in " ".join(newrun.describe({**job, "solve_ms": 3})["problems"])


# ------------------------------------------------------------------------------------------- the draft
@needs_node
def test_the_job_names_only_what_differs(offered):
    out = run_js("draft.js", """
        const d = new M.Draft(given, 'tracked', {name: ' run_1 '}), jobs = {plain: d.job()};
        d.station('B').position = [60, 1, 10]; jobs.moved = d.job();
        d.station('B').azimuth_deg = 45; d.station('A').on = false; jobs.turned = d.job();
        const x = d.addStation([5, 6, 12]); jobs.added = d.job(); d.resetStation(d.station('B')); d.removeStation('B'); d.removeStation(x.name); d.station('A').on = true; jobs.back = d.job();
        d.users.delete(3); d.window = [500, 1500]; jobs.users = d.job(); d.users.clear(); jobs.missing = d.missing();
        return jobs;""", offered)
    assert out["plain"]["name"] == "run_1" and "stations" not in out["plain"] and "ues" not in out["plain"]
    assert out["moved"]["stations"] == ["A", {"name": "B", "position": [60, 1, 10]}]
    assert out["turned"]["stations"] == [{"name": "B", "position": [60, 1, 10], "azimuth_deg": 45}]
    assert out["added"]["stations"][1] == {"name": "X1", "position": [5, 6, 12], "azimuth_deg": 0, "downtilt_deg": 10}
    assert "stations" not in out["back"]                                      # a station of the layout is reset, never removed
    assert out["users"]["ues"] == [u for u in range(16) if u != 3] and out["users"]["window"] == {"start_ms": 500, "stop_ms": 1500}
    assert "user" in out["missing"]
    for j in (out["moved"], out["added"], out["users"]):
        assert not newrun.describe(j)["problems"]


@needs_node
def test_a_still_scene_has_an_empty_world(offered):
    """The page asks a draft for its world whatever its kind; for a still scene that must not fail."""
    assert run_js("draft.js", "const w = new M.Draft(given, 'static', {name: 's'}).world; return [w.id, w.users, w.duration_ms]", offered) == ["", [], 0]
    assert run_js("draft.js", "return new M.Draft(given, 'tracked', {name: 's'}).world.id", offered) == "w"


@needs_node
def test_a_still_scene_takes_a_file_or_placed_users(offered):
    out = run_js("draft.js", """
        const d = new M.Draft(given, 'static', {name: 's'}), jobs = {file: d.job()};
        d.every = 2; jobs.half = d.job(); d.points = []; jobs.none = d.missing(); d.points.push([1, 2, 1.5], [3, 4, 1.5]); jobs.placed = d.job(); return jobs;""", offered)
    assert out["file"]["probes"] == "channels/s/links_v1.json" and "part" not in out["file"] and out["half"]["part"] == [0, 2]
    assert out["placed"]["points"] == [[1, 2, 1.5], [3, 4, 1.5]] and "probes" not in out["placed"] and "part" not in out["placed"] and "Place" in out["none"]
    told = newrun.describe(out["half"])
    assert told["links"] == 4 and len(told["users"]) == 2 and newrun.describe(out["placed"])["links"] == 4


@needs_node
def test_a_draft_survives_a_reload_of_its_own_site_only(offered):
    out = run_js("draft.js", """
        const d = new M.Draft(given, 'tracked', {name: 'kept'}); d.users.delete(0); d.station('A').on = false; d.settings.discovery_ms = 5; d.keep({alias: 'h'});
        const k = M.Draft.restore(given); return [k.draft.job(), d.job(), k.server, M.Draft.restore({...given, site: 'other'})];""", offered)
    assert out[0] == out[1] and out[2] == {"alias": "h"} and out[3] is None


@needs_node
def test_a_value_is_rated_by_the_fields_own_limits(offered):
    f = next(f for f in offered["fields"] if f["path"] == "discovery_ms")
    lo, hi = f["good"]
    assert run_js("fields.js", "return given.v.map(v => M.rate(given.f, v))", {"f": f, "v": [lo, hi, hi + 1, f["risky_above"] + 1, None]}) == ["good", "good", "", "risky", ""]


# ------------------------------------------------------------------------------------------- movement
@needs_node
def test_the_page_moves_bodies_as_the_world_does(site):
    """At moments between the sent ones, 100 ms apart, every body is where the stored world has it, within a centimetre."""
    world = track.World.generated(SRC / "world")
    sent = world.motion(0, 4000)
    times = [0, 37.5, 1234, 2999.9, 4000]
    out = run_js("motion.js", "const m = new M.Motion(given.sent); return given.times.map(t => ({p: m.at(t).map(p => [p.x, p.y, p.z, p.yaw, p.on]), u: m.usersNow().map(u => [...u.position, u.on])}));", {"sent": sent, "times": times})
    for t, o in zip(times, out):
        body, users = world.bodies.pose(t), world.users(t)
        p, yaw, on = body.position, body.yaw, body.present
        got = np.array([x[:4] for x in o["p"]], float)
        both = on & np.array([x[4] for x in o["p"]])
        assert both.sum() >= 0.95 * on.sum()
        assert np.abs(got[both, :3] - p[both]).max() < 0.01 and np.abs(np.angle(np.exp(1j * (got[both, 3] - yaw[both])))).max() < 0.02
        shown = [k for k in users.ids if o["u"][k][3]]
        assert len(shown) >= 0.9 * len(users.ids)
        assert np.abs(np.array([o["u"][k][:3] for k in shown], float) - users.position[[users.row(k) for k in shown]]).max() < 0.015


# ------------------------------------------------------------------------------------------- one instant
@pytest.fixture()
def server(site, monkeypatch):
    """The trial client with fake_trial.py as its server, answering with the small static run."""
    monkeypatch.setenv("FAKE_TRIAL_RUN", str(PROJECT / "rt_runs" / BASE_RUN))
    fake = Path(__file__).with_name("fake_trial.py")
    monkeypatch.setattr(tools, "command", lambda *a, **k: [__import__("sys").executable, "-s", str(fake)])
    monkeypatch.setattr(trial, "problem", lambda: None)
    s = trial.Server()
    monkeypatch.setattr(trial, "SERVER", s)
    yield s
    s.stop()


def test_an_instant_is_tried_and_shown_like_a_run(server):
    store = engine.Store((), 0.5)
    r = trial.run(store, {"name": "x"}, 1200, 16_000_000, [["J", 0], ["S", 1]])
    assert r["seconds"] == 2.5 and r["missing_share"] == 0.012 and {l["station"] for l in r["links"]} == {"J", "S"}
    link = r["links"][0]
    shown = engine.compute_link(store, r["run"], link["id"], {"time": {"span_ms": 0.0}}, want_h=False)
    assert link["paths"] == shown["counts"]["total"]["all"] and link["gain_db"] == pytest.approx(shown["metrics"]["omni"]["path_gain_db"], abs=0.01)
    assert store.snapshot() == ([], [])                                       # it belongs to no project and is not listed
    first = server.process
    for _ in range(trial.KEEP + 1):
        trial.run(store, {"name": "x"}, 0, 16_000_000, [["J", 0]])
    assert server.process is first and len(store.trials) == 1                 # one process for all; this run is one folder


def test_a_trial_that_fails_says_why_and_the_next_one_works(server):
    store = engine.Store((), 0.5)
    ask = lambda name, **k: trial.run(store, {"name": name}, 0, k.get("rays", 1e7), k.get("links", [["J", 0]]))
    with pytest.raises(engine.BadRequest, match="inside a building"):
        ask("broken")
    with pytest.raises(engine.DataError, match="no memory left"):
        ask("leaves")
    assert ask("x")["links"]                                                  # started again
    server.process.kill()                                                     # it left by itself, as after ten idle minutes
    server.process.wait()
    assert ask("x")["links"]
    for bad in ({"rays": 5.12e8}, {"links": []}, {"links": ["J"]}):
        with pytest.raises(engine.BadRequest):
            ask("x", **bad)


# ------------------------------------------------------------------------------------------- runs under way
def test_progress_of_the_runs_in_the_opened_folders(tmp_path):
    store = engine.Store((), 0.1)
    store.roots = [tmp_path]
    def put(name, status, told=None, log=""):
        d = tmp_path / name / "runs" / "s" / name
        d.mkdir(parents=True)
        (tmp_path / name / "STATUS").write_text(status)
        if told is not None:
            (d / "progress.json").write_text(told if isinstance(told, str) else json.dumps(told))
            (d / "summary.log").write_text(log)
    put("going", "RUNNING 2026-12-22", {"state": "running", "done_ms": 760, "total_ms": 2000, "left_s": 2700, "warnings": ["w"]}, "\n".join(f"line {i}" for i in range(500)))
    put("half", "RUNNING 2026-12-22", '{"state": "runn')                        # read while it is being replaced
    put("broke", "FAILED rc=1", {"state": "running", "done_ms": 1, "total_ms": 2})
    put("old", "DONE check pass", {"state": "done"})
    os.utime(tmp_path / "old" / "STATUS", (time.time() - 80 * 3600,) * 2)
    r = {x["name"]: x for x in progress.runs(store)}
    assert set(r) == {"going", "half", "broke"}
    assert r["going"]["left_s"] == 2700 and r["going"]["log"][-1] == "line 499" and len(r["going"]["log"]) == progress.LOG_LINES
    assert r["half"]["state"] == "running" and r["broke"]["state"] == "failed"
