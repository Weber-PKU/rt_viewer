"""The Simulation page: what the site offers, what a job means and the commands that run it (newrun.py), where each field of a job
stands (jobfields.js), the draft and its job file (draft.js), the movement between two sent moments (motion.js), one tried instant
(trial.py, with fake_trial.py in place of the GPU). Starting and following runs is in test_runs.py."""
from __future__ import annotations

import importlib.util
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

import numpy as np
import pytest

import engine
import newrun
import reader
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
    (d / "modeling/s/v1/site.json").write_text(json.dumps({"wings": [["Hall / west", "s", [[300, 340, -30, 10, 12.5, 4, "x"], [340, 360, -10, 10, 6.2, 2, "x"]]], ["Hall / east", "s", [[400, 430, 0, 20, 9, 3, "x"]]]], "roof_edges": []}))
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
    assert [s["name"] for s in offered["station_list"]] == ["A", "B"] and offered["interface"] >= 6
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
    for ask in (lambda: newrun.describe(job), lambda: newrun.save(job), lambda: newrun.checked(job)):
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
    r = newrun.save(job)
    assert json.loads(Path(r["path"]).read_text(encoding="utf-8"))["solve_ms"] == 2 and r["job"] == "jobs/track/mine.json"
    with pytest.raises(engine.BadRequest, match="exists"):
        newrun.save(job)
    assert "divide" in " ".join(newrun.describe({**job, "solve_ms": 3})["problems"])


# ------------------------------------------------------------------------------------------- the commands of a saved job
@pytest.fixture
def saved(site):
    f = site / "jobs/track/night run.json"
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text("{}")
    yield "jobs/track/night run.json"
    f.unlink()


def test_the_commands_come_in_blocks_that_can_be_pasted_alone(site, saved):
    b = newrun.commands(saved, {"alias": "me@host-1", "projects": "~/rt_projects", "cards": [1]})
    assert list(b) == ["copy", "start", "look", "fetch"] and all("\n" not in x and "SERVER" not in x for x in b.values())
    assert b["copy"].startswith("cd ") and "sync_server.sh me@host-1 && scp 'jobs/track/night run.json' 'me@host-1:mysite/jobs/track/night run.json'" in b["copy"]
    host, start = shlex.split(b["start"])[1:]
    assert host == "me@host-1" and start == "cd ~/mysite && ~/sionna-rt-weber/scripts/sim start 'jobs/track/night run.json' --gpu 1 --projects ~/rt_projects"
    assert shlex.split(b["look"])[2] == "~/sionna-rt-weber/scripts/sim doctor ~/rt_projects/'night run'"


def test_engine_and_site_may_lie_below_another_folder_of_the_server(site, saved):
    b = newrun.commands(saved, {"alias": "host", "projects": "/data/p", "remote": "~/try/one/", "cards": [0, 1]})
    assert "REMOTE=try/one bash " in b["copy"] and b["copy"].endswith("'host:try/one/mysite/jobs/track/night run.json'")
    assert shlex.split(b["start"])[2] == "cd ~/try/one/mysite && ~/try/one/sionna-rt-weber/scripts/sim start 'jobs/track/night run.json' --gpu 0,1 --projects /data/p"


def test_the_home_of_the_server_is_not_taken_for_the_one_here(site, saved):
    """fetch_project.sh hands the folder on to the server, whose shell fills in the ~; the shell on this computer must leave it alone."""
    fetch = newrun.commands(saved, {"alias": "host", "projects": "~/rt_projects"})["fetch"]
    assert fetch.endswith("fetch_project.sh host '~/rt_projects/night run'")


@pytest.mark.parametrize("server, says", [({}, "Name the server"), ({"alias": "-oProxyCommand=x"}, "Name the server"), ({"alias": "a b"}, "Name the server"),
                                          ({"alias": "host", "projects": ""}, "folder for the projects"), ({"alias": "host", "projects": "/p", "cards": [-1]}, "graphics card"),
                                          ({"alias": "host", "projects": "/p", "cards": [1, 1]}, "each only once"), ({"alias": "host", "projects": "/p; rm x"}, "folder for the projects"), ({"alias": "host", "projects": "~/a/../../b"}, "folder for the projects"),
                                          ({"alias": "host", "projects": "~/p", "remote": "/etc"}, "below the home"), ({"alias": "host", "projects": "~/p", "remote": "$(id)"}, "below the home")])
