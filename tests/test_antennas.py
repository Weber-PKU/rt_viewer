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
from conftest import PROJECTS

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


def test_the_ports_shown_stay_within_the_antennas(store):
    r = E.compute_link(store, RUN, 6, {"port": {"user": 99, "station": 99}, "ue": preset("handheld")}, tick=100)
    assert r["resolved"]["port"] == {"user": 7, "station": 63} and r["channel"]["station_feeds"] == [32, 32] and r["channel"]["user_feeds"] == [8]
    each = np.frombuffer(base64.b64decode(r["channel"]["port_power_db"]["b64"]), np.float32).reshape(r["channel"]["port_power_db"]["shape"])
    pair = np.array(r["metrics"]["panel"]["port_pair_db"])
    assert each.shape == (1, 8, 64) and pair.shape == (1, 1, 2)
    assert np.allclose(10 * np.log10((10 ** (each[0, :, :32].astype(float) / 10)).mean()), pair[0, 0, 0], atol=1e-3)
