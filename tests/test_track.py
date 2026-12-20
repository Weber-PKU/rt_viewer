"""Tracked world runs (campus_rt.rt_run/4): listing, frames, previews, power over time. Uses the pilot test run of the
test project and is skipped when it is absent."""
from __future__ import annotations

import base64
import time

import numpy as np
import pytest

import engine
import track
from conftest import PROJECT

RUN = "campus_rt:campus_pku/track_test/pilot_test"
pytestmark = pytest.mark.skipif(not (PROJECT / "rt_runs/campus_pku/track_test/pilot_test/run.json").exists(),
                                reason="no pilot track run")


@pytest.fixture(scope="module")
def svc():
    store = engine.Store([PROJECT], 1.0)
    return track.service(store)


def dec(o):
    return np.frombuffer(base64.b64decode(o["b64"]), np.float32).reshape(o["shape"])


def test_listed_and_old_formats_kept(svc):
    runs = {r.id: r for r in svc.store.snapshot()[1]}
    assert runs[RUN].summary()["track"] is True
    assert any(getattr(r, "kind", None) != "track" for r in runs.values())      # /1 runs are still listed


def test_link_response_matches_the_reader(svc):
    """One tick of a tracked link goes through the same code as a static link: its omni power is that of the paths
    rtlib's own reader returns, plus the preview's diffuse paths."""
    r = engine.compute_link(svc.store, RUN, 0, {}, tick=50)
    assert r["track"]["preview_tick"] == 0 and r["track"]["preview_distance_ms"] == -50     # round half to even, as TrackRun
    assert engine.compute_link(svc.store, RUN, 0, {}, tick=51)["track"]["preview_tick"] == 100
    assert r["resolved"]["times_s"] == [0.0] and r["resolved"]["speed_mps"] > 0
    x = svc.run(RUN).trackrun().paths_at(0, 50)
    assert r["counts"]["pass"]["1"]["all"] == len(x["chain"])
    first = (np.abs(x["a"][:, :, 0]) ** 2).sum(1).sum()                       # V transmitter, both receive ports
    only_first = engine.compute_link(svc.store, RUN, 0, {"filters": {"classes": ["los", "specular", "diffraction"]}}, tick=50)
    assert only_first["metrics"]["omni"]["path_gain_db"] == pytest.approx(10 * np.log10(first), abs=0.01)
    assert r["paths"]["rays"] and all(p["chain"] is not None for p in r["paths"]["rays"])
    assert r["track"]["diffuse_kept"] == r["counts"]["pass"]["2"]["all"] > 0


def test_drawn_paths_have_points_from_the_preview(svc):
    r = engine.compute_link(svc.store, RUN, 0, {}, tick=120)
    assert r["track"]["preview_tick"] == 100
    ray = r["paths"]["rays"][0]
    assert len(ray["pts"]) >= 6 and ray["pts"][:3] == r["station"]["position"]
    assert r["paths"]["n_drawable"] <= r["track"]["with_points"] + r["track"]["diffuse_kept"] + 1000


def test_world_response_and_time_range(svc):
    w = svc.world_at(RUN, 120)
    assert w["tick"] == 120 and w["agents"]["id"] and len(w["ues"]["id"]) == 16
    with pytest.raises(engine.BadRequest):
        svc.world_at(RUN, 10 ** 6)


def test_world_poses_follow_the_hermite_rule(svc):
    info = svc.run(RUN)
    p = info.poses()
    pos, yaw, vel, w, present = p.pose(np.array([1000, 1005, 1010]))
    # a knot reproduces the stored value; between knots the position moves with the velocity
    assert np.allclose(pos[0], p.z["position"][100]) and np.allclose(pos[2], p.z["position"][101])
    k = np.flatnonzero(present[1])[0]
    assert np.allclose(pos[1, k, :2], 0.5 * (pos[0, k, :2] + pos[2, k, :2]), atol=0.05)
    with pytest.raises(engine.BadRequest):
        p.pose(10 ** 6)


