"""Data and channel engine of the RT viewer.

Reads run folders of the format campus_rt.rt_run/1 (RUN_FORMAT.md of the engine; /2 and the tracked worlds of /4, see track.py,
read the same way) of the open projects (projects.py,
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
    specular     only specular reflections and refractions (refraction occurs only in the transmission pass of
                 campus_rt.rt_run/2 runs, raw/<bs>_pass3; its paths fall in this class or, with a diffraction,
                 in the next)
    los          no interaction

Selections. `filters` (mechanism, interaction count, material) give the selected paths. With
filters.prune_channel the strongest-N and threshold rule of `draw` is applied to them as well, and the result, the
effective selection, feeds the channel, the metrics, the spectra, the counts and the selected share alike.
"""
from __future__ import annotations

import base64
import itertools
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
SUPPORTED_PACKS = {1}            # pack formats of rtlib.pathpack this viewer has been checked with
POSITION_TOL_M = 1e-3            # a raw row and its link must be at the same position (row-order check)


def wavelength(frequency_hz: float) -> float:
    return C0 / frequency_hz


CLASSES = ("los", "specular", "diffraction", "diffuse")
VALID_SPAN_M = 0.25            # Doppler frames from one snapshot hold over about this distance
MAX_FRAMES = 2001              # frames per response; a longer span gets a coarser step (and a warning)
MAX_OUT_BYTES = 1.5e9          # GPU memory of the summed outputs of one response
CHUNK_BYTES = 2.5e8            # GPU memory of the per-path gains of one chunk of paths
GPU_LOCK = threading.RLock()   # one GPU computation at a time (mitsuba and torch share the device)
_GEN = itertools.count(1)      # run generations: a run folder read again gets a new uid, so no cache outlives it


class BadRequest(ValueError):
    """The request or its settings are invalid (HTTP 400)."""


class NotFound(LookupError):
    """An unknown project, run or link (HTTP 404)."""


class DataError(RuntimeError):
    """The run's files are inconsistent or unsupported (HTTP 422)."""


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


def wrap_angle(x):
    """Angle difference wrapped to [-pi, pi)."""
    return (np.asarray(x, float) + np.pi) % (2 * np.pi) - np.pi


class LRU:
    """Least-recently-used cache bounded by a size function. An entry larger than the whole budget is not kept,
    unless keep_oversized (then it is the only entry)."""

    def __init__(self, budget, size=lambda v: 1, keep_oversized=False):
        self.budget, self.size, self.d, self.used = budget, size, OrderedDict(), 0
        self.keep_oversized = keep_oversized
        self.lock = threading.RLock()

    def get(self, k):
        with self.lock:
            if k in self.d:
                self.d.move_to_end(k)
                return self.d[k]
        return None

    def put(self, k, v):
        n = self.size(v)
        with self.lock:
            if k in self.d:
                self.used -= self.size(self.d.pop(k))
            if n > self.budget and not self.keep_oversized:
                return v
            self.d[k] = v
            self.used += n
            while self.used > self.budget and len(self.d) > 1:
                _, old = self.d.popitem(last=False)
                self.used -= self.size(old)
        return v

    def drop(self, pred):
        """Remove every entry whose key satisfies pred."""
        with self.lock:
            for k in [k for k in self.d if pred(k)]:
                self.used -= self.size(self.d.pop(k))

    def snapshot(self):
        with self.lock:
            return {"used": self.used, "budget": self.budget, "keys": list(self.d)}

    def __contains__(self, k):
        with self.lock:
            return k in self.d

    def __len__(self):
        with self.lock:
            return len(self.d)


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
    objects: np.ndarray | None  # int16 (int32 if ids reach 2^15) [N, d]
    verts: list                # per link: {local path index: interaction points [k, 3]}
    meta: dict

    @classmethod
    def from_raw(cls, r) -> "StationPass":
        n = r.num_rx
        cnt = r.valid.sum(1)
        off = np.concatenate([[0], np.cumsum(cnt)]).astype(np.int64)
        li, cols = np.nonzero(r.valid)                                   # row-major: link by link, slots in order
        a = np.ascontiguousarray(np.moveaxis(r.a, 3, 1)[li, cols])       # [N, R, T]
        objs = None
        if r.objects is not None:
            o = r.objects[li, cols]
            objs = o.astype(np.int16 if (o.size == 0 or o.max() < 2 ** 15) else np.int32)
        verts = [dict() for _ in range(n)]
        if r.vtx_idx is not None:
            nint = (r.types != 0).sum(-1)                                # [n, p]
            for i in range(n):
                vc = np.nonzero(r.valid[i])[0]
                if not len(vc):
                    continue
                slots = r.vtx_idx[i]
                ok = np.nonzero(slots >= 0)[0]
                loc = np.searchsorted(vc, slots[ok])
                hit = (loc < len(vc)) & (vc[np.minimum(loc, len(vc) - 1)] == slots[ok])
                for h, j in zip(ok[hit], loc[hit]):
                    verts[i][int(j)] = r.vtx[i, h, :nint[i, slots[h]]].astype(np.float32)
        return cls(off, a, r.tau[li, cols], r.k_t[li, cols], r.k_r[li, cols], r.doppler[li, cols], r.types[li, cols],
                   objs, verts, r.meta)

    def nbytes(self) -> int:
        v = sum(sum(x.nbytes for x in d.values()) + 100 * len(d) for d in self.verts)
        return v + sum(x.nbytes for x in (self.a, self.tau, self.k_t, self.k_r, self.doppler, self.types, self.objects)
                       if x is not None)


# ----------------------------------------------------------------------------------------------- runs
def _stamp(path: Path):
    """What identifies the content of a run folder: size and time of its index files and raw sidecars."""
    files = [path / f for f in ("run.json", "stations.json", "links.json", "objects.json", "metrics.json", "H.npy")]
    files += sorted((path / "raw").glob("*.json")) + sorted((path / "raw").glob("*.npz"))
    out = []
    for f in files:
        try:
            st = f.stat()
            out.append((f.name, st.st_size, st.st_mtime_ns))
        except OSError:
            out.append((f.name, None, None))
    return tuple(out)


def _vec3(x, what):
    a = np.asarray(x, float)
    if a.shape != (3,) or not np.isfinite(a).all():
        raise DataError(f"{what}: expected three finite numbers, got {x!r}")
    return a


class Run:
    """The index files of one run folder; the raw paths are loaded per station on demand (Store.station)."""

    def __init__(self, project: "P.Project", root: Path, path: Path, stamp=None):
        self.path = path
        self.project = project
        self.lib = project.lib
        self.rel = path.relative_to(root).as_posix()
        self.id = f"{project.key}:{self.rel}"
        self.uid = f"{self.id}#{next(_GEN)}"
        self.stamp = stamp if stamp is not None else _stamp(path)
        rd = lambda f: json.loads((path / f).read_text(encoding="utf-8"))
        self.info = rd("run.json")
        fc = self.info.get("frequency_hz")
        if not isinstance(fc, (int, float)) or not math.isfinite(fc) or fc <= 0:
            raise DataError(f"run.json: frequency_hz must be a positive number, got {fc!r}")
        self.frequency_hz = float(fc)
        stations = rd("stations.json")
        self.stations = {}
        for s in stations:
            if not isinstance(s, dict) or not isinstance(s.get("name"), str):
                raise DataError(f"stations.json: every station needs a name, got {s!r}")
            if s["name"] in self.stations:
                raise DataError(f"stations.json: station {s['name']!r} appears twice")
            _vec3(s.get("position"), f"station {s['name']} position")
            _vec3(s.get("orientation"), f"station {s['name']} orientation")
            self.stations[s["name"]] = s
        self.links = rd("links.json")
        self.link = {}
        for l in self.links:
            if not isinstance(l, dict) or not isinstance(l.get("id"), int) or isinstance(l.get("id"), bool):
                raise DataError(f"links.json: every link needs an integer id, got {l!r}")
            if l["id"] in self.link:
                raise DataError(f"links.json: link id {l['id']} appears twice")
            if l.get("bs") not in self.stations:
                raise DataError(f"links.json: link {l['id']} names an unknown station {l.get('bs')!r}")
            _vec3(l.get("position"), f"link {l['id']} position")
            self.link[l["id"]] = l
        objs = rd("objects.json") if (path / "objects.json").exists() else {}
        self.objects = {int(k): v for k, v in objs.items()}
        self.metrics = {}
        if (path / "metrics.json").exists():
            self.metrics = {m["id"]: m for m in rd("metrics.json")}
        self.meta = rd("meta.json") if (path / "meta.json").exists() else {}
        # rows of raw/<bs>_pass<k> follow the order of that station's links in links.json (checked on loading)
        self.rows, self.station_links = {}, {}
        for name in self.stations:
            ls = [l for l in self.links if l["bs"] == name]
            self.station_links[name] = [l["id"] for l in ls]
            for i, l in enumerate(ls):
                self.rows[l["id"]] = i
        self.materials = sorted({material_key(o["material"]) for o in self.objects.values()})
        self.mat_index = {m: i for i, m in enumerate(self.materials)}
        self.obj_mat = np.full(max(self.objects, default=0) + 2, -1, np.int64)
        for oid, o in self.objects.items():
            if oid >= 0:
                self.obj_mat[oid] = self.mat_index[material_key(o["material"])]
        self.walks = {}
        for l in self.links:
            if "traj" in l and "step" in l:
                self.walks.setdefault((l["bs"], l["traj"]), []).append(l["id"])
        for k in self.walks:
            self.walks[k].sort(key=lambda i: self.link[i]["step"])
        self.h_index = {lid: i for i, lid in enumerate(sorted(self.link))}    # H.npy rows: increasing link id
        self._H = None
        self._H_lock = threading.Lock()
        self.notes = []

    @property
    def H(self):
        """Stored panel channel [n, G, M] at t = 0, rows in increasing link id (None if absent or of another shape)."""
        with self._H_lock:
            if self._H is None and (self.path / "H.npy").exists():
                H = np.load(self.path / "H.npy")
                if H.ndim != 3 or H.shape[0] != len(self.links):
                    self.notes.append(f"H.npy has shape {H.shape}, expected [{len(self.links)}, RBGs, ports]; ignored")
                    H = False
                self._H = H
            return None if self._H is False else self._H

    def H_row(self, link_id):
        H = self.H
        return None if H is None else H[self.h_index[link_id]]

    def passes(self, bs):
        return [k for k in (1, 2, 3) if (self.path / "raw" / f"{bs}_pass{k}.npz").exists()]

    def system(self):
        s = self.info.get("system") or {}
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
                "scene": i.get("scene"), "walk": bool(self.walks), "frequency_hz": self.frequency_hz}


