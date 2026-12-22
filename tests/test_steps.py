"""Runs of moving scenes other than the usual one: another time step than 1 ms, users without bodies, a user who leaves; and the curves
stored with a run. They are made from the first 41 solutions of pilot_8s (cut_run), so every answer is known."""
from __future__ import annotations

import json
import shutil
import subprocess
import time

import numpy as np
import pytest

import engine
import export
import reader
import tools
import track
from conftest import TMP, TRACKED
from test_bench import needs_node
from test_track import dec, finished, own_times  # noqa: F401  (own_times keeps the user's file of export times untouched)

pytestmark = pytest.mark.skipif(not (TRACKED / ".rtviewer").exists(), reason="no pilot track run")
RUN, SRC = "half:half", TRACKED / "runs/campus_pku/pilot_8s"
LINKS, N = (3, 23), 40                                              # links kept; steps after the first


def cut_run(name: str, solve_ms: float, change=lambda folder: None):
    """(service, reader of the source run) with a run of its own open: the first solutions of pilot_8s for two links, relabelled as if
    they had been made every solve_ms, so that every answer is known. change(folder) edits it before its curves are made."""
    tr = reader.load().module("trackrun")
    src, p = tr.TrackRun(SRC), TMP / name
    r = p / name
    r.mkdir(parents=True)
    links = [l for l in src.links if l["id"] in LINKS]
    names, stop = {l["station"] for l in links}, round(N * solve_ms)
    for d in ("scene", "world"):
        shutil.copytree(SRC / d, r / d)
    shutil.copy(SRC / "objects.json", r / "objects.json")
    w = lambda f, x: (r / f).write_text(json.dumps(x), encoding="utf-8")
    w("links.json", links); w("stations.json", [s for s in src.stations if s["name"] in names])
    w("run.json", {**src.run, "name": name, "blocks": {}, "links": len(links), "ue_ids": sorted({l["ue"] for l in links}),
                   "time": {**src.run["time"], "start_ms": 0, "stop_ms": stop, "solve_ms": solve_ms}})
    for s in names:
        for f in (f"chains/{s}_pass1.npz", f"chains/{s}_pass2.npz", *(f"preview/{s}/{t:07d}.npz" for t in range(0, stop + 1, src.run["time"]["preview_ms"]))):
            (r / f).parent.mkdir(parents=True, exist_ok=True); shutil.copy(SRC / f, r / f)
        b = tr.BlockWriter(s, 0, N * solve_ms)
        for k in range(N + 1):
            for l in links:
                if l["station"] == s:
                    x = src.paths_at(l["id"], k)
                    b.add(1, np.full(len(x["chain"]), l["id"]), k, x)
        b.write(r / "paths" / s / "0000000.npz", {l["id"]: l["tau_ref_s"] for l in links})
    change(r)
    (p / ".rtviewer").write_text(json.dumps({"rtviewer": 1, "name": name, "runs": ["."]}), encoding="utf-8")
    subprocess.run(tools.command("check", r, "--series", "--no-gpu"), check=True, capture_output=True, timeout=170)
    return track.service(engine.Store([p], 1.0)), src


@pytest.fixture(scope="module")
def half():
    return cut_run("half", 0.5)


def series(svc, link, kind, run=RUN, **kw):
    t0 = time.time()
    while (j := svc.series(run, link, kind, **kw))["status"] == "running" and time.time() - t0 < 60:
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


@pytest.mark.parametrize("solve_ms,step", [(4, 8), (0.4, 10)])
def test_snr_over_time_goes_by_whole_solutions(solve_ms, step):
    """About every 10 ms, at times that have a solution: 8 ms where one is made every 4 ms. The stored gain and the values worked out
    for another antenna lie at the same times, and each equals the Metrics card there."""
    name = f"every{solve_ms}".replace(".", "_")
    svc, _ = cut_run(name, solve_ms)
    run = f"{name}:{name}"
    info = svc.run(run)
    for st, kept in (({}, True), ({"bs": {"polarization": "cross"}}, False)):
        j = series(svc, 3, "snr", run, settings=st)
        assert j["step"] == step and j["total"] == j["done"] == int(N * solve_ms / step) + 1 and (svc.stored_gain(info, info.link[3], st) is not None) is kept
        card = engine.compute_link(svc.store, run, 3, st, want_h=False, tick=step)["metrics"]["panel"]
        assert dec(j["series"]["snr"])[1] == pytest.approx(np.ravel(card["snr_db"])[0], abs=0.02)


def leave_at_30_ms(folder):
    """The user of link 3 leaves the scene with the body that carries it."""
    ue = next(l["ue"] for l in json.loads((folder / "links.json").read_text(encoding="utf-8")) if l["id"] == 3)
    body = json.loads((folder / "world/agents.json").read_text(encoding="utf-8"))["ues"][ue]["agent_id"]
    z = dict(np.load(folder / "world/traj.npz"))
    z["present"][3:, body] = False
    np.savez(folder / "world/traj.npz", **z)