def test_no_command_without_a_server(site, saved, server, says):
    for ask in (newrun.commands, newrun.brief):
        with pytest.raises(engine.BadRequest, match=says):
            ask(saved, server)


def test_only_saved_jobs_have_commands(site):
    for rel in ("jobs/track/none.json", "../outside/x.json", "jobs/../../outside.json", 3):
        with pytest.raises((engine.NotFound, engine.BadRequest)):
            newrun.commands(rel, {"alias": "host", "projects": "/p"})


def test_this_computer_needs_no_copying(site, saved):
    b = newrun.commands(saved, {"here": True, "alias": "ignored", "projects": "/data/my p", "cards": [2]})
    assert list(b) == ["run", "look"] and not any("ssh" in x or "\n" in x for x in b.values())
    assert shlex.split(b["run"])[-7:] == [(reader.SIM / "cli.py").as_posix(), "start", "jobs/track/night run.json", "--gpu", "2", "--projects", "/data/my p"]
    assert shlex.split(b["look"])[-2:] == ["doctor", "/data/my p/night run"]


def test_the_brief_is_the_engines(site, offered):
    job = {**offered["tracked"], "name": "briefed"}
    job["world"]["id"] = "w"
    text = newrun.brief(newrun.save(job)["job"], {"alias": "host", "projects": "~/rt_projects", "cards": [1]})
    assert text.startswith("# ") and "`briefed`" in text and "`host`, card 1" in text and "doctor" in text


def test_the_brief_for_this_computer_has_paths_that_its_shell_takes(site, offered):
    job = {**offered["tracked"], "name": "briefed_here"}
    job["world"]["id"] = "w"
    text = newrun.brief(newrun.save(job)["job"], {"here": True, "projects": str(site.parent / "own" / "projects"), "cards": [0, 1]})
    assert "This computer, cards 0,1" in text and f"--projects {(site.parent / 'own/projects').as_posix()}" in text and "\\" not in text and "ssh" not in text


def test_names_of_servers_come_from_the_ssh_configuration(monkeypatch, tmp_path):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    assert newrun._ssh_names() == []
    (tmp_path / ".ssh").mkdir()
    (tmp_path / ".ssh/config").write_text("Host one two\n  HostName 10.0.0.1\n  User me\nHost *\nhost web-* three one\n")
    assert newrun._ssh_names() == ["one", "two", "three"]


# ------------------------------------------------------------------------------------------- the fields of a job
PLAN = """const paths = given.fields.map(f => f.path), steps = Object.keys(M.BY_HAND);
    return paths.map(p => ({path: p, steps: steps.filter(s => M.fieldsOf(s).includes(p)), out: M.reasonLeftOut(p), goes: M.stepOf(p)})).concat(
        {listed: steps.flatMap(M.fieldsOf).concat(Object.keys(M.LEFT_OUT))});"""


@needs_node
def test_every_field_is_on_the_page_or_left_out_for_a_reason(offered):
    """A field that the engine adds fails here until somebody gives it a place in jobfields.js, or a reason why it has none."""
    *found, last = run_js("jobfields.js", PLAN, offered)
    for f in found:
        assert (len(f["steps"]) == 1) != bool(f["out"]), f"{f['path']} stands in {f['steps']} and is left out because {f['out']}"
        assert f["goes"] == (f["steps"] or [None])[0], f
    known = {p.rsplit(".", k)[0] for p in (f["path"] for f in found) for k in range(p.count(".") + 1)}
    assert set(last["listed"]) <= known, "the page lists fields that the engine does not have"
    assert len(found) > 100 and sum(bool(f["steps"]) for f in found) > 80