def discover(project: "P.Project", existing: dict | None = None):
    """The run folders under the project's run roots whose run.json names a format this viewer reads.
    A run whose files did not change keeps its Run object (and caches). Returns (runs, skipped)."""
    existing = existing or {}
    out, skipped, where = {}, [], {}
    for root in project.run_roots():
        if not root.is_dir():
            skipped.append({"path": str(root), "reason": "runs folder does not exist"})
            continue
        for p in sorted(root.rglob("run.json")):
            d = p.parent
            if not ((d / "links.json").exists() and (d / "stations.json").exists()):
                continue
            rid = f"{project.key}:{d.relative_to(root).as_posix()}"
            if rid in where:
                msg = f"same run path as {where[rid]}; only the first is listed"
                skipped.append({"path": str(d), "reason": msg})
                print(f"skipping {d}: {msg}", flush=True)
                continue
            try:
                fmt = json.loads(p.read_text(encoding="utf-8")).get("format")
                if fmt not in P.SUPPORTED_FORMATS:
                    raise DataError(f"format {fmt!r} not supported (this viewer reads {sorted(P.SUPPORTED_FORMATS)})")
                if fmt in ("campus_rt.rt_run/4", "campus_rt.rt_run/5"):      # a tracked world: its own reader (track.py)
                    import track
                    st = track._stamp(d)
                    old = existing.get(rid)
                    r = old if (old is not None and old.stamp == st and old.path == d) else track.TrackInfo(project, root, d, st)
                else:
                    st = _stamp(d)
                    old = existing.get(rid)
                    r = old if (old is not None and old.stamp == st and old.path == d) else Run(project, root, d, st)
                out[rid] = r
                where[rid] = d
            except Exception as e:  # noqa: BLE001
                skipped.append({"path": str(d), "reason": str(e)})
                print(f"skipping {d}: {e}", flush=True)
    return out, skipped


# ----------------------------------------------------------------------------------------------- one link
@dataclass
class PassPaths:
    """The valid paths of one link in one pass."""
    k: int                     # pass number
    a: np.ndarray              # complex64 [P, R, T] traced port matrix
    tau: np.ndarray            # float64 [P]
    k_t: np.ndarray            # [P, 3]
    k_r: np.ndarray            # [P, 3]
    doppler: np.ndarray        # [P] stored Doppler shift in Hz; NaN where the run stores none (diffuse previews of a moving run)
    types: np.ndarray          # uint8 [P, d]
    objects: np.ndarray | None  # int32 [P, d]
    traced_tx: object          # rtlib ArraySpec
    traced_tx_ort: np.ndarray
    traced_rx: object
    diffuse_pass: bool         # traced with diffuse reflection (its polarisation and orientation then hold)
    verts: dict = field(default_factory=dict)   # local path index -> interaction points [k, 3]
    chain: np.ndarray | None = None             # tracked runs: chain id of each path (the path's identity over time)


@dataclass
class LinkPaths:
    run_uid: str
    link: dict
    bs: dict
    passes: list               # PassPaths
    cls: np.ndarray            # int8 [P] class index (CLASSES)
    depth: np.ndarray          # int8 [P]
    matsets: np.ndarray        # bool [P, materials]: the path touches material m
    pass_of: np.ndarray        # int8 [P]
    omni: np.ndarray           # [P] power for a V isotropic transmitter, both receive ports (v_port)
    tau: np.ndarray
    k_t: np.ndarray
    k_r: np.ndarray
    types: np.ndarray          # uint8 [P, dmax]
    objects: np.ndarray        # int32 [P, dmax] (-1 none)
    lib: object = None         # the project's rtlib (projects.Lib)
    frequency_hz: float = 3.5e9
    tick: int | None = None    # tracked runs: the tick these paths belong to
    doppler: np.ndarray | None = None      # tracked runs: [P] the solved shift in Hz, moving bodies included; NaN where none is stored

    @property
    def n(self):
        return len(self.tau)

    def nbytes(self):
        per = sum(p.a.nbytes + p.k_t.nbytes * 2 + p.tau.nbytes * 2 + p.types.nbytes +
                  (p.objects.nbytes if p.objects is not None else 0) +
                  sum(v.nbytes + 100 for v in p.verts.values()) for p in self.passes)
        return per + self.k_t.nbytes * 2 + self.tau.nbytes * 2 + self.matsets.nbytes + self.types.nbytes * 9 + 1024


def v_port(p: "PassPaths") -> np.ndarray:
    """[P, R, 1] coefficients of a pass for a V-polarised isotropic transmitter, the convention of every path gain on the page:
    the V port of a pass traced with V (or V and H). A diffuse pass traced with +-45 deg ports has no V port and cannot be
    mixed into one (LESSONS 16); its slants are taken with equal shares, sqrt(mean power)."""
    if p.traced_tx.polarization == "cross":
        return np.sqrt((np.abs(p.a) ** 2).mean(-1, keepdims=True)).astype(p.a.dtype)
    return p.a[:, :, :1]


def assemble(run, link: dict, parts: list, tick: int | None = None) -> LinkPaths:
    """The LinkPaths of one link from its passes (PassPaths): classes, depths, materials, omni power, concatenated arrays."""
    bs = link["bs"]
    dmax = max(max(p.types.shape[1] for p in parts), 1)
    padt = lambda x, v=0: np.pad(x, [(0, 0), (0, dmax - x.shape[1])], constant_values=v)
    types = np.concatenate([padt(p.types) for p in parts])
    objects = np.concatenate([padt(p.objects, -1) if p.objects is not None
                              else np.full((len(p.tau), dmax), -1, np.int32) for p in parts])
    mats = np.where(objects >= 0, run.obj_mat[np.clip(objects, 0, len(run.obj_mat) - 1)], -1)
    matsets = np.zeros((len(types), len(run.materials)), bool)
    rr, cc = np.nonzero(mats >= 0)
    matsets[rr, mats[rr, cc]] = True
    omni = np.concatenate([(np.abs(v_port(p)[:, :, 0]) ** 2).sum(1) for p in parts]).astype(np.float64)
    return LinkPaths(run.uid, link, run.stations[bs], parts, _classify(types), (types != 0).sum(1).astype(np.int8),
                     matsets, np.concatenate([np.full(len(p.tau), p.k, np.int8) for p in parts]), omni,
                     np.concatenate([p.tau for p in parts]), np.concatenate([p.k_t for p in parts]).reshape(-1, 3),
                     np.concatenate([p.k_r for p in parts]).reshape(-1, 3), types, objects, run.lib, run.frequency_hz, tick,
                     None if tick is None else np.concatenate([p.doppler for p in parts]).astype(np.float64))


