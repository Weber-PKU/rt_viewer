"""Data and channel engine of the RT viewer.

Reads the run folders of the open projects (projects.py) with the engine's reader (reader.py) and computes, for one link and
one set of viewer settings, everything the page shows: the paths split by class, depth and material, the power shares, the
drawn rays, the channel of the real panel over frames and frequencies, and the metrics. A run of a still scene is read here,
one of a moving scene in track.py; from the paths of a link on, both take the same way.

The physics is the engine's. Per path, synth.port_response says what every port of the two real antennas makes of the traced
ports, exactly the per-path terms of synth.synthesize. The sum over paths is done here in chunks over paths and time instants,
because synthesize would hold a [paths x times x frequencies] array, which for 1e5 diffuse paths and 100 frames is several GB.
tests/test_engine.py checks this sum against synth.synthesize and the stored H.npy. Ports: the user's first, then the
station's; within each, first the first feeds of all elements, then the second ones (antenna.py of the engine).

Path classes (mutually exclusive, so their power shares add up to one):
    diffuse      at least one diffuse interaction
    diffraction  at least one diffraction and no diffuse interaction
    specular     only specular reflections and refractions (refraction occurs only in the third pass; its paths fall in this
                 class or, with a diffraction, in the one above)
    los          no interaction

Selections. `filters` (mechanism, interaction count, material) give the selected paths. With
filters.prune_channel the strongest-N and threshold rule of `draw` is applied to them as well, and the result, the
effective selection, feeds the channel, the metrics, the spectra, the counts and the selected share alike.
"""
from __future__ import annotations

import base64
import itertools
from functools import lru_cache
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
import reader  # noqa: E402
from reader import DataError  # noqa: E402

C0 = 299792458.0
NONE, SPECULAR, DIFFUSE, REFRACTION, DIFFRACTION = 0, 1, 2, 4, 8     # Sionna RT InteractionType
SUPPORTED_PACKS = {1}            # formats of packed raw paths (pathpack.py of the engine) this viewer has been checked with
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


# ----------------------------------------------------------------------------------------------- small helpers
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


class RunIndex:
    """What the viewer keeps of a run folder, still or moving: its records, opened with the engine's reader and checked. Paths are
    read on demand."""
    moving: bool

    def __init__(self, project: "P.Project", root: Path, path: Path, stamp):
        self.path, self.project, self.stamp = path, project, stamp
        self.lib = reader.load()
        self.rel = path.relative_to(root).as_posix()
        self.id = f"{project.key}:{self.rel}"
        self.uid = f"{self.id}#{next(_GEN)}"
        self.data = self.lib.open(path)
        self.info, self.stations, self.links, self.objects = self.data.info, self.data.stations, self.data.links, self.data.objects
        if self.data.complete and (gone := self.data.missing()):
            raise DataError(f"the run is damaged: {gone[0]} is missing" + (f", and {len(gone) - 1} more files" if gone[1:] else ""))
        fc = self.info.get("frequency_hz")
        if not isinstance(fc, (int, float)) or not math.isfinite(fc) or fc <= 0:
            raise DataError(f"run.json: frequency_hz must be a positive number, got {fc!r}")
        self.frequency_hz = float(fc)
        for name, s in self.stations.items():
            _vec3(s.get("position"), f"station {name} position")
            _vec3(s.get("orientation"), f"station {name} orientation")
        self.link = {l["id"]: l for l in self.links}
        if len(self.link) < len(self.links):
            raise DataError("links.json: a link id appears twice")
        for l in self.links:
            if l.get("station") not in self.stations:
                raise DataError(f"links.json: link {l['id']} names an unknown station {l.get('station')!r}")
        self.obj_name = {k: v.get("name", str(k)) for k, v in self.objects.items()}
        self.materials = sorted({material_key(o["material"]) for o in self.objects.values()})
        index = {m: i for i, m in enumerate(self.materials)}
        self.obj_mat = np.full(max(self.objects, default=0) + 2, -1, np.int64)           # object id -> row of materials
        for oid, o in self.objects.items():
            self.obj_mat[oid] = index[material_key(o["material"])]
        self.notes = []

    def system(self) -> dict:
        """The antennas and the frequency grid that the run was made for."""
        return self.info["system"]

    def summary(self) -> dict:
        i = self.info
        return {"id": self.id, "project": self.project.key, "path": self.rel, "format": i["format"], "name": i["name"], "note": i.get("note", ""),
                "site": i.get("site"), "group": self.path.parent.name, "links": len(self.links), "stations": list(self.stations),
                "created": i.get("created"), "sionna_rt": i.get("sionna_rt"), "scene": i.get("scene"), "frequency_hz": self.frequency_hz,
                "track": self.moving}


