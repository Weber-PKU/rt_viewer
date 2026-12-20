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


def test_frame_matches_power_and_preview_rule(svc):
    f = svc.frame(RUN, 50, 0)
    assert f["link"]["preview_tick"] == 0 and f["link"]["preview_distance_ms"] == -50     # round half to even, as TrackRun
    assert svc.frame(RUN, 51, 0)["link"]["preview_tick"] == 100
    rows = f["link"]["rows"]
    assert [r["p_db"] for r in rows] == sorted((r["p_db"] for r in rows), reverse=True)
    # total power equals the sum of every path of the tick, from rtlib's own reader
    tr = svc.run(RUN).trackrun()
    x = tr.paths_at(0, 50)
    p = (np.abs(x["a"]) ** 2).sum((1, 2)) / 2
    assert f["link"]["total_db"] == pytest.approx(10 * np.log10(p.sum()), abs=0.01)
    assert f["link"]["n_paths"] == len(p)


def test_preview_geometry_and_diffuse(svc):
    pv = svc.preview(RUN, 0, 120)
    assert pv["tick"] == 100 and pv["paths"] and pv["diffuse"]["n"] > 0
    assert 0 < pv["diffuse"]["kept_share"] <= 1
    r = pv["paths"][0]
    assert len(r["pts"]) % 3 == 0 and r["pts"][:3] == pv["bs"]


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
    f = svc.frame(RUN, 120, 0)
    assert tot[120] == pytest.approx(f["link"]["total_db"], abs=0.01)
    jp = svc.series(RUN, 0, "paths", [[1, f["link"]["rows"][0]["chain"]]])
    t0 = time.time()
    while jp["status"] == "running" and time.time() - t0 < 60:
        time.sleep(0.1)
        jp = svc.series(RUN, 0, "paths", [[1, f["link"]["rows"][0]["chain"]]])
    assert jp["status"] == "done"
    assert dec(jp["series"][jp["names"][0]])[120] == pytest.approx(f["link"]["rows"][0]["p_db"], abs=0.01)


def test_bad_requests(svc):
    with pytest.raises(engine.BadRequest):
        svc.frame(RUN, 10 ** 6, 0)
    with pytest.raises(engine.NotFound):
        svc.frame(RUN, 0, 9999)
    with pytest.raises(engine.BadRequest):
        engine.compute_link(svc.store, RUN, 0)                    # /4 runs open on the track page