def test_a_user_who_has_left_has_no_paths():
    """Neither the stored ones nor the diffuse paths of a preview from before: the page says that the user is gone."""
    svc, src = cut_run("left", 4, leave_at_30_ms)
    here, gone = (engine.compute_link(svc.store, "left:left", 3, {}, tick=t) for t in (20, 48))
    ue = here["link"]["ue"]
    assert here["track"]["preview_tick"] == gone["track"]["preview_tick"] == 0
    assert here["link"]["present"] and here["counts"]["pass"]["2"]["all"] > 0 and here["counts"]["total"]["all"] > 0
    assert not gone["link"]["present"] and gone["counts"]["total"]["all"] == 0 and gone["no_power"] and gone["paths"]["rays"] == []
    assert any(w["kind"] == "absent" and f"User {ue} is not in the scene" in w["text"] for w in gone["warnings"])
    assert not any(w["kind"] == "absent" for w in here["warnings"])
    assert ue in svc.world_at("left:left", 20)["ues"]["id"] and ue not in svc.world_at("left:left", 48)["ues"]["id"]
    d = svc.run("left:left").details()["track"]
    assert len(d["ue_tracks"][str(ue)]) == 3 and np.allclose(gone["link"]["position"], d["ue_tracks"][str(ue)][-1], atol=0.01)       # where it was seen last


WALK = {"start": [0, 0, 1.5], "end": [30, 40, 1.5], "speed": 2.0}


def straight_walks(folder):
    """The world of a job of the kind "tracks": users who stand or walk along a line, and no bodies."""
    shutil.rmtree(folder / "world")
    links = json.loads((folder / "links.json").read_text(encoding="utf-8"))
    a, b = links[0]["ue"], links[1]["ue"]
    (folder / "world.json").write_text(json.dumps({"kind": "tracks", "ues": [{"id": a, "ue_seed": a, "track": WALK, "t0_ms": 40}, {"id": b, "ue_seed": b, "position": [5, 6, 1.5]}]}), encoding="utf-8")
    r = folder / "run.json"
    r.write_text(json.dumps({**json.loads(r.read_text(encoding="utf-8")), "world": {"kind": "tracks", "ue_orientation": "heading"}}), encoding="utf-8")


def test_users_who_walk_without_bodies():
    svc, _ = cut_run("walks", 4, straight_walks)
    run, info = "walks:walks", svc.run("walks:walks")
    d = info.details()
    walker, stands = (l["ue"] for l in info.links)
    assert d["track"]["agents"] == [] and {u["id"]: u["agent"] for u in d["track"]["ues"]} == {walker: None, stands: None}
    assert d["links"][0]["position"] == [0, 0, 1.5] and d["links"][1]["position"] == [5, 6, 1.5]
    w = svc.world_at(run, 140)
    assert w["agents"]["id"] == [] and np.allclose(w["ues"]["pos"][w["ues"]["id"].index(walker)], [0.12, 0.16, 1.5])          # 0.1 s at 2 m/s
    r = engine.compute_link(svc.store, run, info.links[0]["id"], {}, tick=140)
    assert r["resolved"]["speed_mps"] == pytest.approx(2) and r["resolved"]["ue_orientation_deg"][0] == pytest.approx(np.degrees(np.arctan2(4, 3)))
    assert engine.compute_link(svc.store, run, info.links[1]["id"], {}, tick=140)["resolved"]["speed_mps"] == 0
    m = info.world().motion(info.t0, info.t1)
    assert m["agents"] == [] and m["state"]["shape"] == [m["steps"], 2, 8] and [u["id"] for u in m["users"]] == w["ues"]["id"]


@needs_node
@pytest.mark.parametrize("solve_ms", [0.4, 0.5, 1, 1.5, 4, 10])
def test_the_export_form_starts_with_times_the_run_has(half, solve_ms):
    """What the page fills in is accepted by the engine's rules, at every solving step."""
    from test_bench import run_js
    step, *starts = run_js("util.js", "return [M.exportStep(given), ...[0, 7, 10.5, 1234].map(t => M.solvedMs(t, given))]", solve_ms)
    info = half[0].run(RUN)
    for t0 in starts:
        run = {**info.info, "time": {**info.info["time"], "start_ms": 0, "stop_ms": 6000, "solve_ms": solve_ms}}
        p = reader.load().module("exportspec").plan(run, info.links, list(info.stations.values()), info.objects, {"t0_ms": t0, "t1_ms": t0 + 999, "step_ms": step})
        assert p.ticks[0] == t0 and p.step_ms == step >= 1 and step < 1 + solve_ms


@needs_node
def test_the_page_moves_users_without_bodies(half):
    from test_bench import run_js
    world = track.World(lambda t: reader.load().module("users").Users([7], np.array([[t / 1000, 0, 1.5]]), np.array([[1.0, 0, 0]]), np.zeros((1, 3))))
    out = run_js("motion.js", "const m = new M.Motion(given); m.at(250); return [m.usersNow(), m.track(m.users[0]).length, m.agents.length]", world.motion(0, 1000))
    assert out[0][0]["id"] == 7 and out[0][0]["on"] and np.allclose(out[0][0]["position"], [0.25, 0, 1.5]) and out[1:] == [11, 0]