class Run(RunIndex):
    """A run of a still scene; the raw paths are loaded per station on demand (Store.station)."""
    moving = False

    def __init__(self, project: "P.Project", root: Path, path: Path, stamp=None):
        super().__init__(project, root, path, stamp if stamp is not None else _stamp(path))
        for l in self.links:
            _vec3(l.get("position"), f"link {l['id']} position")
        rd = lambda f: json.loads((path / f).read_text(encoding="utf-8"))
        self.metrics = {m["id"]: m for m in rd("metrics.json")} if (path / "metrics.json").exists() else {}
        self.meta = rd("meta.json") if (path / "meta.json").exists() else {}
        # rows of raw/<station>_pass<k> follow the order of that station's links in links.json (checked on loading)
        self.station_links = {name: [l["id"] for l in self.links if l["station"] == name] for name in self.stations}
        self.rows = {lid: i for ids in self.station_links.values() for i, lid in enumerate(ids)}

    def passes(self, station: str) -> list[int]:
        """The passes of a station that are on disk (a run under way lacks some)."""
        return [k for k in self.data.passes if (self.path / "raw" / f"{station}_pass{k}.npz").exists()]


def discover(project: "P.Project", existing: dict | None = None):
    """The run folders under the project's run roots. A run whose files did not change keeps its object (and caches). Returns
    (runs, skipped): what this viewer does not read is skipped, with the reason."""
    import track
    existing = existing or {}
    out, skipped, where = {}, [], {}

    def skip(path, reason: str):
        skipped.append({"path": str(path), "reason": reason})
        print(f"skipping {path}: {reason}", flush=True)
    for root in project.run_roots():
        if not root.is_dir():
            skip(root, "runs folder does not exist")
            continue
        for p in sorted(root.rglob("run.json")):
            d = p.parent
            if not ((d / "links.json").exists() and (d / "stations.json").exists()):
                continue
            rid = f"{project.key}:{d.relative_to(root).as_posix()}"
            if rid in where:
                skip(d, f"same run path as {where[rid]}; only the first is listed")
                continue
            try:
                fmt, known = json.loads(p.read_text(encoding="utf-8")).get("format"), reader.load().formats
                if fmt not in known:
                    raise DataError(f"it has the format {fmt}, and this viewer reads {' and '.join(known)} only")
                kind, stamp = ((Run, _stamp) if fmt == known[0] else (track.TrackInfo, track._stamp))
                st, old = stamp(d), existing.get(rid)
                out[rid] = old if old is not None and old.stamp == st and old.path == d else kind(project, root, d, st)
                where[rid] = d
            except Exception as e:  # noqa: BLE001 -- one bad run must not hide the others
                skip(d, str(e))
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
    traced_tx: object          # devices.ArraySpec of the engine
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
    lib: object = None         # the reader (reader.Reader)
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
    """[P, R, 1] coefficients of a pass for a V-polarised isotropic transmitter, the convention of every path gain on the page
    (metrics.v_port of the engine, which says what stands in for V where a diffuse pass was traced without it)."""
    return reader.load().module("metrics").v_port(p.a, p.traced_tx.polarization)


