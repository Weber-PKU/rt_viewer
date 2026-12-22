"""Tracked runs at another time step than 1 ms, the curves stored with a run, and the New simulation requests. The half-ms run is
made from the first 41 ms of pilot_8s (its solutions relabelled as 0, 0.5 ... 20 ms), so every answer is known."""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
import time

import numpy as np
import pytest

import engine
import export
import newrun
import track
from conftest import TMP, TRACKED
from test_track import dec, finished, own_times  # noqa: F401  (own_times keeps the user's file of export times untouched)

pytestmark = pytest.mark.skipif(not (TRACKED / ".rtviewer").exists(), reason="no pilot track run")
RUN, SRC = "half:half", TRACKED / "runs/campus_pku/pilot_8s"
LINKS, N = (3, 23), 40                                              # links kept; steps after the first


@pytest.fixture(scope="module")
def half():
    """(service, reader of the source run) with the half-ms run open."""
    lib = export._xs().__name__.rsplit(".", 1)[0]
    import importlib
    tr = importlib.import_module(f"{lib}.trackrun")
    src, p = tr.TrackRun(SRC), TMP / "half"
    r = p / "half"
    r.mkdir(parents=True)
    links = [l for l in src.links if l["id"] in LINKS]
    names = {l["station"] for l in links}
    for d in ("scene", "world"):
        shutil.copytree(SRC / d, r / d)
    for f in ("objects.json",):
        shutil.copy(SRC / f, r / f)
    w = lambda f, x: (r / f).write_text(json.dumps(x), encoding="utf-8")
    w("links.json", links); w("stations.json", [s for s in src.stations if s["name"] in names])
    w("run.json", {**src.run, "format": "campus_rt.rt_run/5", "name": "half", "blocks": {}, "links": len(links),
                   "time": {**src.run["time"], "start_ms": 0, "stop_ms": N // 2, "solve_ms": 0.5}})
    for s in names:
        for f in (f"chains/{s}_pass1.npz", f"chains/{s}_pass2.npz", f"preview/{s}/0000000.npz"):
            (r / f).parent.mkdir(parents=True, exist_ok=True); shutil.copy(SRC / f, r / f)
        b = tr.BlockWriter(s, 0, N / 2)
        for k in range(N + 1):
            for l in links:
                if l["station"] == s:
                    x = src.paths_at(l["id"], k)
                    b.add(1, np.full(len(x["chain"]), l["id"]), k, x)
        b.write(r / "paths" / s / "0000000.npz", {l["id"]: l["tau_ref_s"] for l in links})
    shutil.copytree(export.RTFLOW / "rtlib", p / "rtlib", ignore=shutil.ignore_patterns("__pycache__"))
    (p / ".rtviewer").write_text(json.dumps({"rtviewer": 1, "name": "half", "runs": ["."], "library": {"rtlib": "."}}), encoding="utf-8")
    subprocess.run([sys.executable, "-s", str(export.RTFLOW / "tools/track_check.py"), str(r), "--series", "--no-gpu"], check=True, capture_output=True, timeout=170)
    return track.service(engine.Store([p], 1.0)), src


def series(svc, link, kind, **kw):
    t0 = time.time()
    while (j := svc.series(RUN, link, kind, **kw))["status"] == "running" and time.time() - t0 < 60:
        time.sleep(0.05)
    assert j["status"] == "done", j["error"]
    return j


def test_a_solution_between_two_milliseconds(half):
    svc, src = half
    info = svc.run(RUN)
    assert info.summary()["time"]["step_ms"] == 0.5 and info.steps == N + 1
    r = engine.compute_link(svc.store, RUN, 3, {}, tick=10.5)
    assert r["track"]["tick"] == 10.5 and r["counts"]["pass"]["1"]["all"] == len(src.paths_at(3, 21)["chain"])
    assert engine.compute_link(svc.store, RUN, 3, {}, tick=10)["track"]["tick"] == 10
    with pytest.raises(engine.BadRequest, match="solved every 0.5 ms"):
        engine.compute_link(svc.store, RUN, 3, {}, tick=10.25)
    a, b, c = (np.array(svc.world_at(RUN, t)["ues"]["pos"]) for t in (10, 10.5, 11))
    assert np.allclose(b, (a + c) / 2, atol=1.1e-3) and not np.allclose(a, c)


def test_curves_are_read_and_equal_the_blocks(half):
    svc, src = half
    info = svc.run(RUN)
    j = series(svc, 23, "total")
    kept = {k: dec(v) for k, v in j["series"].items()}
    assert j["step"] == 0.5 and j["total"] == N + 1
    p = (np.abs(src.paths_at(23, 21)["a"][:, :, 0]) ** 2).sum(1)
    assert kept["total"][21] == pytest.approx(10 * np.log10(p.sum()), abs=0.01) and kept["count"][21] == len(p)
    slow = track.SeriesJob(svc, info, 23, "total", None)                    # the same, from the blocks
    slow._run_total(ranking=True)
    for k, v in kept.items():
        assert np.allclose(v, slow.arrays[k], atol=1e-3, equal_nan=True), k
    assert set(series(svc, 23, "curves")["names"]) == set(track.CURVES)


def test_stored_snr_is_the_metrics_snr(half):
    """The SNR of the run's own antennas comes from the stored gain; a changed noise figure is applied to it, a changed antenna
    is computed. Each equals the Metrics card."""
    svc, _ = half
    info = svc.run(RUN)
    for st, kept in (({}, True), ({"noise": {"nf_db": 5.0}}, True), ({"bs": {"polarization": "cross"}, "ue": {"polarization": "cross"}}, False)):
        assert (svc.stored_gain(info, info.link[3], st) is not None) is kept
        j = series(svc, 3, "snr", settings=st)
        assert j["step"] == 10 and j["total"] == 3
        m = engine.compute_link(svc.store, RUN, 3, st, want_h=False, tick=10)["metrics"]["panel"]
        assert dec(j["series"]["snr"])[1] == pytest.approx(np.ravel(m["snr_db"])[0], abs=0.02)


def test_export_at_half_ms_equals_the_page(half, tmp_path):
    svc, _ = half
    ask = {"run": RUN, "name": "t", "links": [3], "t0_ms": 0, "t1_ms": 2, "device": "cpu", "paths": True}
    meta = finished(job := export.start(svc.store, {**ask, "step_ms": 0.5}, tmp_path))
    H = np.load(job.out / meta["files"]["H"]["3"])
    assert H.shape[0] == 5 and meta["ticks"]["step_ms"] == 0.5
    x = np.load(job.out / meta["files"]["paths"]["3"][0])
    assert sorted(set(x["p1_tick"])) == [0, 0.5, 1, 1.5, 2]
    s = {"filters": {"classes": ["los", "specular", "diffraction"]}}
    r = engine.compute_link(svc.store, RUN, 3, s, tick=1.5)
    a = dec(r["H0"])
    assert np.linalg.norm((a[..., 0] + 1j * a[..., 1]).ravel() - H[3].ravel()) < 3e-5 * np.linalg.norm(H[3])
    with pytest.raises(engine.BadRequest, match="multiple of the 0.5 ms"):
        export.plan(svc.store, {**ask, "step_ms": 0.75})


def test_new_simulation(half, tmp_path, monkeypatch):
    """A site with one world: what it offers, a job described and saved, and refused when it is wrong or there already."""
    site = tmp_path / "site"
    (site / "modeling/s/v1/rt/simple").mkdir(parents=True)
    (site / "channels/s/worlds/w").mkdir(parents=True)
    shutil.copytree(SRC / "world", site / "channels/s/worlds/w/data")
    shutil.copy(SRC / "scene/scene.xml", site / "modeling/s/v1/rt/simple/s.xml")
    (site / ".rtsite").write_text(json.dumps({"site": "s", "name": "mysite", "scene": {"version": "v1"}}))
    (site / "channels/s/links_v1.json").write_text(json.dumps({"base_stations": [{"name": "A"}, {"name": "B"}], "links": [{"id": 0}]}))
    monkeypatch.setenv("RTV_SITE", str(site))
    svc, _ = half
    o = newrun.options(svc.store)
    assert [w["id"] for w in o["worlds"]] == ["w"] and len(o["worlds"][0]["users"]) == 16 and o["stations"] == ["A", "B"]
    job = {**o["tracked"], "name": "mine", "discovery_ms": 40, "solve_ms": 2}
    job["world"]["id"] = "w"
    d = newrun.describe(job)
    assert not d["problems"], d["problems"]
    assert d["job"]["preview_ms"] % d["job"]["diffuse_discovery_ms"] == 0 and len(d["advice"]) == 1 and d["estimate"]["seconds"] > 60
    r = newrun.save(svc.store, job, {"alias": "host", "projects": "/data/p", "gpu": 1})
    with open(r["path"], encoding="utf-8") as f:
        assert json.load(f)["solve_ms"] == 2
    assert "pipeline.sh jobs/track/mine.json /data/p 1" in r["commands"] and "ssh host" in r["commands"]
    with pytest.raises(engine.BadRequest, match="exists"):
        newrun.save(svc.store, job, {})
    assert "divide" in " ".join(newrun.describe({**job, "solve_ms": 3})["problems"])