def _classify(types: np.ndarray) -> np.ndarray:
    has = lambda t: (types == t).any(-1)
    cls = np.full(len(types), 1, np.int8)                # specular (any remaining interaction)
    cls[(types == NONE).all(-1)] = 0
    cls[has(DIFFRACTION)] = 2
    cls[has(DIFFUSE)] = 3
    return cls


class Store:
    """The open projects and their runs, and the caches: raw paths per (run, station, pass) bounded in bytes, link
    paths and antenna coefficients bounded in bytes. Cache keys carry the run's uid, so a run read again (changed on
    disk, or its project closed and reopened) never meets the data of its predecessor."""

    def __init__(self, project_dirs=(), cache_gb: float = 6.0, allow_outside_lib: bool = True):
        self.lock = threading.RLock()                    # projects and runs
        self.projects: dict[str, P.Project] = {}
        self.runs: dict[str, Run] = {}
        self.raw_cache = LRU(cache_gb * 2 ** 30, lambda v: v.nbytes(), keep_oversized=True)
        self.link_cache = LRU(min(2.0, cache_gb / 3) * 2 ** 30, lambda v: v.nbytes())
        self.coef_cache = LRU(0.5 * 2 ** 30, lambda v: v[0].nbytes + 256)
        self.loading = {}
        self.load_lock = threading.Lock()
        self.key_locks = {}
        self.preloading = set()
        self.track = None                                # track.Service, created on first use (track.service)
        self.roots: list[Path] = []                      # folders whose projects are opened (open_roots)
        self.closed: set[Path] = set()                   # projects of those folders the user closed
        self.trials: dict[str, Run] = {}                 # runs of one instant outside every project (trial.py)
        for d in project_dirs:
            self.open_project(d, allow_outside_lib=allow_outside_lib)

    # ---------------------------------------------------------------- registry
    def open_project(self, folder, allow_outside_lib: bool = False) -> "P.Project":
        """Open a project folder (its .rtviewer manifest); reopening a folder rescans it."""
        folder = Path(folder).resolve()
        with self.lock:
            self.closed.discard(folder)
            for pr in self.projects.values():
                if pr.path == folder:
                    self._scan(pr)
                    return pr
            pr = P.open_project(folder, set(self.projects), allow_outside_lib=allow_outside_lib)
            self.projects[pr.key] = pr
            self._scan(pr)
            return pr

    def open_roots(self) -> list:
        """Open the projects inside the root folders (server.py --projects-root) that are not open yet, except those the
        user closed. They carry their own reader, so no code outside a project folder is imported."""
        new = []
        for root in self.roots:
            for d in sorted(root.iterdir()) if root.is_dir() else []:
                if (d / P.MANIFEST).exists() and d not in self.closed and all(p.path != d for p in self.projects.values()):
                    try:
                        new.append(self.open_project(d))
                    except (P.ProjectError, OSError) as e:
                        self.closed.add(d)                               # reported once, not at every page load
                        print(f"cannot open project {d}: {e}", flush=True)
        return new

    def close_project(self, key):
        with self.lock:
            if key not in self.projects:
                raise NotFound(f"no open project {key!r}")
            pr = self.projects.pop(key)
            self.closed.add(pr.path)
            dead = {r.uid for r in pr.runs.values()}
            for rid in list(pr.runs):
                self.runs.pop(rid, None)
            pr.runs = {}
        self._purge(dead)
        return pr

    def _purge(self, uids):
        if not uids:
            return
        for c in (self.raw_cache, self.link_cache, self.coef_cache):
            c.drop(lambda k: k[0] in uids)
        if self.track is not None:
            self.track.purge(uids)
        with self.load_lock:
            for k in [k for k in self.key_locks if k[0] in uids]:
                self.key_locks.pop(k, None)

    def _scan(self, pr):
        with self.lock:
            new, skipped = discover(pr, pr.runs)
            dead = {r.uid for rid, r in pr.runs.items() if rid not in new or new[rid] is not r}
            for rid in list(pr.runs):
                if rid not in new:
                    self.runs.pop(rid, None)
            pr.runs = new
            pr.skipped = skipped
            self.runs.update(new)
        self._purge(dead)
        return pr

    def rescan(self):
        with self.lock:
            for pr in list(self.projects.values()):
                self._scan(pr)
            return dict(self.runs)

    def snapshot(self):
        """Lists of the open projects and runs, safe to iterate while other requests change them."""
        with self.lock:
            return list(self.projects.values()), list(self.runs.values())

    def run(self, run_id) -> Run:
        with self.lock:
            if run_id in self.trials:
                return self.trials[run_id]
            if run_id not in self.runs:
                self.rescan()
            if run_id not in self.runs:
                raise NotFound(f"unknown run {run_id!r}")
            return self.runs[run_id]

    # ---------------------------------------------------------------- stations
    def _key_lock(self, key):
        with self.load_lock:
            return self.key_locks.setdefault(key, threading.Lock())

    def check_pass_meta(self, run: Run, bs: str, k: int) -> dict:
        """The sidecar of raw/<bs>_pass<k>, checked before the arrays are read: carrier, pack format, ports and the
        row order (every row at the position of the link it is assigned to)."""
        f = run.path / "raw" / f"{bs}_pass{k}.json"
        if not f.exists():
            raise DataError(f"{f.name} is missing")
        m = json.loads(f.read_text(encoding="utf-8"))
        where = f"{run.id} {f.name}"
        fc = m.get("frequency_hz")
        if not isinstance(fc, (int, float)) or abs(float(fc) - run.frequency_hz) > 1.0:
            raise DataError(f"{where}: carrier {fc!r} Hz differs from the run's {run.frequency_hz:g} Hz")
        pack = m.get("pack")
        if pack is not None and (not isinstance(pack, dict) or pack.get("format") not in SUPPORTED_PACKS):
            raise DataError(f"{where}: pack format {pack!r} is not one this viewer reads ({sorted(SUPPORTED_PACKS)})")
        try:
            run.lib.ArraySpec.from_dict(m["tx"]["ports"])
            run.lib.ArraySpec.from_dict(m["rx_ports"])
            _vec3(m["tx"]["orientation"], "tx orientation")
        except (KeyError, TypeError) as e:
            raise DataError(f"{where}: port description missing or malformed ({e!r})") from e
        ids = run.station_links[bs]
        pos = m.get("rx_positions")
        if not isinstance(pos, list) or len(pos) != len(ids):
            raise DataError(f"{where}: {len(pos) if isinstance(pos, list) else 'no'} receiver positions for "
                            f"{len(ids)} links of station {bs}; cannot check the row order")
        pos = np.asarray(pos, float)
        want = np.array([run.link[i]["position"] for i in ids], float)
        bad = np.nonzero(np.linalg.norm(pos - want, axis=1) > POSITION_TOL_M)[0]
        if len(bad):
            i = int(bad[0])
            raise DataError(f"{where}: row {i} is at {pos[i].tolist()} but its link {ids[i]} is at "
                            f"{want[i].tolist()} ({len(bad)} rows misaligned); station {bs} refused")
        return m

    def station(self, run: Run, bs: str, k: int) -> StationPass:
        key = (run.uid, bs, k)
        r = self.raw_cache.get(key)
        if r is not None:
            return r
        with self._key_lock(key):                      # one loader per file; others wait for it
            r = self.raw_cache.get(key)
            if r is None:
                self.check_pass_meta(run, bs, k)
                t0 = time.time()
                with self.load_lock:
                    self.loading[key] = t0
                try:
                    raw = run.lib.RawPaths.load(run.path / "raw" / f"{bs}_pass{k}")
                    if raw.num_rx != len(run.station_links[bs]):
                        raise DataError(f"{run.id} {bs}_pass{k}: {raw.num_rx} rows for {len(run.station_links[bs])} links")
                    shape = raw.a.shape
                    r = StationPass.from_raw(raw)
                    del raw
                    self.raw_cache.put(key, r)
                finally:
                    with self.load_lock:
                        self.loading.pop(key, None)
                print(f"loaded {run.id} {bs} pass{k}: {shape} -> {len(r.tau)} paths, {r.nbytes() / 2 ** 20:.0f} MiB, "
                      f"{time.time() - t0:.1f}s", flush=True)
        return r

    def loading_keys(self):
        with self.load_lock:
            return list(self.loading)

    def preload(self, run: Run, bs_first: str | None = None):
        """Load the run's stations in the background (the station of the current link first); one job per run."""
        with self.load_lock:
            if run.uid in self.preloading:
                return
            self.preloading.add(run.uid)
        names = list(run.stations)
        if bs_first in names:
            names.remove(bs_first)
            names.insert(0, bs_first)

        def work():
            try:
                for bs in names:
                    for k in run.passes(bs):
                        snap = self.raw_cache.snapshot()
                        if (run.uid, bs, k) not in self.raw_cache and snap["used"] > snap["budget"] * 0.8:
                            return                                     # leave room for what the page asks for
                        try:
                            self.station(run, bs, k)
                        except Exception as e:  # noqa: BLE001
                            print("preload failed", run.id, bs, k, e, flush=True)
            finally:
                with self.load_lock:
                    self.preloading.discard(run.uid)
        threading.Thread(target=work, daemon=True).start()

    def link_paths(self, run: Run, link_id: int) -> LinkPaths:
        key = (run.uid, link_id)
        lp = self.link_cache.get(key)
        if lp is not None:
            return lp
        link = run.link[link_id]
        bs = link["bs"]
        i = run.rows[link_id]
        ks = run.passes(bs)
        if not ks:
            raise DataError(f"{run.id}: station {bs} has no raw pass files (raw/{bs}_pass1.npz)")
        parts = []
        for k in ks:
            r = self.station(run, bs, k)
            sl = slice(r.off[i], r.off[i + 1])                # copies: the link must not keep the station alive
            m = r.meta
            parts.append(PassPaths(
                k, r.a[sl].copy(), r.tau[sl].astype(np.float64), r.k_t[sl].astype(np.float64),
                r.k_r[sl].astype(np.float64), r.doppler[sl].astype(np.float64), r.types[sl].copy(),
                None if r.objects is None else r.objects[sl].astype(np.int32),
                run.lib.ArraySpec.from_dict(m["tx"]["ports"]), np.asarray(m["tx"]["orientation"], float),
                run.lib.ArraySpec.from_dict(m["rx_ports"]),
                bool((m.get("trace") or {}).get("diffuse_reflection", bool((r.types == DIFFUSE).any()))),
                {j: v.astype(np.float64) for j, v in r.verts[i].items()}))
        return self.link_cache.put(key, assemble(run, link, parts))


