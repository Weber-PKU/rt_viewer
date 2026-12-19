"""Data and channel engine of the RT viewer.

Reads run folders of the format campus_rt.rt_run/1 (campus_rt/RUN_FORMAT.md) of the open projects (projects.py,
PROJECT_FORMAT.md) through the project's rtlib (RawPaths.load) and computes,
for one link and one set of viewer settings, everything the page shows: the paths split by class, depth and
material, the power shares, the drawn rays, the channel of the real panel over frames and frequencies, and the
metrics.

The physics is rtlib's. Per path, the coefficient of the real antennas is rtlib.synth.port_weights applied to the
traced port matrix, and the array enters through rtlib.synth.element_positions with Sionna's synthetic-array phase,
exactly the per-path terms of rtlib.synth.synthesize. The sum over paths is done here in chunks over paths and
time instants, because synthesize would hold a [paths x times x frequencies] array, which for 1e5 diffuse paths and
100 frames is several GB. tests/test_engine.py checks this sum against rtlib.synth.synthesize and the stored H.npy.

Path classes (mutually exclusive, so their power shares add up to one):
    diffuse      at least one diffuse interaction
    diffraction  at least one diffraction and no diffuse interaction
    specular     only specular reflections (refraction, off in every run so far, would also count here)
    los          no interaction
"""
from __future__ import annotations

import base64
import json
import math
import sys
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import projects as P  # noqa: E402

C0 = 299792458.0
NONE, SPECULAR, DIFFUSE, REFRACTION, DIFFRACTION = 0, 1, 2, 4, 8     # Sionna RT InteractionType (rtlib.rawpaths)


def wavelength(frequency_hz: float) -> float:
    return C0 / frequency_hz

CLASSES = ("los", "specular", "diffraction", "diffuse")
VALID_SPAN_M = 0.25            # Doppler frames from one snapshot hold over about this distance
GPU_LOCK = threading.RLock()   # one GPU computation at a time (mitsuba and torch share the device)


# ----------------------------------------------------------------------------------------------- small helpers
def prb_centres(num_prb: int, scs_hz: float) -> np.ndarray:
    """Baseband centre frequency of every PRB [Hz] (the convention of tools/stage3_run.py)."""
    return np.array([(-num_prb * 12 / 2 + 12 * p + 5.5) * scs_hz for p in range(num_prb)])


def rbg_centres(num_prb: int, scs_hz: float, rbg_size: int) -> np.ndarray:
    prb = prb_centres(num_prb, scs_hz)
    n = math.ceil(num_prb / rbg_size)
    return np.array([np.mean(prb[g * rbg_size:min((g + 1) * rbg_size, num_prb)]) for g in range(n)])


def b64(a: np.ndarray, dtype=np.float32) -> dict:
    """Array as {dtype, shape, b64} (complex arrays as interleaved real/imaginary float32)."""
    a = np.asarray(a)
    if np.iscomplexobj(a):
        a = np.stack([a.real, a.imag], -1)
    a = np.ascontiguousarray(a, dtype=dtype)
    return {"dtype": np.dtype(dtype).name, "shape": list(a.shape), "b64": base64.b64encode(a.tobytes()).decode()}


def db(x, floor=1e-30):
    return 10 * np.log10(np.maximum(np.asarray(x, float), floor))


def _f(x):
    """JSON-safe float (None for nan/inf)."""
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


def material_key(material_name: str) -> str:
    """Library entry of a bound material name ('brick_wall~override' -> 'brick_wall')."""
    return material_name.split("~")[0]


class LRU:
    """Least-recently-used cache bounded by a size function."""

    def __init__(self, budget, size=lambda v: 1):
        self.budget, self.size, self.d, self.used = budget, size, OrderedDict(), 0
        self.lock = threading.RLock()

    def get(self, k):
        with self.lock:
            if k in self.d:
                self.d.move_to_end(k)
                return self.d[k]
        return None

    def put(self, k, v):
        with self.lock:
            if k in self.d:
                self.used -= self.size(self.d.pop(k))
            self.d[k] = v
            self.used += self.size(v)
            while self.used > self.budget and len(self.d) > 1:
                _, old = self.d.popitem(last=False)
                self.used -= self.size(old)
        return v

    def __contains__(self, k):
        return k in self.d


@dataclass
class StationPass:
    """The valid paths of every link of one station in one pass, stored ragged (link i holds rows off[i]:off[i+1]).
    Built from RawPaths.load; the padded arrays are dropped, which cuts the memory of a diffuse pass by about 4."""
    off: np.ndarray
    a: np.ndarray              # complex64 [N, R, T]
    tau: np.ndarray            # float32 [N]
    k_t: np.ndarray            # float32 [N, 3]
    k_r: np.ndarray
    doppler: np.ndarray
    types: np.ndarray          # uint8 [N, d]
    objects: np.ndarray | None  # int16 [N, d]
    verts: list                # per link: {local path index: interaction points [k, 3]}
    meta: dict

    @classmethod
    def from_raw(cls, r) -> "StationPass":
        n = r.num_rx
        cnt = r.valid.sum(1)
        off = np.concatenate([[0], np.cumsum(cnt)]).astype(np.int64)
        li, cols = np.nonzero(r.valid)                                   # row-major: link by link, slots in order
        a = np.ascontiguousarray(np.moveaxis(r.a, 3, 1)[li, cols])       # [N, R, T]
        objs = None if r.objects is None else r.objects[li, cols].astype(np.int16)
        verts = [dict() for _ in range(n)]
        if r.vtx_idx is not None:
            nint = (r.types != 0).sum(-1)                                # [n, p]
            for i in range(n):
                vc = np.nonzero(r.valid[i])[0]
                slots = r.vtx_idx[i]
                ok = np.nonzero(slots >= 0)[0]
                loc = np.searchsorted(vc, slots[ok])
                hit = (loc < len(vc)) & (vc[np.minimum(loc, max(len(vc) - 1, 0))] == slots[ok]) if len(vc) else loc < 0
                for h, j in zip(ok[hit], loc[hit]):
                    verts[i][int(j)] = r.vtx[i, h, :nint[i, slots[h]]].astype(np.float32)
        return cls(off, a, r.tau[li, cols], r.k_t[li, cols], r.k_r[li, cols], r.doppler[li, cols], r.types[li, cols],
                   objs, verts, r.meta)

    def nbytes(self) -> int:
        v = sum(sum(x.nbytes for x in d.values()) + 100 * len(d) for d in self.verts)
        return v + sum(x.nbytes for x in (self.a, self.tau, self.k_t, self.k_r, self.doppler, self.types, self.objects)
                       if x is not None)


