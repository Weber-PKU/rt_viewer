"""Sites with three sectors, bands, and antennas as they are drawn: the page in Chrome on a run with such a site (sites_check.mjs), the draft of a site against
the engine, and what Export asks for."""
from __future__ import annotations

import json
import math
import os
import shutil
import subprocess
import threading
from pathlib import Path

import numpy as np
import pytest

import contract
import engine
import export
import newrun
import server
from conftest import BASE_RUN, PROJECT, TRACKED
from test_bench import needs_node, offered, run_js, site  # noqa: F401  (fixtures)
from test_realistic import park

pytestmark = pytest.mark.skipif(not (TRACKED / ".rtviewer").exists(), reason="no pilot track run")
NODE = shutil.which("node")


@pytest.fixture(scope="module")
def runs(tmp_path_factory):
    d = tmp_path_factory.mktemp("sites") / "runs"
    contract.run_with_site(PROJECT / "rt_runs" / BASE_RUN, d / "campus_pku" / "sites")
    return d


# ------------------------------------------------------------------------------------------- Simulation: the draft and the engine
@needs_node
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
    s = [{"name": "J"}, *({"name": f"M-{k}", "site": "M", "sector": k} for k in (1, 2, 3)), {"name": "A-1"}]
    found = run_js("sites.js", "return { groups: M.bySite(given).map(g => [g.name, g.sectors, g.stations.length]), has: [M.hasSites(given), M.hasSites([given[0]])], words: M.sitesInWords(given), before: [M.beforeMast(2, 1), M.beforeMast(2, 3)] };", s)
    assert found["groups"] == [["J", False, 1], ["M", True, 3], ["A-1", False, 1]] and found["has"] == [True, False]
    assert found["words"] == "J, M with 3 sectors and A-1" and found["before"][0] == 0 and abs(found["before"][1] - 1 / math.sqrt(3)) < 1e-9


# ------------------------------------------------------------------------------------------- Export
def test_joined_sectors_in_the_plan(runs, tmp_path):
    (tmp_path / ".rtviewer").write_text(json.dumps({"rtviewer": 1, "name": "sites", "runs": [str(runs)]}))
    store = engine.Store([tmp_path], 0.5)
    run = next(iter(store.projects.values())).runs[0]
    run_id = getattr(run, "uid", run) if not isinstance(run, str) else run
    links = store.run(run_id).links
    of_user = [l["id"] for l in links if l["ue"] == links[0]["ue"] and l["station"].startswith("M-")]
    base = {"run": run_id, "links": of_user, "settings": {}, "station_gain": False}
    apart, one = export.plan(store, base), export.plan(store, {**base, "join_sectors": True})
    assert len(of_user) == 3 and (apart["links"], one["links"]) == (3, 1) and one["links_computed"] == 3 and one["stations"] == ["M"]
    assert one["shape"][-1] == 3 * apart["shape"][-1] and one["bytes_H"] == apart["bytes_H"]
    tables = [export.plan(store, {**base, "paths": True, "join_sectors": j})["bytes_paths"] for j in (False, True)]
    assert tables[0] == tables[1] > 0                                    # the tables stay apart for each sector
    with pytest.raises(engine.BadRequest, match="some sectors of M only"):
        export.plan(store, {**base, "links": of_user[:2], "join_sectors": True})


# ------------------------------------------------------------------------------------------- the page
@pytest.fixture(scope="module")
def address(tmp_path_factory, runs, site):
    d = tmp_path_factory.mktemp("sites_park")
    park(d, runs)
    kept = newrun.options
    contract.stand_in()
    s = server.make_server(engine.Store([d], 0.5), port=0)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    yield f"http://localhost:{s.server_address[1]}/"
    s.shutdown()
    newrun.options = kept


@pytest.mark.skipif(NODE is None, reason="node not installed")
@pytest.mark.parametrize("part, checks", [("scene", 9), ("simulation", 9), ("export", 5)])
def test_the_page(address, part, checks):
    shots = os.environ.get("RTV_SHOTS")
    r = subprocess.run([NODE, str(Path(__file__).with_name("sites_check.mjs")), address, part, *(["--shots", shots] if shots else [])], capture_output=True, text=True, encoding="utf-8", timeout=280)
    if r.returncode == 2:
        pytest.skip(r.stderr.strip()[-200:])
    found = [json.loads(line) for line in r.stdout.splitlines()]
    assert r.returncode == 0 and len(found) == checks, "\n".join([*(json.dumps(x) for x in found if not x["ok"]), r.stderr])
