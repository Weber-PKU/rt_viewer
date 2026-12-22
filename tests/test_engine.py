"""Checks of the viewer engine against the stored runs and the engine's own synthesis.

Run from rt_viewer:   python -s -m pytest tests -q -s
Project: $RTVIEWER_TEST_PROJECT (a folder with a .rtviewer manifest), default the small static project of conftest.py.
Runs checked: $VIEWER_TEST_RUNS (comma-separated run paths of the project, or "all"), default its one run.

1. The engine equals synth.synthesize on the same loaded paths within 3e-6 (its complex64 sum, used for the
   frames and views, within 2e-5), at the run's settings and at other
   panels, elements, polarisations, orientations, speeds, frequency grids and reference delays. This is the check of
   the engine; it depends neither on the Sionna version nor on the pack format.
2. Provenance: at the run's settings (skipped for a run without the optional H.npy), the 4 x 8 panel channel at the 14 RBG centres and t = 0 equals H.npy for every
   link. Within 1e-4 when the run was traced with the local sionna-rt version and its raw files are not packed,
   otherwise within 3e-3 (a different version evaluates the antenna patterns slightly differently, up to 1.4e-3 for
   v04_example traced with 2.0.1, and pack format 1 keeps the diffuse part to about -50 dB). The case is printed.
   $VIEWER_TEST_TOL overrides the tolerance.
3. The power shares of the path classes (and of the interaction counts) add up to one, in both power bases.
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
sys.path.insert(0, str(VIEWER))
import engine as E  # noqa: E402

import conftest  # noqa: E402
PROJECT = Path(os.environ.get("RTVIEWER_TEST_PROJECT", conftest.PROJECT))   # a folder with a .rtviewer
STORE = E.Store([PROJECT], cache_gb=float(os.environ.get("VIEWER_TEST_CACHE_GB", 4)))
KEY = next(iter(STORE.projects))
_env = os.environ.get("VIEWER_TEST_RUNS", conftest.BASE_RUN)
RUNS = sorted(STORE.runs) if _env == "all" else [f"{KEY}:{r}" for r in _env.split(",") if r]
T0 = {"time": {"span_ms": 0.0}}                    # one instant, t = 0


def provenance_tolerance(run):
    """(tolerance, reason) of the H.npy check for this run."""
    import importlib.metadata as md
    import json
    if os.environ.get("VIEWER_TEST_TOL"):
        return float(os.environ["VIEWER_TEST_TOL"]), "set by VIEWER_TEST_TOL"
    local, traced = md.version("sionna-rt"), run.info.get("sionna_rt")
    packed = sorted({f.stem for f in (run.path / "raw").glob("*.json")
                     if "pack" in json.loads(f.read_text(encoding="utf-8"))})
    if traced == local and not packed:
        return 1e-4, f"traced with the local sionna-rt {local}, raw files not packed"
    why = []
    if traced != local:
        why.append(f"traced with sionna-rt {traced}, local {local}")
    if packed:
        why.append(f"packed raw files ({', '.join(packed)})")
    return 3e-3, "; ".join(why)


def _h0(resp):
    a = np.frombuffer(base64.b64decode(resp["H0"]["b64"]), np.float32).reshape(resp["H0"]["shape"])
    return a[..., 0] + 1j * a[..., 1]


@pytest.mark.parametrize("run_id", RUNS)
def test_default_reproduces_stored_channel(run_id):
    run = STORE.run(run_id)
    stored = dict(zip(sorted(run.link), np.load(run.path / "H.npy")))
    tol, why = provenance_tolerance(run)
    errs = {}
    for lid in sorted(run.link):
        r = E.compute_link(STORE, run_id, lid, T0, want_h=False)
        ref, h = stored[lid], _h0(r)
        assert h.shape == ref.shape and np.isfinite(h).all(), lid
        nref = np.linalg.norm(ref)
        errs[lid] = float(np.linalg.norm(h - ref) / nref) if nref > 0 else float(np.linalg.norm(h))   # absolute at zero
        assert np.isfinite(errs[lid]), lid
    worst = sorted(errs.items(), key=lambda kv: -kv[1])[:5]
    print(f"\n{run_id}: tolerance {tol:g} ({why}); {len(errs)} links, relative error median "
          f"{np.median(list(errs.values())):.2e}, max {worst[0][1]:.2e}; worst {[(k, f'{v:.2e}') for k, v in worst]}")
    assert worst[0][1] < tol, f"links beyond {tol}: {[k for k, v in errs.items() if v >= tol]}"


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
    """RawPaths of one link and one pass, rebuilt from the viewer's cache (for synth.synthesize)."""
    RawPaths = run.lib.module("rawpaths").RawPaths
    sp = STORE.station(run, run.link[lid]["station"], k)
    i = run.rows[lid]
    sl = slice(sp.off[i], sp.off[i + 1])
    a = np.moveaxis(sp.a[sl], 0, -1)[None]
    meta = dict(sp.meta)
    meta["rx_orientations"] = [run.link[lid].get("ue_orientation", [0, 0, 0])]
    # one receiver: keep its own traced velocity (the station's meta lists every receiver's)
    if "rx_velocities" in meta:
        meta["rx_velocities"] = [meta["rx_velocities"][i]]
    return RawPaths(a, sp.tau[sl][None], sp.k_t[sl][None], sp.k_r[sl][None], sp.doppler[sl][None], sp.types[sl][None],
                    np.ones((1, sl.stop - sl.start), bool), meta)


