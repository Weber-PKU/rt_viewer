"""Runs of moving scenes: listing, frames, previews, power over time. Uses the project
pilot_8s and is skipped when it is absent."""
from __future__ import annotations

import os
import subprocess
import base64
import json
import shutil
import threading
import time
from pathlib import Path

import numpy as np
import pytest

import engine
import export
import reader
import server
import tools
import track
from conftest import PROJECT, TRACKED

RUN = "pilot_8s:campus_pku/pilot_8s"
pytestmark = pytest.mark.skipif(not (TRACKED / ".rtviewer").exists(),
                                reason="no pilot track run")


@pytest.fixture(scope="module")
def svc():
    store = engine.Store([PROJECT, TRACKED], 1.0)
    return track.service(store)


def dec(o):
    return np.frombuffer(base64.b64decode(o["b64"]), np.float32).reshape(o["shape"])


def test_both_kinds_are_listed(svc):
    runs = {r.id: r for r in svc.store.snapshot()[1]}
    assert runs[RUN].summary()["track"] is True
    assert any(not r.moving for r in runs.values())


def test_link_response_matches_the_reader(svc):
    """One tick of a tracked link goes through the same code as a static link: its omni power is that of the paths
    the engine's own reader returns, plus the preview's diffuse paths."""
    r = engine.compute_link(svc.store, RUN, 0, {}, tick=50)
    assert r["track"]["preview_tick"] == 0 and r["track"]["preview_distance_ms"] == -50     # round half to even, as TrackRun
    assert engine.compute_link(svc.store, RUN, 0, {}, tick=51)["track"]["preview_tick"] == 100
    assert r["resolved"]["times_s"] == [0.0] and r["resolved"]["speed_mps"] > 0
    x = svc.run(RUN).data.store.paths_at(0, 50)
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
    assert w["tick"] == 120 and w["agents"]["id"] and set(w["ues"]["id"]) == {l["ue"] for l in svc.run(RUN).links}
    with pytest.raises(engine.BadRequest):
        svc.world_at(RUN, 10 ** 6)


def test_world_poses_follow_the_hermite_rule(svc):
    bodies = svc.run(RUN).world().bodies
    p = bodies.pose(np.array([1000, 1005, 1010]))
    # a knot reproduces the stored value; between knots the position moves with the velocity
    assert np.allclose(p.position[0], bodies.traj["position"][100]) and np.allclose(p.position[2], bodies.traj["position"][101])
    k = np.flatnonzero(p.present[1])[0]
    assert np.allclose(p.position[1, k, :2], 0.5 * (p.position[0, k, :2] + p.position[2, k, :2]), atol=0.05)


def test_series_total_and_path(svc):
    j = svc.series(RUN, 0, "total")
    t0 = time.time()
    while j["status"] == "running" and time.time() - t0 < 240:
        time.sleep(0.1)
        j = svc.series(RUN, 0, "total")
    assert j["status"] == "done" and j["done"] == j["total"] == 8001
    tot = dec(j["series"]["total"])
    x = svc.run(RUN).data.store.paths_at(0, 120)
    p = (np.abs(x["a"][:, :, 0]) ** 2).sum(1)                          # V transmitter, both receive ports
    assert tot[120] == pytest.approx(10 * np.log10(p.sum()), abs=0.01)
    k = int(np.argmax(p))
    key = [[int(x["pass"][k]), int(x["chain"][k])]]
    jp = svc.series(RUN, 0, "paths", key)
    t0 = time.time()
    while jp["status"] == "running" and time.time() - t0 < 240:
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


@pytest.fixture(autouse=True)
def own_times(tmp_path, monkeypatch):
    monkeypatch.setattr(export, "TIMES", tmp_path / "times.json")         # the user's experience file stays untouched
    export._TESTS.clear()


def finished(job, seconds=120):
    t0 = time.time()
    while job.status == "running" and time.time() - t0 < seconds:
        time.sleep(0.1)
    assert job.status == "done", job.error
    return json.loads((job.out / "export.json").read_text())


def test_health_of_a_tracked_run(svc):
    h = server.run_health(svc.store.run(RUN))
    assert h["format"] == "sionna.rt.sim/moving/1" and h["sizes"]["paths"] > 0 and "monitor" in h