# ----------------------------------------------------------------------------------------------- settings
DEFAULTS = {
    "bs": {"num_rows": None, "num_cols": None, "vertical_spacing": None, "horizontal_spacing": None,
           "pattern": None, "polarization": None, "orientation_deg": None},      # None: as in the run
    "ue": {"pattern": None, "polarization": None, "orientation_deg": None},
    "motion": {"speed_kmh": 3.0, "heading_deg": 0.0},
    "freq": {"num_prb": None, "scs_khz": None, "rbg_size": None},
    "time": {"span_ms": 100.0, "step_ms": 1.0},
    "noise": {"p_tot_dbm": 44.0, "nf_db": 9.0, "iot_db": 20.0, "noise_dbm_hz": -174.0},      # TR 38.901 Table 7.8-1 (UMi); iot_db is ours
    "tau_ref": "absolute",                     # absolute (0, as H.npy) | los (line-of-sight distance / c)
    "tau_ref_link": None,                      # link whose line-of-sight delay is the reference (a walk's first step)
    "filters": {"classes": list(CLASSES), "depths": None, "materials_off": [], "prune_channel": False},
    "draw": {"n": 100, "rel_db": -40.0, "basis": "panel", "diffuse_points": False},
    "port": {"q": 0, "s": 0, "m": 0},       # UE slant, BS slant and element shown in single-port views
}
PATTERNS = ("iso", "dipole", "hw_dipole", "tr38901")
POLARIZATIONS = ("V", "H", "VH", "cross")
SCS_KHZ = (15, 30, 60, 120)


def merge(a: dict, b: dict) -> dict:
    out = dict(a)
    for k, v in (b or {}).items():
        out[k] = merge(a[k], v) if isinstance(a.get(k), dict) and isinstance(v, dict) else v
    return out


def _num(v, name, lo=-math.inf, hi=math.inf, integer=False, none=False):
    if v is None and none:
        return None
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise BadRequest(f"{name} must be a number{' or null' if none else ''}, got {v!r}")
    if integer and float(v) != int(v):
        raise BadRequest(f"{name} must be an integer, got {v!r}")
    if not lo <= v <= hi:
        raise BadRequest(f"{name} must lie in [{lo}, {hi}], got {v!r}")
    return int(v) if integer else float(v)


def _choice(v, name, options, none=False):
    if v is None and none:
        return None
    if v not in options:
        raise BadRequest(f"{name} must be one of {list(options)}{' or null' if none else ''}, got {v!r}")
    return v


def _angles(v, name):
    if v is None:
        return None
    if not isinstance(v, (list, tuple)) or len(v) != 3:
        raise BadRequest(f"{name} must be three angles in degrees or null, got {v!r}")
    return [_num(x, name) for x in v]


def validate(s: dict) -> dict:
    """Check the merged settings (raises BadRequest naming the field)."""
    for g in ("bs", "ue", "motion", "freq", "time", "noise", "filters", "draw", "port"):
        if not isinstance(s.get(g), dict):
            raise BadRequest(f"settings.{g} must be an object")
        extra = sorted(set(s[g]) - set(DEFAULTS[g]))
        if extra:                                                       # a misspelt field must not be ignored
            raise BadRequest(f"unknown field settings.{g}.{extra[0]}; it has {', '.join(sorted(DEFAULTS[g]))}")
    b, u = s["bs"], s["ue"]
    for k in ("num_rows", "num_cols"):
        _num(b.get(k), f"bs.{k}", 1, 64, integer=True, none=True)
    for k in ("vertical_spacing", "horizontal_spacing"):
        _num(b.get(k), f"bs.{k}", 0.01, 10, none=True)
    _choice(b.get("pattern"), "bs.pattern", PATTERNS, none=True)
    _choice(b.get("polarization"), "bs.polarization", POLARIZATIONS, none=True)
    _angles(b.get("orientation_deg"), "bs.orientation_deg")
    _choice(u.get("pattern"), "ue.pattern", PATTERNS, none=True)
    _choice(u.get("polarization"), "ue.polarization", POLARIZATIONS, none=True)
    _angles(u.get("orientation_deg"), "ue.orientation_deg")
    _num(s["motion"].get("speed_kmh"), "motion.speed_kmh", 0, 500)
    _num(s["motion"].get("heading_deg"), "motion.heading_deg")
    _num(s["freq"].get("num_prb"), "freq.num_prb", 1, 275, integer=True, none=True)
    _choice(s["freq"].get("scs_khz"), "freq.scs_khz", SCS_KHZ, none=True)
    _num(s["freq"].get("rbg_size"), "freq.rbg_size", 1, 32, integer=True, none=True)
    _num(s["time"].get("span_ms"), "time.span_ms", 0, 60000)
    _num(s["time"].get("step_ms"), "time.step_ms", 1e-3, 1000)
    for k in ("p_tot_dbm", "nf_db", "iot_db", "noise_dbm_hz"):
        _num(s["noise"].get(k), f"noise.{k}", -400, 400)
    _choice(s.get("tau_ref"), "tau_ref", ("absolute", "los"))
    _num(s.get("tau_ref_link"), "tau_ref_link", integer=True, none=True)
    f = s["filters"]
    if not isinstance(f.get("classes"), list) or any(c not in CLASSES for c in f["classes"]):
        raise BadRequest(f"filters.classes must be a list drawn from {list(CLASSES)}, got {f.get('classes')!r}")
    if f.get("depths") is not None:
        if not isinstance(f["depths"], list):
            raise BadRequest("filters.depths must be a list of interaction counts or null")
        for d in f["depths"]:
            _num(d, "filters.depths[]", 0, 255, integer=True)
    if not isinstance(f.get("materials_off", []), list) or not all(isinstance(m, str) for m in f.get("materials_off", [])):
        raise BadRequest("filters.materials_off must be a list of material names")
    if not isinstance(f.get("prune_channel", False), bool):
        raise BadRequest("filters.prune_channel must be true or false")
    d = s["draw"]
    _num(d.get("n"), "draw.n", 0, 3000, integer=True)
    _num(d.get("rel_db"), "draw.rel_db", -400, 0, none=True)
    _choice(d.get("basis"), "draw.basis", ("panel", "omni"))
    if not isinstance(d.get("diffuse_points", False), bool):
        raise BadRequest("draw.diffuse_points must be true or false")
    for k in ("q", "s", "m"):
        _num(s["port"].get(k, 0), f"port.{k}", 0, 1 << 20, integer=True)
    return s


