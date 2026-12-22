"""Edge cases and consistency of one link response (fast: the small run of conftest.py and its synthetic copies).

Covers: zero-path passes, empty selection, prune_channel consistency, the per-slant panel power of dual-polarised
settings, a selection without line of sight, the single-PRB SNR, ties of the strongest-N rule, the frame limit,
conservation of the delay histogram, orientation wrapping, and the run checks (row order, pack format, carrier).
"""
from __future__ import annotations

import base64
import math

import numpy as np
import pytest

from conftest import BASE_RUN, PROJECT

import engine as E

STORE = E.Store([PROJECT], cache_gb=2)
KEY = next(iter(STORE.projects))
RUN = f"{KEY}:{BASE_RUN}"
T0 = {"time": {"span_ms": 0.0}}


def dec(o):
    a = np.frombuffer(base64.b64decode(o["b64"]), np.float32).reshape(o["shape"])
    return a[..., 0] + 1j * a[..., 1] if o["shape"] and o["shape"][-1] == 2 and len(o["shape"]) >= 2 else a


def link_ids():
    return sorted(STORE.run(RUN).link)


def total(sp, basis):
    return np.frombuffer(base64.b64decode(sp[basis]["b64"]), np.float32).astype(np.float64).sum()


# ------------------------------------------------------------------------------------------- selection and pruning
def test_empty_selection_gives_no_power_and_no_fake_metrics():
    r = E.compute_link(STORE, RUN, link_ids()[0], {**T0, "filters": {"classes": []}})
    assert r["no_power"]
    p = r["metrics"]["panel"]
    assert all(v is None for k in ("panel_power_db", "snr_db", "et2_loss_db", "spatial_pr") for v in p.get(k, []))
    assert r["metrics"]["omni"] is None
    assert r["counts"]["total"]["sel"] == 0 and r["shares"]["panel"]["selected"] == 0
    assert np.abs(dec(r["H0"])).max() == 0
    assert any(w["kind"] == "no_power" for w in r["warnings"])


def test_diffuse_only_with_excluded_pass_is_empty():
    r = E.compute_link(STORE, RUN, link_ids()[0], {**T0, "bs": {"polarization": "H"}, "filters": {"classes": ["diffuse"]}})
    assert r["diffuse_excluded"] and r["no_power"]
    assert r["paths"]["basis"] == "omni" and r["paths"]["basis_note"]          # the drawing says why it ranks by omni
    assert all(v is None for v in r["metrics"]["panel"]["spatial_pr"])


@pytest.mark.parametrize("basis", ["panel", "omni"])
def test_prune_channel_applies_to_everything(basis):
    lid = link_ids()[0]
    full = E.compute_link(STORE, RUN, lid, T0)
    r = E.compute_link(STORE, RUN, lid, {**T0, "filters": {"prune_channel": True},
                                         "draw": {"n": 5, "rel_db": None, "basis": basis}})
    c = r["counts"]["total"]
    assert c["sel"] == 5 and c["filtered"] == full["counts"]["total"]["sel"]
    assert r["metrics"]["omni"]["n_paths"] == 5
    for b in ("panel", "omni"):                                                   # spectra hold the selected power
        sh = r["shares"][b]
        sel_pow = sh["selected"] * 10 ** (sh["total_db"] / 10)
        assert math.isclose(total(r["spectra"]["aod_az"], b), sel_pow, rel_tol=1e-4)
        assert sh["selected"] < full["shares"][b]["selected"]
    assert r["paths"]["n_drawn"] <= 5


def test_strongest_n_keeps_stronger_paths_on_ties():
    p = np.array([1.0, 1.0, 10.0, 0.5])
    keep = E.prune(p, np.ones(4, bool), 2, None)
    assert keep.tolist() == [True, False, True, False]
    assert E.prune(p, np.ones(4, bool), 0, None).sum() == 0
    assert E.prune(np.array([np.nan, 2.0]), np.ones(2, bool), 5, None).tolist() == [False, True]


