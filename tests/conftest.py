"""Shared fixtures: the test project and a synthetic project built from a copy of its smallest run.

The synthetic project lives outside both repositories ($RTVIEWER_TEST_TMP, default C:/tmp/rtv_test or /tmp/rtv_test)
and is deleted after the session. Its runs are copies of campus_pku/dev/rf_test with one change each:
    walk        the links of station J form a walk (traj, step)
    zero        the first link of station J has no path in either pass
    misaligned  two rows of J's first pass are swapped against links.json (receiver positions)
    badpack     J's diffuse pass claims pack format 99
    badfc       S's first pass was traced at another carrier
"""
from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

import numpy as np
import pytest

HERE = Path(__file__).resolve().parent
VIEWER = HERE.parent
sys.path.insert(0, str(VIEWER))

PROJECT = Path(os.environ.get("RTVIEWER_TEST_PROJECT", VIEWER.parent / "campus_rt"))
BASE_RUN = "campus_pku/dev/rf_test"
TMP = Path(os.environ.get("RTVIEWER_TEST_TMP", "C:/tmp/rtv_test" if os.name == "nt" else Path(tempfile.gettempdir()) / "rtv_test"))


def _rewrite_npz(f: Path, change):
    z = dict(np.load(f))
    change(z)
    np.savez_compressed(f, **z)


def _json_edit(f: Path, change):
    m = json.loads(f.read_text(encoding="utf-8"))
    change(m)
    f.write_text(json.dumps(m), encoding="utf-8")


def build_synthetic(root: Path) -> Path:
    src = PROJECT / "rt_runs" / BASE_RUN
    proj = root / "synth_project"
    if proj.exists():
        shutil.rmtree(proj)
    runs = proj / "rt_runs" / "site" / "grp"
    lib = json.loads((PROJECT / ".rtviewer").read_text(encoding="utf-8"))["library"]["rtlib"]
    (proj).mkdir(parents=True)
    (proj / ".rtviewer").write_text(json.dumps({
        "rtviewer": 1, "name": "synth", "runs": ["rt_runs"], "formats": {"campus_rt.rt_run/1": "x"},
        "library": {"rtlib": str((PROJECT / lib).resolve())}}), encoding="utf-8")
    for name in ("walk", "zero", "misaligned", "badpack", "badfc"):
        shutil.copytree(src, runs / name)
        _json_edit(runs / name / "run.json", lambda m, n=name: m.update(name=n))
    # walk: J's links in order of id, as one walk of 1 m steps
    def walkify(ls):
        js = [l for l in ls if l["bs"] == "J"]
        for i, l in enumerate(js):
            l["traj"], l["step"] = 0, i
    _json_edit(runs / "walk" / "links.json", walkify)
    # zero: no path for J's first link (row 0) in both passes
    for k in (1, 2):
        def empty(z):
            z["valid"][0] = False
            if "vtx_idx" in z:
                z["vtx_idx"][0] = -1
        _rewrite_npz(runs / "zero" / "raw" / f"J_pass{k}.npz", empty)
    # misaligned: rows 0 and 1 of J's first pass swapped (arrays and receiver positions alike)
    def swap(z):
        for key in ("a", "tau", "k_t", "k_r", "doppler", "types", "valid", "prims", "objects", "vtx_idx", "vtx"):
            if key in z:
                z[key][[0, 1]] = z[key][[1, 0]]
    _rewrite_npz(runs / "misaligned" / "raw" / "J_pass1.npz", swap)
    _json_edit(runs / "misaligned" / "raw" / "J_pass1.json",
               lambda m: m.update(rx_positions=[m["rx_positions"][1], m["rx_positions"][0]] + m["rx_positions"][2:]))
    _json_edit(runs / "badpack" / "raw" / "J_pass2.json", lambda m: m.update(pack={"format": 99}))
    _json_edit(runs / "badfc" / "raw" / "S_pass1.json", lambda m: m.update(frequency_hz=2.6e9))
    return proj


@pytest.fixture(scope="session")
def synth():
    """(store, project key) of the synthetic project; deleted afterwards."""
    import engine as E
    proj = build_synthetic(TMP)
    store = E.Store([proj], cache_gb=1)
    key = next(iter(store.projects))
    yield store, key, proj
    store.close_project(key)
    shutil.rmtree(TMP, ignore_errors=True)
