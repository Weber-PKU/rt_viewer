"""Antennas made of elements: the page, an export and the engine's reader give one channel; what the page works out by itself (static/js/antenna.js)
is what the engine says; own presets; the far-field line. Uses the project demo_8s, which is only read."""
from __future__ import annotations

import base64
import json
import shutil
import subprocess
import time
from pathlib import Path

import numpy as np
import pytest

import antennas
import engine as E
import export
import reader
from conftest import BASE_RUN, PROJECT, PROJECTS

DEMO = PROJECTS / "demo_8s"
RUN, CARRIER = "demo:campus_pku/demo", 3.5e9
JS = Path(__file__).resolve().parents[1] / "static" / "js"
NODE = shutil.which("node")
needs_node = pytest.mark.skipif(NODE is None, reason="node not installed")
LIB = reader.load()
ANT, PRESETS = LIB.module("antenna"), LIB.module("presets")
LAM = E.wavelength(CARRIER)
preset = lambda name, params=None: PRESETS.build(name, params or {}, CARRIER)["antenna"]


@pytest.fixture(scope="module")
def store():
    if not (DEMO / ".rtviewer").exists():
        pytest.skip("the project demo_8s is not here")
    return E.Store([DEMO], cache_gb=1)


def dec(o) -> np.ndarray:
    a = np.frombuffer(base64.b64decode(o["b64"]), np.float32).reshape(o["shape"]).astype(np.float64)
    return a[..., 0] + 1j * a[..., 1]