def test_export_equals_the_page(svc, tmp_path):
    """An export (the engine's tool) gives the channel the page shows, for the same antennas and path selection."""
    settings = {"bs": {"polarization": "V"}, "ue": {"polarization": "VH"}}
    filters = {"classes": ["los", "specular", "diffuse"], "depths": None, "materials_off": ["brick_wall"]}
    meta = finished(job := export.start(svc.store, {"run": RUN, "name": "t", "links": [3, 23], "t0_ms": 0, "t1_ms": 10, "step_ms": 5,
                                                    "diffuse": "preview", "settings": settings, "filters": filters, "device": "cpu"}, tmp_path))
    assert meta["shape"] == [3, 14, 2, 32] and meta["ticks"]["count"] == 3
    for lid in (3, 23):
        H = np.load(job.out / f"H_link{lid}.npy")
        for i, t in enumerate((0, 5, 10)):
            r = engine.compute_link(svc.store, RUN, lid, {**settings, "filters": {**filters, "prune_channel": False}}, tick=t)
            a = dec(r["H0"]).reshape(14, 64, 2)
            a = a[..., 0] + 1j * a[..., 1]
            assert np.sum(np.abs(a - H[i].reshape(14, 64)) ** 2) <= 1e-9 * np.sum(np.abs(a) ** 2)