@dataclass
class Resolved:
    bs_array: object
    bs_ort: np.ndarray
    bs_ort_traced: np.ndarray
    ue_elem: object
    ue_ort: np.ndarray
    velocity: np.ndarray
    freqs_prb: np.ndarray
    freqs_rbg: np.ndarray
    times: np.ndarray
    tau_ref: float
    settings: dict
    lib: object = None
    fc: float = 3.5e9
    scs_hz: float = 15e3
    span_ms: float = 0.0
    step_ms: float = 1.0
    port: dict = field(default_factory=dict)
    notes: list = field(default_factory=list)


def resolve(run: Run, link: dict, s: dict) -> Resolved:
    validate(s)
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
    notes = []
    span, step = float(s["time"]["span_ms"]), float(s["time"]["step_ms"])
    nt = int(math.floor(span / step + 1e-9)) + 1
    if nt > MAX_FRAMES:
        step = span / (MAX_FRAMES - 1)
        nt = MAX_FRAMES
        notes.append({"kind": "step", "text": f"{span:g} ms in steps of {s['time']['step_ms']:g} ms would need more than "
                                              f"{MAX_FRAMES} frames; the step is {step:.3g} ms instead"})
    times = np.arange(nt) * step * 1e-3
    bs_pos = np.asarray(st["position"], float)
    ue_pos = np.asarray(link["position"], float)
    if s.get("tau_ref_link") is not None:
        if int(s["tau_ref_link"]) not in run.link:
            raise BadRequest(f"tau_ref_link {s['tau_ref_link']} is not a link of {run.id}")
        ue_pos = np.asarray(run.link[int(s["tau_ref_link"])]["position"], float)        # one reference per walk
    tau_ref = 0.0 if s["tau_ref"] == "absolute" else float(np.linalg.norm(bs_pos - ue_pos) / C0)
    Q, S, M = ue_elem.num_slants, bs_array.num_slants, bs_array.num_rows * bs_array.num_cols
    port = {"q": min(int(s["port"].get("q", 0)), Q - 1), "s": min(int(s["port"].get("s", 0)), S - 1),
            "m": min(int(s["port"].get("m", 0)), M - 1)}
    return Resolved(bs_array, bs_ort, traced, ue_elem, ue_ort, np.array([v * math.cos(h), v * math.sin(h), 0.0]),
                    prb_centres(nprb, scs), rbg_centres(nprb, scs, rbg), times, tau_ref, s, run.lib,
                    run.frequency_hz, scs, (nt - 1) * step, step, port, notes)


# ----------------------------------------------------------------------------------------------- channel
def diffuse_validity(pp: PassPaths, rs: Resolved):
    """The diffuse pass holds only for the station polarization and orientation it was traced with (LESSONS 16).
    Orientations are compared modulo 2 pi."""
    if pp.traced_tx.polarization != rs.bs_array.polarization:
        return False, (f"diffuse pass traced with a {pp.traced_tx.polarization}-polarised station; "
                       f"the panel is set to {rs.bs_array.polarization}")
    if np.max(np.abs(wrap_angle(np.asarray(pp.traced_tx_ort) - rs.bs_ort))) > 1e-6:
        return False, "diffuse pass traced at the station's real orientation; the orientation is overridden"
    return True, ""


def pass_coefficients(pp: PassPaths, rs: Resolved) -> np.ndarray:
    """a_real [P, Q, S]: the path coefficient between real UE slant q and real BS slant s (rtlib.synth)."""
    Q, S = rs.ue_elem.num_slants, rs.bs_array.num_slants
    if len(pp.tau) == 0:                                  # port_weights aborts the process on zero directions
        return np.zeros((0, Q, S), np.complex128)
    port_weights = rs.lib.synth.port_weights
    Wt = port_weights(pp.traced_tx, pp.traced_tx_ort, rs.bs_array.element(), rs.bs_ort, pp.k_t, "out")   # [P, S, T]
    Wr = port_weights(pp.traced_rx, np.zeros(3), rs.ue_elem, np.broadcast_to(rs.ue_ort, (len(pp.tau), 3)),
                      pp.k_r, "in")                                                                        # [P, Q, R]
    return np.einsum("vqr,vst,vrt->vqs", np.conj(Wr), Wt, pp.a)


def coefficients(store: Store, lp: LinkPaths, rs: Resolved):
    """Per-path real-antenna coefficients of all passes [P, Q, S] (NaN rows for an excluded diffuse pass) and notes.
    Only the diffuse-validity rule excludes a pass; any other failure of the antenna terms is an error."""
    key = (lp.run_uid, lp.link["id"], lp.tick, tuple(sorted(rs.bs_array.element().to_dict().items())),
           tuple(np.round(rs.bs_ort, 9)), tuple(sorted(rs.ue_elem.to_dict().items())), tuple(np.round(rs.ue_ort, 9)))
    hit = store.coef_cache.get(key)
    if hit is not None:
        return hit
    Q, S = rs.ue_elem.num_slants, rs.bs_array.num_slants
    out, notes, excluded = [], [], []
    for pp in lp.passes:
        ok, why = diffuse_validity(pp, rs) if pp.diffuse_pass else (True, "")
        if ok:
            try:
                A = pass_coefficients(pp, rs)
            except ValueError as e:
                raise DataError(f"station {lp.bs['name']} pass {pp.k}: the antenna settings cannot be applied to the "
                                f"traced ports ({e})") from e
            if not np.isfinite(A).all():
                raise DataError(f"station {lp.bs['name']} pass {pp.k}: non-finite antenna coefficients")
        else:
            A = np.full((len(pp.tau), Q, S), np.nan, np.complex128)
            excluded.append(pp.k)
            notes.append(why)
        out.append(A)
    res = (np.concatenate(out) if out else np.zeros((0, Q, S), np.complex128), excluded, notes)
    return store.coef_cache.put(key, res)


def path_doppler(lp: LinkPaths, rs: Resolved) -> np.ndarray:
    """Doppler shift of every path in Hz. A moving run has solved it, with the user and every body a path touches in motion;
    a still run is given the speed and heading of the user, and nothing else moves."""
    return lp.doppler if lp.doppler is not None else lp.k_r @ rs.velocity / wavelength(rs.fc)


def path_gains(lp: LinkPaths, A: np.ndarray, rs: Resolved, sel: np.ndarray, device, double: bool = True):
    """Per-path complex gains G [V, K] (K = Q*S*M, order: UE slant, BS slant, element), with the carrier phase
    relative to tau_ref and the array phases of rtlib.synth; plus delays relative to tau_ref and Doppler [V].
    sel: a boolean mask over the link's paths or an index array. complex128 by default, complex64 with double=False."""
    import torch
    element_positions = lp.lib.synth.element_positions
    fc = rs.fc
    lam = wavelength(fc)
    sel = np.asarray(sel)
    idx = np.nonzero(sel)[0] if sel.dtype == bool else sel.astype(np.int64)
    kt = lp.k_t[idx]
    pos = element_positions(rs.bs_array, rs.bs_ort, fc)                                   # [M, 3]
    phase = 2 * np.pi / lam * (kt @ pos.T)                                                # [V, M]
    dtau = lp.tau[idx] - rs.tau_ref
    fd = np.nan_to_num(path_doppler(lp, rs)[idx])            # a moving run is shown at one instant, where the shift has no effect
    a = A[idx] * np.exp(-2j * np.pi * fc * dtau)[:, None, None]                            # [V, Q, S]
    V, Q, S = a.shape
    cdt = torch.complex128 if double else torch.complex64
    a_t = torch.as_tensor(a.reshape(V, Q * S), device=device).to(cdt)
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


def cfr(G, dtau, fd, freqs, times, device, budget=6e7, out=None):
    """H [T, F, K] = sum_p G[p, k] exp(-j 2 pi f dtau_p) exp(j 2 pi fd_p t), chunked over time, in G's precision.
    The time factor multiplies the smaller of the frequency and port factors before the matrix product.
    With out given, the sum is added to it."""
    import torch
    V, K = G.shape
    T, F = len(times), len(freqs)
    if out is None:
        out = torch.zeros(T, F, K, dtype=G.dtype, device=device)
    if V == 0:
        return out
    dt = torch.as_tensor(dtau, device=device, dtype=torch.float64)
    fdt = torch.as_tensor(fd, device=device, dtype=torch.float64)
    f = torch.as_tensor(np.asarray(freqs, float), device=device, dtype=torch.float64)
    t = torch.as_tensor(np.asarray(times, float), device=device, dtype=torch.float64)
    double = G.dtype == torch.complex128                                                  # sum in G's precision
    E = cis_cycles(-dt[:, None] * f[None, :], double)                                    # [V, F]
    static = bool((fdt == 0).all()) or T == 1 and float(t[0]) == 0.0
    if static:                                                                            # no Doppler: one product
        out += (E.transpose(0, 1) @ G)[None]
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