def test_scatter_points_obey_the_drawing_limit():
    r = E.compute_link(STORE, RUN, link_ids()[0], {**T0, "draw": {"n": 3, "rel_db": -100, "diffuse_points": True}})
    pts = r["paths"]["n_points"]
    assert r["paths"]["n_drawn"] + pts <= 3
    assert all(ray["cls"] != 3 for ray in r["paths"]["rays"])


# ------------------------------------------------------------------------------------------- power basis
@pytest.mark.parametrize("q,s", [(0, 0), (1, 0), (0, 1), (1, 1)])
def test_panel_power_basis_follows_the_slant_pair(q, s):
    """One LOS path: its panel power in the shares equals the channel's mean element power for that slant pair."""
    lid = link_ids()[0]
    st = {**T0, "bs": {"polarization": "VH", "num_rows": 4, "num_cols": 8}, "ue": {"polarization": "VH"},
          "port": {"q": q, "s": s}, "filters": {"classes": ["los"]}}
    r = E.compute_link(STORE, RUN, lid, st)
    assert r["resolved"]["port"] == {"q": q, "s": s, "m": 0}
    sh = r["shares"]["panel"]
    p_sel = sh["selected"] * 10 ** (sh["total_db"] / 10)
    assert abs(10 * math.log10(p_sel) - r["metrics"]["panel"]["panel_power_db"][0]) < 1e-3


def test_slant_pairs_differ():
    seen = set()
    for q in (0, 1):
        for s in (0, 1):
            r = E.compute_link(STORE, RUN, link_ids()[0], {**T0, "bs": {"polarization": "VH"}, "ue": {"polarization": "VH"},
                                                           "port": {"q": q, "s": s}}, want_h=False)
            seen.add(round(r["shares"]["panel"]["total_db"], 3))
    assert len(seen) >= 3, seen                    # the shares change with the slant pair


def test_selection_without_los_has_no_k_factor():
    r = E.compute_link(STORE, RUN, link_ids()[0], {**T0, "filters": {"classes": ["specular", "diffraction", "diffuse"]}})
    om = r["metrics"]["omni"]
    assert om["has_los"] in (False, 0) and om["k_factor_db"] is None
    assert om["path_gain_db"] is not None


# ------------------------------------------------------------------------------------------- grids and frames
@pytest.mark.parametrize("scs", [15, 30, 60])
def test_single_prb_snr_uses_its_bandwidth(scs):
    lib = STORE.run(RUN).lib
    r = E.compute_link(STORE, RUN, link_ids()[0], {**T0, "freq": {"num_prb": 1, "scs_khz": scs, "rbg_size": 1}, "bs": {"polarization": "V"},
                                                   "ue": {"polarization": "V"}, "filters": {"classes": ["los", "specular", "diffraction"]}})
    p = r["metrics"]["panel"]["panel_power_db"][0]                       # one port at each end: MRT over the 32 elements
    want = float(lib.metrics.snr_db(p, 44.0, -174.0, 9.0, 20.0, 12 * scs * 1e3))
    assert abs(r["metrics"]["panel"]["snr_db"][0] - want) < 1e-5


@pytest.mark.parametrize("bs, ue", [("V", "V"), ("cross", "V"), ("V", "cross"), ("cross", "cross")])
def test_snr_is_one_layer_over_every_port(bs, ue):
    """The SNR is that of the strongest singular direction of the whole channel, whatever slant pair the views show."""
    out = []
    for q, s in ((0, 0), (1, 1)):
        r = E.compute_link(STORE, RUN, link_ids()[0], {**T0, "bs": {"polarization": bs}, "ue": {"polarization": ue}, "port": {"q": q, "s": s},
                                                       "filters": {"classes": ["los", "specular", "diffraction"]}}, want_h=False)
        H = np.frombuffer(base64.b64decode(r["H0"]["b64"]), np.float32).reshape(r["H0"]["shape"])
        H = (H[..., 0] + 1j * H[..., 1]).reshape(len(H), 2 if ue == "cross" else 1, -1)
        gain = (np.linalg.svd(H, compute_uv=False)[:, 0] ** 2).mean()
        want = 44 + 10 * np.log10(gain) - (-174 + 9 + 20 + 10 * np.log10(106 * 12 * 15e3))
        assert H.shape[-1] == (64 if bs == "cross" else 32) and abs(r["metrics"]["panel"]["snr_db"][0] - want) < 1e-3
        out.append(r["metrics"]["panel"]["snr_db"][0])
    assert abs(out[0] - out[1]) < 1e-9