# settings and the passes they must leave out (decided here from the rule, not taken from the engine)
CASES = [
    ({"time": {"span_ms": 20.0, "step_ms": 1.0}}, []),
    ({"motion": {"speed_kmh": 30.0, "heading_deg": 37.0}, "time": {"span_ms": 20.0, "step_ms": 5.0}, "tau_ref": "los"}, []),
    ({"bs": {"num_rows": 2, "num_cols": 4, "pattern": "dipole", "horizontal_spacing": 0.7},
      "ue": {"pattern": "hw_dipole", "polarization": "cross", "orientation_deg": [20, -10, 45]},
      "freq": {"num_prb": 52, "scs_khz": 30, "rbg_size": 4}}, []),
    ({"bs": {"polarization": "VH", "orientation_deg": [10, 5, 0]}, "motion": {"speed_kmh": 12.0, "heading_deg": -90.0},
      "time": {"span_ms": 10.0, "step_ms": 2.0}}, [2]),
    ({"bs": {"num_rows": 3, "num_cols": 5}, "ue": {"polarization": "VH"}, "motion": {"speed_kmh": 20.0},
      "time": {"span_ms": 6.0, "step_ms": 2.0}}, []),
]


@pytest.mark.parametrize("run_id", RUNS)
@pytest.mark.parametrize("case", range(len(CASES)))
def test_engine_equals_synthesize(case, run_id):
    import torch
    run = STORE.run(run_id)
    synthesize = run.lib.module("synth").synthesize
    lid = sorted(run.link)[len(run.link) // 2]
    settings, expect_out = CASES[case]
    s = E.merge(E.DEFAULTS, settings)
    rs = E.resolve(run, run.link[lid], s)
    lp = STORE.link_paths(run, lid)
    A, excluded, _ = E.coefficients(STORE, lp, rs)
    keep = np.isfinite((np.abs(A) ** 2).sum((1, 2)))
    dev = E.device()
    G, dtau, fd = E.path_gains(lp, A, rs, keep, dev)                                    # complex128
    H = E.cfr(G, dtau, fd, rs.freqs_rbg, rs.times, dev).cpu().numpy()                  # [T, F, K]
    H32 = E.cfr(G.to(torch.complex64), dtau, fd, rs.freqs_rbg, rs.times, dev).cpu().numpy()   # frames and views
    passes = run.passes(run.link[lid]["station"])
    assert excluded == [k for k in expect_out if k in passes], (excluded, expect_out)
    ref = 0
    for k in passes:
        if k in expect_out:
            continue
        raw = _link_raw(run, lid, k)
        ref = ref + synthesize(raw, rs.bs_array, rs.bs_ort, rs.ue_elem, rs.freqs_rbg, rs.times,
                               ue_orientations=rs.ue_ort[None], tau_ref=[rs.tau_ref], velocities=rs.velocity[None],
                               device="cuda" if torch.cuda.is_available() else "cpu").cpu().numpy()[0]
    err = np.linalg.norm(H - ref) / np.linalg.norm(ref)
    err32 = np.linalg.norm(H32 - ref) / np.linalg.norm(ref)
    print(f"\n{run_id} link {lid} case {case}: H {H.shape}, {lp.n} paths, excluded passes {excluded}, "
          f"relative error {err:.2e} (complex64 sum {err32:.2e})")
    assert err < 3e-6
    assert err32 < 2e-5


@pytest.mark.parametrize("run_id", RUNS)
def test_diffuse_left_out_when_station_changes(run_id):
    run = STORE.run(run_id)
    lid = sorted(run.link)[len(run.link) // 3]
    if 2 not in run.passes(run.link[lid]["station"]):
        pytest.skip("run without a diffuse pass")
    st = run.stations[run.link[lid]["station"]]
    ort = np.degrees(st["orientation"]) + np.array([15.0, 0, 0])
    for settings in ({"bs": {"orientation_deg": ort.tolist()}}, {"bs": {"polarization": "H"}}):
        r = E.compute_link(STORE, run.id, lid, {**T0, **settings}, want_h=False)
        assert r["diffuse_excluded"] and r["excluded_passes"] == [2], settings
        assert not r["shares"]["panel"]["defined"]
    r = E.compute_link(STORE, run.id, lid, {**T0, "bs": {"pattern": "iso", "num_rows": 2}}, want_h=False)
    assert not r["diffuse_excluded"]                     # array geometry and element gain may change