def test_series_total_and_path(svc):
    j = svc.series(RUN, 0, "total")
    t0 = time.time()
    while j["status"] == "running" and time.time() - t0 < 60:
        time.sleep(0.1)
        j = svc.series(RUN, 0, "total")
    assert j["status"] == "done" and j["done"] == j["total"] == 201
    tot = dec(j["series"]["total"])
    x = svc.run(RUN).trackrun().paths_at(0, 120)
    p = (np.abs(x["a"]) ** 2).sum((1, 2)) / 2
    assert tot[120] == pytest.approx(10 * np.log10(p.sum()), abs=0.01)
    k = int(np.argmax(p))
    key = [[int(x["pass"][k]), int(x["chain"][k])]]
    jp = svc.series(RUN, 0, "paths", key)
    t0 = time.time()
    while jp["status"] == "running" and time.time() - t0 < 60:
        time.sleep(0.1)
        jp = svc.series(RUN, 0, "paths", key)
    assert jp["status"] == "done"
    assert dec(jp["series"][jp["names"][0]])[120] == pytest.approx(10 * np.log10(p[k]), abs=0.01)


def test_bad_requests(svc):
    with pytest.raises(engine.BadRequest):
        engine.compute_link(svc.store, RUN, 0, {}, tick=10 ** 6)
    with pytest.raises(engine.NotFound):
        engine.compute_link(svc.store, RUN, 9999, {}, tick=0)
    with pytest.raises(engine.BadRequest):
        engine.compute_link(svc.store, RUN, 0)                    # a tracked run needs a tick


def test_health_and_export_of_a_tracked_run(svc, tmp_path):
    """The Run panel's records (server.run_health) and an export writes H [tick, RBG, port] and the path tables."""
    import json
    import export
    import server
    store = svc.store
    run = store.run(RUN)
    h = server.run_health(run)
    assert h["format"] == "campus_rt.rt_run/4" and h["sizes"]["paths"] > 0 and "monitor" in h
    est = export.estimate(store, {"run": RUN, "links": [0, 1], "t0_ms": 0, "t1_ms": 10, "step_ms": 5})
    assert (est["ticks"], est["links"], est["F"], est["K"]) == (3, 2, 14, 32)
    job = export.start(store, {"run": RUN, "name": "t", "links": [1], "t0_ms": 0, "t1_ms": 10, "step_ms": 5,
                               "paths": True}, tmp_path)
    for _ in range(600):
        if job.status in ("done", "error"):
            break
        time.sleep(0.1)
    assert job.status == "done", job.error
    H = np.load(job.out / "H_link1.npy")
    meta = json.loads((job.out / "export.json").read_text())
    assert H.shape == (3, 14, 32) and np.isfinite(H).all() and meta["ticks_ms"] == [0, 5, 10]
    z = np.load(job.out / "paths_link1.npz")
    assert set(np.unique(z["tick"])) <= {0, 5, 10} and len(z["chain"]) > 0


def test_campus_rt_export_script_equals_the_viewer(svc, tmp_path):
    """campus_rt's tools/track_export.py (rtlib.synth) gives the viewer's H for the stored passes and the preview, so
    its full-diffuse exports are on the same footing; server_commands names the script."""
    import json
    import subprocess
    import sys
    import export
    store = svc.store
    run = store.run(RUN)
    for d in ("none", "preview"):
        spec = {"run": RUN, "name": d, "links": [3, 40], "t0_ms": 0, "t1_ms": 10, "step_ms": 5, "diffuse": d}
        job = export.start(store, spec, tmp_path / "v")
        for _ in range(600):
            if job.status in ("done", "error"):
                break
            time.sleep(0.1)
        assert job.status == "done", job.error
        sp = tmp_path / f"spec_{d}.json"
        sp.write_text(json.dumps({**export.script_spec(spec, [0, 5, 10], [3, 40]), "device": "cpu"}))
        r = subprocess.run([sys.executable, "-s", str(export.CAMPUS_RT / "tools" / "track_export.py"), str(run.path), str(sp),
                            str(tmp_path / f"s_{d}")], capture_output=True, text=True, cwd=str(export.CAMPUS_RT))
        assert r.returncode == 0, r.stdout[-500:] + r.stderr[-500:]
        for lid in (3, 40):
            a = np.load(job.out / f"H_link{lid}.npy"); b = np.load(tmp_path / f"s_{d}" / f"H_link{lid}.npy")
            assert np.sum(np.abs(a - b) ** 2) <= 1e-10 * np.sum(np.abs(a) ** 2)
    assert "track_export.py" in export.server_commands(store, {"run": RUN, "links": [3]})["text"]