# ----------------------------------------------------------------------------------------------- runs
class Run:
    """The index files of one run folder; the raw paths are loaded per station on demand (Store.raw)."""

    def __init__(self, project: "P.Project", root: Path, path: Path):
        self.path = path
        self.project = project
        self.lib = project.lib
        self.rel = path.relative_to(root).as_posix()
        self.id = f"{project.key}:{self.rel}"
        self.info = json.loads((path / "run.json").read_text(encoding="utf-8"))
        self.stations = {s["name"]: s for s in json.loads((path / "stations.json").read_text(encoding="utf-8"))}
        self.links = json.loads((path / "links.json").read_text(encoding="utf-8"))
        self.link = {l["id"]: l for l in self.links}
        objs = json.loads((path / "objects.json").read_text(encoding="utf-8")) if (path / "objects.json").exists() else {}
        self.objects = {int(k): v for k, v in objs.items()}
        self.metrics = {}
        if (path / "metrics.json").exists():
            self.metrics = {m["id"]: m for m in json.loads((path / "metrics.json").read_text(encoding="utf-8"))}
        self.meta = json.loads((path / "meta.json").read_text(encoding="utf-8")) if (path / "meta.json").exists() else {}
        # rows of raw/<bs>_pass<k> follow the order of that station's links in links.json
        self.rows = {}
        for name in self.stations:
            for i, l in enumerate([l for l in self.links if l["bs"] == name]):
                self.rows[l["id"]] = i
        self.materials = sorted({material_key(o["material"]) for o in self.objects.values()})
        self.mat_index = {m: i for i, m in enumerate(self.materials)}
        self.obj_mat = np.full(max(self.objects, default=0) + 2, -1, np.int64)
        for oid, o in self.objects.items():
            self.obj_mat[oid] = self.mat_index[material_key(o["material"])]
        self.walks = {}
        for l in self.links:
            if "traj" in l and "step" in l:
                self.walks.setdefault((l["bs"], l["traj"]), []).append(l["id"])
        for k in self.walks:
            self.walks[k].sort(key=lambda i: self.link[i]["step"])
        self._H = None

    @property
    def H(self):
        """Stored panel channel [n, G, 32] at t = 0, rows in increasing link id."""
        if self._H is None and (self.path / "H.npy").exists():
            self._H = np.load(self.path / "H.npy")
        return self._H

    def H_row(self, link_id):
        ids = sorted(self.link)
        return None if self.H is None else self.H[ids.index(link_id)]

    def passes(self, bs):
        return [k for k in (1, 2) if (self.path / "raw" / f"{bs}_pass{k}.npz").exists()]

    def system(self):
        s = self.info.get("system", {})
        AS = self.lib.ArraySpec
        return {"panel": s.get("panel", AS(4, 8, 0.5, 0.5, "tr38901", "V").to_dict()),
                "ue": s.get("ue", AS().to_dict()), "num_prb": s.get("num_prb", 106),
                "scs_hz": s.get("scs_hz", 15e3), "rbg_size": s.get("rbg_size", 8)}

    def summary(self):
        i = self.info
        return {"id": self.id, "project": self.project.key, "path": self.rel, "format": i.get("format"),
                "name": i.get("name", self.path.name), "note": i.get("note", ""),
                "site": i.get("site"), "group": self.path.parent.name, "links": len(self.links),
                "stations": list(self.stations), "created": i.get("created"), "sionna_rt": i.get("sionna_rt"),
                "scene": i.get("scene"), "walk": bool(self.walks)}


def discover(project: "P.Project") -> dict:
    """The run folders under the project's run roots whose run.json names a format this viewer reads."""
    out = {}
    for root in project.run_roots():
        for p in sorted(root.rglob("run.json")):
            d = p.parent
            if not ((d / "links.json").exists() and (d / "stations.json").exists()):
                continue
            try:
                fmt = json.loads(p.read_text(encoding="utf-8")).get("format")
                if fmt not in P.SUPPORTED_FORMATS:
                    print(f"skipping {d}: format {fmt!r} not supported", flush=True)
                    continue
                r = Run(project, root, d)
                out[r.id] = r
            except Exception as e:  # noqa: BLE001
                print(f"skipping {d}: {e}", flush=True)
    return out


# ----------------------------------------------------------------------------------------------- one link
@dataclass
class PassPaths:
    """The valid paths of one link in one pass."""
    k: int                     # pass number
    a: np.ndarray              # complex64 [P, R, T] traced port matrix
    tau: np.ndarray            # float64 [P]
    k_t: np.ndarray            # [P, 3]
    k_r: np.ndarray            # [P, 3]
    doppler: np.ndarray        # [P] stored Doppler
    types: np.ndarray          # uint8 [P, d]
    objects: np.ndarray | None  # int32 [P, d]
    traced_tx: ArraySpec
    traced_tx_ort: np.ndarray
    traced_rx: ArraySpec
    verts: dict = field(default_factory=dict)   # local path index -> interaction points [k, 3]


