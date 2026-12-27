"""Sites with three sectors, bands, and antennas as they are drawn: the page in Chrome on a run with such a site (sites_check.mjs), the draft of a site against
the engine, and what Export asks for."""
from __future__ import annotations

import json
import math
import os
import shutil
import subprocess
import threading
import time
from pathlib import Path

import numpy as np
import pytest

import engine
import export
import materials
import newrun
import server
import siterun
from conftest import BASE_RUN, PROJECT, STATIC, TRACKED
from test_bench import needs_node, offered, run_js, site  # noqa: F401  (fixtures)
from test_realistic import park

needs_projects = pytest.mark.skipif(not ((TRACKED / ".rtviewer").exists() and (STATIC / ".rtviewer").exists()), reason="needs the test projects")
NODE = shutil.which("node")


@pytest.fixture(scope="module")
def runs(tmp_path_factory):
    d = tmp_path_factory.mktemp("sites") / "runs"
    siterun.run_with_site(PROJECT / "rt_runs" / BASE_RUN, d / "campus_pku" / "sites")
    return d


# ------------------------------------------------------------------------------------------- Simulation: the draft and the engine
@needs_node
@needs_projects
def test_the_sectors_of_the_page_are_those_of_the_engine(site, offered):
    """A site is one entry of the draft and of the job; the stations it stands for have the names and directions that the engine gives them."""
    macro = next(p for p in offered["site_presets"] if p["sectors"] == 3)
    found = run_js("draft.js", """const d = new M.Draft(given.options, 'tracked'), s = d.addStation([5, -60], given.preset); s.azimuth_deg = 200;
        const names = [d.free('Q', 3), d.free('X1-2'), d.free('X1', 1, s), d.free('X1')], job = d.job(); return { job, names, sectors: M.sectorsOf(s), words: M.inWords(d, null, String, String).find(x => x[0] === 'Stations')[1], plain: M.sectorsOf(d.stations[0]).length };""",
                   {"options": offered, "preset": macro})
    entry = found["job"]["stations"][-1]
    assert entry == {"name": "X1", "position": [5, -60, macro["height_m"]], "azimuth_deg": 200, "downtilt_deg": macro["downtilt_deg"], "sectors": 3}
    assert found["names"] == [True, False, True, False] and found["plain"] == 1 and "X1 with 3 sectors" in found["words"]
    told = newrun.describe({**found["job"], "name": "t"})
    theirs = [s for s in told["stations"] if s.get("site") == "X1"]
    assert not told["problems"] and [s["name"] for s in theirs] == ["X1-1", "X1-2", "X1-3"] == [s["name"] for s in found["sectors"]]
    for a, b in zip(theirs, found["sectors"]):
        assert a["sector"] == b["sector"] and a["position"] == b["position"] and abs(math.remainder(a["azimuth_deg"] - b["azimuth_deg"], 360)) < 1e-6


@needs_node
def test_stations_are_put_together_by_their_site():
    s = [{"name": "J"}, *({"name": f"M-{k}", "site": "M", "sector": k} for k in (3, 1, 2)), {"name": "A-1"}]            # a file may have them in any order
    found = run_js("sites.js", "return { groups: M.bySite(given).map(g => [g.name, g.sectors, g.stations.length]), order: M.bySite(given)[1].stations.map(x => x.sector), has: [M.hasSites(given), M.hasSites([given[0]])], words: M.sitesInWords(given), before: [M.beforeMast(2, 1), M.beforeMast(2, 3)] };", s)
    assert found["groups"] == [["J", False, 1], ["M", True, 3], ["A-1", False, 1]] and found["has"] == [True, False] and found["order"] == [1, 2, 3]
    assert found["words"] == "J, M with 3 sectors and A-1" and found["before"][0] == 0 and abs(found["before"][1] - 1 / math.sqrt(3)) < 1e-9


@needs_node
def test_names_are_told_apart_as_the_engine_does():
    """Files are named after stations, and some systems take N and n for one name, so the engine refuses such a pair."""
    names = ["j", "J", "m", "m-2", "M-3", "k", "m-4"]
    found = run_js("draft.js", """const d = Object.create(M.Draft.prototype); d.stations = [{ name: 'J' }, { name: 'M', sectors: 3, azimuth_deg: 0 }];
        return { free: given.map(n => d.free(n)), itself: d.free('m', 3, d.stations[1]), site: [d.free('j', 3), d.free('K', 3)] };""", names)
    assert found == {"free": [False] * 5 + [True] * 2, "itself": True, "site": [False, True]}


# ------------------------------------------------------------------------------------------- Export
RUN = "sites:campus_pku/sites"


@pytest.fixture
def opened(runs, tmp_path, monkeypatch):
    """(store, the ids of one user's links to sectors 1, 2 and 3), with experience of exports of its own."""
    (tmp_path / ".rtviewer").write_text(json.dumps({"rtviewer": 1, "name": "sites", "runs": [str(runs)]}))
    monkeypatch.setattr(export, "TIMES", tmp_path / "times.json")
    store = engine.Store([tmp_path], 0.5)
    links = store.run(RUN).links
    ue = next(l["ue"] for l in links if l["station"] == "M-1")
    return store, [next(l["id"] for l in links if l["ue"] == ue and l["station"] == f"M-{k}") for k in (1, 2, 3)]