def test_path_gain_of_slanted_diffuse_paths_takes_both_slants():
    lp = STORE.link_paths(STORE.run(RUN), link_ids()[0])
    d = next(p for p in lp.passes if p.k == 2)
    assert d.traced_tx.polarization == "cross"
    assert np.allclose(lp.omni[lp.pass_of == 2], (np.abs(d.a) ** 2).sum((1, 2)) / 2, rtol=1e-5)


def test_a_misspelt_setting_is_refused():
    with pytest.raises(E.BadRequest, match="settings.bs.polarisation"):
        E.compute_link(STORE, RUN, link_ids()[0], {"bs": {"polarisation": "V"}})


def test_long_span_keeps_the_span_and_says_so():
    r = E.compute_link(STORE, RUN, link_ids()[0], {"time": {"span_ms": 2000.0, "step_ms": 0.5}}, want_h=False)
    t = r["resolved"]["times_s"]
    assert len(t) == E.MAX_FRAMES and abs(t[-1] - 2.0) < 1e-9
    assert any(w["kind"] == "step" for w in r["warnings"])
    r = E.compute_link(STORE, RUN, link_ids()[0], {"time": {"span_ms": 10.0, "step_ms": 3.0}}, want_h=False)
    assert r["resolved"]["times_s"][-1] <= 0.010 + 1e-12                 # never beyond the requested span


def test_delay_window_holds_the_selected_power():
    for lid in link_ids():
        r = E.compute_link(STORE, RUN, lid, {**T0, "filters": {"depths": [3]}})
        for b in ("panel", "omni"):
            d, a = total(r["spectra"]["delay"], b), total(r["spectra"]["aod_az"], b)
            if a > 0:
                assert abs(d / a + r["spectra"]["delay"]["overflow"][b] - 1) < 1e-4, (lid, b)
                assert r["spectra"]["delay"]["overflow"][b] < 2e-4


def test_settings_are_validated():
    for bad in ({"filters": {"classes": ["bogus"]}}, {"time": {"span_ms": -10}}, {"freq": {"num_prb": -1}},
                {"freq": {"rbg_size": 0}}, {"freq": {"scs_khz": 45}}, {"bs": {"pattern": "horn"}},
                {"bs": {"orientation_deg": [1, 2]}}, {"draw": {"basis": "x"}}, {"bs": 5}, {"tau_ref_link": 99999}):
        with pytest.raises(E.BadRequest):
            E.compute_link(STORE, RUN, link_ids()[0], bad, want_h=False)
    with pytest.raises(E.NotFound):
        E.compute_link(STORE, RUN, 987654, T0)


def test_equivalent_orientation_keeps_the_diffuse_pass():
    run = STORE.run(RUN)
    lid = link_ids()[0]
    st = run.stations[run.link[lid]["bs"]]
    ort = np.degrees(st["orientation"]) + np.array([360.0, 0, 0])
    r = E.compute_link(STORE, RUN, lid, {**T0, "bs": {"orientation_deg": ort.tolist()}}, want_h=False)
    assert not r["diffuse_excluded"]


def test_carrier_comes_from_the_run():
    r = E.compute_link(STORE, RUN, link_ids()[0], T0, want_h=False)
    assert r["resolved"]["frequency_hz"] == STORE.run(RUN).frequency_hz
    assert abs(r["resolved"]["wavelength_m"] - E.C0 / STORE.run(RUN).frequency_hz) < 1e-12