@dataclass
class LinkPaths:
    run_id: str
    link: dict
    bs: dict
    passes: list               # PassPaths
    cls: np.ndarray            # int8 [P] class index (CLASSES)
    depth: np.ndarray          # int8 [P]
    matmask: np.ndarray        # int64 [P] bit m set if the path touches material m
    pass_of: np.ndarray        # int8 [P]
    omni: np.ndarray           # [P] power for a V isotropic transmitter, both receive ports (rtlib.metrics)
    tau: np.ndarray
    k_t: np.ndarray
    k_r: np.ndarray
    types: np.ndarray          # uint8 [P, dmax]
    objects: np.ndarray        # int32 [P, dmax] (-1 none)
    lib: object = None         # the project's rtlib (projects.Lib)

    @property
    def n(self):
        return len(self.tau)

    def nbytes(self):
        return sum(p.a.nbytes + p.k_t.nbytes * 2 + p.types.nbytes for p in self.passes) + self.k_t.nbytes * 3


def _classify(types: np.ndarray) -> np.ndarray:
    has = lambda t: (types == t).any(-1)
    cls = np.full(len(types), 1, np.int8)                # specular (any remaining interaction)
    cls[(types == NONE).all(-1)] = 0
    cls[has(DIFFRACTION)] = 2
    cls[has(DIFFUSE)] = 3
    return cls


class Store:
    """Caches: raw paths per (run, station, pass) bounded in bytes, link paths and antenna coefficients by count."""

    def __init__(self, project_dirs=(), cache_gb: float = 6.0):
        self.projects: dict[str, P.Project] = {}
        self.runs: dict[str, Run] = {}
        for d in project_dirs:
            self.open_project(d)
        self.raw_cache = LRU(cache_gb * 2 ** 30, lambda v: v.nbytes())
        self.link_cache = LRU(64)
        self.coef_cache = LRU(48)
        self.loading = {}
        self.load_lock = threading.Lock()
        self.key_locks = {}

    def open_project(self, folder) -> "P.Project":
        """Open a project folder (its .rtviewer manifest); reopening a folder rescans it."""
        folder = Path(folder).resolve()
        for pr in self.projects.values():
            if pr.path == folder:
                self._scan(pr)
                return pr
        pr = P.open_project(folder, set(self.projects))
        self.projects[pr.key] = pr
        self._scan(pr)
        return pr

    def close_project(self, key):
        pr = self.projects.pop(key)
        for rid in list(pr.runs):
            self.runs.pop(rid, None)

    def _scan(self, pr):
        new = discover(pr)
        for k, v in new.items():
            if k not in pr.runs:
                pr.runs[k] = v
                self.runs[k] = v
        return pr

    def rescan(self):
        for pr in self.projects.values():
            self._scan(pr)
        return self.runs

    def run(self, run_id) -> Run:
        if run_id not in self.runs:
            self.rescan()
        return self.runs[run_id]

    def _key_lock(self, key):
        with self.load_lock:
            return self.key_locks.setdefault(key, threading.Lock())

    def station(self, run: Run, bs: str, k: int) -> StationPass:
        key = (run.id, bs, k)
        r = self.raw_cache.get(key)
        if r is not None:
            return r
        with self._key_lock(key):                      # one loader per file; others wait for it
            r = self.raw_cache.get(key)
            if r is None:
                t0 = time.time()
                self.loading[key] = t0
                raw = run.lib.RawPaths.load(run.path / "raw" / f"{bs}_pass{k}")
                shape = raw.a.shape
                r = StationPass.from_raw(raw)
                del raw
                self.raw_cache.put(key, r)
                self.loading.pop(key, None)
                print(f"loaded {run.id} {bs} pass{k}: {shape} -> {len(r.tau)} paths, {r.nbytes() / 2 ** 20:.0f} MiB, "
                      f"{time.time() - t0:.1f}s", flush=True)
        return r

    def preload(self, run: Run, bs_first: str | None = None):
        """Load the run's stations in the background (the station of the current link first)."""
        names = list(run.stations)
        if bs_first in names:
            names.remove(bs_first)
            names.insert(0, bs_first)

        def work():
            for bs in names:
                for k in run.passes(bs):
                    if self.raw_cache.used + 1 < self.raw_cache.budget * 0.95 or (run.id, bs, k) in self.raw_cache:
                        try:
                            self.station(run, bs, k)
                        except Exception as e:  # noqa: BLE001
                            print("preload failed", run.id, bs, k, e, flush=True)
        threading.Thread(target=work, daemon=True).start()

    def link_paths(self, run: Run, link_id: int) -> LinkPaths:
        key = (run.id, link_id)
        lp = self.link_cache.get(key)
        if lp is not None:
            return lp
        link = run.link[link_id]
        bs = link["bs"]
        i = run.rows[link_id]
        parts = []
        for k in run.passes(bs):
            r = self.station(run, bs, k)
            sl = slice(r.off[i], r.off[i + 1])
            pp = PassPaths(k, r.a[sl], r.tau[sl].astype(np.float64), r.k_t[sl].astype(np.float64),
                           r.k_r[sl].astype(np.float64), r.doppler[sl].astype(np.float64), r.types[sl],
                           None if r.objects is None else r.objects[sl].astype(np.int32),
                           run.lib.ArraySpec.from_dict(r.meta["tx"]["ports"]), np.asarray(r.meta["tx"]["orientation"], float),
                           run.lib.ArraySpec.from_dict(r.meta["rx_ports"]), {j: v.astype(np.float64) for j, v in r.verts[i].items()})
            parts.append(pp)
        dmax = max(p.types.shape[1] for p in parts)
        padt = lambda x, v=0: np.pad(x, [(0, 0), (0, dmax - x.shape[1])], constant_values=v)
        types = np.concatenate([padt(p.types) for p in parts])
        objects = np.concatenate([padt(p.objects, -1) if p.objects is not None
                                  else np.full((len(p.tau), dmax), -1, np.int32) for p in parts])
        mats = np.where(objects >= 0, run.obj_mat[np.clip(objects, 0, len(run.obj_mat) - 1)], -1)
        matmask = np.zeros(len(types), np.int64)
        for d in range(dmax):
            m = mats[:, d]
            matmask |= np.where(m >= 0, np.left_shift(1, np.maximum(m, 0)), 0).astype(np.int64)
        omni = np.concatenate([(np.abs(p.a[:, :, 0]) ** 2).sum(1) for p in parts]).astype(np.float64)
        lp = LinkPaths(run.id, link, run.stations[bs], parts, _classify(types), (types != 0).sum(1).astype(np.int8),
                       matmask, np.concatenate([np.full(len(p.tau), p.k, np.int8) for p in parts]), omni,
                       np.concatenate([p.tau for p in parts]), np.concatenate([p.k_t for p in parts]),
                       np.concatenate([p.k_r for p in parts]), types, objects, run.lib)
        return self.link_cache.put(key, lp)