def assemble(run, link: dict, parts: list, tick: int | None = None) -> LinkPaths:
    """The LinkPaths of one link from its passes (PassPaths): classes, depths, materials, omni power, concatenated arrays."""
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
    return LinkPaths(run.uid, link, run.stations[link["station"]], parts, _classify(types), (types != 0).sum(1).astype(np.int8),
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

    def __init__(self, project_dirs=(), cache_gb: float = 6.0):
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
            self.open_project(d)

    # ---------------------------------------------------------------- registry
    def open_project(self, folder) -> "P.Project":
        """Open a project folder (its .rtviewer manifest); reopening a folder rescans it."""
        folder = Path(folder).resolve()
        with self.lock:
            self.closed.discard(folder)
            for pr in self.projects.values():
                if pr.path == folder:
                    self._scan(pr)
                    return pr
            pr = P.open_project(folder, set(self.projects))
            self.projects[pr.key] = pr
            self._scan(pr)
            return pr

    def open_roots(self) -> list:
        """Open the projects inside the root folders (server.py --projects-root) that are not open yet, except those the
        user closed."""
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
                    raw = run.lib.module("rawpaths").RawPaths.load(run.path / "raw" / f"{bs}_pass{k}")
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
        bs = link["station"]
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
ANTENNA = dict.fromkeys(("num_rows", "num_cols", "vertical_spacing", "horizontal_spacing", "pattern", "polarization", "orientation_deg", "elements", "unit"))
DEFAULTS = {
    "bs": ANTENNA, "ue": ANTENNA,              # as in the request of an export (exportspec.py of the engine); None: as in the run
    "stations": {},                            # name -> the antenna of a station that has one of its own
    "motion": {"speed_kmh": 3.0, "heading_deg": 0.0},
    "freq": {"num_prb": None, "scs_khz": None, "rbg_size": None},
    "time": {"span_ms": 100.0, "step_ms": 1.0},
    "noise": {"p_tot_dbm": 44.0, "nf_db": 9.0, "iot_db": 20.0, "noise_dbm_hz": -174.0},      # TR 38.901 Table 7.8-1 (UMi); iot_db is ours
    "tau_ref": "absolute",                     # absolute (0, as H.npy) | los (line-of-sight distance / c)
    "filters": {"classes": list(CLASSES), "depths": None, "materials_off": [], "prune_channel": False},
    "draw": {"n": 100, "rel_db": -40.0, "basis": "panel", "diffuse_points": False},
    "port": {"user": 0, "station": 0},         # the two ports that the views of single ports show
}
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
    """Check the merged settings (raises BadRequest naming the field). The antennas are the engine's to check (antennas_of)."""
    for g in ("motion", "freq", "time", "noise", "filters", "draw", "port"):
        if not isinstance(s.get(g), dict):
            raise BadRequest(f"settings.{g} must be an object")
        extra = sorted(set(s[g]) - set(DEFAULTS[g]))
        if extra:                                                       # a misspelt field must not be ignored
            raise BadRequest(f"unknown field settings.{g}.{extra[0]}; it has {', '.join(sorted(DEFAULTS[g]))}")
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
    for k in ("user", "station"):
        _num(s["port"].get(k, 0), f"port.{k}", 0, 1 << 20, integer=True)
    return s


def antennas_of(run: Run, link_id: int, s: dict):
    """The antennas that the settings bs, ue and stations ask for, as an export takes them (its exportspec.Plan), so that the page
    and an export allow the same and mean the same."""
    xs, start = run.lib.module("exportspec"), int((run.info.get("time") or {}).get("start_ms", 0))
    asked = {k: s.get(k) for k in ("bs", "ue", "stations")}
    try:
        plan = xs.plan(run.info, run.links, list(run.stations.values()), run.objects, {"links": [link_id], "t0_ms": start, "t1_ms": start, "settings": asked})
    except xs.ExportError as e:
        raise BadRequest(str(e)) from None
    for what, x in (("bs", s["bs"]), ("ue", s["ue"]), *((f"stations.{n}", x) for n, x in (s.get("stations") or {}).items())):
        _angles((x or {}).get("orientation_deg"), f"{what}.orientation_deg")                     # a number that is none
    return plan


@dataclass
class Resolved:
    bs_array: object               # devices.ArraySpec or antenna.Antenna of the engine, as asked for
    bs_ort: np.ndarray
    bs_ort_traced: np.ndarray
    ue_array: object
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
    station: object = None         # the two antennas as antenna.Antenna: elements in metres
    user: object = None


def blocks(antenna) -> list[int]:
    """How many ports the first feeds of an antenna's elements have, and how many the second ones; they are numbered in this order.
    For elements with two polarisations these are the ports of one and of the other."""
    first = int(antenna.ports[:, 0].max()) + 1
    return [first] + ([antenna.num_ports - first] if antenna.num_ports > first else [])


def block_of(antenna, port: int) -> slice:
    """The ports of the same feed as this one."""
    first = blocks(antenna)[0]
    return slice(0, first) if port < first else slice(first, antenna.num_ports)


def one_port(antenna, port: int):
    """(the elements that make up a port, as an antenna of their own, the port's number there)."""
    rows, feeds = np.nonzero(antenna.ports == port)
    return type(antenna)(tuple(antenna.elements[i] for i in rows)), int(feeds[0])


def resolve(run: Run, link: dict, s: dict) -> Resolved:
    validate(s)
    sysd = run.system()
    st = run.stations[link["station"]]
    plan, of, lam = antennas_of(run, link["id"], s), run.lib.module("antenna").Antenna.of, wavelength(run.frequency_hz)
    bs_array, bs_ort = plan.antenna(link["station"])
    traced = np.asarray(st["orientation"], float)
    station, user = of(bs_array, lam), of(plan.ue_array, lam)
    ue_ort = np.asarray(link.get("ue_orientation", [0, 0, 0]), float) if plan.ue_orientation is None else plan.ue_orientation
    v = s["motion"]["speed_kmh"] / 3.6
    h = math.radians(s["motion"]["heading_deg"])
    nprb = int(s["freq"]["num_prb"] or sysd["num_prb"])
    scs = float(s["freq"]["scs_khz"] * 1e3 if s["freq"]["scs_khz"] else sysd["scs_hz"])
    rbg = int(s["freq"]["rbg_size"] or sysd["rbg_size"])
    grid, notes = run.lib.module("channel"), []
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
    tau_ref = 0.0 if s["tau_ref"] == "absolute" else float(np.linalg.norm(bs_pos - ue_pos) / C0)
    port = {"user": min(int(s["port"].get("user", 0)), user.num_ports - 1), "station": min(int(s["port"].get("station", 0)), station.num_ports - 1)}
    return Resolved(bs_array, traced if bs_ort is None else bs_ort, traced, plan.ue_array, ue_ort, np.array([v * math.cos(h), v * math.sin(h), 0.0]),
                    grid.prb_centres(nprb, scs), grid.rbg_centres(nprb, scs, rbg), times, tau_ref, s, run.lib,
                    run.frequency_hz, scs, (nt - 1) * step, step, port, notes, station, user)


# ----------------------------------------------------------------------------------------------- channel
def misfit(pp: PassPaths, rs: Resolved) -> dict | None:
    """Why the station's antenna cannot use the diffuse paths of a pass: which elements have another polarisation than was traced
    and which point elsewhere (the engine's channel.mismatched), with the engine's sentence. None if all fit."""
    ch, traced = rs.lib.module("channel"), {"traced_ports": {"pass2": pp.traced_tx.to_dict()}, "orientation": pp.traced_tx_ort}
    why = ch.diffuse_mismatch(traced, rs.bs_array, rs.bs_ort)
    if why is None:
        return None
    polarization, turned = ch.mismatched(traced, rs.station, rs.bs_ort)
    return {"why": why, "polarization": polarization, "orientation": turned, "elements": len(set(polarization) | set(turned)),
            "of": len(rs.station.elements), "traced": pp.traced_tx.polarization}


def _host(x) -> np.ndarray:
    return x if isinstance(x, np.ndarray) else x.cpu().numpy()


def port_gains(lp: LinkPaths, rs: Resolved, station, user, idx: np.ndarray, device):
    """[V, user port, station port] complex128: what the paths idx of a link carry between the ports of two antennas, without the
    phase of the delay. The antennas are those of rs or parts of them, turned as rs says."""
    import torch
    synth, lam = lp.lib.module("synth"), wavelength(rs.fc)
    A = synth._Arrays(device.type)
    out, start = torch.zeros((len(idx), user.num_ports, station.num_ports), dtype=torch.complex128, device=device), 0
    for pp in lp.passes:
        here = np.nonzero((idx >= start) & (idx < start + len(pp.tau)))[0]
        rows, start = idx[here] - start, start + len(pp.tau)
        if not len(rows):                                 # Sionna aborts the process on zero directions
            continue
        try:
            sent = synth.port_response(A, pp.traced_tx, A.real(pp.traced_tx_ort), station, A.real(rs.bs_ort), A.real(pp.k_t[rows]), lam, "out")
            taken = synth.port_response(A, pp.traced_rx, A.real(np.zeros(3)), user, A.real(rs.ue_ort), A.real(pp.k_r[rows]), lam, "in")
        except ValueError as e:
            raise DataError(f"station {lp.bs['name']} pass {pp.k}: the antenna settings cannot be applied to the traced ports ({e})") from e
        whole = here[-1] - here[0] + 1 == len(here)       # the paths of a pass follow each other, unless somebody picks single ones
        out[slice(int(here[0]), int(here[-1]) + 1) if whole else torch.as_tensor(here, device=device)] = (taken @ A.put(pp.a[rows], "complex128")) @ sent.transpose(1, 2)
    return out


def _pieces(n: int, rs: Resolved, ports: int):
    """Slices of n paths, so that what is held for each path at a time stays within CHUNK_BYTES."""
    step = max(1, int(CHUNK_BYTES // (16 * max(3 * ports, 8 * (len(rs.station.elements) + len(rs.user.elements))))))
    return [slice(i, i + step) for i in range(0, n, step)]


def coefficients(store: Store, lp: LinkPaths, rs: Resolved):
    """([P] complex coefficient of every path between the two chosen ports, the passes left out, {pass: misfit}). A path of a
    pass that is left out has NaN. Only a diffuse pass that the station's antenna does not fit is left out; anything else that
    keeps the antennas from being applied is an error."""
    out_of = {pp.k: m for pp in lp.passes if pp.diffuse_pass and (m := misfit(pp, rs))}
    (station, s), (user, q) = one_port(rs.station, rs.port["station"]), one_port(rs.user, rs.port["user"])
    key = (lp.run_uid, lp.link["id"], lp.tick, station, s, user, q, tuple(np.round(rs.bs_ort, 9)), tuple(np.round(rs.ue_ort, 9)), tuple(out_of))
    hit = store.coef_cache.get(key)
    if hit is None:
        a, idx = np.full(lp.n, np.nan, np.complex128), np.nonzero(~np.isin(lp.pass_of, list(out_of)))[0]
        dev = device()
        for piece in _pieces(len(idx), rs, station.num_ports * user.num_ports):
            a[idx[piece]] = _host(port_gains(lp, rs, station, user, idx[piece], dev)[:, q, s])
        if not np.isfinite(a[idx]).all():
            raise DataError(f"station {lp.bs['name']}: non-finite antenna coefficients")
        hit = store.coef_cache.put(key, (a,))
    return hit[0], sorted(out_of), out_of


def path_doppler(lp: LinkPaths, rs: Resolved) -> np.ndarray:
    """Doppler shift of every path in Hz. A moving run has solved it, with the user and every body a path touches in motion;
    a still run is given the speed and heading of the user, and nothing else moves."""
    return lp.doppler if lp.doppler is not None else lp.k_r @ rs.velocity / wavelength(rs.fc)


def path_gains(lp: LinkPaths, rs: Resolved, sel: np.ndarray, device, double: bool = True):
    """Per-path complex gains G [V, K] between all ports (K: user port, then station port), with the carrier phase relative to
    tau_ref; plus delays relative to tau_ref and Doppler [V]. sel: a boolean mask over the link's paths or an index array.
    complex128 by default, complex64 with double=False."""
    import torch
    sel = np.asarray(sel)
    idx = np.nonzero(sel)[0] if sel.dtype == bool else sel.astype(np.int64)
    dtau = lp.tau[idx] - rs.tau_ref
    fd = np.nan_to_num(path_doppler(lp, rs)[idx])            # a moving run is shown at one instant, where the shift has no effect
    G = port_gains(lp, rs, rs.station, rs.user, idx, device).reshape(len(idx), rs.user.num_ports * rs.station.num_ports)
    G = G * torch.as_tensor(np.exp(-2j * np.pi * rs.fc * dtau), device=device)[:, None]
    return (G if double else G.to(torch.complex64)), dtau, fd


def cis_cycles(x, double: bool = False):
    """exp(j 2 pi x) for a float64 tensor x in cycles, complex64 (or complex128 with double). The integer part is
    removed in float64, so float32 trigonometry keeps its accuracy (a carrier phase of 1e3 cycles loses nothing)."""
    import torch
    f = torch.remainder(x, 1.0) * (2 * np.pi)
    if not double:
        f = f.float()
    return torch.complex(torch.cos(f), torch.sin(f))


@lru_cache(maxsize=64)
def _on_card(content: bytes, device):
    return torch_from(np.frombuffer(bytearray(content)), device)


def torch_from(x: np.ndarray, device):
    import torch
    return torch.as_tensor(x, device=device, dtype=torch.float64)


def cfr(G, dtau, fd, freqs, times, device, budget=6e7, out=None):
    """H [T, F, K] = sum_p G[p, k] exp(-j 2 pi f dtau_p) exp(j 2 pi fd_p t), chunked over time, in G's precision.
    The time factor multiplies the smaller of the frequency and port factors before the matrix product.
    With out given, the sum is added to it. Each copy to a card that is busy with other work waits for milliseconds, so frequencies stay
    there, dtau may be there already, and nothing goes that is not needed."""
    import torch
    V, K = G.shape
    T, F = len(times), len(freqs)
    if out is None:
        out = torch.zeros(T, F, K, dtype=G.dtype, device=device)
    if V == 0:
        return out
    dt = torch.as_tensor(dtau, device=device, dtype=torch.float64)
    f = _on_card(np.asarray(freqs, float).tobytes(), device)
    double = G.dtype == torch.complex128                                                  # sum in G's precision
    E = cis_cycles(-dt[:, None] * f[None, :], double)                                    # [V, F]
    if not np.any(fd) or T == 1 and float(times[0]) == 0.0:                               # no Doppler: one product
        out += (E.transpose(0, 1) @ G)[None]
        return out
    fdt, t = torch_from(np.asarray(fd, float), device), torch_from(np.asarray(times, float), device)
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


def channel_sums(lp: LinkPaths, rs: Resolved, sel, dev, outputs: dict, cancelled=None):
    """Sum the selected paths into several outputs, in chunks of paths so that the per-path gains stay within
    CHUNK_BYTES. outputs: name -> (freqs, times, port slice or None, double). Returns name -> tensor [T, F, K'], and the power
    [P] that each path carries between all ports together (0 for the others)."""
    import torch
    idx = np.nonzero(sel)[0]
    K, power = rs.user.num_ports * rs.station.num_ports, np.zeros(lp.n)
    res = {}
    for name, (freqs, times, cols, double) in outputs.items():
        k = K if cols is None else cols.stop - cols.start
        res[name] = torch.zeros(len(times), len(freqs), k, dtype=torch.complex128 if double else torch.complex64,
                                device=dev)
    for piece in _pieces(len(idx), rs, K):
        if cancelled is not None and cancelled():
            raise Cancelled()
        G2, dtau, fd = path_gains(lp, rs, idx[piece], dev)                                 # complex128
        dtau = torch_from(dtau, dev)
        power[idx[piece]] = _host((G2.real ** 2 + G2.imag ** 2).sum(1))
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
    return res, power


# ----------------------------------------------------------------------------------------------- selection
def selection(lp: LinkPaths, run: Run, f: dict) -> np.ndarray:
    sel = np.isin(lp.cls, [CLASSES.index(c) for c in f.get("classes", CLASSES)])
    if f.get("depths") is not None:
        sel &= np.isin(lp.depth, np.asarray(f["depths"], int))
    off = [run.materials.index(m) for m in f.get("materials_off", []) if m in run.materials]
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
    """metrics.propagation_metrics of the selected paths (V isotropic transmitter, as in metrics.json)."""
    propagation_metrics = lp.lib.module("metrics").propagation_metrics
    if not sel.any():
        return None
    idx = np.nonzero(sel)[0]
    R = max(p.a.shape[1] for p in lp.passes)
    A = np.concatenate([np.pad(v_port(p), [(0, 0), (0, R - p.a.shape[1]), (0, 0)]) for p in lp.passes])[idx]
    a = np.moveaxis(A, 0, -1)[None]                                                       # [1, R, 1, V]
    raw = lp.lib.module("rawpaths").RawPaths(a, lp.tau[idx][None].astype(np.float32), lp.k_t[idx][None].astype(np.float32),
                          lp.k_r[idx][None].astype(np.float32), np.zeros((1, len(idx)), np.float32),
                          lp.types[idx][None], np.ones((1, len(idx)), bool), {})
    with np.errstate(divide="ignore", invalid="ignore"):                               # K-factor of a lone LOS path
        m = propagation_metrics(raw)
    return {k: _f(np.asarray(v)[0]) for k, v in m.items()}


def layer_gain(H):
    """Power gain [T] of one layer sent with full channel knowledge over every station port and received along the user's
    strongest direction, per RBG, averaged over RBGs: the largest eigenvalue of H H^H for H [T, G, user port, station port], as
    metrics.layer_gain of the engine. For one user port it is the power summed over the station ports (MRT). The same layer as in the
    training datasets of an export (h = u^H H). In double precision: channel gains are far below what single precision squares."""
    import torch
    H = H.to(torch.complex128)
    if H.shape[2] == 1:
        return (H.abs() ** 2).sum((-1, -2)).mean(1)
    if H.shape[2] > H.shape[3]:                                                           # H^T H* has the same eigenvalues and is smaller
        H = H.transpose(-1, -2)
    if H.shape[2] == 2:
        a, c = (H.abs() ** 2).sum(-1).unbind(-1)
        b = (H[..., 0, :] * H[..., 1, :].conj()).sum(-1).abs()
        return ((a + c) / 2 + (((a - c) / 2) ** 2 + b ** 2).sqrt()).mean(1)
    level = H.abs().amax(dim=(-1, -2), keepdim=True).clamp(min=1e-300)
    top = torch.linalg.eigvalsh((H / level) @ (H / level).mH)[..., -1].clamp(min=0) * level[..., 0, 0] ** 2
    return top.mean(1)


def panel_series(H_rbg, rs: Resolved, noise: dict):
    """What a scheduler sees per frame. Of the chosen user port and the station ports of the same feed as the chosen one (of an array: one
    polarisation of the whole panel): their mean power, the eType II loss and the participation ratio (metrics.panel_metrics), which
    need a 4 x 8 panel. Of all ports: the SNR (metrics.snr_db) of one layer (layer_gain) and the mean power between the user's and the
    station's ports by feed (port_pair_db [frame][user feed][station feed]). Frames without power get None. Returns (series, warning
    or None)."""
    import torch
    metrics = rs.lib.module("metrics")
    panel_metrics, snr_db = metrics.panel_metrics, metrics.snr_db
    R, N = rs.user.num_ports, rs.station.num_ports
    T, G, K = H_rbg.shape
    H = H_rbg.reshape(T, G, R, N)
    h = H[:, :, rs.port["user"], block_of(rs.station, rs.port["station"])]
    power = (h.abs() ** 2).mean(dim=(1, 2)).cpu().numpy().astype(np.float64)
    live = power > 0
    p_db = np.where(live, db(power, 1e-300), np.nan)
    out = {"panel_power_db": p_db}
    warn = None
    if shape_of(rs.bs_array) == (4, 8):
        et2, pr = np.full(T, np.nan), np.full(T, np.nan)
        if live.any():
            try:
                pm = panel_metrics(h[torch.as_tensor(live, device=h.device)].to(torch.complex64))
                et2[live], pr[live] = np.asarray(pm["et2_loss_db"]), np.asarray(pm["spatial_pr"])
            except Exception as e:  # noqa: BLE001  (eType II feedback may need CUDA)
                warn = f"eType II loss and participation ratio unavailable: {e}"
        out["et2_loss_db"], out["spatial_pr"] = et2, pr
    bw = len(rs.freqs_prb) * 12 * rs.scs_hz
    gain = layer_gain(H).cpu().numpy().astype(np.float64)                                   # snr_db adds the 32 of its panel
    snr = snr_db(db(gain, 1e-300) - 10 * math.log10(32), noise["p_tot_dbm"], noise["noise_dbm_hz"], noise["nf_db"],
                 noise["iot_db"], bw)
    out["snr_db"] = np.where(gain > 0, snr, np.nan)
    each = port_power(H)                                                                                              # [T, R, N]
    parts = lambda a: np.split(np.arange(a.num_ports), blocks(a)[:1]) if len(blocks(a)) > 1 else [np.arange(a.num_ports)]
    pair = np.stack([np.stack([each[:, r][:, :, n].mean((1, 2)) for n in parts(rs.station)], -1) for r in parts(rs.user)], 1)       # [T, user feed, station feed]
    res = {k: [_f(x) for x in np.asarray(v)] for k, v in out.items()}
    res["port_pair_db"] = [[[_f(x) for x in row] for row in t] for t in np.where(pair > 0, db(pair, 1e-300), np.nan)]
    return res, warn


def shape_of(array) -> tuple | None:
    """(rows, columns) of a regular array, None for a list of elements."""
    return (array.num_rows, array.num_cols) if hasattr(array, "num_rows") else None


def port_power(H) -> np.ndarray:
    """[T, user port, station port] mean power over the frequencies of H [T, F, user port, station port]."""
    return (H.abs().double() ** 2).mean(dim=1).cpu().numpy()


# ----------------------------------------------------------------------------------------------- near or far
COUNTS = 0.01                      # of a link's power: weaker paths do not decide how near is near


def wave_centres(lp: LinkPaths, power: np.ndarray) -> dict:
    """How near the waves of a link begin, seen from the station and from the user: the distance to the centre of the wave of the nearest
    path that carries at least COUNTS of the power. A flat mirror or a sheet moves that centre as far away as the path is long. An edge
    or a rough surface sends a wave of its own, so the distance is that along the path to the nearest such point.
    {"station": {"distance_m", "i", "pass", "cls", "types", "at", "object"} or None, "user": the same, "without_points": {"paths", "share"}}.
    `at` counts the point among the interactions and `object` is what it lies on, both None for the whole path. Paths that would need points and have none stored are left
    out and counted in without_points."""
    total, off, best, missing = float(power.sum()), 0, {"station": None, "user": None}, []
    bs, ue = (np.asarray(p, float) for p in (lp.bs["position"], lp.link["position"]))
    for pp in lp.passes:
        for j in np.nonzero(power[off:off + len(pp.tau)] >= COUNTS * total)[0] if total > 0 else []:
            i, types = off + int(j), lp.types[off + j]
            types = types[types != 0]
            own = np.nonzero(np.isin(types, (DIFFUSE, DIFFRACTION)))[0]                 # points that send a wave of their own
            reach = {"station": (float(lp.tau[i] * C0), None), "user": (float(lp.tau[i] * C0), None)}
            if len(own):
                pts = pp.verts.get(int(j))
                if pts is None or len(pts) < len(types):
                    missing.append(i)
                    continue
                steps = np.linalg.norm(np.diff(np.concatenate([bs[None], pts[:len(types)], ue[None]]), axis=0), axis=1)
                reach = {"station": (float(steps[:own[0] + 1].sum()), int(own[0])), "user": (float(steps[own[-1] + 1:].sum()), int(own[-1]))}
            for end, (d, at) in reach.items():
                if best[end] is None or d < best[end]["distance_m"]:
                    best[end] = {"distance_m": d, "i": i, "pass": int(pp.k), "cls": int(lp.cls[i]), "types": types.tolist(), "at": at,
                                 "object": None if at is None else int(lp.objects[i][lp.types[i] != 0][at])}
        off += len(pp.tau)
    return {**best, "without_points": {"paths": len(missing), "share": float(power[missing].sum() / total) if missing else 0.0}}


def far_field(rs: Resolved, centres: dict) -> dict:
    """wave_centres() against what each antenna needs: aperture_m, need_m (2 D^2 / lambda) and error_deg, by how much the phase of its outermost
    element is off for the nearest wave (null without a path)."""
    A, lam = rs.lib.module("antenna"), wavelength(rs.fc)
    of = lambda antenna, near: {"aperture_m": antenna.aperture_m, "need_m": A.far_field_m(antenna.aperture_m, lam), "nearest": near,
                                "error_deg": _f(A.phase_error_deg(antenna.aperture_m, lam, near["distance_m"])) if near else None}
    return {"station": of(rs.station, centres["station"]), "user": of(rs.user, centres["user"]), "without_points": centres["without_points"]}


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
    tracked = run.moving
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
    rs = resolve(run, link, s)
    R, N = rs.user.num_ports, rs.station.num_ports
    K = R * N
    T, F, G = len(rs.times), len(rs.freqs_prb), len(rs.freqs_rbg)
    cap = 700_000
    stride = max(1, math.ceil(T * F * K / cap))
    tsel = np.arange(0, T, stride)
    need = 8 * (T * G * K + len(tsel) * F * K + T * F) + 16 * G * K
    if need > MAX_OUT_BYTES:
        raise BadRequest(f"this response would take {need / 2 ** 30:.1f} GB on the GPU ({T} frames, {G} RBGs, {K} ports); "
                         f"use fewer frames, PRBs or ports")
    check()
    t0 = time.time()
    lp = svc.link_paths(run, link, tick) if tracked else store.link_paths(run, link["id"])
    tm["load_s"] = time.time() - t0
    import torch
    with GPU_LOCK:
        check()
        t0 = time.time()
        a_pair, excluded, unfit = coefficients(store, lp, rs)
        tm["antenna_s"] = time.time() - t0
        filt = selection(lp, run, s["filters"])
        p_panel = np.abs(a_pair) ** 2                                                     # NaN where excluded
        pw = {"panel": p_panel, "omni": lp.omni}
        rank, rank_basis = ranking_power(pw, s["draw"]["basis"], filt)
        sel = filt.copy()
        if s["filters"].get("prune_channel"):
            sel &= prune(rank, filt, int(s["draw"]["n"]), s["draw"]["rel_db"])
        ch_sel = sel & np.isfinite(p_panel)
        t0 = time.time()
        dev = device()
        m0 = rs.port["user"] * N + rs.port["station"]
        outs = {"H0": (rs.freqs_rbg, [0.0], None, True),                                  # t = 0, as H.npy
                "rbg": (rs.freqs_rbg, rs.times, None, False)}                             # metrics
        if want_h:
            outs["H"] = (rs.freqs_prb, rs.times[tsel], None, False)                       # views
            outs["tf"] = (rs.freqs_prb, rs.times, slice(m0, m0 + 1), False)               # time x frequency
        res, path_power = channel_sums(lp, rs, ch_sel, dev, outs, cancelled)
        H0 = res["H0"][0].cpu().numpy()
        series, mwarn = panel_series(res["rbg"], rs, s["noise"])
        out_h = None
        if want_h:
            out_h = {"H": b64(res["H"].cpu().numpy()), "frame_index": tsel.tolist(),
                     "frame_times_s": rs.times[tsel].tolist(), "tf": b64(res["tf"][:, :, 0].cpu().numpy()),
                     "port": int(m0), "user_ports": R, "station_ports": N, "user_feeds": blocks(rs.user), "station_feeds": blocks(rs.station),
                     "rows": (shape_of(rs.bs_array) or [None])[0], "cols": (shape_of(rs.bs_array) or [None])[-1],
                     "port_power_db": b64(db(port_power(res["rbg"][torch.as_tensor(tsel, device=dev)].reshape(len(tsel), G, R, N)), 1e-300))}
        del res
        tm["channel_s"] = time.time() - t0
    check()
    t0 = time.time()
    om = omni_metrics(lp, sel)
    sp = spectra(lp, sel, pw, rs)
    sh = shares(lp, run, sel, pw)
    dr = drawn_paths(lp, run, sel, pw, s["draw"], rs)
    tm["paths_s"] = time.time() - t0
    lam, facts = wavelength(rs.fc), run.lib.module("exportspec").antenna_facts
    speed = float(np.linalg.norm(rs.velocity))
    warnings = list(rs.notes)
    if tracked and not link["present"]:
        warnings.append({"kind": "absent", "text": f"User {link['ue']} is not in the scene at this time, so it has no paths. It is drawn where it was seen nearest in time."})
    if excluded:
        warnings.append({"kind": "diffuse_excluded", "text": "Diffuse paths left out of the channel: " + "; ".join(sorted({m["why"] for m in unfit.values()}))})
    if mwarn:
        warnings.append({"kind": "metrics", "text": mwarn})
    no_power = not ch_sel.any() or not np.any(np.abs(H0) > 0)
    if no_power:
        warnings.append({"kind": "no_power", "text": "No selected path enters the channel: the channel views "
                                                     "and its metrics are empty."})
    if speed * rs.times[-1] > VALID_SPAN_M:
        warnings.append({"kind": "span", "text": f"Frames cover {speed * rs.times[-1]:.2f} m; Doppler from one snapshot "
                                                 f"holds over about {VALID_SPAN_M} m"})
    far = far_field(rs, wave_centres(lp, path_power))
    for near in (far[end]["nearest"] for end in ("station", "user") if far[end]["nearest"]):
        o = near.pop("object")
        near["material"] = run.materials[run.obj_mat[o]] if o is not None and 0 <= o < len(run.obj_mat) and run.obj_mat[o] >= 0 else None
    stored = {} if tracked else run.metrics.get(link["id"], {})
    tm["total_s"] = time.time() - t_all
    return {
        "run": run_id, "link": link, "station": lp.bs, "stored_metrics": stored,
        "settings": s,
        "resolved": {"bs_array": rs.bs_array.to_dict(), "bs_orientation_deg": np.degrees(rs.bs_ort).tolist(),
                     "bs_orientation_traced_deg": np.degrees(rs.bs_ort_traced).tolist(),
                     "traced": {str(p.k): {"tx": p.traced_tx.to_dict(), "tx_orientation": np.asarray(p.traced_tx_ort, float).tolist(), "diffuse": p.diffuse_pass} for p in lp.passes},
                     "station_antenna": {**facts(rs.bs_array, lam), "feeds": blocks(rs.station)}, "user_antenna": {**facts(rs.ue_array, lam), "feeds": blocks(rs.user)},
                     "ue_array": rs.ue_array.to_dict(), "ue_orientation_deg": np.degrees(rs.ue_ort).tolist(),
                     "velocity": rs.velocity.tolist(), "speed_mps": speed, "frequency_hz": rs.fc, "wavelength_m": lam,
                     "fd_max_hz": speed / lam, "tau_ref_ns": rs.tau_ref * 1e9,
                     "freqs_prb_hz": rs.freqs_prb.tolist(), "freqs_rbg_hz": rs.freqs_rbg.tolist(), "scs_hz": rs.scs_hz,
                     "times_s": rs.times.tolist(), "span_ms": rs.span_ms, "step_ms": rs.step_ms,
                     "port": rs.port, "power_basis": {"panel": f"user port {rs.port['user'] + 1}, station port {rs.port['station'] + 1}" if K > 1 else "",
                                                      "ranking": rank_basis},
                     "valid_span_m": VALID_SPAN_M, "t_valid_s": (VALID_SPAN_M / speed) if speed > 0 else None},
        "far_field": far,
        "diffuse_excluded": bool(excluded), "excluded_passes": excluded, "misfit": next(iter(unfit.values()), None), "warnings": warnings, "no_power": bool(no_power),
        "classes": list(CLASSES), "materials": run.materials,
        "counts": counts(lp, run, sel, filt), "shares": sh, "spectra": sp,
        "metrics": {"omni": om, "panel": series}, "paths": dr,
        "channel": out_h, "H0": b64(H0), "timing": tm,
        **({"track": svc.link_track(run, link, tick, lp)} if tracked else {}),
    }