def test_odd_panel_sizes_run():
    for rows, cols in ((3, 5), (1, 1), (4, 5), (3, 8)):
        r = E.compute_link(STORE, RUN, link_ids()[0], {**T0, "bs": {"num_rows": rows, "num_cols": cols}})
        assert r["channel"]["rows"] == rows and r["channel"]["cols"] == cols
        assert r["metrics"]["panel"]["panel_power_db"][0] is not None


# ------------------------------------------------------------------------------------------- caches and registry
def test_close_project_drops_its_caches():
    import engine
    st = engine.Store([PROJECT], cache_gb=1)
    key = next(iter(st.projects))
    rid = f"{key}:{BASE_RUN}"
    engine.compute_link(st, rid, sorted(st.run(rid).link)[0], T0, want_h=False)
    assert len(st.raw_cache) and len(st.link_cache)
    st.close_project(key)
    assert len(st.raw_cache) == 0 and len(st.link_cache) == 0 and len(st.coef_cache) == 0
    with pytest.raises(engine.NotFound):
        st.run(rid)


# ------------------------------------------------------------------------------------------- synthetic runs
def test_zero_path_link_does_not_crash(synth):
    store, key, _ = synth
    rid = f"{key}:site/grp/zero"
    run = store.run(rid)
    lid = run.station_links["J"][0]
    r = E.compute_link(store, rid, lid, {"time": {"span_ms": 10.0}})
    assert r["counts"]["total"]["all"] == 0 and r["no_power"]
    assert r["metrics"]["omni"] is None and r["shares"]["panel"]["empty"]
    assert all(v is None for v in r["metrics"]["panel"]["panel_power_db"])
    for k in ("bs", "ue"):                                 # other antennas too (no antenna terms are evaluated)
        E.compute_link(store, rid, lid, {**T0, k: {"polarization": "cross"}})
    r2 = E.compute_link(store, rid, run.station_links["J"][1], T0)  # the station's other links are intact
    assert r2["counts"]["total"]["all"] > 0 and not r2["no_power"]


def test_misaligned_rows_are_refused(synth):
    store, key, _ = synth
    rid = f"{key}:site/grp/misaligned"
    with pytest.raises(E.DataError, match="misaligned"):
        E.compute_link(store, rid, store.run(rid).station_links["J"][0], T0)


def test_unknown_pack_format_is_refused(synth):
    store, key, _ = synth
    rid = f"{key}:site/grp/badpack"
    with pytest.raises(E.DataError, match="pack format"):
        E.compute_link(store, rid, store.run(rid).station_links["J"][0], T0)


def test_other_carrier_is_refused(synth):
    store, key, _ = synth
    rid = f"{key}:site/grp/badfc"
    with pytest.raises(E.DataError, match="carrier"):
        E.compute_link(store, rid, store.run(rid).station_links["S"][0], T0)
    E.compute_link(store, rid, store.run(rid).station_links["J"][0], T0)      # station J is fine


def test_walk_run(synth):
    import server
    store, key, _ = synth
    rid = f"{key}:site/grp/walk"
    run = store.run(rid)
    assert list(run.walks) == [("J", 0)]
    steps = run.walks[("J", 0)]
    d = server.run_details(store, rid)
    w = d["walk_H"]
    assert w["ids"] == steps and w["H"]["shape"][:2] == [len(steps), len(w["freqs_rbg_hz"])]
    first = E.compute_link(store, rid, steps[0], {"time": {"span_ms": 0}, "tau_ref": "los", "tau_ref_link": steps[0]})
    last = E.compute_link(store, rid, steps[-1], {"time": {"span_ms": 0}, "tau_ref": "los", "tau_ref_link": steps[0]})
    assert first["resolved"]["tau_ref_ns"] == last["resolved"]["tau_ref_ns"]   # one reference delay for the walk