# ----------------------------------------------------------------------------------------------- settings
DEFAULTS = {
    "bs": {"num_rows": None, "num_cols": None, "vertical_spacing": None, "horizontal_spacing": None,
           "pattern": None, "polarization": None, "orientation_deg": None},      # None: as in the run
    "ue": {"pattern": None, "polarization": None, "orientation_deg": None},
    "motion": {"speed_kmh": 3.0, "heading_deg": 0.0},
    "freq": {"num_prb": None, "scs_khz": None, "rbg_size": None},
    "time": {"span_ms": 100.0, "step_ms": 1.0},
    "noise": {"p_tot_dbm": 30.0, "nf_db": 7.0, "iot_db": 20.0, "noise_dbm_hz": -174.0},
    "tau_ref": "absolute",                     # absolute (0, as H.npy) | los (line-of-sight distance / c)
    "tau_ref_link": None,                      # link whose line-of-sight delay is the reference (a walk's first step)
    "filters": {"classes": list(CLASSES), "depths": None, "materials_off": [], "prune_channel": False},
    "draw": {"n": 100, "rel_db": -40.0, "basis": "panel", "diffuse_points": False},
    "port": {"q": 0, "s": 0, "m": 0},       # UE slant, BS slant and element shown in single-port views
}


def merge(a: dict, b: dict) -> dict:
    out = dict(a)
    for k, v in (b or {}).items():
        out[k] = merge(a[k], v) if isinstance(a.get(k), dict) and isinstance(v, dict) else v
    return out


@dataclass
class Resolved:
    bs_array: ArraySpec
    bs_ort: np.ndarray
    bs_ort_traced: np.ndarray
    ue_elem: ArraySpec
    ue_ort: np.ndarray
    velocity: np.ndarray
    freqs_prb: np.ndarray
    freqs_rbg: np.ndarray
    times: np.ndarray
    tau_ref: float
    settings: dict
    lib: object = None


def resolve(run: Run, link: dict, s: dict) -> Resolved:
    sysd = run.system()
    st = run.stations[link["bs"]]
    panel = dict(st.get("panel", sysd["panel"]))
    for k in ("num_rows", "num_cols", "vertical_spacing", "horizontal_spacing", "pattern", "polarization"):
        if s["bs"].get(k) is not None:
            panel[k] = type(panel[k])(s["bs"][k]) if panel.get(k) is not None else s["bs"][k]
    AS = run.lib.ArraySpec
    bs_array = AS.from_dict(panel)
    traced = np.asarray(st["orientation"], float)
    bs_ort = traced if s["bs"].get("orientation_deg") is None else np.radians(np.asarray(s["bs"]["orientation_deg"], float))
    ue = dict(sysd["ue"])
    for k in ("pattern", "polarization"):
        if s["ue"].get(k) is not None:
            ue[k] = s["ue"][k]
    ue_elem = AS(1, 1, pattern=ue["pattern"], polarization=ue["polarization"])
    ue_ort = np.asarray(link.get("ue_orientation", [0, 0, 0]), float)
    if s["ue"].get("orientation_deg") is not None:
        ue_ort = np.radians(np.asarray(s["ue"]["orientation_deg"], float))
    v = s["motion"]["speed_kmh"] / 3.6
    h = math.radians(s["motion"]["heading_deg"])
    nprb = int(s["freq"]["num_prb"] or sysd["num_prb"])
    scs = float(s["freq"]["scs_khz"] * 1e3 if s["freq"]["scs_khz"] else sysd["scs_hz"])
    rbg = int(s["freq"]["rbg_size"] or sysd["rbg_size"])
    span, step = float(s["time"]["span_ms"]), max(float(s["time"]["step_ms"]), 1e-3)
    nt = int(min(round(span / step), 2000)) + 1
    times = np.arange(nt) * step * 1e-3
    bs_pos = np.asarray(st["position"], float)
    ue_pos = np.asarray(link["position"], float)
    if s.get("tau_ref_link") is not None and int(s["tau_ref_link"]) in run.link:
        ue_pos = np.asarray(run.link[int(s["tau_ref_link"])]["position"], float)        # one reference per walk
    tau_ref = 0.0 if s["tau_ref"] == "absolute" else float(np.linalg.norm(bs_pos - ue_pos) / C0)
    return Resolved(bs_array, bs_ort, traced, ue_elem, ue_ort, np.array([v * math.cos(h), v * math.sin(h), 0.0]),
                    prb_centres(nprb, scs), rbg_centres(nprb, scs, rbg), times, tau_ref, s, run.lib)


# ----------------------------------------------------------------------------------------------- channel
def diffuse_validity(pp: PassPaths, rs: Resolved):
    """The diffuse pass holds only for the station polarization and orientation it was traced with (LESSONS 16)."""
    if pp.traced_tx.polarization != rs.bs_array.polarization:
        return False, (f"diffuse pass traced with a {pp.traced_tx.polarization}-polarised station; "
                       f"the panel is set to {rs.bs_array.polarization}")
    if np.max(np.abs(np.asarray(pp.traced_tx_ort) - rs.bs_ort)) > 1e-6:
        return False, "diffuse pass traced at the station's real orientation; the orientation is overridden"
    return True, ""


