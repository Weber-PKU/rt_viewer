"""Tracked world runs (campus_rt.rt_run/4, campus_rt/RUN_FORMAT_4.md) for the RT viewer.

A /4 run holds one world window in which every path is tracked at 1 ms. What the viewer reads:
    paths/<bs>/<start>.npz     per-ms solutions of one station, one block per file (through the project's rtlib.trackrun,
                               decoded once per link and block, then kept compact in a byte-bounded cache)
    chains/<bs>_pass<n>.npz    what each path is (types, stable object ids)
    preview/<bs>/<tick>.npz    the strongest paths of every pass with their interaction points, every preview_ms
    world/agents.json, traj.npz  poses of agents and UEs (cubic Hermite on 10 ms knots, read here by the documented rule)
    scene/*.ply, scene/agents/*.ply  buildings and agent parts

Per-ms paths carry no interaction points, so a path is drawn from the preview nearest in time. The power of a path is
the mean over the two transmit ports of the power summed over the two receive ports (the omni power of
rtlib.metrics.omni_power), so it is comparable with the path gains of /1 to /3 runs.

The module has no HTTP code: server.py routes /api/track/* to Service.
"""
from __future__ import annotations

import importlib
import json
import math
import threading
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np

import engine
from engine import BadRequest, DataError, NotFound

FORMAT = "campus_rt.rt_run/4"
TRACKED_PASSES = (1, 3)                 # per-ms store: first pass and, where a scene transmits, third pass
CLASSES = ("los", "specular", "diffraction", "transmission")
SEQ_LETTER = {1: "R", 2: "S", 4: "T", 8: "D"}      # reflection, diffuse scattering, transmission, diffraction
STEP_MS = 10                                        # knot spacing of world/traj.npz
TOP_ROWS = 100                                      # rows of the path table per tick
PREVIEW_FILES = 4                                   # preview files kept in memory


# ----------------------------------------------------------------------------------------------- helpers
def _db(x):
    """10 log10 of a power array; NaN for zero."""
    x = np.asarray(x, float)
    out = np.full(x.shape, np.nan)
    m = x > 0
    out[m] = 10 * np.log10(x[m])
    return out


def _f(x, nd=2):
    v = float(x)
    return round(v, nd) if math.isfinite(v) else None


def classify(types: np.ndarray) -> np.ndarray:
    """Class of each path from its interaction types [N, d]: diffraction, else transmission (refraction), else
    specular (any reflection), else line of sight. Index into CLASSES."""
    t = np.asarray(types)
    cls = np.full(len(t), 1, np.int8)
    cls[(t == 0).all(-1)] = 0
    cls[(t == 4).any(-1)] = 3
    cls[(t == 8).any(-1)] = 2
    return cls


def sequence(types_row) -> str:
    return " ".join(SEQ_LETTER.get(int(t), "?") for t in types_row if int(t) != 0)


def _pad(x: np.ndarray, d: int, fill=0):
    return x if x.shape[1] >= d else np.pad(x, [(0, 0), (0, d - x.shape[1])], constant_values=fill)


def omni_power(a: np.ndarray) -> np.ndarray:
    """Mean over transmit ports of the power summed over receive ports; a [N, R, T]."""
    return (np.abs(a) ** 2).sum(axis=(1, 2)) / max(a.shape[2], 1)