def channel_sums(lp: LinkPaths, A, rs: Resolved, sel, dev, outputs: dict, cancelled=None):
    """Sum the selected paths into several outputs, in chunks of paths so that the per-path gains stay within
    CHUNK_BYTES. outputs: name -> (freqs, times, port slice or None, double). Returns name -> tensor [T, F, K']."""
    import torch
    idx = np.nonzero(sel)[0]
    M = rs.bs_array.num_rows * rs.bs_array.num_cols
    K = rs.ue_elem.num_slants * rs.bs_array.num_slants * M
    res = {}
    for name, (freqs, times, cols, double) in outputs.items():
        k = K if cols is None else cols.stop - cols.start
        res[name] = torch.zeros(len(times), len(freqs), k, dtype=torch.complex128 if double else torch.complex64,
                                device=dev)
    chunk = max(1, int(CHUNK_BYTES // (K * 16 * 3)))
    for c0 in range(0, len(idx), chunk):
        if cancelled is not None and cancelled():
            raise Cancelled()
        G2, dtau, fd = path_gains(lp, A, rs, idx[c0:c0 + chunk], dev)                      # complex128
        G = None
        for name, (freqs, times, cols, double) in outputs.items():
            if double:
                Gx = G2
            else:
                if G is None:
                    G = G2.to(torch.complex64)
                Gx = G
            if cols is not None:
                Gx = Gx[:, cols]
            cfr(Gx, dtau, fd, freqs, times, dev, out=res[name])
        del G2, G
    return res


# ----------------------------------------------------------------------------------------------- selection
def selection(lp: LinkPaths, run: Run, f: dict) -> np.ndarray:
    sel = np.isin(lp.cls, [CLASSES.index(c) for c in f.get("classes", CLASSES)])
    if f.get("depths") is not None:
        sel &= np.isin(lp.depth, np.asarray(f["depths"], int))
    off = [run.mat_index[m] for m in f.get("materials_off", []) if m in run.mat_index]
    if off and lp.n:
        sel &= ~lp.matsets[:, off].any(1)
    return sel


def prune(p: np.ndarray, mask: np.ndarray, n: int | None, rel_db: float | None) -> np.ndarray:
    """mask restricted to the n strongest paths with power within rel_db of the strongest (p >= 0, NaN = undefined).
    Equal powers at the cut are kept in index order, never in place of a stronger path."""
    q = np.where(mask & np.isfinite(p), p, -1.0)
    keep = q > 0
    if not keep.any():
        return keep
    if rel_db is not None:
        keep &= q >= q.max() * 10 ** (rel_db / 10)
    if n is not None and keep.sum() > n:
        if n <= 0:
            return np.zeros_like(keep)
        thr = np.partition(q[keep], -n)[-n]                       # the n-th largest power
        above = keep & (q > thr)
        tie = np.nonzero(keep & (q == thr))[0]
        keep = above
        keep[tie[:n - int(above.sum())]] = True
    return keep


def ranking_power(pw: dict, basis: str, sel: np.ndarray):
    """(power used to rank the paths, its basis): the panel power unless it is undefined for every selected path."""
    if basis == "panel" and not np.isfinite(pw["panel"][sel]).any() and sel.any():
        return pw["omni"], "omni"
    return pw[basis], basis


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
    """Binned power by class [4, bins] for both power bases: delay, azimuth/zenith of departure and arrival, Doppler.
    The delay window covers 99.99 % of the selected power in both bases (at most 3000 ns); the power beyond it is
    reported per basis as `overflow` (share of the selected power). The Doppler axis covers every selected path; the share of
    power whose shift is not stored is reported as `unknown`."""
    out = {}
    tau0 = lp.tau.min() if lp.n else 0.0
    ex = (lp.tau - tau0) * 1e9
    span = 20.0
    for w in pw.values():
        ws = np.where(sel & np.isfinite(w), w, 0.0)
        if ws.sum() <= 0:
            continue
        order = np.argsort(ex)
        cum = np.cumsum(ws[order]) / ws.sum()
        span = max(span, float(ex[order][min(np.searchsorted(cum, 0.9999), len(order) - 1)]) * 1.05)
    span = float(min(span, 3000.0))
    nb = 300
    edges_d = np.linspace(0, span, nb + 1)
    az = lambda k: np.degrees(np.arctan2(k[:, 1], k[:, 0]))
    el = lambda k: np.degrees(np.arcsin(np.clip(k[:, 2], -1, 1)))
    fd = path_doppler(lp, rs)
    known = np.isfinite(fd)
    vmax = max(np.linalg.norm(rs.velocity) / wavelength(rs.fc), np.abs(fd[sel & known]).max(initial=0.0), 1e-3)
    axes = {"delay": (ex, edges_d, "excess delay (ns)"),
            "aod_az": (az(lp.k_t), np.linspace(-180, 180, 181), "azimuth of departure (deg)"),
            "aoa_az": (az(lp.k_r), np.linspace(-180, 180, 181), "azimuth of arrival (deg)"),
            "aod_el": (el(lp.k_t), np.linspace(-90, 90, 91), "elevation of departure (deg)"),
            "aoa_el": (el(lp.k_r), np.linspace(-90, 90, 91), "elevation of arrival (deg)"),
            "doppler": (fd, np.linspace(-vmax * 1.02, vmax * 1.02, 103), "Doppler shift (Hz)")}
    for name, (x, edges, label) in axes.items():
        e = {"edges": [float(edges[0]), float(edges[-1])], "bins": len(edges) - 1, "label": label}
        for basis, w in pw.items():
            e[basis] = b64(_hist(x, np.where(sel & np.isfinite(x), w, 0.0), lp.cls, edges))
        out[name] = e
    out["delay"]["tau0_ns"] = float(tau0 * 1e9)
    over, unknown = {}, {}
    for basis, w in pw.items():
        ws = np.where(sel & np.isfinite(w), w, 0.0)
        tot = ws.sum()
        over[basis] = float(ws[ex > span].sum() / tot) if tot > 0 else 0.0
        unknown[basis] = float(ws[~known].sum() / tot) if tot > 0 else 0.0
    out["delay"]["overflow"], out["doppler"]["unknown"] = over, unknown
    return out


def shares(lp: LinkPaths, run: Run, sel, pw: dict):
    """Power shares over all paths of the link (so the classes add up to one) and of the selection. A link without
    power has no shares (None)."""
    out = {}
    dmax = int(lp.depth.max()) if lp.n else 0
    for basis, w in pw.items():
        ok = np.isfinite(w)
        w0 = np.where(ok, w, 0.0)
        tot = w0.sum()
        if tot <= 0:
            out[basis] = {"class": {c: None for c in CLASSES}, "depth": {str(d): None for d in range(dmax + 1)},
                          "material": {m: None for m in run.materials}, "selected": None, "total_db": None,
                          "defined": bool(ok.all()), "empty": True}
            continue
        cls = {c: float(w0[lp.cls == i].sum() / tot) for i, c in enumerate(CLASSES)}
        dep = {str(d): float(w0[lp.depth == d].sum() / tot) for d in range(dmax + 1)}
        mat = {m: float(w0[lp.matsets[:, i]].sum() / tot) for i, m in enumerate(run.materials)}
        out[basis] = {"class": cls, "depth": dep, "material": mat, "selected": float(w0[sel].sum() / tot),
                      "total_db": float(db(tot)), "defined": bool(ok.all()), "empty": False}
    return out


def counts(lp: LinkPaths, run: Run, sel, filtered):
    """Path counts: all paths, the paths that pass the filters, and the effective selection (sel)."""
    dmax = int(lp.depth.max()) if lp.n else 0
    c = lambda m: {"all": int(m.sum()), "sel": int((m & sel).sum())}
    return {"class": {cn: c(lp.cls == i) for i, cn in enumerate(CLASSES)},
            "depth": {str(d): c(lp.depth == d) for d in range(dmax + 1)},
            "material": {m: c(lp.matsets[:, i]) for i, m in enumerate(run.materials)},
            "pass": {str(p.k): c(lp.pass_of == p.k) for p in lp.passes},
            "total": {**c(np.ones(lp.n, bool)), "filtered": int(filtered.sum())}}


# ----------------------------------------------------------------------------------------------- metrics
def omni_metrics(lp: LinkPaths, sel):
    """rtlib.metrics.propagation_metrics of the selected paths (V isotropic transmitter, as in metrics.json)."""
    propagation_metrics = lp.lib.metrics.propagation_metrics
    if not sel.any():
        return None
    idx = np.nonzero(sel)[0]
    R = max(p.a.shape[1] for p in lp.passes)
    A = np.concatenate([np.pad(v_port(p), [(0, 0), (0, R - p.a.shape[1]), (0, 0)]) for p in lp.passes])[idx]
    a = np.moveaxis(A, 0, -1)[None]                                                       # [1, R, 1, V]
    raw = lp.lib.RawPaths(a, lp.tau[idx][None].astype(np.float32), lp.k_t[idx][None].astype(np.float32),
                          lp.k_r[idx][None].astype(np.float32), np.zeros((1, len(idx)), np.float32),
                          lp.types[idx][None], np.ones((1, len(idx)), bool), {})
    with np.errstate(divide="ignore", invalid="ignore"):                               # K-factor of a lone LOS path
        m = propagation_metrics(raw)
    return {k: _f(np.asarray(v)[0]) for k, v in m.items()}


def layer_gain(H):
    """Power gain [T] of one layer sent with full channel knowledge over every station port and received along the user's
    strongest direction, per RBG, averaged over RBGs: the largest eigenvalue of H H^H for H [T, G, Q, N]. For one user port
    it is the power summed over the station ports (MRT). The same layer as in the training datasets of an export (h = u^H H)."""
    p = (H.abs() ** 2).sum(-1)                                                            # [T, G, Q]
    if H.shape[2] == 1:
        return p[..., 0].mean(1)
    a, c = p[..., 0], p[..., 1]
    b = (H[..., 0, :] * H[..., 1, :].conj()).sum(-1).abs()
    return ((a + c) / 2 + (((a - c) / 2) ** 2 + b ** 2).sqrt()).mean(1)


def panel_series(H_rbg, rs: Resolved, noise: dict):
    """Panel power, eType II loss, participation ratio (rtlib.metrics.panel_metrics) per frame for the resolved UE slant and
    BS slant, the SNR (rtlib.metrics.snr_db) of one layer over all ports (layer_gain), and the mean power of every pair of user
    and station slants (port_pair_db [frame][user][station]); eType II and PR need the 4 x 8 panel. Frames without power get None. Returns (series, warning or None)."""
    import torch
    panel_metrics, snr_db = rs.lib.metrics.panel_metrics, rs.lib.metrics.snr_db
    arr = rs.bs_array
    M = arr.num_rows * arr.num_cols
    Q, S = rs.ue_elem.num_slants, arr.num_slants
    T, G, K = H_rbg.shape
    h = H_rbg.reshape(T, G, Q, S, M)[:, :, rs.port["q"], rs.port["s"]]
    power = (h.abs() ** 2).mean(dim=(1, 2)).cpu().numpy().astype(np.float64)
    live = power > 0
    p_db = np.where(live, db(power, 1e-300), np.nan)
    out = {"panel_power_db": p_db}
    warn = None
    if arr.num_rows == 4 and arr.num_cols == 8:
        et2, pr = np.full(T, np.nan), np.full(T, np.nan)
        if live.any():
            try:
                pm = panel_metrics(h[torch.as_tensor(live, device=h.device)].to(torch.complex64))
                et2[live], pr[live] = np.asarray(pm["et2_loss_db"]), np.asarray(pm["spatial_pr"])
            except Exception as e:  # noqa: BLE001  (rtlib.metrics needs eiwmac/csi_fb.py and CUDA)
                warn = f"eType II loss and participation ratio unavailable: {e}"
        out["et2_loss_db"], out["spatial_pr"] = et2, pr
    bw = len(rs.freqs_prb) * 12 * rs.scs_hz
    gain = layer_gain(H_rbg.reshape(T, G, Q, S * M)).cpu().numpy().astype(np.float64)       # snr_db adds the 32 of its panel
    snr = snr_db(db(gain, 1e-300) - 10 * math.log10(32), noise["p_tot_dbm"], noise["noise_dbm_hz"], noise["nf_db"],
                 noise["iot_db"], bw)
    out["snr_db"] = np.where(gain > 0, snr, np.nan)
    pair = (H_rbg.reshape(T, G, Q, S, M).abs() ** 2).mean(dim=(1, 4)).cpu().numpy().astype(np.float64)               # [T, Q, S]
    res = {k: [_f(x) for x in np.asarray(v)] for k, v in out.items()}
    res["port_pair_db"] = [[[_f(x) for x in row] for row in t] for t in np.where(pair > 0, db(pair, 1e-300), np.nan)]
    return res, warn


# ----------------------------------------------------------------------------------------------- drawn paths
def drawn_paths(lp: LinkPaths, run: Run, sel, pw: dict, d: dict, rs: Resolved):
    """The rays to draw: the strongest n paths with stored points within rel_db of the strongest selected path.
    With diffuse_points the diffuse paths among them are drawn as their scatter point instead of a ray."""
    p, basis = ranking_power(pw, d.get("basis", "panel"), sel)
    has_v = np.zeros(lp.n, bool)
    off = 0
    loc = []
    for pp in lp.passes:
        for j in pp.verts:
            has_v[off + j] = True
        loc.append(off)
        off += len(pp.tau)
    has_v |= lp.depth == 0                                            # line of sight needs no points
    n = int(np.clip(d.get("n", 100), 0, 3000))
    keep = prune(p, sel & has_v, n, d.get("rel_db"))
    dcls = CLASSES.index("diffuse")
    pts_mask = keep & (lp.cls == dcls) if d.get("diffuse_points") else np.zeros(lp.n, bool)
    ray_mask = keep & ~pts_mask
    ok = sel & np.isfinite(p) & (p > 0)
    pmax = float(p[ok].max()) if ok.any() else 1.0
    bs_pos = np.asarray(lp.bs["position"], float)
    ue_pos = np.asarray(lp.link["position"], float)
    names = run.materials
    fd = path_doppler(lp, rs)
    out = []
    order = np.nonzero(ray_mask)[0]
    order = order[np.argsort(-np.nan_to_num(p[order], nan=0.0), kind="stable")]
    loc = np.asarray(loc)
    pass_index = np.searchsorted(loc, order, side="right") - 1
    for j, pi in zip(order, pass_index):
        pp = lp.passes[pi]
        jl = int(j - loc[pi])
        pts = pp.verts.get(jl, np.zeros((0, 3)))
        poly = np.concatenate([bs_pos[None], pts, ue_pos[None]])
        ty = [int(t) for t in lp.types[j] if t != 0]
        ob = [int(o) for o, t in zip(lp.objects[j], lp.types[j]) if t != 0]
        mats = [names[run.obj_mat[o]] if 0 <= o < len(run.obj_mat) and run.obj_mat[o] >= 0 else None for o in ob]
        kt, kr = lp.k_t[j], lp.k_r[j]
        a = pp.a[jl].astype(np.complex128)
        out.append({"i": int(j), "pass": int(pp.k), "chain": None if pp.chain is None else int(pp.chain[jl]),
                    "cls": int(lp.cls[j]), "depth": int(lp.depth[j]),
                    "types": ty, "objects": ob, "materials": mats,
                    "pts": [round(float(x), 3) for x in poly.reshape(-1)],
                    "tau_ns": float(lp.tau[j] * 1e9), "p_panel_db": _f(db(pw["panel"][j])),
                    "p_omni_db": _f(db(pw["omni"][j])), "rel_db": _f(db(p[j] / pmax)),
                    "aod": [float(np.degrees(np.arctan2(kt[1], kt[0]))), float(np.degrees(np.arcsin(np.clip(kt[2], -1, 1))))],
                    "aoa": [float(np.degrees(np.arctan2(kr[1], kr[0]))), float(np.degrees(np.arcsin(np.clip(kr[2], -1, 1))))],
                    "fd_hz": _f(fd[j]), "kt": kt.tolist(), "kr": kr.tolist(),
                    "m": np.stack([a.real, a.imag], -1).tolist()})              # the traced matrix [user port][station port] [re, im]
    sc_pos, sc_p = [], []                              # the diffuse interaction of each diffuse path kept as a point
    for j in np.nonzero(pts_mask)[0]:
        pi = int(np.searchsorted(loc, j, side="right") - 1)
        pp = lp.passes[pi]
        jl = int(j - loc[pi])
        pts = pp.verts.get(jl)
        k = np.nonzero(pp.types[jl] == DIFFUSE)[0]
        if pts is not None and len(k) and k[0] < len(pts):
            sc_pos.append(pts[k[0]])
            sc_p.append(p[j])
    n_drawable = int((sel & has_v).sum())
    note = None
    if basis != d.get("basis", "panel"):
        note = "panel power is undefined for the selected paths (diffuse pass left out); ranked by omni power"
    return {"rays": out, "basis": basis, "basis_note": note,
            "scatter": {"pos": b64(np.asarray(sc_pos, float).reshape(-1, 3)), "rel_db": b64(db(np.asarray(sc_p) / pmax))},
            "n_selected": int(sel.sum()), "n_drawable": n_drawable, "n_drawn": len(out), "n_points": len(sc_pos)}


# ----------------------------------------------------------------------------------------------- the link response
class Cancelled(Exception):
    """The client no longer wants the result."""


def compute_link(store: Store, run_id: str, link_id: int, settings: dict | None = None, want_h: bool = True,
                 cancelled=None, tick=None):
    t_all = time.time()
    tm = {}

    def check():
        if cancelled is not None and cancelled():
            raise Cancelled()
    run = store.run(run_id)
    tracked = getattr(run, "kind", None) == "track"
    svc = None
    if tracked:                                  # a tracked world: the link as it stands at one tick
        import track
        svc = track.service(store)
        if tick is None:
            raise BadRequest(f"{run_id} is a tracked run: the request needs a tick")
        tick = run.check_tick(tick)
        link = svc.link_at(run, link_id, tick)
    else:
        try:
            link = run.link[int(link_id)]
        except (KeyError, TypeError, ValueError):
            raise NotFound(f"{run_id} has no link {link_id!r}") from None
    if settings is not None and not isinstance(settings, dict):
        raise BadRequest("settings must be an object")
    s = merge(DEFAULTS, settings or {})
    if tracked:                                  # one instant; the UE moves as the world says
        s["time"] = {**s["time"], "span_ms": 0.0}
        s["motion"] = {"speed_kmh": link["speed_mps"] * 3.6, "heading_deg": link["heading_deg"]}
        s["tau_ref_link"] = None
    rs = resolve(run, link, s)
    arr = rs.bs_array
    M = arr.num_rows * arr.num_cols
    Q, S = rs.ue_elem.num_slants, arr.num_slants
    K = Q * S * M
    T, F, G = len(rs.times), len(rs.freqs_prb), len(rs.freqs_rbg)
    cap = 700_000
    stride = max(1, math.ceil(T * F * K / cap))
    tsel = np.arange(0, T, stride)
    need = 8 * (T * G * K + len(tsel) * F * K + T * F) + 16 * G * K
    if need > MAX_OUT_BYTES:
        raise BadRequest(f"this response would take {need / 2 ** 30:.1f} GB on the GPU ({T} frames, {G} RBGs, {K} ports); "
                         f"use fewer frames, PRBs or panel elements")
    check()
    t0 = time.time()
    lp = svc.link_paths(run, link, tick) if tracked else store.link_paths(run, link["id"])
    tm["load_s"] = time.time() - t0
    import torch
    with GPU_LOCK:
        check()
        t0 = time.time()
        A, excluded, notes = coefficients(store, lp, rs)
        tm["antenna_s"] = time.time() - t0
        filt = selection(lp, run, s["filters"])
        q, sl = rs.port["q"], rs.port["s"]
        p_panel = np.abs(A[:, q, sl]) ** 2                                                # NaN where excluded
        pw = {"panel": p_panel, "omni": lp.omni}
        rank, rank_basis = ranking_power(pw, s["draw"]["basis"], filt)
        sel = filt.copy()
        if s["filters"].get("prune_channel"):
            sel &= prune(rank, filt, int(s["draw"]["n"]), s["draw"]["rel_db"])
        ch_sel = sel & np.isfinite(p_panel)
        t0 = time.time()
        dev = device()
        m0 = (q * S + sl) * M + rs.port["m"]
        outs = {"H0": (rs.freqs_rbg, [0.0], None, True),                                  # t = 0, as H.npy
                "rbg": (rs.freqs_rbg, rs.times, None, False)}                             # metrics
        if want_h:
            outs["H"] = (rs.freqs_prb, rs.times[tsel], None, False)                       # views
            outs["tf"] = (rs.freqs_prb, rs.times, slice(m0, m0 + 1), False)               # time x frequency
        res = channel_sums(lp, A, rs, ch_sel, dev, outs, cancelled)
        H0 = res["H0"][0].cpu().numpy()
        series, mwarn = panel_series(res["rbg"], rs, s["noise"])
        out_h = None
        if want_h:
            out_h = {"H": b64(res["H"].cpu().numpy()), "frame_index": tsel.tolist(),
                     "frame_times_s": rs.times[tsel].tolist(), "tf": b64(res["tf"][:, :, 0].cpu().numpy()),
                     "element": int(m0), "K": int(K), "Q": Q, "S": S, "rows": arr.num_rows, "cols": arr.num_cols}
        del res
        tm["channel_s"] = time.time() - t0
    check()
    t0 = time.time()
    om = omni_metrics(lp, sel)
    sp = spectra(lp, sel, pw, rs)
    sh = shares(lp, run, sel, pw)
    dr = drawn_paths(lp, run, sel, pw, s["draw"], rs)
    tm["paths_s"] = time.time() - t0
    lam = wavelength(rs.fc)
    speed = float(np.linalg.norm(rs.velocity))
    warnings = list(rs.notes)
    if excluded:
        warnings.append({"kind": "diffuse_excluded", "text": "Diffuse pass left out of the panel channel: " + "; ".join(notes)})
    if mwarn:
        warnings.append({"kind": "metrics", "text": mwarn})
    no_power = not ch_sel.any() or not np.any(np.abs(H0) > 0)
    if no_power:
        warnings.append({"kind": "no_power", "text": "No selected path enters the panel channel: the channel views "
                                                     "and panel metrics are empty."})
    if speed * rs.times[-1] > VALID_SPAN_M:
        warnings.append({"kind": "span", "text": f"Frames cover {speed * rs.times[-1]:.2f} m; Doppler from one snapshot "
                                                 f"holds over about {VALID_SPAN_M} m"})
    stored = run.metrics.get(link["id"], {})
    tm["total_s"] = time.time() - t_all
    return {
        "run": run_id, "link": link, "station": lp.bs, "stored_metrics": stored,
        "settings": s,
        "resolved": {"bs_array": arr.to_dict(), "bs_orientation_deg": np.degrees(rs.bs_ort).tolist(),
                     "bs_orientation_traced_deg": np.degrees(rs.bs_ort_traced).tolist(),
                     "traced": {str(p.k): {"tx": p.traced_tx.to_dict(), "tx_orientation": np.asarray(p.traced_tx_ort, float).tolist(), "diffuse": p.diffuse_pass} for p in lp.passes},
                     "ue_element": rs.ue_elem.to_dict(), "ue_orientation_deg": np.degrees(rs.ue_ort).tolist(),
                     "velocity": rs.velocity.tolist(), "speed_mps": speed, "frequency_hz": rs.fc, "wavelength_m": lam,
                     "fd_max_hz": speed / lam, "tau_ref_ns": rs.tau_ref * 1e9,
                     "freqs_prb_hz": rs.freqs_prb.tolist(), "freqs_rbg_hz": rs.freqs_rbg.tolist(), "scs_hz": rs.scs_hz,
                     "times_s": rs.times.tolist(), "span_ms": rs.span_ms, "step_ms": rs.step_ms,
                     "port": rs.port, "power_basis": {"panel": f"UE slant {q + 1}, BS slant {sl + 1}" if Q * S > 1 else "",
                                                      "ranking": rank_basis},
                     "valid_span_m": VALID_SPAN_M, "t_valid_s": (VALID_SPAN_M / speed) if speed > 0 else None},
        "diffuse_excluded": bool(excluded), "excluded_passes": excluded, "warnings": warnings, "no_power": bool(no_power),
        "classes": list(CLASSES), "materials": run.materials,
        "counts": counts(lp, run, sel, filt), "shares": sh, "spectra": sp,
        "metrics": {"omni": om, "panel": series}, "paths": dr,
        "channel": out_h, "H0": b64(H0), "timing": tm,
        **({"track": svc.link_track(run, link, tick, lp)} if tracked else {}),
    }