def test_export_dataset_and_path_tables(svc, tmp_path):
    spec = {"run": RUN, "name": "d", "t0_ms": 0, "t1_ms": 19, "step_ms": 5, "layout": "dataset", "episode_ms": 10, "split": "val",
            "settings": {"bs": {"polarization": "cross"}, "ue": {"polarization": "cross"}}, "links": [0, 1, 16, 17], "device": "cpu"}
    run = svc.store.run(RUN)
    stations = {run.link[i]["station"] for i in spec["links"]}
    meta = finished(job := export.start(svc.store, spec, tmp_path))
    import torch
    d = torch.load(job.out / "val.pt")
    assert list(d["H"].shape) == meta["shape"] == [2 * len(stations), 2, 4 // len(stations), 14, 64]
    assert d["speed_kmh"].shape[0] == d["H"].shape[0] and (d["H"].abs() > 0).any()
    m = json.loads((job.out / "val_meta.json").read_text())[0]
    assert (m["num_prb"], m["rbg_size"]) == (106, 8) and len(m["episodes"]) == d["H"].shape[0]

    job = export.start(svc.store, {"run": RUN, "links": [1], "t0_ms": 0, "t1_ms": 5, "step_ms": 5, "channels": False, "paths": True}, tmp_path)
    meta = finished(job)
    z = np.load(job.out / meta["files"]["paths"]["1"][0])
    assert set(np.unique(z["p1_tick"])) == {0, 5} and len(z["p1_chain"]) == len(z["p1_types"]) and not list(job.out.glob("H_*"))


@pytest.mark.parametrize("spec, words", [
    ({"links": []}, "at least one link"), ({"links": [9999]}, "no link 9999"), ({"t1_ms": 10 ** 6}, "inside the run"),
    ({"diffuse": "preview", "settings": {"bs": {"polarization": "cross"}}}, "choose diffuse: full"),
    ({"user_ports": "all"}, "user_ports"),
    ({"filters": {"classes": []}}, "empty"), ({"layout": "dataset", "freq": "prb"}, "RBG"),
    ({"layout": "dataset", "episode_ms": 9000}, "no whole episode"), ({"wrong": 1}, "unknown field")])
def test_export_refuses_what_it_cannot_do(svc, spec, words):
    with pytest.raises(engine.BadRequest, match=words):
        export.plan(svc.store, {"run": RUN, **spec})


def test_exports_are_listed_from_the_project(svc, tmp_path, monkeypatch):
    run = svc.store.run(RUN)
    monkeypatch.setattr(run.project, "path", tmp_path)
    job = export.start(svc.store, {"run": RUN, "name": "a b", "links": [1], "t0_ms": 0, "t1_ms": 0}, tmp_path)
    finished(job)
    (x,) = export.listing(svc.store, RUN)
    assert x["id"].endswith("_a_b") and x["status"] == "done" and x["links"] == 1 and x["request"]["links"] == [1]


def test_stop_continue_and_discard(svc, tmp_path, monkeypatch):
    """A stopped export goes on from its checkpoint and ends with the files of one that never stopped."""
    monkeypatch.setenv("EXPORT_CHECKPOINT_S", "0")
    run = svc.store.run(RUN)
    monkeypatch.setattr(run.project, "path", tmp_path)
    spec = {"run": RUN, "links": [0, 1, 2, 3], "t0_ms": 0, "t1_ms": 199, "step_ms": 2, "device": "cpu",
            "settings": {"bs": {"polarization": "cross"}, "ue": {"polarization": "cross"}}}
    whole = export.start(svc.store, {**spec, "name": "whole"}, tmp_path)
    job = export.start(svc.store, {**spec, "name": "cut"}, tmp_path)
    t0 = time.time()
    while not (job.out / "state.json").exists() and time.time() - t0 < 60:
        time.sleep(0.02)
    with pytest.raises(engine.BadRequest):
        export.discard(svc.store, RUN, job.id)                       # not while it runs
    export.stop(svc.store, RUN, job.id)
    while job.status == "running" and time.time() - t0 < 60:
        time.sleep(0.05)
    x = next(e for e in export.listing(svc.store, RUN) if e["id"] == job.id)
    assert x["status"] == "stopped" and x["resumable"] and 0 < x["done"] < x["total"] == 400
    assert not export._JOBS.keys() & {str(job.out)}                  # what became of it is in its folder alone
    export.resume(svc.store, RUN, job.id)
    again = export._JOBS[str(job.out)]
    meta = finished(again)
    finished(whole)
    assert meta["sessions"] == 2 and meta["resumed_at"] >= x["done"]
    for i in range(4):
        assert np.array_equal(np.load(job.out / f"H_link{i}.npy"), np.load(whole.out / f"H_link{i}.npy"))
    assert not (job.out / "state.json").exists()
    with pytest.raises(engine.BadRequest):
        export.discard(svc.store, RUN, job.id)                       # a finished export is never deleted
    (job.out / "export.json").write_text(json.dumps({**meta, "status": "stopped"}))
    export.discard(svc.store, RUN, job.id)
    assert not job.out.exists() and whole.out.exists()
    with pytest.raises(engine.NotFound):
        export.discard(svc.store, RUN, "../paths")


def test_time_from_a_trial_then_from_experience(svc):
    spec = {"run": RUN, "links": [0, 1], "t0_ms": 0, "t1_ms": 99, "paths": True, "device": "cpu"}
    p = export.plan(svc.store, spec)
    assert p["known"] == "typical" and p["bytes_paths"] > 0 and p["facts"]["bandwidth_hz"] == 106 * 180e3
    export.measure(svc.store, spec)
    t0 = time.time()
    while (p := export.plan(svc.store, spec))["test"] == "running" and time.time() - t0 < 60:
        time.sleep(0.1)
    assert p["known"] == "test" and p["seconds"] > 0 and len(p["sample"]["db"]) == 14 and len(p["sample"]["db"][0]) == 32
    wide = export.plan(svc.store, {**spec, "t1_ms": 199})             # another range: the same speed, no new trial
    assert wide["known"] == "test" and wide["bytes_paths"] == pytest.approx(2 * p["bytes_paths"], abs=1)
    other = export.plan(svc.store, {**spec, "settings": {"bs": {"polarization": "cross"}}})
    assert other["known"] == "earlier" and other["experience"] == 1


def test_projects_root_opens_what_arrives(tmp_path):
    store = engine.Store((), 0.5)
    store.roots = [tmp_path]
    assert store.open_roots() == []
    d = tmp_path / "p"
    d.mkdir()
    (d / ".rtviewer").write_text(json.dumps({"rtviewer": 1, "name": "p", "kind": "tracked", "runs": ["."]}))
    (pr,) = store.open_roots()
    assert pr.summary()["kind"] == "tracked" and store.open_roots() == []
    store.close_project(pr.key)
    assert store.open_roots() == []                                  # closed by the user: stays closed


def test_an_export_of_a_viewer_that_is_gone(svc, tmp_path, monkeypatch):
    """It goes on by itself and is seen as running: not started twice, not discarded, and it can be stopped and continued."""
    run = svc.store.run(RUN)
    monkeypatch.setattr(run.project, "path", tmp_path)
    out = tmp_path / "exports" / "x_other"
    out.mkdir(parents=True)
    req = {"links": [0, 1, 2, 3], "t0_ms": 0, "t1_ms": 8000, "device": "cpu"}
    (out / "request.json").write_text(json.dumps(req))
    other = subprocess.Popen(tools.command("export", run.path, out / "request.json", out),
                             stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)       # as the viewer before left it
    try:
        t0 = time.time()
        while not (out / "progress.json").exists() and time.time() - t0 < 120:
            time.sleep(0.2)
        (x,) = export.listing(svc.store, RUN)
        assert (x["status"], x["elsewhere"], x["resumable"], x["total"]) == ("running", True, False, 4 * 8001)
        for act in (export.resume, export.discard):
            with pytest.raises(engine.BadRequest):
                act(svc.store, RUN, "x_other")
        again = subprocess.run(tools.command("export", run.path, out / "request.json", out), capture_output=True, text=True)
        assert again.returncode == export.BUSY and str(other.pid) in again.stdout + again.stderr and other.poll() is None
        assert export.stop(svc.store, RUN, "x_other")["status"] == "stopped"
        assert other.wait(10) is not None
        (x,) = export.listing(svc.store, RUN)
        assert x["status"] == "stopped" and x["resumable"]
        export.discard(svc.store, RUN, "x_other")
    finally:
        other.kill()


@pytest.fixture
def exports(svc, tmp_path, monkeypatch):
    """The exports folder of the run's project, empty; exports("name", status) makes an export in it that has come to this state."""
    monkeypatch.setattr(svc.store.run(RUN).project, "path", tmp_path)
    root = tmp_path / "exports"

    def make(name, status):
        (root / name).mkdir(parents=True)
        (root / name / "request.json").write_text(json.dumps({"links": [0], "t0_ms": 0, "t1_ms": 4, "device": "cpu"}))
        (root / name / "export.json").write_text(json.dumps({"status": status, "links": [0], "ticks": {"count": 5}}))
        return root / name
    return make


def test_the_folder_says_whether_an_export_is_done(svc, tmp_path, monkeypatch):
    """This viewer has stopped an export and another process has finished it since: it is done, and nobody can discard it here."""
    monkeypatch.setattr(svc.store.run(RUN).project, "path", tmp_path)
    monkeypatch.setenv("EXPORT_CHECKPOINT_S", "0")
    job = export.start(svc.store, {"run": RUN, "links": [0, 1], "t0_ms": 0, "t1_ms": 99, "device": "cpu"}, tmp_path)
    export.stop(svc.store, RUN, job.id)
    while job.status == "running":
        time.sleep(0.05)
    assert job.status == "stopped" and export.listing(svc.store, RUN)[0]["status"] == "stopped"
    other = subprocess.run(tools.command("export", svc.store.run(RUN).path, job.out / "request.json", job.out), capture_output=True, text=True)
    assert other.returncode == 0, other.stdout + other.stderr
    x = export.listing(svc.store, RUN)[0]
    assert (x["status"], x["resumable"], x["error"]) == ("done", False, None)
    for act in (export.discard, export.resume):
        with pytest.raises(engine.BadRequest):
            act(svc.store, RUN, job.id)
    assert len(list(job.out.glob("H_link*.npy"))) == 2


@pytest.mark.parametrize("since", ["written", "finished"])
def test_an_export_that_goes_on_while_it_is_discarded_is_kept(svc, exports, monkeypatch, since):
    """The state was looked at, and then a tool started by hand took the folder: it stays, under its name."""
    out = exports("x_cut", "done" if since == "finished" else "stopped")
    monkeypatch.setattr(export, "_state", lambda out: "stopped")
    lock = reader.load().module("exportlock").acquire(out) if since == "written" else None
    with pytest.raises(engine.BadRequest):
        export.discard(svc.store, RUN, "x_cut")
    lock and lock.close()
    assert (out / "request.json").exists() and [d.name for d in out.parent.iterdir() if d.is_dir()] == ["x_cut"]


def test_starting_continuing_and_discarding_take_turns(svc, exports, monkeypatch):
    out = exports("x_cut", "stopped")
    monkeypatch.setattr(export, "TURN_S", 0.3)
    lock = reader.load().module("exportlock").acquire(out.parent)                  # another viewer is at it
    for act in (lambda: export.discard(svc.store, RUN, "x_cut"), lambda: export.resume(svc.store, RUN, "x_cut"),
                lambda: export.start(svc.store, {"run": RUN, "links": [0], "t0_ms": 0, "t1_ms": 4}, out.parent.parent)):
        with pytest.raises(engine.BadRequest, match="another viewer"):
            act()
    lock.close()
    assert [d.name for d in out.parent.iterdir() if d.is_dir()] == ["x_cut"]
    export.discard(svc.store, RUN, "x_cut")
    assert not [d for d in out.parent.iterdir() if d.is_dir()]


def test_a_started_export_is_seen_by_everybody_at_once(svc, exports, tmp_path):
    """When start returns, the tool holds the folder: no other viewer takes it for one that was cut off."""
    job = export.start(svc.store, {"run": RUN, "links": [0, 1, 2, 3], "t0_ms": 0, "t1_ms": 8000, "device": "cpu"}, tmp_path)
    who = reader.load().module("exportlock").holder(job.out)
    export.stop(svc.store, RUN, job.id)
    while job.status == "running":
        time.sleep(0.05)
    assert who["pid"] != os.getpid()


def test_looking_at_an_export_does_not_keep_its_tool_out(tmp_path):
    """Viewers ask again and again who writes a folder. A look that took the lock for a moment made the tool find it taken now and then, and an
    export or a run that was just started ended at once (this is what failed above, once in a while)."""
    lock, over, refused = reader.load().module("exportlock"), threading.Event(), 0

    def look():
        while not over.is_set():
            lock.holder(tmp_path)
    viewers = [threading.Thread(target=look) for _ in range(2)]
    for v in viewers:
        v.start()
    try:
        for _ in range(200):
            try:
                with lock.writing(tmp_path):
                    pass
            except lock.Busy:
                refused += 1
    finally:
        over.set()
    assert refused == 0


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_the_power_of_every_station_is_offered_in_export():
    httpd = server.make_server(engine.Store([TRACKED], 0.5), "127.0.0.1", 0)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        r = subprocess.run([shutil.which("node"), str(Path(__file__).with_name("export_check.mjs")), f"http://localhost:{httpd.server_address[1]}/"], capture_output=True, text=True, encoding="utf-8", timeout=120)
    finally:
        httpd.shutdown(), httpd.server_close()
    if r.returncode == 2:
        pytest.skip(r.stderr.strip()[-200:])
    found = [json.loads(line) for line in r.stdout.splitlines()]
    assert r.returncode == 0 and len(found) == 4, "\n".join([*(json.dumps(x, ensure_ascii=False) for x in found if not x["ok"]), r.stderr])


def test_a_trial_that_ends_while_the_plan_is_made_is_not_half_told(svc, monkeypatch):
    """The page asks again as long as the trial runs. Were it told "done" without the figures of the trial, it would never show them."""
    spec = {"run": RUN, "links": [0], "t0_ms": 0, "t1_ms": 99, "device": "cpu", "freq": "prb"}
    key, seen = export._key(svc.store.run(RUN), spec), export._experience()
    t = {"status": "running"}
    monkeypatch.setitem(export._TESTS, key, t)
    monkeypatch.setattr(export, "_experience", lambda: t.update(status="done", result={"load_s": 1, "link_tick_s": {"N": 0.1}, "decode_s": 0, "path_bytes": None, "sample": {"db": [[0]]}}) or seen)
    p = export.plan(svc.store, spec)
    assert p["test"] == "running" and p["known"] != "test"
    p = export.plan(svc.store, spec)
    assert p["test"] == "done" and p["known"] == "test" and p["sample"]


def test_the_power_of_every_station_with_an_export(svc, exports, tmp_path):
    """Of a user's serving link alone: it computes the links of the other stations too, and its time, progress and totals count them."""
    run = svc.store.run(RUN)
    one = run.links[0]
    mine = [l for l in run.links if l["ue"] == one["ue"]]
    spec = {"run": RUN, "links": [one["id"]], "t0_ms": 0, "t1_ms": 9, "device": "cpu"}
    off, on = export.plan(svc.store, {**spec, "station_gain": False}), export.plan(svc.store, {**spec, "station_gain": True})
    assert len(mine) > 1 and (off["links"], off["links_computed"], on["links"], on["links_computed"]) == (1, 1, 1, len(mine)) and export.plan(svc.store, spec)["links_computed"] == 1
    assert export.plan(svc.store, {**spec, "layout": "dataset", "episode_ms": 10})["station_gain"] is True
    long = {**spec, "t1_ms": 7999}
    a, b = (export.plan(svc.store, {**long, "station_gain": g}) for g in (False, True))
    assert b["known"] == a["known"] and b["seconds"] > 1.5 * a["seconds"] and export._key(run, spec) == export._key(run, {**spec, "station_gain": True})
    assert export._key(run, {**spec, "diffuse": "full"}) == export._key(run, {**spec, "diffuse": "full", "station_gain": False}) != export._key(run, {**spec, "diffuse": "full", "layout": "dataset"})
    job = export.start(svc.store, {**spec, "station_gain": True}, tmp_path)
    while job.status == "running":
        time.sleep(0.05)
    assert job.status == "done" and job.total == 10 * len(mine), job.error
    gain, H, about = np.load(job.out / "station_gain.npy"), np.load(job.out / f"H_link{one['id']}.npy"), export._record(job.out)
    assert gain.shape == (10, 1, len(run.stations)) and np.allclose(gain[:, 0, about["station_gain"]["stations"].index(one["station"])], (np.abs(H) ** 2).mean((1, 2, 3)), rtol=1e-4)
    assert export._computed(run, about) == len(mine) and export._computed(run, {**about, "station_gain": None}) == 1


def test_the_end_of_an_export_is_written_only_by_who_holds_it(svc, exports):
    done, taken = exports("x_done", "done"), exports("x_taken", "running")
    assert export._close(done, status="stopped") == "done" and export._record(done)["status"] == "done"
    lock = reader.load().module("exportlock").acquire(taken)
    assert export._close(taken, status="stopped") == "running" and export._record(taken)["status"] == "running"
    lock.close()
    assert export._close(taken, status="stopped") == "stopped" and export._record(taken)["finished"]


def test_what_is_being_deleted_is_not_an_export(svc, exports):
    """A deletion that was cut off leaves a folder that is not listed, cannot be named, and goes with the next one."""
    left, out = exports(export.ASIDE + "x_old-12345678", "stopped"), exports("x_cut", "error")
    assert [x["id"] for x in export.listing(svc.store, RUN)] == ["x_cut"]
    with pytest.raises(engine.NotFound):
        export.resume(svc.store, RUN, left.name)
    export.discard(svc.store, RUN, "x_cut")
    assert not left.exists() and not out.exists()


def test_a_trial_that_was_overtaken_is_forgotten_not_failed(svc):
    a, b = ({"run": RUN, "links": [0], "t0_ms": 0, "t1_ms": 99, "device": "cpu", "freq": f} for f in ("rbg", "prb"))
    export.measure(svc.store, a)
    export.measure(svc.store, b)                                        # the choice moved on
    p = export.plan(svc.store, a)
    assert p["test"] is None and p["test_error"] is None
    for t in export._TESTS.values():
        t.get("process") and t["process"].kill()


def test_overview_power_is_the_path_gain_of_the_page(svc):
    """The export table and the power chart show the page's path gain (V transmitter, both receive ports, no diffuse)."""
    ov = server.run_overview(svc.store.run(RUN), bins=8001)
    r = engine.compute_link(svc.store, RUN, 9, {"filters": {"classes": ["los", "specular", "diffraction"]}}, want_h=False, tick=4500)
    want = r["metrics"]["omni"]["path_gain_db"]
    job = svc.series(RUN, 9, "total")
    while job["status"] == "running":
        time.sleep(0.2); job = svc.series(RUN, 9, "total")
    assert abs(dec(job["series"]["total"])[4500] - want) < 0.01
    assert abs(ov["links"]["9"]["db"][4500] - want) < 0.06              # written with one decimal


# ------------------------------------------------------------------------------------------- Doppler and pruning
def test_doppler_is_the_solved_shift_with_the_bodies_in_motion(svc):
    """The label of a path and the spectrum take the shift the run has solved, not one worked out from the user's speed alone;
    diffuse previews store none and say so."""
    run = svc.store.run(RUN)
    r = engine.compute_link(svc.store, RUN, 0, {"draw": {"n": 3000, "rel_db": None, "basis": "omni"}}, want_h=False, tick=0)
    lp = svc.link_paths(run, svc.link_at(run, 0, 0), 0)
    solved = {(p.k, int(c)): f for p in lp.passes if p.k != 2 for c, f in zip(p.chain, p.doppler)}
    own = lp.k_r @ np.asarray(r["resolved"]["velocity"]) / r["resolved"]["wavelength_m"]
    rays = r["paths"]["rays"]
    main = [p for p in rays if p["pass"] != 2]
    assert main and all(p["fd_hz"] == pytest.approx(solved[p["pass"], p["chain"]], abs=1e-3) for p in main)
    assert max(abs(p["fd_hz"] - own[p["i"]]) for p in main) > 10                       # bodies move too, so the two differ
    assert all(p["fd_hz"] is None for p in rays if p["pass"] == 2) and any(p["pass"] == 2 for p in rays)
    sp = r["spectra"]["doppler"]
    fd = np.concatenate([p.doppler for p in lp.passes])
    known = np.isfinite(fd)
    assert sp["edges"][1] >= np.abs(fd[known]).max() and sp["edges"][1] > 2 * r["resolved"]["fd_max_hz"]
    assert dec(sp["omni"]).sum() == pytest.approx(lp.omni[known].sum(), rel=1e-4)      # every solved path is inside the axis
    assert sp["unknown"]["omni"] == pytest.approx(lp.omni[~known].sum() / lp.omni.sum(), rel=1e-6)


def test_only_so_many_curves_are_worked_out_at_a_time(svc, monkeypatch):
    """A newer request lets the oldest unfinished one go; what is ready stays."""
    monkeypatch.setattr(track, "JOBS_RUNNING", 2)
    own = track.Service(svc.store)
    own.series(RUN, 0, "total")
    keys = []
    for k in range(4):
        own.series(RUN, 0, "snr", settings={"noise": {"nf_db": 5 + k}, "filters": {"prune_channel": True}})
        keys.append(next(reversed(own.jobs)))
        assert sum(j.thread.is_alive() and not j.cancel for j in own.jobs.values()) <= 2
    assert keys[-1] in own.jobs and keys[0] not in own.jobs and any(j.kind == "total" for j in own.jobs.values())
    for job in own.jobs.values():
        job.cancel = True


def test_snr_over_time_follows_the_pruned_channel(svc):
    """With pruning on, the SNR over time is the Metrics card's, not the one stored for all paths."""
    st = {"filters": {"prune_channel": True}, "draw": {"n": 1}}
    info = svc.run(RUN)
    assert svc.stored_gain(info, info.link[0], {}) is not None and svc.stored_gain(info, info.link[0], st) is None
    card = lambda s: np.ravel(engine.compute_link(svc.store, RUN, 0, s, want_h=False, tick=0)["metrics"]["panel"]["snr_db"])[0]
    t0 = time.time()
    while not (j := svc.series(RUN, 0, "snr", settings=st))["done"] and time.time() - t0 < 60:
        time.sleep(0.1)
    for job in svc.jobs.values():
        job.cancel = True                                             # the first samples are enough
    assert dec(j["series"]["snr"])[0] == pytest.approx(card(st), abs=0.02) and abs(card(st) - card({})) > 1