def pass_coefficients(pp: PassPaths, rs: Resolved) -> np.ndarray:
    """a_real [P, Q, S]: the path coefficient between real UE slant q and real BS slant s (rtlib.synth)."""
    port_weights = rs.lib.synth.port_weights
    Wt = port_weights(pp.traced_tx, pp.traced_tx_ort, rs.bs_array.element(), rs.bs_ort, pp.k_t, "out")   # [P, S, T]
    Wr = port_weights(pp.traced_rx, np.zeros(3), rs.ue_elem, np.broadcast_to(rs.ue_ort, (len(pp.tau), 3)),
                      pp.k_r, "in")                                                                        # [P, Q, R]
    return np.einsum("vqr,vst,vrt->vqs", np.conj(Wr), Wt, pp.a)


def coefficients(store: Store, lp: LinkPaths, rs: Resolved):
    """Per-path real-antenna coefficients of all passes [P, Q, S] (NaN rows for an excluded diffuse pass) and notes."""
    key = (lp.run_id, lp.link["id"], tuple(sorted(rs.bs_array.element().to_dict().items())),
           tuple(np.round(rs.bs_ort, 9)), tuple(sorted(rs.ue_elem.to_dict().items())), tuple(np.round(rs.ue_ort, 9)))
    hit = store.coef_cache.get(key)
    if hit is not None:
        return hit
    Q, S = rs.ue_elem.num_slants, rs.bs_array.num_slants
    out, notes, excluded = [], [], []
    for pp in lp.passes:
        ok, why = diffuse_validity(pp, rs) if (pp.types == DIFFUSE).any() else (True, "")
        A = np.full((len(pp.tau), Q, S), np.nan, np.complex128)
        if ok:
            try:
                A = pass_coefficients(pp, rs)
            except ValueError as e:
                ok, why = False, str(e)
        if not ok:
            excluded.append(pp.k)
            notes.append(why)
        out.append(A)
    res = (np.concatenate(out), excluded, notes)
    return store.coef_cache.put(key, res)


def path_gains(lp: LinkPaths, A: np.ndarray, rs: Resolved, sel: np.ndarray, device, double: bool = True):
    """Per-path complex gains G [V, K] (K = Q*S*M, order: UE slant, BS slant, element), with the carrier phase
    relative to tau_ref and the array phases of rtlib.synth; plus delays relative to tau_ref and Doppler [V].
    complex128 by default (the metrics and H0), complex64 with double=False."""
    import torch
    element_positions = lp.lib.synth.element_positions
    fc = 3.5e9
    lam = wavelength(fc)
    idx = np.nonzero(sel)[0]
    kt = lp.k_t[idx]
    pos = element_positions(rs.bs_array, rs.bs_ort, fc)                                   # [M, 3]
    phase = 2 * np.pi / lam * (kt @ pos.T)                                                # [V, M]
    dtau = lp.tau[idx] - rs.tau_ref
    fd = lp.k_r[idx] @ rs.velocity / lam
    a = A[idx] * np.exp(-2j * np.pi * fc * dtau)[:, None, None]                            # [V, Q, S]
    V, Q, S = a.shape
    a_t = torch.as_tensor(a.reshape(V, Q * S), device=device)
    a_t = a_t.to(torch.complex128 if double else torch.complex64)
    ph_t = cis_cycles(torch.as_tensor(phase / (2 * np.pi), device=device), double)          # [V, M]
    G = (a_t[:, :, None] * ph_t[:, None, :]).reshape(V, Q * S * pos.shape[0])
    return G, dtau, fd


def cis_cycles(x, double: bool = False):
    """exp(j 2 pi x) for a float64 tensor x in cycles, complex64 (or complex128 with double). The integer part is
    removed in float64, so float32 trigonometry keeps its accuracy (a carrier phase of 1e3 cycles loses nothing)."""
    import torch
    f = torch.remainder(x, 1.0) * (2 * np.pi)
    if not double:
        f = f.float()
    return torch.complex(torch.cos(f), torch.sin(f))