@needs_node
def test_only_what_shapes_the_paths_is_chosen_before_a_run(offered):
    *found, _ = run_js("jobfields.js", PLAN, offered)
    on_page = {f["path"] for f in found if f["steps"]}
    assert {p for p in on_page if p.startswith("system.")} == {"system.carrier_hz", "system.panel.polarization"}
    assert {"pass1.los", "pass1.specular_reflection", "pass1.diffraction", "pass2.diffuse_reflection", "pass3.refraction", "foliage.model", "blockage"} <= on_page


@needs_node
def test_no_text_about_a_field_names_a_field(offered):
    *found, _ = run_js("jobfields.js", PLAN, offered)
    shown = {f["path"] for f in found if f["steps"]}
    names = re.compile("|".join(re.escape(f["path"]) for f in found if "_" in f["path"] or "." in f["path"]) + r"|\b[a-z]+_ms\b")
    for f in offered["fields"]:
        if f["path"] in shown:
            assert f["label"] and f["what"] and not names.search(" ".join([f["label"], f["what"], f["risk"], *(f["words"] or [])])), f["path"]


@needs_node
def test_a_message_is_taken_apart(offered):
    out = run_js("jobfields.js", "return given.map(t => ({...M.message(t), step: M.message(t).fields.map(M.stepOf)}))",
                 ["Take 5 or 10 ms, or 1.001 s. [discovery_ms, window.stop_ms]", "Each with its position [x, y, z] in metres. [points]", "The site is gone: [Errno 2]", "All is off. [pass1, pass2]", "Raise it. [stations]", "x [system.ue.num_rows]"])
    assert [o["text"] for o in out] == ["Take 5 or 10 ms, or 1.001 s.", "Each with its position [x, y, z] in metres.", "The site is gone: [Errno 2]", "All is off.", "Raise it.", "x"]
    assert [o["step"] for o in out] == [["cost", "users"], ["users"], [], ["ways", "ways"], ["stations"], [None]]


PAGE = """class El { constructor(t) { this.tag = t; this.kids = []; this.style = {setProperty() {}}; this.classList = {add() {}, remove() {}, toggle() {}}; this.dataset = {}; }
      append(...k) { this.kids.push(...k); } replaceChildren(...k) { this.kids = k; } setAttribute(k, v) { this[k] = v; } addEventListener() {} setPointerCapture() {}
      getBoundingClientRect() { return {left: 0, width: 100}; } get nodeType() { return 1; } find(c) { return this.className === c ? this : this.kids.map(k => k.find && k.find(c)).find(Boolean); } }
    globalThis.document = {createElement: t => new El(t), createTextNode: t => ({nodeType: 3, text: t})};"""


@needs_node
def test_a_slider_is_red_only_while_its_value_is_risky(offered):
    f = {f["path"]: f for f in offered["fields"]}
    out = run_js("fields.js", PAGE + """const red = (f, v) => { const b = M.band(f, v, () => {}); const e = b.el.find('fd-risky'), first = !e.hidden; b.put(v); return [first, !e.hidden]; };
        return [red(given.rays, 256e6), red(given.rays, 64e6), red(given.every, 10), red(given.every, 40), red(given.depth, 6), red(given.depth, 3)];""",
                 {"rays": f["pass1.samples_per_src"], "every": f["discovery_ms"], "depth": f["pass1.max_depth"]})
    assert out == [[False, False], [True, True]] * 3


