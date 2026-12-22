"""Shared fixtures, made from the two standard projects next to this repository (RTVIEWER_TEST_PROJECTS, default
../rt_projects): a small static run cut out of static_32, a synthetic project of changed copies of it, and the tracked
run pilot_8s, which is only read.

The small run (project "base", run campus_pku/small) keeps the first three links of stations J and S with the stored bytes
of their paths, so what is tested is what the simulation wrote.

The synthetic project lives outside both repositories ($RTVIEWER_TEST_TMP, default C:/tmp/rtv_test or /tmp/rtv_test)
and is deleted after the session. Its runs are copies of the small run with one change each:
    walk        the links of station J form a walk (traj, step)
    zero        the first link of station J has no path in either pass
    misaligned  two rows of J's first pass are swapped against links.json (receiver positions)
    badpack     J's diffuse pass claims pack format 99
    badfc       S's first pass was traced at another carrier
"""
from __future__ import annotations

import atexit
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

PROJECTS = Path(os.environ.get("RTVIEWER_TEST_PROJECTS", VIEWER.parent / "rt_projects"))
STATIC, TRACKED = PROJECTS / "static_32", PROJECTS / "pilot_8s"
BASE_RUN = "campus_pku/small"
TMP = Path(os.environ.get("RTVIEWER_TEST_TMP", "C:/tmp/rtv_test" if os.name == "nt" else Path(tempfile.gettempdir()) / "rtv_test"))
TMP = TMP / str(os.getpid())                                         # test sessions may run side by side
PROJECT = TMP / "base"


def cut_static(src: Path, dst: Path, stations=("J", "S"), n=3):
    """A static run with the first n links of some stations. Rows of raw/ follow links.json, so the first rows are kept;
    a packed pass keeps its bytes (rtlib/pathpack.py: `offsets` gives each link's rows)."""
    (dst / "raw").mkdir(parents=True)
    rd = lambda f: json.loads((src / f).read_text(encoding="utf-8"))
    wr = lambda f, x: (dst / f).write_text(json.dumps(x), encoding="utf-8")
    links = rd("links.json")
    keep = [l for s in stations for l in [x for x in links if x["bs"] == s][:n]]
    ids = {l["id"] for l in keep}
    wr("links.json", sorted(keep, key=lambda l: l["id"]))
    wr("stations.json", [s for s in rd("stations.json") if s["name"] in stations])
    wr("run.json", {**rd("run.json"), "name": "small", "stations": list(stations), "links": len(keep)})
    wr("metrics.json", [m for m in rd("metrics.json") if m["id"] in ids])
    np.save(dst / "H.npy", np.load(src / "H.npy")[[i for i, l in enumerate(sorted(links, key=lambda l: l["id"])) if l["id"] in ids]])
    for f in ("objects.json", "meta.json"):
        shutil.copy(src / f, dst / f)
    shutil.copytree(src / "scene", dst / "scene")
    for s in stations:
        total = sum(l["bs"] == s for l in links)
        for f in (src / "raw").glob(f"{s}_pass*.npz"):
            z = dict(np.load(f))
            rows = int(z["offsets"][n]) if "offsets" in z else None
            size = int(z["offsets"][-1]) if "offsets" in z else None
            out = {k: v[:n + 1] if k == "offsets" else v if k == "shape" or v.ndim == 0 else v[:n] if len(v) == total
                   else v[:rows] if len(v) == size else v for k, v in z.items()}
            if "shape" in out:
                out["shape"] = np.r_[n, z["shape"][1:]].astype(z["shape"].dtype)
            np.savez(dst / "raw" / f.name, **out)
            m = json.loads(f.with_suffix(".json").read_text(encoding="utf-8"))
            wr(f"raw/{f.stem}.json", {k: v[:n] if k.startswith("rx_") and isinstance(v, list) and len(v) == total else v for k, v in m.items()})


def build_base():
    shutil.rmtree(TMP, ignore_errors=True)
    src = next((STATIC / "runs").rglob("run.json")).parent
    cut_static(src, PROJECT / "rt_runs" / BASE_RUN)
    (PROJECT / ".rtviewer").write_text(json.dumps({"rtviewer": 1, "name": "base", "runs": ["rt_runs"],
                                                   "library": {"rtlib": str(STATIC.resolve())}}), encoding="utf-8")


if (STATIC / ".rtviewer").exists():
    build_base()                                                     # the test modules open it when they are imported
    atexit.register(shutil.rmtree, TMP, ignore_errors=True)
else:
    collect_ignore = ["test_cases.py", "test_engine.py", "test_server.py", "test_track.py"]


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
            if "offsets" in z:                                       # packed: link 0 gives up its rows
                n, size = int(z["offsets"][1]), int(z["offsets"][-1])
                z.update({k: v[n:] for k, v in z.items() if v.ndim and len(v) == size and k != "offsets"})
                z["offsets"] = np.r_[0, z["offsets"][1:] - n]
            else:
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
    shutil.rmtree(proj, ignore_errors=True)