def run_js(body: str, given=None):
    src = f"import * as A from '{(JS / 'antenna.js').as_uri()}';\nimport * as P from '{(JS / 'polar.js').as_uri()}';\nlet s = ''; for await (const c of process.stdin) s += c;\n" \
          f"const given = JSON.parse(s);\nconsole.log(JSON.stringify((() => {{ {body} }})()));\n"
    r = subprocess.run([NODE, "--input-type=module", "-e", src], input=json.dumps(given), capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


# ----------------------------------------------------------------------------------------------- one channel
MIXED = {"unit": "wavelength", "elements": [
    {"position": [0, 0, 0.5], "pattern": "patch", "polarization": "RL", "orientation_deg": [20, -5, 10]}, {"position": [0, 0.7, 0], "pattern": "cos4", "polarization": "cross", "gain_db": -3},
    {"position": [0.1, -0.7, 0], "pattern": "monopole", "polarization": "VH", "phase_deg": 70}]}
CASES = {                            # settings, whether the stored diffuse paths hold, ports at the user and at each station
    "user 2 x 2": ({"ue": preset("array", {"num_rows": 2, "num_cols": 2, "pattern": "iso", "polarization": "VH"})}, True, 8, {"N": 64, "J": 64}),
    "phone": ({"ue": preset("handheld", {"places": [1, 7, 3, 5], "grip": "one_hand"})}, True, 4, {"N": 64, "J": 64}),
    "subarrays": ({"bs": preset("subarrays", {"tilt_deg": 6}), "ue": preset("cpe")}, True, 8, {"N": 32, "J": 32}),
    "one station of its own": ({"stations": {"J": {**preset("ring", {"count": 6}), "orientation_deg": [30, 5, 0]}}}, None, 2, {"N": 64, "J": 6}),
    "mixed": ({"bs": MIXED, "ue": {"polarization": "RL", "pattern": "patch", "num_rows": 1, "num_cols": 2}}, False, 4, {"N": 6, "J": 6}),
}


@pytest.mark.parametrize("case", CASES)
def test_page_export_and_reader_give_one_channel(store, tmp_path, case):
    settings, fits, users, stations = CASES[case]
    run, t = store.run(RUN), 3210
    ids = {s: next(l["id"] for l in run.links if l["station"] == s and l["ue"] == 1) for s in ("N", "J")}
    pages, none = {}, set()
    for s, lid in ids.items():
        r = pages[s] = E.compute_link(store, RUN, lid, settings, tick=t)
        assert r["diffuse_excluded"] == (not fits if fits is not None else s == "J")
        assert (r["resolved"]["user_antenna"]["ports"], r["resolved"]["station_antenna"]["ports"]) == (users, stations[s])
        if r["diffuse_excluded"]:
            none.add(s)
        own = settings.get("stations", {}).get(s) or settings.get("bs") or {}
        turn = np.radians(own["orientation_deg"]) if own.get("orientation_deg") else None
        H = run.data.channel(lid, t, bs={k: v for k, v in own.items() if k != "orientation_deg"}, bs_orientation=turn, ue=settings.get("ue"),
                             passes=(1, 3) if s in none else None)
        page = dec(r["H0"]).reshape(H.shape)
        assert np.linalg.norm(page - H) < 1e-5 * np.linalg.norm(H) and np.linalg.norm(H) > 0
        gain = LIB.module("metrics").layer_gain(H.astype(np.complex128))
        snr = LIB.module("metrics").snr_db(10 * np.log10(gain) - 10 * np.log10(32), 44.0, -174.0, 9.0, 20.0, 106 * 12 * 15e3)
        assert r["metrics"]["panel"]["snr_db"][0] == pytest.approx(float(snr), abs=1e-3)
    for s, lid in ids.items():
        job = export.start(store, {"run": RUN, "name": "a", "links": [lid], "t0_ms": t, "t1_ms": t, "diffuse": "none" if s in none else "preview",
                                   "settings": {k: v for k, v in settings.items() if k != "stations" or s in v}, "device": "cpu"}, tmp_path)
        until = time.time() + 120
        while job.status == "running" and time.time() < until:
            time.sleep(0.05)
        assert job.status == "done", job.error
        H, page = np.load(job.out / f"H_link{lid}.npy")[0], dec(pages[s]["H0"])
        assert H.shape == (14, users, stations[s]) and np.linalg.norm(page - H.reshape(page.shape)) < 1e-5 * np.linalg.norm(page)


# What v2.1.1 said with the antennas of the run: (link, ms) -> SNR, panel power, power between the second polarisations, total through the pair of ports,
# eType II loss and path gain, all in dB.
BEFORE = {(0, 0): (31.72897, -103.125008, -101.870318, -102.673763, -5.386758, -105.354409), (0, 3210): (31.529881, -102.921136, -102.263826, -103.059435, -5.142955, -105.865824),
          (5, 0): (34.842704, -101.431318, -101.599738, -97.918354, -2.275193, -82.427963), (10, 3210): (46.665328, -89.089251, -93.584466, -84.173445, -9.893967, -86.525645)}


@pytest.mark.parametrize("at", BEFORE)
def test_with_the_antennas_of_the_run_every_number_is_as_before(store, at):
    run = store.run(RUN)
    r = E.compute_link(store, RUN, at[0], {}, tick=at[1], want_h=False)
    p = r["metrics"]["panel"]
    assert (p["snr_db"][0], p["panel_power_db"][0], p["port_pair_db"][0][1][1], r["shares"]["panel"]["total_db"], p["et2_loss_db"][0], r["metrics"]["omni"]["path_gain_db"]) == pytest.approx(BEFORE[at], abs=2e-5)
    H = run.data.channel(at[0], at[1])
    assert np.linalg.norm(dec(r["H0"]).reshape(H.shape) - H) < 1e-5 * np.linalg.norm(H)
    named = E.compute_link(store, RUN, at[0], {"bs": run.system()["panel"], "ue": run.system()["ue"]}, tick=at[1], want_h=False)
    assert named["H0"] == r["H0"] and named["metrics"] == r["metrics"]


@pytest.mark.parametrize("shape", [(1, 4), (2, 64), (3, 8), (8, 3), (8, 64)])
def test_layer_gain_for_any_number_of_ports(shape):
    import torch
    rng = np.random.default_rng(1)
    for size in (1.0, 1e-9):                                                       # as weak as a channel can be: single precision would lose its square
        H = (rng.normal(size=(2, 5, *shape)) + 1j * rng.normal(size=(2, 5, *shape))) * size
        want = (np.linalg.svd(H, compute_uv=False)[..., 0] ** 2).mean(1)
        assert np.allclose(E.layer_gain(torch.as_tensor(H.astype(np.complex64))).numpy(), want, rtol=1e-5)
        assert np.allclose(LIB.module("metrics").layer_gain(H), want, rtol=1e-9)


def test_what_the_engine_refuses_the_page_refuses(store):
    for bad, says in (({"bs": {"elements": []}}, "at least one"), ({"ue": {"num_rows": 65}}, "at most 64"), ({"bs": {"elements": [{"pattern": "horn"}]}}, "pattern"),
                      ({"stations": {"Q": {}}}, "stations.Q"), ({"ue": {"elements": [{}], "num_rows": 2}}, "either a list"), ({"bs": {"orientation_deg": [float("nan"), 0, 0]}}, "orientation"),
                      ({"bs": {"elements": [{"polarization": "V", "port": 1}, {"polarization": "VH", "port": 1}]}}, "one feed, or all two")):
        with pytest.raises(E.BadRequest, match=says):
            E.compute_link(store, RUN, 0, bad, tick=0, want_h=False)


@pytest.mark.parametrize("own, as_the_run", [({"num_rows": 1, "num_cols": 1, "pattern": "iso", "polarization": "V"}, False), ({"orientation_deg": [0, 0, 0]}, False), ({}, True), (None, True)])
def test_the_snr_over_time_is_that_of_the_stations_own_antenna(store, own, as_the_run):
    """What the run stores is for its own antennas. A station with one of its own, or turned, is computed, also when bs says something else."""
    import track
    svc, run = track.service(store), store.run(RUN)
    link = next(l for l in run.links if l["station"] == "J")
    assert (svc.stored_gain(run, link, {"stations": {"J": own}}) is not None) == as_the_run
    assert (svc.stored_gain(run, link, {"bs": {"num_rows": 2}, "stations": {"J": own}}) is not None) == as_the_run                 # it takes nothing from bs
    assert svc.stored_gain(run, link, {"stations": {"N": {"num_rows": 1}}}) is not None and svc.stored_gain(run, link, {"bs": {"num_rows": 2}}) is None
    page = E.compute_link(store, RUN, link["id"], {"stations": {"J": own}}, tick=0, want_h=False)["metrics"]["panel"]["snr_db"][0]
    assert (abs(page - BEFORE[5, 0][0]) < 1e-4) == as_the_run


def test_the_ports_shown_stay_within_the_antennas(store):
    r = E.compute_link(store, RUN, 6, {"port": {"user": 99, "station": 99}, "ue": preset("handheld")}, tick=100)
    assert r["resolved"]["port"] == {"user": 7, "station": 63} and r["channel"]["station_feeds"] == [32, 32] and r["channel"]["user_feeds"] == [8]
    each = np.frombuffer(base64.b64decode(r["channel"]["port_power_db"]["b64"]), np.float32).reshape(r["channel"]["port_power_db"]["shape"])
    pair = np.array(r["metrics"]["panel"]["port_pair_db"])
    assert each.shape == (1, 8, 64) and pair.shape == (1, 1, 2)
    assert np.allclose(10 * np.log10((10 ** (each[0, :, :32].astype(float) / 10)).mean()), pair[0, 0, 0], atol=1e-3)


# ----------------------------------------------------------------------------------------------- what the page works out by itself
KINDS = [p["id"].replace("<n>", n) for p in PRESETS.PATTERN_INFO for n in (("1", "4", "40") if "<" in p["id"] else ("",))]
LISTS = {"array": {"num_rows": 3, "num_cols": 2, "vertical_spacing": 0.7, "horizontal_spacing": 0.5, "pattern": "tr38901", "polarization": "cross"}, "mixed": MIXED,
         **{name: preset(name) for name in ("ring", "panels", "subarrays", "handheld", "cpe")}}
spec = lambda a: ANT.Antenna.of(a if "elements" in a else LIB.ArraySpec.from_dict(a), LAM)


def directions(n: int) -> np.ndarray:
    k = np.random.default_rng(3).normal(size=(n, 3))
    return np.concatenate([k / np.linalg.norm(k, axis=1, keepdims=True), np.eye(3), -np.eye(3)])


@needs_node
def test_every_element_there_is_radiates_as_in_the_engine():
    k = directions(300)
    asked = [{"elements": [{"pattern": p, "polarization": q, "orientation_deg": [30, -20, 50], "gain_db": -2}]} for p in KINDS for q in ANT.FEEDS]
    got = np.array(run_js("return given.asked.map(a => Array.from(A.gainTogether(A.model(a, given.lam), given.k)))", {"asked": asked, "lam": LAM, "k": k.ravel().tolist()}))
    for a, mine in zip(asked, got):
        x = spec(a)
        want = ANT.gain(x, k, LAM, np.full(x.num_ports, x.num_ports ** -0.5))
        assert np.abs(mine - want).max() < 3e-4 * max(want.max(), 1), a["elements"][0]                       # the patch is normalised by an integral in both


@needs_node
@pytest.mark.parametrize("name", LISTS)
def test_the_model_of_the_page_is_that_of_the_engine(name):
    a, k = LISTS[name], directions(200)
    x = spec(a)
    m = run_js("""const m = A.model(given.a, given.lam); return { ports: m.ports, n: m.numPorts, feeds: m.feeds, at: m.elements.map(e => e.position), weights: m.weights, wide: A.apertureM(m),
        gain: Array.from(A.gainTogether(m, given.k)), again: A.model(A.asList(given.a, given.lam), given.lam).ports, far: A.farFieldM(A.apertureM(m), given.lam), off: A.phaseErrorDeg(A.apertureM(m), given.lam, 7) }""",
               {"a": a, "lam": LAM, "k": k.ravel().tolist()})
    assert m["ports"] == m["again"] == x.ports.tolist() and m["n"] == x.num_ports and m["feeds"] == E.blocks(x)
    assert np.allclose(m["at"], x.positions, atol=1e-12) and np.allclose(np.array(m["weights"]) @ [1, 1j], x.weights)
    want = ANT.gain(x, k, LAM, np.full(x.num_ports, x.num_ports ** -0.5))
    assert np.abs(np.array(m["gain"]) - want).max() < 3e-4 * want.max()
    assert m["wide"] == pytest.approx(x.aperture_m) and m["far"] == pytest.approx(ANT.far_field_m(x.aperture_m, LAM)) and m["off"] == pytest.approx(ANT.phase_error_deg(x.aperture_m, LAM, 7))


BEAMS = {"64 x 32, tilted by 20 degrees": ({"num_rows": 64, "num_cols": 32, "rows_per_port": 64, "tilt_deg": 20, "pattern": "iso", "polarization": "V"}, 20.0, 10 * np.log10(2048)),
         "16 x 4, tilted by 40 degrees": ({"num_rows": 16, "num_cols": 4, "rows_per_port": 16, "tilt_deg": 40, "pattern": "iso", "polarization": "V"}, 40.0, 10 * np.log10(64)),
         "64 x 64, straight ahead": ({"num_rows": 64, "num_cols": 64, "rows_per_port": 1, "tilt_deg": 0, "pattern": "cos4", "polarization": "V"}, 0.0, 10 * np.log10(4096 * 10))}


@needs_node
@pytest.mark.parametrize("name", BEAMS)
def test_the_peak_of_a_narrow_beam_is_found(name):
    """The largest gain is told, its direction is in the picture, and the engine has the same gain there."""
    params, tilt, want = BEAMS[name]
    a = preset("subarrays", params)
    l = run_js("const l = A.lobeOf(A.model(given.a, given.lam), true); return { db: 10 * Math.log10(l.top), k: l.k, seen: 10 * Math.log10(Math.max(...l.gain)), sure: [l.sure, A.lobeOf(A.model(given.a, given.lam)).sure] }", {"a": a, "lam": LAM})
    assert l["db"] == pytest.approx(want, abs=0.01) and l["seen"] > want - 0.3
    k = np.array(l["k"])
    assert abs(k[1]) < 1e-3 and k[2] == pytest.approx(-np.sin(np.radians(tilt)), abs=1e-3)
    x = spec(a)
    assert 10 * np.log10(ANT.gain(x, k[None], LAM, np.full(x.num_ports, x.num_ports ** -0.5))[0]) == pytest.approx(l["db"], abs=0.01)
    assert l["sure"] == [True, x.aperture_m < 1]                                                       # of a free list of this size a narrower beam could be missed, which the page says


@needs_node
@pytest.mark.parametrize("name", LISTS)
def test_the_page_finds_the_elements_that_do_not_fit_as_the_engine_does(name):
    a, ch = LISTS[name], LIB.module("channel")
    for turn in ([0.3, 0.1, 0], [0.3 + 2 * np.pi, 0.1, 0], [0.5, 0.1, 0]):
        station = {"traced_ports": {"pass2": {"polarization": "cross"}}, "orientation": [0.3, 0.1, 0]}
        want = ch.mismatched(station, spec(a), np.array(turn))
        got = run_js("const o = A.mismatched(A.model(given.a, given.lam), A.rotation(given.turn), { polarization: 'cross', orientation: [0.3, 0.1, 0] }); return [o.polarization, o.orientation];", {"a": a, "lam": LAM, "turn": turn})
        assert got == [list(want[0]), list(want[1])]


@needs_node
@pytest.mark.parametrize("case", ["subarrays", "mixed", "phone"])
def test_the_page_computes_the_path_powers_of_any_pair_of_ports(store, case):
    settings = CASES[case][0]
    r = E.compute_link(store, RUN, 6, {**settings, "port": {"user": 3, "station": 5}, "draw": {"n": 80, "rel_db": -60}}, tick=3210, want_h=False)
    got = run_js("""const R = given.resolved, rad = a => a.map(x => x * Math.PI / 180), p = R.port, t = k => ({ tx: R.traced[k].tx, txOrientation: R.traced[k].tx_orientation });
        return given.rays.map(x => { const E = P.arrivingFields(x, t(x.pass), R.bs_array, rad(R.bs_orientation_deg), R.wavelength_m)[p.station]; return 10 * Math.log10(P.received(P.fieldsOf(R.ue_array, rad(R.ue_orientation_deg), x.kr, R.wavelength_m)[p.user], E) + 1e-40); })""",
                 {"resolved": r["resolved"], "rays": r["paths"]["rays"]})
    pairs = [(a, b["p_panel_db"]) for a, b in zip(got, r["paths"]["rays"]) if b["p_panel_db"] is not None]
    top = max(b for _, b in pairs)
    assert len(pairs) > 20 and max(abs(a - b) for a, b in pairs if b > top - 50) < 0.02


@needs_node
def test_a_circular_antenna_takes_the_wave_of_its_like():
    """A right-handed wave is taken whole by a right-handed element and not at all by a left-handed one, and its ellipse says so."""
    path = {"m": [[[1, 0], [0, 0]], [[0, 0], [-1, 0]]], "kt": [1, 0, 0], "kr": [-1, 0, 0]}                                   # free space: what is sent arrives (phi runs the other way at the user)
    one = lambda pol: {"elements": [{"pattern": "iso", "polarization": pol}]}
    got = run_js("""return ['R', 'L', 'V'].map(p => { const g = P.arrival(given.path, { tx: { polarization: 'VH' }, txOrientation: [0, 0, 0], diffuse: false }, { station: given.R, stationAngles: [0, 0, 0], user: { elements: [{ polarization: p }] }, userAngles: [Math.PI, 0, 0], lam: 0.1 }, 0); return [g.shape.sense, g.shares[0]]; })""",
                 {"path": path, "R": one("R")})
    assert [s for s, _ in got] == ["right"] * 3 and [x for _, x in got] == pytest.approx([1, 0, 0.5], abs=1e-9)


# ----------------------------------------------------------------------------------------------- near or far
def made_up(paths: list, bs=(0, 0, 0), ue=(30, 0, 0)):
    """The paths of a link made up: [(power, types, points or None)], and the length of each from its points, or given in place of them."""
    d = max(len(t) for _, t, _ in paths) or 1
    pad = lambda x, v: np.array([list(t) + [v] * (d - len(t)) for t in x])
    length = [p if isinstance(p, (int, float)) else np.linalg.norm(np.diff([bs, *(p or []), ue], axis=0), axis=1).sum() for _, _, p in paths]
    types, n = pad([t for _, t, _ in paths], 0).astype(np.uint8), len(paths)
    verts = {j: np.array(p, float) for j, (_, t, p) in enumerate(paths) if t and isinstance(p, list)}
    part = E.PassPaths(1, None, np.array(length) / E.C0, None, None, None, types, None, None, None, None, False, verts)
    lp = E.LinkPaths("u", {"id": 0, "position": list(ue)}, {"position": list(bs)}, [part], E._classify(types), None, None, None, None, part.tau, None, None, types, np.where(types > 0, 7, -1))
    assert lp.n == n
    return E.wave_centres(lp, np.array([p for p, _, _ in paths], float))


def test_how_near_the_waves_begin():
    mirror, edge, rough = 1, 8, 2
    c = made_up([(1, [], None), (0.5, [mirror], [[2, 1, 0]])])                           # a mirror 2 m away does not bring its wave nearer
    assert c["station"]["distance_m"] == c["user"]["distance_m"] == pytest.approx(30) and c["station"]["at"] is None and c["station"]["cls"] == 0
    c = made_up([(1, [], None), (0.2, [mirror, edge, rough], [[0, 4, 0], [3, 4, 0], [30, 5, 0]])])
    assert c["station"]["distance_m"] == pytest.approx(4 + 3) and c["station"]["at"] == 1 and c["station"]["object"] == 7                 # along the path, to the first point with a wave of its own
    assert c["user"]["distance_m"] == pytest.approx(5) and c["user"]["at"] == 2
    c = made_up([(1, [], None), (0.005, [edge], [[1, 0, 0]])])                           # too weak to count
    assert c["station"]["distance_m"] == pytest.approx(30) and c["without_points"] == {"paths": 0, "share": 0.0}
    c = made_up([(3, [], None), (1, [edge], 31.0), (0.001, [edge], 31.0)])               # no points stored: left out, and said if it counts
    assert c["station"]["distance_m"] == pytest.approx(30) and c["without_points"]["paths"] == 1 and c["without_points"]["share"] == pytest.approx(0.25, abs=1e-3)
    assert made_up([(0, [], None)])["station"] is None


@needs_node
def test_the_far_field_line_of_a_response(store):
    r = E.compute_link(store, RUN, 6, {"ue": preset("handheld")}, tick=3210, want_h=False)
    f, x = r["far_field"], spec(preset("handheld"))
    assert f["user"]["need_m"] == pytest.approx(ANT.far_field_m(x.aperture_m, LAM)) and f["user"]["error_deg"] == pytest.approx(ANT.phase_error_deg(x.aperture_m, LAM, f["user"]["nearest"]["distance_m"]))
    assert (f["user"]["error_deg"] > 22.5) == (f["user"]["nearest"]["distance_m"] < f["user"]["need_m"])
    assert f["station"]["nearest"]["distance_m"] <= r["link"]["d2d_m"] * 1.2 if "d2d_m" in r["link"] else True


# ----------------------------------------------------------------------------------------------- own antennas
@pytest.fixture
def own(tmp_path, monkeypatch):
    monkeypatch.setattr(antennas, "OWN", tmp_path / "remembered" / "antennas.json")
    return antennas.OWN


def test_own_antennas_are_kept_renamed_and_deleted(own):
    list_ = {"antenna": preset("ring"), "outline": [{"center": [0, 0, 0], "size": [0.1, 0.1, 0.04]}], "carrier_hz": CARRIER, "for": "station"}
    first = antennas.save({"name": "  my   ring ", **list_})
    r = antennas.save({"name": "Arr", "preset": "array", "params": {"num_rows": 2}, "carrier_hz": CARRIER, "for": "user"})
    rows = r["own"]
    assert [(x["name"], x["for"]) for x in rows] == [("Arr", "user"), ("my ring", "station")] and rows == antennas.own()["own"] and r["item"] == {"name": "Arr", "rev": rows[0]["rev"]}
    assert first["at"] < r["at"] < antennas.own()["at"]                                             # answers can be put in order
    assert rows[0]["params"] == {"num_rows": 2} and "antenna" not in rows[0] and rows[1]["antenna"]["elements"] == list_["antenna"]["elements"]
    with pytest.raises(E.BadRequest, match="already"):
        antennas.save({"name": "Arr", **list_})
    for no in ("false", "true", 1, 0, []):
        with pytest.raises(E.BadRequest, match="true or false"):
            antennas.save({"name": "Arr", "replace": no, **list_})
    with pytest.raises(E.BadRequest, match="already"):
        antennas.save({"name": "Arr", "replace": False, **list_})
    assert antennas.own()["own"] == rows
    new = antennas.save({"name": "Arr", "replace": True, **list_})
    assert len(new["own"]) == 2 and new["item"]["rev"] != rows[0]["rev"]                              # another antenna under the same name
    with pytest.raises(E.BadRequest, match="changed meanwhile"):
        antennas.delete({"name": "Arr", "rev": rows[0]["rev"]})
    with pytest.raises(E.BadRequest, match="already"):
        antennas.rename({"name": "Arr", "to": "my ring"})
    z = antennas.rename({"name": "Arr", "rev": new["item"]["rev"], "to": "Zed"})
    assert [x["name"] for x in z["own"]] == ["my ring", "Zed"] and z["item"] == {"name": "Zed", "rev": new["item"]["rev"]}
    assert [x["name"] for x in antennas.delete({"name": "my ring"})["own"]] == ["Zed"]
    with pytest.raises(E.NotFound):
        antennas.delete({"name": "my ring"})


def test_what_is_kept_is_what_the_engine_makes_of_it(own):
    """Whole numbers written as 2.0 and empty fields are put right; what an array leaves out stays out, for the run to fill in."""
    kept = antennas.save({"name": "part", "antenna": {"num_rows": 2.0, "num_cols": None, "pattern": "iso"}, "carrier_hz": CARRIER})["own"][0]
    assert kept["antenna"] == {"num_rows": 2, "pattern": "iso"} and type(kept["antenna"]["num_rows"]) is int
    assert json.loads(own.read_text())[0]["antenna"] == {"num_rows": 2, "pattern": "iso"}


def test_a_file_of_another_age_is_read_with_care(own):
    good, ring = {"name": "good", "antenna": {"num_rows": 2.0, "num_cols": None}, "for": "user"}, preset("ring")
    rows = [good, {"name": "Missing"}, {"name": "no such", "preset": "horn", "params": {}}, {"name": "bad fields", "preset": "array", "params": {"num_rows": 0}}, {"name": "huge", "antenna": {"num_rows": 1000000000}},
            {"name": "flat", "antenna": ring, "outline": [{"center": [0, 0, 0], "size": [0, 0, 0]}]}, {"name": "turned", "antenna": {**ring, "orientation_deg": [21, 12, 60]}}, {"name": "a\x00b", "antenna": ring}, 5, {"antenna": ring}]
    own.parent.mkdir(parents=True)
    own.write_text(json.dumps(rows))
    told = antennas.own()["own"]
    assert told[0]["antenna"] == {"num_rows": 2} and "problem" not in told[0] and all(x["problem"] and "antenna" not in x and x["rev"] for x in told[1:])
    assert json.loads(own.read_text()) == rows                                                         # looking changes nothing
    antennas.save({"name": "new", "preset": "cpe", "carrier_hz": CARRIER})
    assert all(r in json.loads(own.read_text()) for r in rows)                                         # nor does saving another
    for x in told[1:]:
        antennas.delete({"name": x["name"], "rev": x["rev"]})
    assert [x["name"] for x in antennas.own()["own"]] == ["good", "new"]


def test_own_antennas_can_be_read_while_they_are_written(own):
    """Windows refuses to replace a file that somebody reads at that moment."""
    import threading
    said, done = [], threading.Event()

    def look():
        while not done.is_set():
            said.append(len(antennas.own()["own"]))
    readers = [threading.Thread(target=look) for _ in range(4)]
    antennas.save({"name": "0", "preset": "cpe", "carrier_hz": CARRIER})
    for t in readers:
        t.start()
    try:
        for k in range(1, 40):
            antennas.save({"name": str(k), "preset": "cpe", "carrier_hz": CARRIER})
    finally:
        done.set()
        for t in readers:
            t.join()
    assert min(said) >= 1 and len(antennas.own()["own"]) == 40


def test_the_engine_makes_every_preset_that_is_offered():
    for p in antennas.offered()["presets"]:
        for params in [{}, *(q["params"] for q in p["quick"])]:
            made = antennas.build({"preset": p["id"], "params": params, "carrier_hz": CARRIER})
            assert made["outline"] and spec(made["antenna"]).num_ports > 0
    with pytest.raises(E.BadRequest):
        antennas.build({"preset": "array", "params": [1], "carrier_hz": CARRIER})


# ----------------------------------------------------------------------------------------------- over HTTP and in Chrome
@pytest.fixture
def served(own):
    """A viewer with the demo and with a still run that has the stations J and S only."""
    import threading

    import server
    if not (DEMO / ".rtviewer").exists():
        pytest.skip("the project demo_8s is not here")
    s = server.make_server(E.Store([DEMO, PROJECT], cache_gb=1), port=0)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    yield s.server_address[1]
    s.shutdown()


def test_the_designer_over_http(served, monkeypatch):
    import server
    from test_server import req
    st, out = req(served, "GET", "/api/antennas")
    assert st == 200 and {p["id"] for p in out["presets"]} == {p["id"] for p in PRESETS.PRESETS} and out["patterns"] and out["polarizations"] and out["own"] == []
    st, made = req(served, "POST", "/api/antennas/build", {"preset": "cpe", "params": {}, "carrier_hz": CARRIER})
    assert st == 200 and len(made["antenna"]["elements"]) == 4
    assert req(served, "POST", "/api/antennas/build", {"preset": "cpe", "params": {"places": [12]}, "carrier_hz": CARRIER})[0] == 400
    assert req(served, "POST", "/api/antennas/save", {"name": "a", "for": "user", "carrier_hz": CARRIER, **made})[1]["own"][0]["name"] == "a"
    assert req(served, "POST", "/api/antennas/delete", {"name": "b"})[0] == 404
    st, out = req(served, "POST", "/api/antennas/build", {"preset": "panels", "params": {"panels_v": 8, "panels_h": 8, "num_rows": 64, "num_cols": 64, "pitch_v": 10, "pitch_h": 10}, "carrier_hz": CARRIER})
    assert st == 400 and "4096 elements at most" in out["error"] and {"/api/antennas/build", "/api/antennas/save"} <= server.COSTLY                      # few at a time: anyone may ask for them
    large = PRESETS.as_elements({"num_rows": 64, "num_cols": 64, "polarization": "cross"}, CARRIER)
    assert 2 * len(json.dumps(large)) < server.MAX_BODY                                                                                       # two stations with such a list each
    monkeypatch.setattr(server.Handler, "_trusted", lambda self: False)                                    # a viewer that anyone may look at
    assert req(served, "GET", "/api/antennas")[1]["own"] == [] and req(served, "POST", "/api/antennas/build", {"preset": "ring", "carrier_hz": CARRIER})[0] == 200
    for what in ("save", "rename", "delete"):
        assert req(served, "POST", f"/api/antennas/{what}", {"name": "a", "to": "c"})[0] == 403
    assert [r["name"] for r in antennas.own()["own"]] == ["a"]


def in_chrome(script: str, *args) -> list[dict]:
    r = subprocess.run([NODE, str(Path(__file__).with_name(script)), *args], capture_output=True, text=True, encoding="utf-8", timeout=300)
    if r.returncode == 2:
        pytest.skip(r.stderr.strip()[-200:])
    found = [json.loads(line) for line in r.stdout.splitlines()]
    assert r.returncode == 0, "\n".join([*(json.dumps(x, ensure_ascii=False) for x in found if not x["ok"]), r.stderr])
    return found


@needs_node
def test_the_designer_in_chrome(served):
    assert len(in_chrome("designer_check.mjs", f"http://localhost:{served}/")) == 19


@needs_node
def test_the_designer_when_answers_come_late(served, own):
    """Builds, names, lists and curves whose answers are held back; a refusal of one station; kept antennas of another age; undo of an orientation."""
    own.parent.mkdir(parents=True, exist_ok=True)
    own.write_text(json.dumps([{"name": "Missing"}, {"name": "Partial", "antenna": {"num_rows": 2}}]))
    assert len(in_chrome("designer_race_check.mjs", f"http://localhost:{served}/")) == 26


@needs_node
def test_what_the_designer_keeps_and_whom_it_follows(served, store, tmp_path):
    """Drafts, keys, orientations, two windows and a change of run in Chrome. What Export then sends for a station given its own antenna there is written, and
    the file is the channel of the station turned as the page says."""
    found = in_chrome("designer_state_check.mjs", f"http://localhost:{served}/", f"base:{BASE_RUN}")
    assert len(found) == 28
    settings = next(x["settings"] for x in found if "settings" in x)
    run = store.run(RUN)
    for station in ("N", "J"):
        lid = next(l["id"] for l in run.links if l["station"] == station and l["ue"] == 1)
        job = export.start(store, {"run": RUN, "name": "turned", "links": [lid], "t0_ms": 3210, "t1_ms": 3210, "diffuse": "none", "settings": settings, "device": "cpu"}, tmp_path)
        until = time.time() + 120
        while job.status == "running" and time.time() < until:
            time.sleep(0.05)
        assert job.status == "done", job.error
        plain = lambda a: {k: v for k, v in a.items() if k != "orientation_deg" and v is not None}
        antennas_ = {"bs": plain(settings["stations"].get(station) or settings["bs"]), "ue": plain(settings["ue"]), "passes": (1, 3)}
        H = np.load(job.out / f"H_link{lid}.npy")[0]
        turned, own = run.data.channel(lid, 3210, bs_orientation=np.radians([100, 9, 0]), **antennas_), run.data.channel(lid, 3210, **antennas_)
        assert np.linalg.norm(H - turned) < 1e-5 * np.linalg.norm(H) and np.linalg.norm(H - own) > 0.1 * np.linalg.norm(H)


def test_a_row_with_numbers_beyond_all_bounds_hides_no_other(tmp_path, monkeypatch):
    import antennas
    monkeypatch.setattr(antennas, "OWN", tmp_path / "antennas.json")
    huge = 10 ** 400
    antennas.OWN.write_text(json.dumps([{"name": "Many", "preset": "array", "params": {"num_rows": huge}}, {"name": "Wide", "antenna": {"elements": [{}]}, "outline": [{"center": [0, 0, 0], "size": [0, huge, 1]}]},
                                        {"name": "Good", "preset": "array", "params": {}}]))
    listed = {a["name"]: a for a in antennas.own()["own"]}
    assert set(listed) == {"Many", "Wide", "Good"} and listed["Many"].get("problem") and listed["Wide"].get("problem") and not listed["Good"].get("problem")