@needs_node
def test_a_slider_takes_only_what_fits(offered):
    f = next(f for f in offered["fields"] if f["path"] == "discovery_ms")
    got = run_js("fields.js", PAGE + """const got = [], b = M.band(given, 10, v => got.push(v), () => [1, 2, 4, 5, 10, 20]); b.el.onpointerdown({pointerId: 1, clientX: 0});
        for (let x = 0; x <= 100; x += 2) b.el.onpointermove({clientX: x}); return [...new Set(got)];""", f)
    assert got == [1, 2, 4, 5, 10, 20]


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
def test_a_world_with_users_inside_or_in_cars_lets_waves_in(offered):
    given = {**offered, "worlds": [{**offered["worlds"][0], "id": k, "inside": i, "in_cars": c} for k, i, c in (("street", [], []), ("house", [2], []), ("car", [], [3]))]}
    jobs = run_js("draft.js", """const jobs = {}; for (const w of ['street', 'house', 'car']) jobs[w] = new M.Draft(given, 'tracked', {name: w, world: w}).job();
        const d = new M.Draft(given, 'tracked', {name: 'x', world: 'street'}); d.setWorld('house'); jobs.changed = d.job(); return jobs""", given)
    assert [k for k, j in jobs.items() if j.get("buildings")] == ["house", "changed"] and [k for k, j in jobs.items() if j.get("pass3")] == ["car"]
    assert "vehicle_film_glass" in jobs["car"]["pass3"]["transmit_entries"]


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
        const d = new M.Draft(given, 'tracked', {name: 'kept'}); d.users.delete(0); d.station('A').on = false; d.settings.discovery_ms = 5; d.turn('diffraction', false); d.keep();
        return [M.Draft.restore(given).job(), d.job(), M.Draft.restore({...given, site: 'other'})];""", offered)
    assert out[0] == out[1] and out[1]["pass1"]["diffraction"] is False and out[2] is None


@needs_node
def test_a_value_is_rated_by_the_fields_own_limits(offered):
    f = next(f for f in offered["fields"] if f["path"] == "discovery_ms")
    lo, hi = f["good"]
    assert run_js("jobfields.js", "return given.v.map(v => M.rate(given.f, v))", {"f": f, "v": [lo, hi, hi + 1, f["risky_above"] + 1, None]}) == ["good", "good", "", "risky", ""]


@needs_node
@pytest.mark.parametrize("kind", ["tracked", "static"])
def test_what_is_switched_off_is_nowhere_in_the_run(offered, kind):
    """A switch sets its flag in every pass that has it. The engine takes every job that has a way left, and refuses the one that has none."""
    ways = ["los", "specular_reflection", "diffraction", "diffuse_reflection", "refraction"]
    jobs = run_js("draft.js", f"""const jobs = {{}}, make = (name, f) => {{ const d = new M.Draft(given, '{kind}', {{name}}); f(d); jobs[name] = d.job(); }};
        make('plain', () => {{}}); for (const w of {json.dumps(ways)}) {{ make('no_' + w, d => {{ d.turn('refraction', true); d.turn(w, false); }}); make('only_' + w, d => {{ for (const x of {json.dumps(ways)}) d.turn(x, x === w); }}); }}
        make('later', d => {{ d.turn('specular_reflection', false); d.turn('diffuse_reflection', false); d.turn('diffuse_reflection', true); d.turn('refraction', true); }});
        make('again', d => {{ for (const x of {json.dumps(ways)}) d.turn(x, false); for (const x of {json.dumps(ways[:4])}) d.turn(x, true); }}); return jobs;""", offered)
    passes = lambda j: [j[p] for p in ("pass1", "pass2", "pass3") if j.get(p)]
    for flag in ways[:3]:
        assert not any(p[flag] for p in passes(jobs[f"no_{flag}"])) and len(passes(jobs[f"no_{flag}"])) == 3
    assert not any(p["specular_reflection"] or p.get("specular_suffixes") for name in ("no_specular_reflection", "later", "only_diffuse_reflection") for p in passes(jobs[name]))
    rays = {name: j["pass2"]["samples_per_src"] for name, j in jobs.items() if j.get("pass2")}
    assert {rays[n] for n in ("no_specular_reflection", "later", "only_diffuse_reflection")} == {1_000_000} and rays["plain"] == rays["again"] == rays["no_los"] == 4_000_000
    assert "pass2" not in jobs["no_diffuse_reflection"] and "pass3" not in jobs["no_refraction"] and "pass1" not in jobs["only_diffuse_reflection"]
    panes = next(f["choices"] for f in offered["fields"] if f["path"] == "pass3.transmit_entries")
    assert jobs["no_los"]["pass3"]["transmit_entries"] == panes and jobs["no_los"]["pass1"]["diffraction"]
    assert {k: v for k, v in jobs["again"].items() if k != "name"} == {k: v for k, v in jobs["plain"].items() if k != "name"}
    for name, job in jobs.items():
        job.get("world", {}).update({"id": "w"} if kind == "tracked" else {})
        problems = newrun.describe(job)["problems"]
        assert problems == [] if name != "only_refraction" else "Every way for waves to travel is off" in problems[0], (name, problems)


@needs_node
def test_the_times_fit_each_other(offered):
    """A stretch is moved to where launches fit it, and every time that a slider offers is one that the engine takes."""
    out = run_js("draft.js", """
        const d = new M.Draft(given, 'tracked', {name: 't'}), jobs = [], T = d.world.duration_ms, take = () => { d.window = d.window; for (const s of d.timeSteps()) { d.settings.solve_ms = s; jobs.push(d.job()); } };
        const windows = [[137, 1137], [0, 995], [-50, 900], [T - 30, T + 500], [500, 1500]].map(w => { d.window = w; return d.window; });
        d.window = [1000, 2000]; const offered = d.launchTimes(); for (const e of offered) { d.settings.discovery_ms = e; take(); }
        d.window = [0, 1000]; d.settings.discovery_ms = 7; const steps = d.timeSteps(); take(); return {windows, offered, steps, jobs, T};""", offered)
    T = out["T"]
    assert out["windows"][:3] == [[100, 1140], [0, 1000], [0, 900]] and out["windows"][3][1] <= T and out["windows"][3][0] < out["windows"][3][1] and out["windows"][4] == [500, 1500]
    assert out["offered"] == [1, 2, 4, 5, 10, 20] and out["steps"] == [0.05, 0.1, 0.125, 0.2, 0.25, 0.5, 1]
    assert out["jobs"][-1]["window"] == {"start_ms": 0, "stop_ms": 1001}
    check = reader.load().module("jobspec").Job
    for job in out["jobs"]:
        assert check(job).fitted().mistakes(files=False) == [], job
    assert newrun.describe(out["jobs"][-1])["problems"] == []


@needs_node
def test_a_step_can_be_set_back_alone(offered):
    out = run_js("draft.js", """
        const fresh = new M.Draft(given.options, 'tracked', {}), d = new M.Draft(given.options, 'tracked', {name: 'mine', note: 'n'}), state = () => Object.keys(given.plan).filter(s => d.differs(s, given.plan[s], fresh)), seen = [state()];
        d.station('B').position = [60, 1, 10]; d.addStation([1, 2, 3]); seen.push(state()); d.users.delete(3); d.window = [500, 900]; seen.push(state());
        d.turn('diffuse_reflection', false); d.turn('refraction', true); d.settings.foliage = {model: 'crowns', season: 'leaf'}; d.settings.system.panel = {polarization: 'V'}; seen.push(state());
        d.settings.discovery_ms = 5; d.settings.scene.clutter = false; seen.push(state()); let alone; for (const s of ['cost', 'ways', 'stations', 'users', 'scene']) { d.setBack(s, given.plan[s], fresh); seen.push(state()); if (s === 'cost') alone = [d.has('diffuse_reflection'), d.has('refraction')]; }
        const a = d.job(), b = new M.Draft(given.options, 'tracked', {name: 'mine', note: 'n'}).job(); delete a.system.panel; return {seen, alone, same: JSON.stringify(a) === JSON.stringify(b), a, b};""",
                 {"options": offered, "plan": run_js("jobfields.js", "return Object.fromEntries(Object.keys(M.BY_HAND).filter(s => s !== 'run').map(s => [s, M.fieldsOf(s)]))")})
    assert out["seen"] == [[], ["stations"], ["stations", "users"], ["stations", "users", "ways"], ["scene", "stations", "users", "ways", "cost"], ["scene", "stations", "users", "ways"], ["scene", "stations", "users"],
                           ["scene", "users"], ["scene"], []]                     # without diffuse paths their rays do not count as changed, and a step brings back only its own
    assert out["alone"] == [False, True]                                         # accuracy set back leaves the mechanisms as they are
    assert out["a"] == out["b"] and out["a"]["name"] == "mine"

# ------------------------------------------------------------------------------------------- users inside buildings and in cars
def test_the_page_counts_floors_and_walls_as_the_engine_does(offered):
    """Storeys, what is inside, and on every floor the outer walls and the depth behind the nearest of them, for a building whose parts touch,
    overlap and differ in height: above the roof of a lower part there is air."""
    houses = json.loads(tools.ask("options"))["buildings"]
    assert [b["name"] for b in houses] == ["Hall / west", "Hall / east"] == [b["name"] for b in offered["buildings"]] and houses[0]["floors_of"] == [4, 2]
    boxes = [[0, 30, 0, 10, 12], [30, 40, -5, 25, 12], [10, 20, 8, 30, 6], [38, 60, 20, 24, 12], [60.3, 70, 18, 30, 9]]             # they touch, overlap, and leave a gap of 30 cm
    spec = importlib.util.spec_from_file_location("houses_of_the_engine", reader.SIM / "world/houses.py")
    theirs = sys.modules[spec.name] = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(theirs)
    house = theirs.House("h", "low_loss", np.array(boxes, float))
    floor = np.random.default_rng(2).integers(1, 5, 900)
    points = np.column_stack([np.random.default_rng(1).uniform([0, -5], [70, 30], (900, 2)).round(3), 3.0 * (floor - 1) + 1.5])
    here = house.inside(points)
    points, floor = points[here], floor[here]
    found = run_js("indoors.js", """return {floors: given.houses.map(b => b.boxes.map(x => M.floorsOf(x[4], b.storey_m))), top: given.houses.map(b => M.floorsIn(b)), inside: given.points.every((p, i) => M.isInside(M.wingsOn(given.house, given.floor[i]), p[0], p[1])),
        walls: [1, 2, 3, 4].map(f => M.outerWalls(M.wingsOn(given.house, f))), depth: given.points.map((p, i) => M.depthOf(given.house, given.floor[i], p[0], p[1])), step: M.depthOf({boxes: [[0, 20, 0, 40, 12], [20, 40, 0, 40, 3]], storey_m: 3}, 3, 19, 20), upstairs: M.wingsOn(given.house, 4).length, words: [1, 2, 3, 11, 22].map(M.nth)};""", {"houses": houses, "house": {"boxes": boxes, "storey_m": 3}, "points": points.tolist(), "floor": floor.tolist()})
    assert found["floors"] == [b["floors_of"] for b in houses] and found["top"] == [b["floors"] for b in houses]
    assert found["upstairs"] == 3 and found["words"] == ["ground floor", "2nd floor", "3rd floor", "11th floor", "22nd floor"]
    assert [sorted(w) for w in found["walls"]] == [sorted(house.outer_walls(f)[:, :4].tolist()) for f in (1, 2, 3, 4)] and found["walls"][0] != found["walls"][2]
    assert len(points) > 300 and found["inside"] and np.allclose(found["depth"], house.depth(points), atol=1e-9)
    assert found["step"] == 1                                                  # one metre from the wall that looks out over the lower part


def test_how_a_place_is_told(offered):
    b = offered["buildings"][0]
    said = run_js("indoors.js", "return [M.placeWords({...given, walls: 'high_loss'}, 3, [306, -10]), M.placeWords(given, 1), M.placeWords(given, 3, [350, 0]), M.carWords('suv'), M.carWords('saloon'), M.carWords('car_glass')];", b)
    assert said == ["3rd floor of Hall / west, 6 m behind the wall, high-loss walls", "ground floor of Hall / west", "3rd floor of Hall / west", "in an SUV", "in a saloon", "in a car"]


def test_a_user_on_a_floor_is_a_job_that_the_engine_takes(offered):
    """Placed on a floor, with the walls of one building chosen; and each step back."""
    jobs = run_js("draft.js", """const d = new M.Draft(given, 'static', {name: 'x'}), out = {}; d.points = [[5, 5, 1.5], {building: 'Hall / west', floor: 3, at: [310, 0], height_m: 1.5}];
        for (const s of d.stations) s.on = true; out.closed = d.job(); d.openBuildings(true); out.open = d.job(); d.setWalls('Hall / west', 'high_loss'); out.chosen = d.job(); out.at = d.points.map(p => d.positionOf(p));
        d.keep(); out.kept = M.Draft.restore(given).job(); d.setWalls('Hall / west', null); out.drawn = d.job(); d.openBuildings(false); out.shut = d.job(); return out;""", offered)
    assert "buildings" not in jobs["closed"] and jobs["open"]["buildings"] == {"high_loss_share": 0.5} == jobs["drawn"]["buildings"] and jobs["shut"] == jobs["closed"]
    assert jobs["at"] == [[5, 5, 1.5], [310, 0, 7.5]] and jobs["kept"] == jobs["chosen"]
    assert any("let waves into buildings" in p for p in newrun.describe(jobs["closed"])["problems"])
    d = newrun.describe(jobs["chosen"], [0, 1])
    assert d["problems"] == [] and d["users"] == jobs["at"] and d["indoors"] == [{"user": 1, "building": "Hall / west", "floor": 3, "walls": "high_loss"}]
    assert set(d["wall_db"]) == {"low_loss", "high_loss"} and d["estimate"]["seconds"] < newrun.describe(jobs["chosen"], [0])["estimate"]["seconds"]


def test_a_world_with_more_people(site, monkeypatch):
    """The engine makes it. A name that is taken or no name, and whatever the engine refuses, leaves the site as it was."""
    worlds, asked = site / "channels/s/worlds", []
    before = sorted(p.name for p in worlds.iterdir())

    def ask(*words, **how):
        asked.append(words)
        (worlds / f"{words[1]}.yaml").write_text("")
        (worlds / words[1]).mkdir()
        if "van" in words[-1]:
            raise engine.BadRequest("there is no body van")
        return ""
    monkeypatch.setattr(tools, "ask", ask)
    body = {"class": "standing", "asset_id": "adult", "carries_ue": True, "building": "Hall / west", "floor": 2, "at": [310, 0]}
    for name, base, add, says in (("w", "w", [body], "already"), ("../x", "w", [body], "letters"), ("--help", "w", [body], "letters"), ("new", "w", [body], "description"), ("new", "w", [], "1 to"), ("new", "w", ["x"], "1 to")):
        with pytest.raises(engine.BadRequest, match=says):
            newrun.new_world(name, base, add)
    assert not asked
    (worlds / "w.yaml").write_text("")
    try:
        with pytest.raises(engine.BadRequest, match="no body van"):
            newrun.new_world("new", "w", [body, {**body, "asset_id": "van"}])
        assert sorted(p.name for p in worlds.iterdir()) == sorted([*before, "w.yaml"])
        assert newrun.new_world("new", "w", [body]) == {"id": "new"} and asked[-1][:4] == ("world", "new", "--from", "w") and json.loads(asked[-1][4].removeprefix("--add=")) == body
        shutil.rmtree(worlds / "new")
    finally:
        for f in ("w.yaml", "new.yaml"):
            (worlds / f).unlink(missing_ok=True)


def test_users_are_drawn_once(site, monkeypatch):
    asked = []
    monkeypatch.setattr(tools, "ask", lambda *w, **how: asked.append(w) or (site / w[-1]).write_text("{}"))
    first = newrun.drop_users(40, 0.8, 0)
    assert first == newrun.drop_users(40, 0.8, 0) != newrun.drop_users(40, 0.8, 1) and len(asked) == 2 and asked[0][:7] == ("users", "--drop", "40", "--indoor", "0.8", "--seed", "0")
    for bad in ((0, 0.8, 0), (10, 1.2, 0), (10, 0.5, "x"), (10 ** 6, 0.5, 0)):
        with pytest.raises(engine.BadRequest):
            newrun.drop_users(*bad)
    for f in (site / "channels/s").glob("drop_*.json"):
        f.unlink()


def test_the_chosen_users_are_found_again_in_a_new_world():
    """By where they start, because a crowd gives its users other numbers. Two on one spot, but on different floors, are two."""
    world = lambda *at: {"users": [{"id": i, "row": i} for i in range(len(at))], "present": [1] * len(at), "state": [v for p in at for v in (*p, 0, 0, 0, 0, 0)]}
    given = {"old": world((0, 0, 0), (5, 0, 0), (5, 0, 6)), "now": world((9, 9, 0), (5, 0, 0), (5, 0, 6), (0, 0, 0), (7, 7, 3))}
    assert run_js("motion.js", "return [...M.sameUsers({motion: given.old, users: new Set([0, 2])}, given.now, [{at: [7, 7]}])];", given) == [2, 3, 4]


def test_a_body_inside_is_told_with_its_floor():
    a = {"id": 3, "class": "standing", "asset_id": "adult", "ue_mount_m": None}
    assert track.World.told(a) == {"id": 3, "class": "standing", "asset": "adult"} and track.World.told({**a, "building": "Hall", "floor": 2}) == {"id": 3, "class": "standing", "asset": "adult", "building": "Hall", "floor": 2}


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
    with pytest.raises(engine.BadRequest, match="inside the building hall"):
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


def until(found, seconds=8.0):
    """What found() gives, as soon as it gives something."""
    end = time.monotonic() + seconds
    while not (x := found()) and time.monotonic() < end:
        time.sleep(0.02)
    return x


def test_a_trial_that_nobody_wants_any_more_ends_with_its_process(server):
    """While it traces nothing else can stop it. The next one starts a new process and is answered."""
    store, wanted, told = engine.Store((), 0.1), threading.Event(), []

    def ask():
        with pytest.raises(engine.Cancelled):
            trial.run(store, {"name": "slow"}, 0, 1e7, [["J", 0]], "page-1", wanted.is_set)
        told.append("cancelled")
    t = threading.Thread(target=ask)
    t.start()
    assert until(lambda: server.stage("page-1") == "tracing from station N (1 of 3)") and server.stage("page-2") == "waiting for another trial on this card"
    process = server.process
    with pytest.raises(engine.Cancelled):                                      # somebody else gives up while waiting: the first one goes on
        trial.run(store, {"name": "x"}, 0, 1e7, [["J", 0]], "page-2", lambda: True)
    assert process.poll() is None and not told
    wanted.set()
    t.join(5)
    assert told and process.poll() is not None and server.process is None and server.stage("page-1") == server.stage("page-2") == ""
    assert trial.run(store, {"name": "x"}, 0, 1e7, [["J", 0]])["links"] and server.process.pid != process.pid


def test_the_page_gives_up_a_trial_by_closing_its_request(server, monkeypatch):
    """Cancel and leaving the page do the same: the browser closes the connection."""
    import http.client

    import server as web
    monkeypatch.setattr(newrun, "checked", lambda job: job)
    httpd = web.make_server(engine.Store((), 0.1), "127.0.0.1", 0)
    port = httpd.server_address[1]
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        c = http.client.HTTPConnection("127.0.0.1", port, timeout=20)
        c.request("POST", "/api/new/trial", body=json.dumps({"job": {"name": "slow"}, "rays": 1e7, "links": [["J", 0]], "tag": "me"}), headers={"Content-Type": "application/json"})
        look = http.client.HTTPConnection("127.0.0.1", port, timeout=20)

        def stage():
            look.request("GET", "/api/new/trial?tag=me")
            return json.loads(look.getresponse().read())["stage"].startswith("tracing from station")
        assert until(stage)
        process = server.process
        c.close()
        assert until(lambda: process.poll() is not None)
    finally:
        httpd.shutdown()
        httpd.server_close()


@pytest.mark.parametrize("visible, name", [(None, "Card A"), ("0", "Card A"), ("1", "Card B"), ("1,0", "Card B"), ("GPU-bbb", "Card B"), ("-1", None), ("", None), ("5", None)])
def test_the_card_is_the_one_a_trial_gets(monkeypatch, visible, name):
    monkeypatch.delenv("CUDA_VISIBLE_DEVICES", raising=False) if visible is None else monkeypatch.setenv("CUDA_VISIBLE_DEVICES", visible)
    monkeypatch.setattr(trial.subprocess, "run", lambda *a, **k: subprocess.CompletedProcess(a, 0, "0, GPU-aaaa-1, Card A\n1, GPU-bbbb-2, Card B\n", ""))
    assert trial.card() == name and (name is not None or "no NVIDIA graphics card" in trial.problem())