# ----------------------------------------------------------------------------------------------- world poses
class Poses:
    """Agents and UEs at integer ms from world/agents.json and traj.npz: cubic Hermite in position and unwrapped yaw on
    10 ms knots (campus_rt/worldgen/README.md, Read poses). The UE sits at the carrier's position plus the mount
    offset rotated by the yaw; its orientation is a fixed draw per UE ("random") or the carrier's yaw ("heading")."""

    def __init__(self, run_dir: Path, policy: str):
        meta = json.loads((run_dir / "world" / "agents.json").read_text(encoding="utf-8"))
        self.agents, self.ues = meta["agents"], meta["ues"]
        with np.load(run_dir / "world" / "traj.npz", allow_pickle=False) as z:
            self.z = {k: z[k] for k in z.files}
        self.time_ms = self.z["time_ms"]
        self.duration_ms = int(self.time_ms[-1])
        self.carrier = np.array([u["agent_id"] for u in self.ues], int)
        self.mount = np.array([self.agents[k]["ue_mount_m"] for k in self.carrier], float).reshape(-1, 3)
        self.fixed = np.array([np.random.default_rng(1000 + int(u["ue_seed"])).uniform(-np.pi / 2, np.pi / 2, 3)
                               for u in self.ues], float).reshape(-1, 3)
        if policy not in ("random", "fixed", "heading"):
            raise DataError(f"world: UE orientation policy {policy!r} is not one of random, fixed, heading")
        self.policy = policy
        self.ue_row = {int(u["id"]): k for k, u in enumerate(self.ues)}

    @staticmethod
    def _hermite(p, v, i, u):
        dt = STEP_MS / 1000
        delta = p[i + 1] - p[i]
        c = dt * v[i]
        b = 3 * delta - 2 * c - dt * v[i + 1]
        a = c + dt * v[i + 1] - 2 * delta
        return p[i] + u * (c + u * (b + u * a)), (c + u * (2 * b + 3 * u * a)) / dt

    def pose(self, t_ms):
        """position [..., A, 3], yaw [..., A], velocity, yaw rate, present [..., A] at integer ms t_ms (scalar or array)."""
        t = np.asarray(t_ms)
        if t.dtype.kind not in "iu" or np.any((t < 0) | (t > self.duration_ms)):
            raise BadRequest(f"tick must be an integer ms inside the world (0 to {self.duration_ms})")
        z = self.z
        tick, rem = np.divmod(t.astype(np.int64), STEP_MS)
        i = np.minimum(tick, len(self.time_ms) - 2)
        u = ((t - i * STEP_MS) / STEP_MS)[..., None]
        p, v = self._hermite(z["position"], z["velocity"], i, u[..., None])
        y, w = self._hermite(z["yaw"], z["yaw_rate"], i, u)
        present = z["present"][tick] & ((rem == 0)[..., None] | z["present"][i + 1])
        return p, y, v, w, present

    def ue(self, t_ms):
        """UE position [..., U, 3], orientation (yaw, pitch, roll) [..., U, 3], present [..., U]."""
        p, y, v, w, present = self.pose(t_ms)
        k = self.carrier
        yy = y[..., k]
        x0, y0, z0 = self.mount.T
        x = x0 * np.cos(yy) - y0 * np.sin(yy)
        dy = x0 * np.sin(yy) + y0 * np.cos(yy)
        pos = p[..., k, :] + np.stack([x, dy, np.zeros_like(x) + z0], -1)
        if self.policy == "heading":
            zero = np.zeros_like(x)
            ort = np.stack([yy, zero, zero], -1)
        else:
            ort = np.broadcast_to(self.fixed, pos.shape).copy()
        return pos, ort, present[..., k]


# ----------------------------------------------------------------------------------------------- the run
def _stamp(path: Path):
    """What identifies the content of a /4 run folder: index files, and the size and time of the block folders."""
    out = []
    for f in ("run.json", "links.json", "stations.json", "objects.json", "world/agents.json", "world/traj.npz"):
        try:
            st = (path / f).stat()
            out.append((f, st.st_size, st.st_mtime_ns))
        except OSError:
            out.append((f, None, None))
    for d in ("paths", "preview", "chains"):
        try:
            for e in sorted((path / d).iterdir()):
                st = e.stat()
                out.append((f"{d}/{e.name}", st.st_size if e.is_file() else None, st.st_mtime_ns))
        except OSError:
            out.append((d, None, None))
    return tuple(out)