@needs_projects
def test_joined_sectors_in_the_plan(opened):
    store, of_user = opened
    base = {"run": RUN, "links": of_user, "settings": {}, "station_gain": False}
    apart, one = export.plan(store, base), export.plan(store, {**base, "join_sectors": True})
    assert len(of_user) == 3 and (apart["links"], one["links"]) == (3, 1) and one["links_computed"] == 3 and one["stations"] == ["M"]
    assert one["shape"][-1] == 3 * apart["shape"][-1] and one["bytes_H"] == apart["bytes_H"]
    tables = [export.plan(store, {**base, "paths": True, "join_sectors": j})["bytes_paths"] for j in (False, True)]
    assert tables[0] == tables[1] > 0                                    # the tables stay apart for each sector
    with pytest.raises(engine.BadRequest, match="some sectors of M only"):
        export.plan(store, {**base, "links": of_user[:2], "join_sectors": True})


@needs_projects
def test_the_time_of_an_export_is_that_of_its_links_joined_or_not(opened):
    """The same three links are computed either way, so either is judged by the experience of the other."""
    store, of_user = opened
    specs = [{"run": RUN, "links": of_user, "settings": {}, "station_gain": False, **more} for more in ({}, {"join_sectors": True})]
    kinds = [export._kind(export.resolve(store, s)[1]) for s in specs]
    assert kinds[0] == kinds[1] and kinds[0]["ports"] == 2 * 64
    assert len({export.plan(store, s)["seconds"] for s in specs}) == 1
    for kind in kinds:
        export.TIMES.unlink(missing_ok=True)
        export._remember(kind, 5.0, 40.0)
        told = [export.plan(store, s) for s in specs]
        assert [t["known"] for t in told] == ["earlier"] * 2 and [t["seconds"] for t in told] == [125, 125]


@needs_projects
def test_a_joined_export_has_the_ports_of_each_sector_in_its_place(opened):
    store, of_user = opened
    run, out = store.run(RUN), {}
    for join in (False, True):
        export.start(store, {"run": RUN, "name": f"join_{join}", "links": of_user, "diffuse": "none", "paths": True, "join_sectors": join, "device": "cpu"}, run.project.path)
        t0 = time.time()
        while (x := next(e for e in export.listing(store, RUN) if e["id"].endswith(f"join_{join}")))["status"] == "running" and time.time() - t0 < 100:
            time.sleep(0.2)
        assert x["status"] == "done", x
        out[join] = Path(x["path"])
    apart, one = [np.load(out[False] / f"H_link{i}.npy") for i in of_user], np.load(out[True] / f"H_link{of_user[0]}.npy")
    assert len({round(10 * math.log10((np.abs(h) ** 2).mean())) for h in apart}) == 3                    # no two sectors are alike, so a wrong place shows
    assert one.shape[-1] == 3 * 64 and np.array_equal(one, np.concatenate(apart, -1))
    # What the viewer makes of its record: three links are computed and have tables, though one is written.
    records = {join: json.loads((folder / "export.json").read_text(encoding="utf-8")) for join, folder in out.items()}
    assert [len(records[j]["links"]) for j in (False, True)] == [3, 1] and [export._computed(run, records[j]) for j in (False, True)] == [3, 3]
    of_user_all = sum(l["ue"] == records[True]["links"][0]["ue"] for l in run.links)
    assert export._computed(run, {**records[True], "station_gain": {}}) == 3 and export._computed(run, {**records[True], "station_gain": {"axes": []}}) == of_user_all == 4
    tables = [export._table_bytes(out[j], records[j]) for j in (False, True)]
    assert tables[0] > 0 and tables[1] == pytest.approx(tables[0], rel=0.02)


# ------------------------------------------------------------------------------------------- the page
@pytest.fixture(scope="module")
def address(tmp_path_factory, runs, site):
    d = tmp_path_factory.mktemp("sites_park")
    park(d, runs)
    s = server.make_server(engine.Store([d], 0.5), port=0)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    theirs, materials.OWN = materials.OWN, d / "materials.json"                # not the sets of whoever runs the tests
    yield f"http://localhost:{s.server_address[1]}/"
    materials.OWN = theirs
    s.shutdown()


@needs_node
@needs_projects
@pytest.mark.parametrize("part, checks", [("scene", 7), ("realistic", 4), ("simulation", 14), ("export", 8)])
def test_the_page(address, part, checks):
    shots = os.environ.get("RTV_SHOTS")
    r = subprocess.run([NODE, str(Path(__file__).with_name("sites_check.mjs")), address, part, *(["--shots", shots] if shots else [])], capture_output=True, text=True, encoding="utf-8", timeout=280)
    if r.returncode == 2:
        pytest.skip(r.stderr.strip()[-200:])
    found = [json.loads(line) for line in r.stdout.splitlines()]
    assert r.returncode == 0 and len(found) == checks, "\n".join([*(json.dumps(x) for x in found if not x["ok"]), r.stderr])