def cfr(G, dtau, fd, freqs, times, device, budget=6e7):
    """H [T, F, K] = sum_p G[p, k] exp(-j 2 pi f dtau_p) exp(j 2 pi fd_p t), chunked over time, in G's precision.
    The time factor multiplies the smaller of the frequency and port factors before the matrix product."""
    import torch
    V, K = G.shape
    T, F = len(times), len(freqs)
    out = torch.zeros(T, F, K, dtype=torch.complex64, device=device)
    if V == 0:
        return out
    dt = torch.as_tensor(dtau, device=device, dtype=torch.float64)
    fdt = torch.as_tensor(fd, device=device, dtype=torch.float64)
    f = torch.as_tensor(np.asarray(freqs, float), device=device, dtype=torch.float64)
    t = torch.as_tensor(np.asarray(times, float), device=device, dtype=torch.float64)
    double = G.dtype == torch.complex128                                                  # sum in G's precision
    out = out.to(G.dtype)
    E = cis_cycles(-dt[:, None] * f[None, :], double)                                    # [V, F]
    static = bool((fdt == 0).all()) or T == 1 and float(t[0]) == 0.0
    if static:                                                                            # no Doppler: one product
        out[:] = (E.transpose(0, 1) @ G)[None]
        return out
    inner = min(F, K)
    pc = max(1, int(budget // max(inner, 1)))                                             # paths per chunk
    for p0 in range(0, V, pc):
        p1 = min(V, p0 + pc)
        tc = max(1, int(budget // max((p1 - p0) * inner, 1)))
        Ec, Gc = E[p0:p1], G[p0:p1]
        for t0 in range(0, T, tc):
            t1 = min(T, t0 + tc)
            W = cis_cycles(t[t0:t1, None] * fdt[None, p0:p1], double)                     # [tc, pc]
            if F <= K:
                Y = W[:, :, None] * Ec[None]                                              # [tc, pc, F]
                out[t0:t1] += torch.matmul(Y.transpose(1, 2), Gc)                         # [tc, F, K]
            else:
                X = W[:, :, None] * Gc[None]                                              # [tc, pc, K]
                out[t0:t1] += torch.matmul(Ec.transpose(0, 1), X)                         # [tc, F, K]
    return out


def device():
    import torch
    return torch.device("cuda" if torch.cuda.is_available() else "cpu")


# ----------------------------------------------------------------------------------------------- selection
def selection(lp: LinkPaths, run: Run, f: dict) -> np.ndarray:
    sel = np.isin(lp.cls, [CLASSES.index(c) for c in f.get("classes", CLASSES)])
    if f.get("depths") is not None:
        sel &= np.isin(lp.depth, np.asarray(f["depths"], int))
    off = 0
    for m in f.get("materials_off", []):
        if m in run.mat_index:
            off |= 1 << run.mat_index[m]
    if off:
        sel &= (lp.matmask & off) == 0
    return sel


def prune(p: np.ndarray, mask: np.ndarray, n: int | None, rel_db: float | None) -> np.ndarray:
    """mask restricted to the n strongest paths with power within rel_db of the strongest (p >= 0, NaN = undefined)."""
    q = np.where(mask & np.isfinite(p), p, -1.0)
    keep = q > 0
    if not keep.any():
        return keep
    if rel_db is not None:
        keep &= q >= q.max() * 10 ** (rel_db / 10)
    if n is not None and keep.sum() > n:
        thr = np.partition(q[keep], -n)[-n]
        keep &= q >= thr
        if keep.sum() > n:                                # ties: keep the first n
            keep[np.nonzero(keep)[0][n:]] = False
    return keep


# ----------------------------------------------------------------------------------------------- spectra and shares
def _hist(x, w, cls, edges):
    out = np.zeros((len(CLASSES), len(edges) - 1))
    ok = np.isfinite(w) & (w > 0)
    for c in range(len(CLASSES)):
        m = ok & (cls == c)
        if m.any():
            out[c] = np.histogram(x[m], bins=edges, weights=w[m])[0]
    return out


def spectra(lp: LinkPaths, sel, pw: dict, rs: Resolved):
    """Binned power by class [4, bins] for both power bases: delay, azimuth/zenith of departure and arrival, Doppler."""
    out = {}
    tau0 = lp.tau.min() if lp.n else 0.0
    ex = (lp.tau - tau0) * 1e9
    p_all = pw["omni"]
    order = np.argsort(ex)
    cum = np.cumsum(p_all[order]) / max(p_all.sum(), 1e-300)
    span = ex[order][min(np.searchsorted(cum, 0.9999), len(order) - 1)] if lp.n else 1.0
    span = float(np.clip(span * 1.05, 20.0, 3000.0))
    nb = 300
    edges_d = np.linspace(0, span, nb + 1)
    az = lambda k: np.degrees(np.arctan2(k[:, 1], k[:, 0]))
    el = lambda k: np.degrees(np.arcsin(np.clip(k[:, 2], -1, 1)))
    lam = wavelength(3.5e9)
    vmax = max(np.linalg.norm(rs.velocity) / lam, 1e-3)
    fd = lp.k_r @ rs.velocity / lam
    axes = {"delay": (ex, edges_d, "excess delay (ns)"),
            "aod_az": (az(lp.k_t), np.linspace(-180, 180, 181), "azimuth of departure (deg)"),
            "aoa_az": (az(lp.k_r), np.linspace(-180, 180, 181), "azimuth of arrival (deg)"),
            "aod_el": (el(lp.k_t), np.linspace(-90, 90, 91), "elevation of departure (deg)"),
            "aoa_el": (el(lp.k_r), np.linspace(-90, 90, 91), "elevation of arrival (deg)"),
            "doppler": (fd, np.linspace(-vmax * 1.02, vmax * 1.02, 103), "Doppler shift (Hz)")}
    for name, (x, edges, label) in axes.items():
        e = {"edges": [float(edges[0]), float(edges[-1])], "bins": len(edges) - 1, "label": label}
        for basis, w in pw.items():
            e[basis] = b64(_hist(x, np.where(sel, w, 0.0), lp.cls, edges))
        out[name] = e
    out["delay"]["tau0_ns"] = float(tau0 * 1e9)
    return out


def shares(lp: LinkPaths, run: Run, sel, pw: dict):
    """Power shares over all paths of the link (so the classes add up to one) and of the selection."""
    out = {}
    dmax = int(lp.depth.max()) if lp.n else 0
    for basis, w in pw.items():
        ok = np.isfinite(w)
        w0 = np.where(ok, w, 0.0)
        tot = max(w0.sum(), 1e-300)
        cls = {c: float(w0[lp.cls == i].sum() / tot) for i, c in enumerate(CLASSES)}
        dep = {str(d): float(w0[lp.depth == d].sum() / tot) for d in range(dmax + 1)}
        mat = {m: float(w0[(lp.matmask >> i) & 1 == 1].sum() / tot) for i, m in enumerate(run.materials)}
        out[basis] = {"class": cls, "depth": dep, "material": mat, "selected": float(w0[sel].sum() / tot),
                      "total_db": float(db(w0.sum())), "defined": bool(ok.all())}
    return out


def counts(lp: LinkPaths, run: Run, sel):
    dmax = int(lp.depth.max()) if lp.n else 0
    c = lambda m: {"all": int(m.sum()), "sel": int((m & sel).sum())}
    return {"class": {cn: c(lp.cls == i) for i, cn in enumerate(CLASSES)},
            "depth": {str(d): c(lp.depth == d) for d in range(dmax + 1)},
            "material": {m: c((lp.matmask >> i) & 1 == 1) for i, m in enumerate(run.materials)},
            "pass": {str(p.k): c(lp.pass_of == p.k) for p in lp.passes},
            "total": c(np.ones(lp.n, bool))}


# ----------------------------------------------------------------------------------------------- metrics
def omni_metrics(lp: LinkPaths, sel):
    """rtlib.metrics.propagation_metrics of the selected paths (V isotropic transmitter, as in metrics.json)."""
    propagation_metrics = lp.lib.metrics.propagation_metrics
    if not sel.any():
        return None
    idx = np.nonzero(sel)[0]
    R = max(p.a.shape[1] for p in lp.passes)
    A = np.concatenate([np.pad(p.a[:, :, :1], [(0, 0), (0, R - p.a.shape[1]), (0, 0)]) for p in lp.passes])[idx]
    a = np.moveaxis(A, 0, -1)[None]                                                       # [1, R, 1, V]
    raw = lp.lib.RawPaths(a, lp.tau[idx][None].astype(np.float32), lp.k_t[idx][None].astype(np.float32),
                   lp.k_r[idx][None].astype(np.float32), np.zeros((1, len(idx)), np.float32), lp.types[idx][None],
                   np.ones((1, len(idx)), bool), {})
    m = propagation_metrics(raw)
    return {k: _f(np.asarray(v)[0]) for k, v in m.items()}


def panel_series(H_rbg, rs: Resolved, port, noise: dict):
    """Panel power, eType II loss, participation ratio (rtlib.metrics.panel_metrics) and SNR (rtlib.metrics.snr_db)
    per frame, for one UE slant and BS slant of the panel; eType II and PR need the 4 x 8 panel."""
    import torch
    panel_metrics, snr_db = rs.lib.metrics.panel_metrics, rs.lib.metrics.snr_db
    arr = rs.bs_array
    M = arr.num_rows * arr.num_cols
    Q, S = rs.ue_elem.num_slants, arr.num_slants
    T, G, K = H_rbg.shape
    h = H_rbg.reshape(T, G, Q, S, M)[:, :, port["q"] % Q, port["s"] % S]
    power = (h.abs() ** 2).mean(dim=(1, 2)).cpu().numpy()
    p_db = db(power)
    out = {"panel_power_db": p_db}
    if arr.num_rows == 4 and arr.num_cols == 8:
        pm = panel_metrics(h.to(torch.complex64))
        out["et2_loss_db"] = pm["et2_loss_db"]
        out["spatial_pr"] = pm["spatial_pr"]
    nprb = len(rs.freqs_prb)
    scs = (rs.freqs_prb[1] - rs.freqs_prb[0]) / 12 if nprb > 1 else 15e3
    out["snr_db"] = snr_db(p_db, noise["p_tot_dbm"], noise["noise_dbm_hz"], noise["nf_db"], noise["iot_db"],
                           nprb * 12 * scs) + 10 * math.log10(M / 32)
    return {k: [_f(x) for x in np.asarray(v)] for k, v in out.items()}


# ----------------------------------------------------------------------------------------------- drawn paths
def drawn_paths(lp: LinkPaths, run: Run, sel, pw: dict, d: dict, rs: Resolved):
    basis = d.get("basis", "panel")
    p = pw[basis] if np.isfinite(pw[basis][sel]).any() else pw["omni"]
    has_v = np.zeros(lp.n, bool)
    off = 0
    loc = []
    for pp in lp.passes:
        for j in pp.verts:
            has_v[off + j] = True
        loc.append(off)
        off += len(pp.tau)
    has_v |= lp.depth == 0                                            # line of sight needs no points
    cand = sel & has_v
    if d.get("diffuse_points"):
        cand &= lp.cls != CLASSES.index("diffuse")
    n = int(np.clip(d.get("n", 100), 0, 3000))
    keep = prune(p, cand, n, d.get("rel_db"))
    pmax = np.nanmax(np.where(sel & np.isfinite(p), p, np.nan)) if (sel & np.isfinite(p)).any() else 1.0
    bs_pos = np.asarray(lp.bs["position"], float)
    ue_pos = np.asarray(lp.link["position"], float)
    names = run.materials
    out = []
    order = np.nonzero(keep)[0]
    order = order[np.argsort(-np.nan_to_num(p[order], nan=0.0))]
    pass_index = np.searchsorted(np.asarray(loc), order, side="right") - 1
    for j, pi in zip(order, pass_index):
        pp = lp.passes[pi]
        jl = int(j - loc[pi])
        pts = pp.verts.get(jl, np.zeros((0, 3)))
        poly = np.concatenate([bs_pos[None], pts, ue_pos[None]])
        ty = [int(t) for t in lp.types[j] if t != 0]
        ob = [int(o) for o, t in zip(lp.objects[j], lp.types[j]) if t != 0]
        mats = [names[run.obj_mat[o]] if 0 <= o < len(run.obj_mat) and run.obj_mat[o] >= 0 else None for o in ob]
        kt, kr = lp.k_t[j], lp.k_r[j]
        out.append({"i": int(j), "pass": int(pp.k), "cls": int(lp.cls[j]), "depth": int(lp.depth[j]),
                    "types": ty, "objects": ob, "materials": mats,
                    "pts": [round(float(x), 3) for x in poly.reshape(-1)],
                    "tau_ns": float(lp.tau[j] * 1e9), "p_panel_db": _f(db(pw["panel"][j])),
                    "p_omni_db": _f(db(pw["omni"][j])), "rel_db": _f(db(p[j] / pmax)),
                    "aod": [float(np.degrees(np.arctan2(kt[1], kt[0]))), float(np.degrees(np.arcsin(np.clip(kt[2], -1, 1))))],
                    "aoa": [float(np.degrees(np.arctan2(kr[1], kr[0]))), float(np.degrees(np.arcsin(np.clip(kr[2], -1, 1))))],
                    "fd_hz": float(kr @ rs.velocity / wavelength(3.5e9))})
    # diffuse scatter points: the diffuse interaction of every diffuse path with stored points
    sc_pos, sc_p = [], []
    dcls = CLASSES.index("diffuse")
    thr = (pmax * 10 ** (d["rel_db"] / 10)) if d.get("rel_db") is not None else 0.0
    off = 0
    for pp in lp.passes:
        for jl, pts in pp.verts.items():
            j = off + jl
            if lp.cls[j] != dcls or not sel[j] or not np.isfinite(p[j]) or p[j] < thr:
                continue
            k = np.nonzero(pp.types[jl] == DIFFUSE)[0]
            if len(k) and k[0] < len(pts):
                sc_pos.append(pts[k[0]])
                sc_p.append(p[j])
        off += len(pp.tau)
    n_drawable = int((sel & has_v).sum())
    return {"rays": out, "basis": basis if p is pw[basis] else "omni",
            "scatter": {"pos": b64(np.asarray(sc_pos, float).reshape(-1, 3)), "rel_db": b64(db(np.asarray(sc_p) / pmax))},
            "n_selected": int(sel.sum()), "n_drawable": n_drawable, "n_drawn": len(out)}


# ----------------------------------------------------------------------------------------------- the link response
class Cancelled(Exception):
    """The client no longer wants the result."""


def compute_link(store: Store, run_id: str, link_id: int, settings: dict | None = None, want_h: bool = True,
                 cancelled=None):
    t_all = time.time()
    tm = {}
    run = store.run(run_id)
    link = run.link[int(link_id)]
    s = merge(DEFAULTS, settings or {})
    rs = resolve(run, link, s)
    t0 = time.time()
    lp = store.link_paths(run, link["id"])
    tm["load_s"] = time.time() - t0
    import torch
    with GPU_LOCK:
        if cancelled is not None and cancelled():
            raise Cancelled()
        t0 = time.time()
        A, excluded, notes = coefficients(store, lp, rs)
        tm["antenna_s"] = time.time() - t0
        sel = selection(lp, run, s["filters"])
        p_panel = (np.abs(A) ** 2).sum(axis=(1, 2))                                       # NaN where excluded
        pw = {"panel": p_panel, "omni": lp.omni}
        ch_sel = sel & np.isfinite(p_panel)
        if s["filters"].get("prune_channel"):
            ch_sel &= prune(p_panel if s["draw"]["basis"] == "panel" else lp.omni, ch_sel,
                            int(s["draw"]["n"]), s["draw"]["rel_db"])
        t0 = time.time()
        dev = device()
        G2, dtau, fd = path_gains(lp, A, rs, ch_sel, dev)                                    # complex128
        H0 = cfr(G2, dtau, fd, rs.freqs_rbg, [0.0], dev)[0].cpu().numpy()                     # t = 0, as H.npy
        G = G2.to(torch.complex64)                                                            # frames and views
        del G2
        H_rbg = cfr(G, dtau, fd, rs.freqs_rbg, rs.times, dev)                                 # [T, G, K], metrics
        series = panel_series(H_rbg, rs, s["port"], s["noise"])
        out_h = None
        if want_h:
            arr = rs.bs_array
            M = arr.num_rows * arr.num_cols
            K = G.shape[1]
            T, F = len(rs.times), len(rs.freqs_prb)
            cap = 700_000
            stride = max(1, math.ceil(T * F * K / cap))
            tsel = np.arange(0, T, stride)
            H = cfr(G, dtau, fd, rs.freqs_prb, rs.times[tsel], dev)                         # [T', F, K]
            q, sl = s["port"]["q"] % rs.ue_elem.num_slants, s["port"]["s"] % arr.num_slants
            m0 = (q * arr.num_slants + sl) * M + int(s["port"].get("m", 0)) % M
            Gm = G[:, m0:m0 + 1]
            tf = cfr(Gm, dtau, fd, rs.freqs_prb, rs.times, dev)[:, :, 0]                    # [T, F]
            out_h = {"H": b64(H.cpu().numpy()), "frame_index": tsel.tolist(), "tf": b64(tf.cpu().numpy()),
                     "element": int(m0), "K": int(K), "Q": rs.ue_elem.num_slants, "S": arr.num_slants,
                     "rows": arr.num_rows, "cols": arr.num_cols}
        tm["channel_s"] = time.time() - t0
    t0 = time.time()
    om = omni_metrics(lp, sel)
    sp = spectra(lp, sel, pw, rs)
    sh = shares(lp, run, sel, pw)
    dr = drawn_paths(lp, run, sel, pw, s["draw"], rs)
    tm["paths_s"] = time.time() - t0
    lam = wavelength(3.5e9)
    speed = float(np.linalg.norm(rs.velocity))
    warnings = []
    if excluded:
        warnings.append({"kind": "diffuse_excluded", "text": "Diffuse pass left out of the panel channel: " + "; ".join(notes)})
    if speed * rs.times[-1] > VALID_SPAN_M:
        warnings.append({"kind": "span", "text": f"Frames cover {speed * rs.times[-1]:.2f} m; Doppler from one snapshot "
                                                 f"holds over about {VALID_SPAN_M} m"})
    stored = run.metrics.get(link["id"], {})
    tm["total_s"] = time.time() - t_all
    return {
        "run": run_id, "link": link, "station": lp.bs, "stored_metrics": stored,
        "settings": s,
        "resolved": {"bs_array": rs.bs_array.to_dict(), "bs_orientation_deg": np.degrees(rs.bs_ort).tolist(),
                     "bs_orientation_traced_deg": np.degrees(rs.bs_ort_traced).tolist(),
                     "ue_element": rs.ue_elem.to_dict(), "ue_orientation_deg": np.degrees(rs.ue_ort).tolist(),
                     "velocity": rs.velocity.tolist(), "speed_mps": speed, "wavelength_m": lam,
                     "fd_max_hz": speed / lam, "tau_ref_ns": rs.tau_ref * 1e9,
                     "freqs_prb_hz": rs.freqs_prb.tolist(), "freqs_rbg_hz": rs.freqs_rbg.tolist(),
                     "times_s": rs.times.tolist(), "valid_span_m": VALID_SPAN_M,
                     "t_valid_s": (VALID_SPAN_M / speed) if speed > 0 else None},
        "diffuse_excluded": bool(excluded), "excluded_passes": excluded, "warnings": warnings,
        "classes": list(CLASSES), "materials": run.materials,
        "counts": counts(lp, run, sel), "shares": sh, "spectra": sp,
        "metrics": {"omni": om, "panel": series}, "paths": dr,
        "channel": out_h, "H0": b64(H0), "timing": tm,
    }