class TrackInfo:
    """The index files of one /4 run folder; blocks, chain tables, previews and poses are read on demand."""
    kind = "track"

    def __init__(self, project, root: Path, path: Path, stamp=None):
        self.path = path
        self.project = project
        self.lib = project.lib
        self.rel = path.relative_to(root).as_posix()
        self.id = f"{project.key}:{self.rel}"
        self.uid = f"{self.id}#{next(engine._GEN)}"
        self.stamp = stamp if stamp is not None else _stamp(path)
        rd = lambda f: json.loads((path / f).read_text(encoding="utf-8"))
        self.info = rd("run.json")
        if self.info.get("format") != FORMAT:
            raise DataError(f"run.json: format {self.info.get('format')!r}, expected {FORMAT!r}")
        fc = self.info.get("frequency_hz")
        if not isinstance(fc, (int, float)) or not math.isfinite(fc) or fc <= 0:
            raise DataError(f"run.json: frequency_hz must be a positive number, got {fc!r}")
        self.frequency_hz = float(fc)
        tm = self.info.get("time") or {}
        try:
            self.t0, self.t1 = int(tm["start_ms"]), int(tm["stop_ms"])
            self.block_ms, self.preview_ms = int(tm["block_ms"]), int(tm["preview_ms"])
        except (KeyError, TypeError, ValueError) as e:
            raise DataError(f"run.json: time needs start_ms, stop_ms, block_ms and preview_ms ({e!r})") from e
        if not (self.t1 >= self.t0 and self.block_ms > 0 and self.preview_ms > 0):
            raise DataError(f"run.json: inconsistent time {tm!r}")
        stations = rd("stations.json")
        self.stations = {}
        for s in stations:
            if not isinstance(s, dict) or not isinstance(s.get("name"), str):
                raise DataError(f"stations.json: every station needs a name, got {s!r}")
            if s["name"] in self.stations:
                raise DataError(f"stations.json: station {s['name']!r} appears twice")
            engine._vec3(s.get("position"), f"station {s['name']} position")
            engine._vec3(s.get("orientation"), f"station {s['name']} orientation")
            self.stations[s["name"]] = s
        self.links = rd("links.json")
        self.link = {}
        for l in self.links:
            if not isinstance(l, dict) or not isinstance(l.get("id"), int) or isinstance(l.get("id"), bool):
                raise DataError(f"links.json: every link needs an integer id, got {l!r}")
            if l["id"] in self.link:
                raise DataError(f"links.json: link id {l['id']} appears twice")
            if l.get("station") not in self.stations:
                raise DataError(f"links.json: link {l['id']} names an unknown station {l.get('station')!r}")
            if not isinstance(l.get("ue"), int) or not isinstance(l.get("tau_ref_s"), (int, float)):
                raise DataError(f"links.json: link {l['id']} needs an integer ue and a tau_ref_s")
            self.link[l["id"]] = l
        objs = rd("objects.json") if (path / "objects.json").exists() else {}
        self.objects = {int(k): v for k, v in objs.items()}
        self.obj_name = {k: v.get("name", str(k)) for k, v in self.objects.items()}
        self.lock = threading.RLock()                    # TrackRun keeps one block in memory: one reader at a time
        self._tr = None
        self._poses = None
        self._tabs = {}
        self.notes = []

    # ---------------------------------------------------------------- readers
    def trackrun(self):
        with self.lock:
            if self._tr is None:
                try:
                    mod = importlib.import_module(f"{self.lib.name}.trackrun")
                except Exception as e:  # noqa: BLE001
                    raise DataError(f"the project's rtlib cannot read {FORMAT} runs (rtlib.trackrun: {e!r})") from e
                self._tr = mod.TrackRun(self.path)
            return self._tr

    def poses(self) -> Poses:
        with self.lock:
            if self._poses is None:
                self._poses = Poses(self.path, (self.info.get("world") or {}).get("ue_orientation", "random"))
            return self._poses

    def has_pass(self, bs: str, n: int) -> bool:
        return (self.path / "chains" / f"{bs}_pass{n}.npz").exists()

    def tab(self, bs: str, n: int) -> dict:
        """Chain table of a station and pass, with class and interaction count per chain."""
        key = (bs, n)
        with self.lock:
            if key not in self._tabs:
                c = self.trackrun().chains(bs, n)
                self._tabs[key] = {"types": c["types"], "objects": c["objects"], "cls": classify(c["types"]),
                                   "depth": (c["types"] != 0).sum(1).astype(np.int16)}
            return self._tabs[key]

    def block_start(self, tick: int) -> int:
        return self.t0 + (tick - self.t0) // self.block_ms * self.block_ms

    def preview_tick(self, tick: int) -> int:
        """The preview tick nearest to `tick` (the rule of TrackRun.preview)."""
        p = self.preview_ms
        t = self.t0 + int(round((tick - self.t0) / p)) * p
        return min(max(t, self.t0), self.t1 // p * p)

    def check_tick(self, tick) -> int:
        if isinstance(tick, bool) or not isinstance(tick, (int, float)) or float(tick) != int(tick):
            raise BadRequest(f"tick must be an integer ms, got {tick!r}")
        tick = int(tick)
        if not self.t0 <= tick <= self.t1:
            raise BadRequest(f"tick {tick} lies outside the window {self.t0} to {self.t1} ms")
        return tick

    def check_link(self, link):
        try:
            l = self.link[int(link)]
        except (KeyError, TypeError, ValueError):
            raise NotFound(f"{self.id} has no link {link!r}") from None
        return l

    def summary(self):
        i = self.info
        return {"id": self.id, "project": self.project.key, "path": self.rel, "format": i.get("format"),
                "name": i.get("name", self.path.name), "note": i.get("note", ""), "site": i.get("site"),
                "group": self.path.parent.name, "links": len(self.links), "stations": list(self.stations),
                "created": i.get("created"), "sionna_rt": i.get("sionna_rt"), "scene": i.get("scene"), "walk": False,
                "frequency_hz": self.frequency_hz, "track": True,
                "time": {"start_ms": self.t0, "stop_ms": self.t1, "block_ms": self.block_ms,
                         "preview_ms": self.preview_ms}}

    def details(self) -> dict:
        p = self.poses()
        agents = []
        parts = {}
        for oid, o in self.objects.items():
            if o.get("agent") is not None:
                parts.setdefault(int(o["agent"]), []).append(o.get("part"))
        for a in p.agents:
            agents.append({"id": a["id"], "class": a["class"], "asset": a["asset_id"], "carries_ue": a["carries_ue"],
                           "parts": sorted(set(parts.get(a["id"], [])))})
        ticks = np.unique(np.r_[np.arange(self.t0, self.t1 + 1, STEP_MS), self.t1])
        pos, _, present = p.ue(np.minimum(ticks, p.duration_ms))
        tracks = {}
        for k, u in enumerate(p.ues):
            m = present[:, k]
            tracks[str(u["id"])] = np.round(pos[m, k], 2).tolist()
        info = {k: v for k, v in self.info.items() if k != "blocks"}
        scene = sorted(f.name for f in (self.path / "scene").glob("*.ply")) if (self.path / "scene").exists() else []
        return {"summary": self.summary(), "info": info, "stations": list(self.stations.values()),
                "links": self.links, "ues": [{"id": u["id"], "agent": u["agent_id"]} for u in p.ues], "agents": agents,
                "scene_files": scene, "ue_tracks": tracks, "passes": [n for n in TRACKED_PASSES if any(
                    self.has_pass(bs, n) for bs in self.stations)], "time": self.summary()["time"],
                "project": self.project.summary(), "library": self.lib.describe() if self.lib else None,
                "notes": self.notes, "complete": bool(self.info.get("complete", True))}


# ----------------------------------------------------------------------------------------------- decoded blocks
@dataclass
class LinkBlock:
    """One link, one pass, one block, decoded and sorted by tick: rows offs[i]:offs[i+1] are the paths at start + i."""
    start: int
    offs: np.ndarray            # int64 [n_ticks + 1]
    chain: np.ndarray           # int32 [N]
    a: np.ndarray               # complex64 [N, R, T]
    tau: np.ndarray             # float64 [N]
    fd: np.ndarray              # float32 [N]
    power: np.ndarray           # float32 [N]

    @property
    def n(self):
        return len(self.chain)

    def nbytes(self):
        return sum(x.nbytes for x in (self.offs, self.chain, self.a, self.tau, self.fd, self.power)) + 256


def _empty_block(start):
    return LinkBlock(start, np.zeros(1, np.int64), np.zeros(0, np.int32), np.zeros((0, 2, 2), np.complex64),
                     np.zeros(0), np.zeros(0, np.float32), np.zeros(0, np.float32))


class Service:
    """Reads of /4 runs: frames, previews and power-over-time series, with the caches. One per Store."""

    def __init__(self, store, block_gb: float = 1.5):
        self.store = store
        self.blocks = engine.LRU(block_gb * 2 ** 30, lambda v: v.nbytes(), keep_oversized=True)
        self.previews = engine.LRU(PREVIEW_FILES, lambda v: 1)                      # preview files, by count
        self.pv_links = engine.LRU(64, lambda v: 1)                                 # built previews of a link, by count
        self.jobs = {}
        self.lock = threading.RLock()

    def run(self, run_id: str) -> TrackInfo:
        r = self.store.run(run_id)
        if not isinstance(r, TrackInfo):
            raise BadRequest(f"{run_id} is not a {FORMAT} run")
        return r

    def purge(self, uids):
        for c in (self.blocks, self.previews, self.pv_links):
            c.drop(lambda k: k[0] in uids)
        with self.lock:
            for k in [k for k in self.jobs if k[0] in uids]:
                self.jobs.pop(k).cancel = True

    # ---------------------------------------------------------------- blocks
    def get_block(self, info: TrackInfo, link: int, n: int, start: int) -> LinkBlock:
        key = (info.uid, link, n, start)
        lb = self.blocks.get(key)
        if lb is not None:
            return lb
        with info.lock:
            lb = self.blocks.get(key)
            if lb is None:
                lb = self._decode(info, link, n, start)
                self.blocks.put(key, lb)
        return lb

    def _decode(self, info: TrackInfo, link: int, n: int, start: int) -> LinkBlock:
        tr = info.trackrun()
        try:
            st = tr.link_store(link, n, start)
        except FileNotFoundError as e:
            raise DataError(f"{info.id}: block file for station {info.link[link]['station']} at {start} ms is missing "
                            f"({e.filename}); the run may be incomplete") from e
        if st is None or len(st["kn_chain"]) == 0:
            return _empty_block(start)
        ti = st["kn_tick"] - start
        order = np.argsort(ti, kind="stable")                       # by tick, chains ascending within a tick
        ti = ti[order]
        nt = max(info.block_ms, int(ti[-1]) + 1)
        offs = np.concatenate([[0], np.cumsum(np.bincount(ti, minlength=nt))]).astype(np.int64)
        a = st["kn_a"][order].astype(np.complex64)
        return LinkBlock(start, offs, st["kn_chain"][order].astype(np.int32), a, st["kn_tau"][order],
                         st["kn_fd"][order].astype(np.float32), omni_power(a).astype(np.float32))

    def tick_paths(self, info: TrackInfo, link: int, tick: int) -> dict:
        """The tracked paths of a link at a tick: pass, chain, power, tau, fd, class, depth, types, objects (arrays)."""
        bs = info.link[link]["station"]
        start = info.block_start(tick)
        parts = []
        for n in TRACKED_PASSES:
            if not info.has_pass(bs, n):
                continue
            lb = self.get_block(info, link, n, start)
            i = tick - start
            if i + 1 >= len(lb.offs):
                continue
            s, e = int(lb.offs[i]), int(lb.offs[i + 1])
            if e == s:
                continue
            ch = lb.chain[s:e].astype(np.int64)
            tab = info.tab(bs, n)
            parts.append({"n": np.full(e - s, n, np.int8), "chain": ch, "p": lb.power[s:e].astype(np.float64),
                          "tau": lb.tau[s:e], "fd": lb.fd[s:e].astype(np.float64), "cls": tab["cls"][ch],
                          "depth": tab["depth"][ch], "types": tab["types"][ch], "objects": tab["objects"][ch]})
        if not parts:
            z = np.zeros(0)
            return {"n": z.astype(np.int8), "chain": z.astype(np.int64), "p": z, "tau": z, "fd": z,
                    "cls": z.astype(np.int8), "depth": z.astype(np.int16), "types": np.zeros((0, 1), np.uint8),
                    "objects": np.zeros((0, 1), np.int32)}
        d = max(p["types"].shape[1] for p in parts)
        out = {k: np.concatenate([p[k] for p in parts]) for k in ("n", "chain", "p", "tau", "fd", "cls", "depth")}
        out["types"] = np.concatenate([_pad(p["types"], d) for p in parts])
        out["objects"] = np.concatenate([_pad(p["objects"], d, -1) for p in parts])
        return out

    # ---------------------------------------------------------------- previews
    def preview_file(self, info: TrackInfo, bs: str, ptick: int) -> dict:
        key = (info.uid, bs, ptick)
        pv = self.previews.get(key)
        if pv is None:
            with info.lock:
                pv = self.previews.get(key)
                if pv is None:
                    f = info.path / "preview" / bs / f"{ptick:07d}.npz"
                    try:
                        z = np.load(f)
                        pv = {k: z[k] for k in z.files}
                    except FileNotFoundError as e:
                        raise DataError(f"{info.id}: preview file {f.name} of station {bs} is missing") from e
                    if str(pv.get("format")) != "campus_rt.rt_run/4:preview/1":
                        raise DataError(f"{f}: preview format {pv.get('format')!r} is not read by this viewer")
                    self.previews.put(key, pv)
        return pv

    def _objects(self, info, ids):
        return [info.obj_name.get(int(o), str(int(o))) for o in ids if int(o) >= 0]

    def preview_link(self, info: TrackInfo, link: int, tick: int) -> dict:
        """The preview of a link at the preview tick nearest to `tick`: rays of the first and third pass sorted by
        power (strongest first) and the diffuse paths of the second pass, ready to send."""
        l = info.link[link]
        bs = l["station"]
        ptick = info.preview_tick(tick)
        key = (info.uid, link, ptick)
        built = self.pv_links.get(key)
        if built is not None:
            return built
        pv = self.preview_file(info, bs, ptick)
        poses = info.poses()
        ue_pos = poses.ue(ptick)[0][poses.ue_row[l["ue"]]]
        bs_pos = np.asarray(info.stations[bs]["position"], float)

        def rays(n):
            m = np.flatnonzero(pv[f"p{n}_link"] == link) if f"p{n}_link" in pv else np.zeros(0, int)
            if not len(m):
                return []
            p = omni_power(pv[f"p{n}_a"][m])
            o = np.argsort(-p, kind="stable")
            m, p = m[o], p[o]
            types, objs, pts = pv[f"p{n}_types"][m], pv[f"p{n}_objects"][m], pv[f"p{n}_points"][m]
            tau, chain = pv[f"p{n}_tau"][m], pv[f"p{n}_chain"][m]
            pd = _db(p)
            cls = classify(types) if n != 2 else np.full(len(m), 4, np.int8)
            out = []
            for j in range(len(m)):
                k = int((types[j] != 0).sum())
                line = np.vstack([bs_pos, pts[j, :k].astype(float), ue_pos])
                out.append({"n": n, "chain": int(chain[j]), "cls": int(cls[j]), "seq": sequence(types[j]),
                            "objs": self._objects(info, objs[j]), "p_db": _f(pd[j]), "tau_ns": _f(tau[j] * 1e9, 3),
                            "pts": np.round(line, 2).ravel().tolist()})
            return out

        paths = []
        for n in TRACKED_PASSES:
            paths += rays(n)
        paths.sort(key=lambda r: -(r["p_db"] if r["p_db"] is not None else -1e9))
        diffuse = rays(2)
        ks = {}
        try:
            ks = json.loads(str(pv["kept_power_share"]))
        except Exception:  # noqa: BLE001
            pass
        share = lambda n: (ks.get(f"pass{n}") or {}).get(str(link))
        dp = float(sum(10 ** (r["p_db"] / 10) for r in diffuse if r["p_db"] is not None))
        built = {"tick": ptick, "link": link, "station": bs, "paths": paths,
                 "keys": [(r["n"], r["chain"]) for r in paths], "keyset": {(r["n"], r["chain"]) for r in paths},
                 "ue_at_preview": np.round(ue_pos, 2).tolist(), "bs": bs_pos.tolist(),
                 "diffuse": {"n": len(diffuse), "p_db": _f(_db(dp)), "kept_share": share(2), "paths": diffuse},
                 "kept_share": {"pass1": share(1), "pass2": share(2), "pass3": share(3)}}
        self.pv_links.put(key, built)
        return built

    def preview(self, run_id: str, link, tick) -> dict:
        """Preview paths of a link for the page (what preview_link builds, without the lookup tables)."""
        info = self.run(run_id)
        tick = info.check_tick(tick)
        l = info.check_link(link)
        pv = self.preview_link(info, l["id"], tick)
        return {k: v for k, v in pv.items() if k not in ("keys", "keyset")}

    # ---------------------------------------------------------------- frame
    def world(self, info: TrackInfo, tick: int) -> dict:
        p = info.poses()
        pos, yaw, _, _, present = p.pose(tick)
        up, uo, upres = p.ue(tick)
        ag = np.flatnonzero(present)
        ue = np.flatnonzero(upres)
        return {"agents": {"id": [p.agents[k]["id"] for k in ag], "x": np.round(pos[ag, 0], 3).tolist(),
                           "y": np.round(pos[ag, 1], 3).tolist(), "yaw": np.round(yaw[ag], 4).tolist()},
                "ues": {"id": [p.ues[k]["id"] for k in ue], "pos": np.round(up[ue], 3).tolist(),
                        "ort": np.round(uo[ue], 4).tolist()}}

    def frame(self, run_id: str, tick, link=None, top: int = TOP_ROWS) -> dict:
        info = self.run(run_id)
        tick = info.check_tick(tick)
        t0 = time.time()
        out = {"tick": tick, **self.world(info, tick)}
        if link is None:
            return out
        l = info.check_link(link)
        link = l["id"]
        top = int(min(max(top, 1), 1000))
        paths = self.tick_paths(info, link, tick)
        p = paths["p"]
        pvl = self.preview_link(info, link, tick)
        keyset = pvl["keyset"]
        order = np.argsort(-p, kind="stable")[:top]
        rows = []
        for j in order:
            n, ch = int(paths["n"][j]), int(paths["chain"][j])
            rows.append({"n": n, "chain": ch, "cls": int(paths["cls"][j]), "order": int(paths["depth"][j]),
                         "seq": sequence(paths["types"][j]), "objs": self._objects(info, paths["objects"][j]),
                         "p_db": _f(_db(p[j])), "tau_ns": _f(paths["tau"][j] * 1e9, 3), "fd_hz": _f(paths["fd"][j], 2),
                         "geom": (n, ch) in keyset})
        by_class = [_f(_db(p[paths["cls"] == c].sum())) if (paths["cls"] == c).any() else None for c in range(4)]
        # power of the preview paths at this tick, in the order of the preview rays (None: not present at this tick)
        now = np.full(len(pvl["keys"]), np.nan)
        if len(pvl["keys"]):
            kn = np.array([k[0] for k in pvl["keys"]])
            kc = np.array([k[1] for k in pvl["keys"]], np.int64)
            for n in TRACKED_PASSES:
                sel = np.flatnonzero(kn == n)
                cur = np.flatnonzero(paths["n"] == n)
                if not len(sel) or not len(cur):
                    continue
                cs, cp = paths["chain"][cur], p[cur]
                o = np.argsort(cs)
                cs, cp = cs[o], cp[o]
                pos = np.minimum(np.searchsorted(cs, kc[sel]), len(cs) - 1)
                ok = cs[pos] == kc[sel]
                now[sel[ok]] = cp[pos[ok]]
        out["link"] = {"id": link, "station": l["station"], "ue": l["ue"], "n_paths": int(len(p)),
                       "total_db": _f(_db(p.sum())) if len(p) else None, "class_db": by_class,
                       "rows": rows, "shown": len(rows), "preview_tick": pvl["tick"],
                       "preview_distance_ms": pvl["tick"] - tick, "in_preview": int(sum(r["geom"] for r in rows)),
                       "now_db": [_f(v) for v in _db(now)]}
        out["timing_ms"] = round((time.time() - t0) * 1e3, 1)
        return out

    # ---------------------------------------------------------------- power over time
    def series(self, run_id: str, link, kind: str = "total", keys=None, start: int = 0) -> dict:
        """State of the power-over-time job of a link (started on first call) and its samples from index `start`.
        kind total: total power, power per class, the strongest path, and the number of paths, per ms.
        kind paths: the power of single paths per ms; keys [[pass, chain], ...] or, without keys, the five paths
        with the most energy over the window."""
        info = self.run(run_id)
        l = info.check_link(link)
        if kind not in ("total", "paths"):
            raise BadRequest(f"series kind must be total or paths, got {kind!r}")
        if keys is not None:
            try:
                keys = tuple((int(n), int(c)) for n, c in keys)
            except (TypeError, ValueError):
                raise BadRequest("keys must be a list of [pass, chain] pairs") from None
        jk = (info.uid, l["id"], kind, keys)
        with self.lock:
            job = self.jobs.get(jk)
            if job is None or job.error and job.retry:
                if len(self.jobs) >= 48:
                    self.jobs.pop(next(iter(self.jobs))).cancel = True
                job = self.jobs[jk] = SeriesJob(self, info, l["id"], kind, keys)
                job.start()
        return job.state(max(0, int(start)))


class SeriesJob:
    """Reads every block of one link in a background thread and fills per-ms series as it goes."""

    def __init__(self, svc: Service, info: TrackInfo, link: int, kind: str, keys):
        self.svc, self.info, self.link, self.kind, self.keys = svc, info, link, kind, keys
        self.T = info.t1 - info.t0 + 1
        self.cancel = False
        self.error = None
        self.retry = False
        self.done = 0                       # samples complete (a prefix of the window)
        self.finished = False
        self.names: list[str] = []
        self.meta: list[dict] = []
        self.arrays: dict[str, np.ndarray] = {}
        self.energy: dict[int, np.ndarray] = {}
        self.phase = "starting"
        self.bs = info.link[link]["station"]
        self.passes = [n for n in TRACKED_PASSES if info.has_pass(self.bs, n)]
        if kind == "total":
            self._alloc(["total", "los", "specular", "diffraction", "transmission", "strongest", "count"])
        self.thread = threading.Thread(target=self._guard, daemon=True)

    def _alloc(self, names):
        self.names = list(names)
        self.arrays = {k: np.full(self.T, np.nan, np.float32) for k in names}

    def start(self):
        self.thread.start()

    def _guard(self):
        try:
            if self.kind == "total":
                self._run_total()
            else:
                self._run_paths()
            self.finished = True
        except Exception as e:  # noqa: BLE001
            self.error = f"{type(e).__name__}: {e}"
            self.retry = isinstance(e, (DataError, FileNotFoundError))
            print(f"series job {self.info.id} link {self.link} {self.kind} failed: {self.error}", flush=True)
        self.phase = "done" if self.error is None else "error"

    def _blocks(self):
        info = self.info
        for s in range(info.t0, info.t1 + 1, info.block_ms):
            if self.cancel:
                raise RuntimeError("cancelled")
            yield s, min(info.block_ms, info.t1 + 1 - s)

    def _run_total(self):
        info = self.info
        self.phase = "reading blocks"
        tabs = {n: info.tab(self.bs, n) for n in self.passes}
        for n in self.passes:
            self.energy[n] = np.zeros(len(tabs[n]["cls"]))
        for s, nt in self._blocks():
            i0 = s - info.t0
            tot = np.zeros(nt)
            cnt = np.zeros(nt)
            cls = np.zeros((4, nt))
            mx = np.zeros(nt)
            for n in self.passes:
                lb = self.svc.get_block(info, self.link, n, s)
                if lb.n == 0:
                    continue
                rows = np.diff(lb.offs)[:nt]
                ti = np.repeat(np.arange(len(rows)), rows)
                p, ch = lb.power[:len(ti)].astype(np.float64), lb.chain[:len(ti)].astype(np.int64)
                tot += np.bincount(ti, weights=p, minlength=nt)[:nt]
                cnt += np.bincount(ti, minlength=nt)[:nt]
                c = tabs[n]["cls"][ch]
                for k in range(4):
                    cls[k] += np.bincount(ti, weights=np.where(c == k, p, 0.0), minlength=nt)[:nt]
                np.maximum.at(mx, ti, p)
                self.energy[n] += np.bincount(ch, weights=p, minlength=len(self.energy[n]))
            A = self.arrays
            A["total"][i0:i0 + nt] = _db(tot)
            for k, name in enumerate(CLASSES):
                A[name][i0:i0 + nt] = _db(cls[k])
            A["strongest"][i0:i0 + nt] = _db(mx)
            A["count"][i0:i0 + nt] = cnt
            self.done = i0 + nt

    def top_keys(self, k: int = 5):
        cand = [(float(e[c]), n, int(c)) for n, e in self.energy.items() for c in np.argsort(-e)[:k] if e[c] > 0]
        cand.sort(reverse=True)
        return [(n, c) for _, n, c in cand[:k]]

    def _run_paths(self):
        info = self.info
        keys = self.keys
        if keys is None:
            self.phase = "ranking paths"
            tj = self.svc.series(info.id, self.link, "total")          # starts the total job if needed; wait for it
            tjob = self.svc.jobs[(info.uid, self.link, "total", None)]
            tjob.thread.join()
            if tjob.error:
                raise DataError(f"the total-power pass failed: {tjob.error}")
            keys = tuple(tjob.top_keys(5))
        tabs = {n: info.tab(self.bs, n) for n in self.passes}
        self.meta = []
        for n, c in keys:
            if n not in tabs or not 0 <= c < len(tabs[n]["cls"]):
                raise BadRequest(f"no chain {c} in pass {n}")
            t = tabs[n]
            self.meta.append({"key": f"{n}:{c}", "n": n, "chain": c, "cls": int(t["cls"][c]), "seq": sequence(t["types"][c]),
                              "objs": self.svc._objects(info, t["objects"][c])})
        self._alloc([m["key"] for m in self.meta])
        self.phase = "reading blocks"
        for s, nt in self._blocks():
            i0 = s - info.t0
            for n in self.passes:
                want = [(m["key"], m["chain"]) for m in self.meta if m["n"] == n]
                if not want:
                    continue
                lb = self.svc.get_block(info, self.link, n, s)
                if lb.n == 0:
                    continue
                rows = np.diff(lb.offs)[:nt]
                ti = np.repeat(np.arange(len(rows)), rows)
                m = len(ti)
                for key, c in want:
                    hit = np.flatnonzero(lb.chain[:m] == c)
                    self.arrays[key][i0 + ti[hit]] = _db(lb.power[hit])
            self.done = i0 + nt

    def state(self, start: int) -> dict:
        done = self.done
        start = min(start, done)
        out = {"status": "error" if self.error else "done" if self.finished else "running", "phase": self.phase,
               "error": self.error, "kind": self.kind, "t0": self.info.t0, "total": self.T, "done": done, "from": start,
               "names": self.names, "meta": self.meta,
               "series": {k: engine.b64(v[start:done]) for k, v in self.arrays.items()}}
        return out


def service(store) -> Service:
    with store.lock:
        if getattr(store, "track", None) is None:
            store.track = Service(store)
        return store.track
