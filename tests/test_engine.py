"""Checks of the viewer engine against the stored runs and rtlib.

Run from campus_rt:   python -s -m pytest viewer/tests -q
Runs checked: $VIEWER_TEST_RUNS (comma-separated run ids under rt_runs/, or "all"), default campus_pku/dev/rf_test.
$VIEWER_TEST_TOL sets the tolerance of the H.npy check (default 1e-4).

1. At the run's settings, the 4 x 8 panel channel at the 14 RBG centres and t = 0 equals H.npy for every link.
2. The power shares of the path classes (and of the interaction counts) add up to one, in both power bases.
3. At other settings (panel, element, polarisation, orientation, speed, times, frequencies) the engine's sum over
   paths equals rtlib.synth.synthesize on the same paths.
4. A changed station orientation or polarisation leaves the diffuse pass out of the channel.
"""
from __future__ import annotations

import base64
import os
import sys
from pathlib import Path

import numpy as np
import pytest

HERE = Path(__file__).resolve().parent
VIEWER = HERE.parent
CAMPUS_RT = VIEWER.parent
sys.path.insert(0, str(VIEWER))
import engine as E  # noqa: E402

ROOT = CAMPUS_RT / "rt_runs"
STORE = E.Store(ROOT, cache_gb=float(os.environ.get("VIEWER_TEST_CACHE_GB", 4)))
_env = os.environ.get("VIEWER_TEST_RUNS", "campus_pku/dev/rf_test")
RUNS = sorted(STORE.runs) if _env == "all" else [r for r in _env.split(",") if r]
TOL = float(os.environ.get("VIEWER_TEST_TOL", 1e-4))
T0 = {"time": {"span_ms": 0.0}}                    # one instant, t = 0


def _h0(resp):
    a = np.frombuffer(base64.b64decode(resp["H0"]["b64"]), np.float32).reshape(resp["H0"]["shape"])
    return a[..., 0] + 1j * a[..., 1]


@pytest.mark.parametrize("run_id", RUNS)
def test_default_reproduces_stored_channel(run_id):
    run = STORE.run(run_id)
    assert run.H is not None, "run without H.npy"
    errs = {}
    for lid in sorted(run.link):
        r = E.compute_link(STORE, run_id, lid, T0, want_h=False)
        ref = run.H_row(lid)
        errs[lid] = float(np.linalg.norm(_h0(r) - ref) / np.linalg.norm(ref))
    worst = sorted(errs.items(), key=lambda kv: -kv[1])[:5]
    print(f"\n{run_id}: {len(errs)} links, relative error median {np.median(list(errs.values())):.2e}, "
          f"max {worst[0][1]:.2e}; worst {worst}")
    assert worst[0][1] < TOL, f"links beyond {TOL}: {[k for k, v in errs.items() if v >= TOL]}"


@pytest.mark.parametrize("run_id", RUNS)
def test_class_shares_add_up_to_one(run_id):
    run = STORE.run(run_id)
    for lid in sorted(run.link)[:: max(1, len(run.link) // 24)]:
        r = E.compute_link(STORE, run_id, lid, T0, want_h=False)
        for basis, sh in r["shares"].items():
            assert abs(sum(sh["class"].values()) - 1) < 1e-9, (lid, basis, sh["class"])
            assert abs(sum(sh["depth"].values()) - 1) < 1e-9, (lid, basis, sh["depth"])
        n = r["counts"]
        assert sum(v["all"] for v in n["class"].values()) == n["total"]["all"]


def _link_raw(run, lid, k):
    """rtlib RawPaths of one link and one pass, rebuilt from the engine's cache (for rtlib.synth.synthesize)."""
    from rtlib.rawpaths import RawPaths
    sp = STORE.station(run, run.link[lid]["bs"], k)
    i = run.rows[lid]
    sl = slice(sp.off[i], sp.off[i + 1])
    a = np.moveaxis(sp.a[sl], 0, -1)[None]
    meta = dict(sp.meta)
    meta["rx_orientations"] = [run.link[lid].get("ue_orientation", [0, 0, 0])]
    return RawPaths(a, sp.tau[sl][None], sp.k_t[sl][None], sp.k_r[sl][None], sp.doppler[sl][None], sp.types[sl][None],
                    np.ones((1, sl.stop - sl.start), bool), meta)


CASES = [
    {},
    {"motion": {"speed_kmh": 30.0, "heading_deg": 37.0}, "time": {"span_ms": 20.0, "step_ms": 5.0}, "tau_ref": "los"},
    {"bs": {"num_rows": 2, "num_cols": 4, "pattern": "dipole", "horizontal_spacing": 0.7},
     "ue": {"pattern": "hw_dipole", "polarization": "cross", "orientation_deg": [20, -10, 45]},
     "freq": {"num_prb": 52, "scs_khz": 30, "rbg_size": 4}},
    {"bs": {"polarization": "VH", "orientation_deg": [10, 5, 0]}, "motion": {"speed_kmh": 12.0, "heading_deg": -90.0},
     "time": {"span_ms": 10.0, "step_ms": 2.0}},
]


@pytest.mark.parametrize("case", range(len(CASES)))
def test_engine_equals_rtlib_synthesize(case):
    import torch
    from rtlib.synth import synthesize
    run = STORE.run(RUNS[0])
    lid = sorted(run.link)[len(run.link) // 2]
    s = E.merge(E.DEFAULTS, CASES[case])
    rs = E.resolve(run, run.link[lid], s)
    lp = STORE.link_paths(run, lid)
    A, excluded, _ = E.coefficients(STORE, lp, rs)
    keep = np.isfinite((np.abs(A) ** 2).sum((1, 2)))
    dev = E.device()
    G, dtau, fd = E.path_gains(lp, A, rs, keep, dev)
    H = E.cfr(G, dtau, fd, rs.freqs_rbg, rs.times, dev).cpu().numpy()                  # [T, F, K]
    ref = 0
    for k in run.passes(run.link[lid]["bs"]):
        if k in excluded:
            continue
        raw = _link_raw(run, lid, k)
        ref = ref + synthesize(raw, rs.bs_array, rs.bs_ort, rs.ue_elem, rs.freqs_rbg, rs.times,
                               ue_orientations=rs.ue_ort[None], tau_ref=[rs.tau_ref], velocities=rs.velocity[None],
                               device="cuda" if torch.cuda.is_available() else "cpu").cpu().numpy()[0]
    err = np.linalg.norm(H - ref) / np.linalg.norm(ref)
    print(f"\ncase {case}: H {H.shape}, excluded passes {excluded}, relative error {err:.2e}")
    assert err < 1e-4


def test_diffuse_left_out_when_station_changes():
    run = STORE.run(RUNS[0])
    lid = sorted(run.link)[0]
    if 2 not in run.passes(run.link[lid]["bs"]):
        pytest.skip("run without a diffuse pass")
    st = run.stations[run.link[lid]["bs"]]
    ort = np.degrees(st["orientation"]) + np.array([15.0, 0, 0])
    for settings in ({"bs": {"orientation_deg": ort.tolist()}}, {"bs": {"polarization": "cross"}}):
        r = E.compute_link(STORE, run.id, lid, {**T0, **settings}, want_h=False)
        assert r["diffuse_excluded"] and r["excluded_passes"] == [2], settings
        assert not r["shares"]["panel"]["defined"]
    r = E.compute_link(STORE, run.id, lid, {**T0, "bs": {"pattern": "iso", "num_rows": 2}}, want_h=False)
    assert not r["diffuse_excluded"]                     # array geometry and element gain may change
