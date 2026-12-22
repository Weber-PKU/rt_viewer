"""Tracked world runs (campus_rt.rt_run/4 and /5, RUN_FORMAT_4.md of the engine) for the RT viewer.

Such a run holds one world window in which every path is solved at a fixed step (`solve_ms`: 1 ms, or a fraction in /5).
A tick is a time in ms, whole or not; a step counts solutions (step k is the time k * solve_ms). The viewer reads a run in the same page and
with the same channel code as a static run; this module turns "link L at tick t" into what that code takes:
    paths/<bs>/<start>.npz     the solutions of one station, one block per file (through the project's rtlib.trackrun,
                               decoded once per link and block, then kept compactly in a byte-bounded cache): the paths
                               of the first and, where a scene transmits, third pass at the tick
    chains/<bs>_pass<n>.npz    what each path is (types, stable object ids)
    preview/<bs>/<tick>.npz    the strongest paths of every pass with their interaction points, every preview_ms: the
                               points of the per-ms paths that the preview holds, and the diffuse pass (second pass)
    check/series.npz           curves over time of every link, computed once after the run (sim/data/curves.py of the engine)
    world/agents.json, traj.npz  poses of agents and UEs (cubic Hermite on 10 ms knots, read here by the documented rule)
    scene/*.ply, scene/agents/*.ply  buildings and agent parts

Per-ms paths carry no interaction points, so a path is drawn from the preview nearest in time, and a path the preview
lacks is counted but not drawn. The diffuse paths come from the preview as well: their count is its own, and they stand
for the preview tick. The UE orientation is the world's at the tick.

The module has no HTTP code: server.py routes /api/run, /api/link (with a tick) and /api/track/* to it.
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

SNR_STEP_MS = 10                                             # SNR over time: one exact sample every 10 ms
JOBS_KEPT = 48                                               # series jobs whose curves stay in memory
JOBS_RUNNING = 12                                            # of them, how many work at the same time (a page asks for up to eight)
FORMATS = ("campus_rt.rt_run/4", "campus_rt.rt_run/5")
TRACKED_PASSES = (1, 3)                 # per-ms store: first pass and, where a scene transmits, third pass
CLASSES = ("los", "specular", "diffraction", "transmission")      # classes of the power-over-time plot
SEQ_LETTER = {1: "R", 2: "S", 4: "T", 8: "D"}      # reflection, diffuse scattering, transmission, diffraction
STEP_MS = 10                                        # knot spacing of world/traj.npz
MOTION_STEP_MS = 100                                # knot spacing of the movement sent to the page
PREVIEW_FILES = 4                                   # preview files kept in memory
CURVES = ("delay_ns", "asd_deg", "asa_deg", "zsd_deg", "zsa_deg", "k_db", "doppler_hz", "switched")   # shown as stored
CLS_DIFFUSE = 3                                     # engine.CLASSES index of the diffuse class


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
    """Power of each path for a V isotropic transmitter and both receive ports, as the page's path gain (engine.v_port);
    a [N, R, T] of a first or third pass, whose ports are V and H."""
    return (np.abs(a[:, :, 0]) ** 2).sum(1)


# ----------------------------------------------------------------------------------------------- world poses
class Poses:
    """Agents and UEs at any time from agents.json and traj.npz of a world (a run keeps them in world/): cubic Hermite in position and unwrapped yaw on
    10 ms knots (sim/world/gen/README.md of the engine, Read poses). The UE sits at the carrier's position plus the mount
    offset rotated by the yaw; its orientation is a fixed draw per UE ("random") or the carrier's yaw ("heading")."""

    def __init__(self, folder: Path, policy: str = "random"):
        meta = json.loads((folder / "agents.json").read_text(encoding="utf-8"))
        self.agents, self.ues = meta["agents"], meta["ues"]
        with np.load(folder / "traj.npz", allow_pickle=False) as z:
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
        """position [..., A, 3], yaw [..., A], velocity, yaw rate, present [..., A] at t_ms (scalar or array)."""
        t = np.asarray(t_ms)
        if t.dtype.kind not in "iuf" or not np.all((t >= 0) & (t <= self.duration_ms)):
            raise BadRequest(f"tick must be a time in ms inside the world (0 to {self.duration_ms})")
        z = self.z
        tick, rem = np.divmod(t, STEP_MS)
        tick = tick.astype(np.int64)
        i = np.minimum(tick, len(self.time_ms) - 2)
        u = ((t - i * STEP_MS) / STEP_MS)[..., None]
        p, v = self._hermite(z["position"], z["velocity"], i, u[..., None])
        y, w = self._hermite(z["yaw"], z["yaw_rate"], i, u)
        present = z["present"][tick] & ((rem == 0)[..., None] | z["present"][i + 1])
        return p, y, v, w, present

    def ue(self, t_ms):
        """UE position [..., U, 3], orientation (yaw, pitch, roll) [..., U, 3], velocity [..., U, 3], present [..., U]."""
        p, y, v, w, present = self.pose(t_ms)
        k = self.carrier
        yy = y[..., k]
        x0, y0, z0 = self.mount.T
        x = x0 * np.cos(yy) - y0 * np.sin(yy)
        dy = x0 * np.sin(yy) + y0 * np.cos(yy)
        pos = p[..., k, :] + np.stack([x, dy, np.zeros_like(x) + z0], -1)
        vel = v[..., k, :] + np.stack([-w[..., k] * dy, w[..., k] * x, np.zeros_like(x)], -1)
        if self.policy == "heading":
            zero = np.zeros_like(x)
            ort = np.stack([yy, zero, zero], -1)
        else:
            ort = np.broadcast_to(self.fixed, pos.shape).copy()
        return pos, ort, vel, present[..., k]

    def motion(self, start_ms: int = 0, stop_ms: int | None = None, step_ms: int = MOTION_STEP_MS) -> dict:
        """The agents' movement for the page, which interpolates it to its own frame rate with the same rule (motion.js):
        position, yaw and their rates every step_ms from start_ms on, float32 [steps, agents, 8] as x, y, z, yaw and their
        rates per second, and presence [steps, agents]; the agents (id, class, asset) and the users (id, agent row, mount)."""
        stop_ms = self.duration_ms if stop_ms is None else min(stop_ms, self.duration_ms)
        t = np.arange(start_ms, stop_ms + step_ms, step_ms)
        p, y, v, w, present = self.pose(np.minimum(t, self.duration_ms))
        state = np.concatenate([p, y[..., None], v, w[..., None]], -1)
        return {"start_ms": start_ms, "stop_ms": stop_ms, "step_ms": step_ms, "steps": len(t), "state": engine.b64(state),
                "present": engine.b64(present), "agents": [{"id": a["id"], "class": a["class"], "asset": a["asset_id"]} for a in self.agents],
                "users": [{"id": u["id"], "agent": int(k), "mount": self.mount[i].tolist()} for i, (u, k) in enumerate(zip(self.ues, self.carrier))]}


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
        if self.info.get("format") not in FORMATS:
            raise DataError(f"run.json: format {self.info.get('format')!r}, expected {' or '.join(FORMATS)}")
        fc = self.info.get("frequency_hz")
        if not isinstance(fc, (int, float)) or not math.isfinite(fc) or fc <= 0:
            raise DataError(f"run.json: frequency_hz must be a positive number, got {fc!r}")
        self.frequency_hz = float(fc)
        tm = self.info.get("time") or {}
        try:
            self.t0, self.t1 = int(tm["start_ms"]), int(tm["stop_ms"])
            self.block_ms, self.preview_ms = int(tm["block_ms"]), int(tm["preview_ms"])
            self.us = int(round(1000 * float(tm.get("solve_ms", 1))))          # microseconds between two solutions
        except (KeyError, TypeError, ValueError) as e:
            raise DataError(f"run.json: time needs start_ms, stop_ms, block_ms and preview_ms ({e!r})") from e
        if not (self.t1 >= self.t0 and self.block_ms > 0 and self.preview_ms > 0 and self.us > 0):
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
        self.materials = sorted({engine.material_key(o["material"]) for o in self.objects.values()})
        self.mat_index = {m: i for i, m in enumerate(self.materials)}
        self.obj_mat = np.full(max(self.objects, default=0) + 2, -1, np.int64)
        for oid, o in self.objects.items():
            if oid >= 0:
                self.obj_mat[oid] = self.mat_index[engine.material_key(o["material"])]
        self.metrics = {}                                # no stored metrics: a tracked run holds paths only
        self.walks = {}
        self.lock = threading.RLock()                    # TrackRun keeps one block in memory: one reader at a time
        self.preview_lock = threading.RLock()            # preview files: their own lock, so a block decode (e.g. a prefetch) never delays them
        self._tr = None
        self._poses = None
        self._tabs = {}
        self.notes = []

    @property
    def steps(self) -> int:
        """Solutions in the window."""
        return (self.t1 - self.t0) * 1000 // self.us + 1

    def step(self, tick) -> int:
        """Index of the solution at a time of check_tick(), counted from the start of the window."""
        return int(round((tick - self.t0) * 1000 / self.us))

    # ---------------------------------------------------------------- readers
    def trackrun(self):
        if self._tr is not None:                         # cached: no lock (a prefetch may hold it for a block decode)
            return self._tr
        with self.lock:
            if self._tr is None:
                try:
                    mod = importlib.import_module(f"{self.lib.name}.trackrun")
                except Exception as e:  # noqa: BLE001
                    raise DataError(f"the project's rtlib cannot read tracked runs (rtlib.trackrun: {e!r})") from e
                self._tr = mod.TrackRun(self.path)
            return self._tr

    def poses(self) -> Poses:
        if self._poses is not None:
            return self._poses
        with self.lock:
            if self._poses is None:
                self._poses = Poses(self.path / "world", (self.info.get("world") or {}).get("ue_orientation", "random"))
            return self._poses

    def has_pass(self, bs: str, n: int) -> bool:
        return (self.path / "chains" / f"{bs}_pass{n}.npz").exists()

    def tab(self, bs: str, n: int) -> dict:
        """Chain table of a station and pass, with class and interaction count per chain."""
        key = (bs, n)
        t = self._tabs.get(key)
        if t is not None:
            return t
        with self.lock:
            if key not in self._tabs:
                c = self.trackrun().chains(bs, n)
                self._tabs[key] = {"types": c["types"], "objects": c["objects"], "cls": classify(c["types"]),
                                   "depth": (c["types"] != 0).sum(1).astype(np.int16)}
            return self._tabs[key]

    def block_start(self, tick) -> int:
        return self.t0 + int((tick - self.t0) // self.block_ms) * self.block_ms

    def preview_tick(self, tick: int) -> int:
        """The preview tick nearest to `tick` (the rule of TrackRun.preview)."""
        p = self.preview_ms
        t = self.t0 + int(round((tick - self.t0) / p)) * p
        return min(max(t, self.t0), self.t1 // p * p)

    def check_tick(self, tick):
        """A time in ms at which a solution is stored: an int when whole, else a float."""
        if isinstance(tick, bool) or not isinstance(tick, (int, float)) or not math.isfinite(tick):
            raise BadRequest(f"tick must be a time in ms, got {tick!r}")
        if not self.t0 <= tick <= self.t1:
            raise BadRequest(f"tick {tick} lies outside the window {self.t0} to {self.t1} ms")
        us = self.step(tick) * self.us
        if abs(self.t0 * 1000 + us - tick * 1000) > 1e-3:
            raise BadRequest(f"no solution is stored at {tick} ms: this run is solved every {self.us / 1000:g} ms")
        us += self.t0 * 1000
        return us // 1000 if us % 1000 == 0 else us / 1000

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
                "time": {"start_ms": self.t0, "stop_ms": self.t1, "step_ms": self.us / 1000, "block_ms": self.block_ms,
                         "preview_ms": self.preview_ms}}

    def system(self):
        sy = self.info.get("system") or {}
        AS = self.lib.ArraySpec
        return {"panel": sy.get("panel", AS(4, 8, 0.5, 0.5, "tr38901", "V").to_dict()),
                "ue": sy.get("ue", AS().to_dict()), "num_prb": sy.get("num_prb", 106),
                "scs_hz": sy.get("scs_hz", 15e3), "rbg_size": sy.get("rbg_size", 8)}

    def details(self) -> dict:
        """What /api/run returns for a tracked run: the fields the page reads of a static run, plus `track`."""
        p = self.poses()
        t = self.t0
        pos, ort, _, present = p.ue(t)
        links = []
        for l in self.links:
            k = p.ue_row[l["ue"]]
            st = self.stations[l["station"]]
            up = pos[k]
            links.append({**l, "bs": l["station"], "position": np.round(up, 3).tolist(),
                          "ue_orientation": np.round(ort[k], 4).tolist(),
                          "d2d_m": float(np.hypot(*(up[:2] - np.asarray(st["position"][:2], float)))),
                          "los": None, "road": None, "stored": {}})
        parts = {}
        for oid, o in self.objects.items():
            if o.get("agent") is not None:
                parts.setdefault(int(o["agent"]), []).append(o.get("part"))
        agents = [{"id": a["id"], "class": a["class"], "asset": a["asset_id"], "carries_ue": a["carries_ue"],
                   "parts": sorted(set(parts.get(a["id"], [])))} for a in p.agents]
        ticks = np.unique(np.r_[np.arange(self.t0, self.t1 + 1, STEP_MS), self.t1])
        tpos, _, _, tpres = p.ue(np.minimum(ticks, p.duration_ms))
        tracks = {str(u["id"]): np.round(tpos[tpres[:, k], k], 2).tolist() for k, u in enumerate(p.ues)}
        mats = {}
        for oid, o in sorted(self.objects.items()):
            key = engine.material_key(o["material"])
            mats.setdefault(key, {"key": key, "bound_as": o["material"], "objects": []})["objects"].append(
                {"id": oid, "name": o["name"]})
        scene = sorted(f.name for f in (self.path / "scene").glob("*.ply")) if (self.path / "scene").exists() else []
        info = {k: v for k, v in self.info.items() if k != "blocks"}
        return {"summary": self.summary(), "info": info, "meta": {}, "stations": list(self.stations.values()),
                "links": links, "materials": list(mats.values()), "scene_files": scene, "passes": {}, "siblings": [],
                "walks": [], "system": self.system(), "defaults": engine.DEFAULTS, "walk_H": None,
                "project": self.project.summary(), "library": self.lib.describe() if self.lib else None,
                "notes": self.notes + ([] if self.info.get("complete", True) else
                                       ["This run is not marked complete: ticks beyond the last written block have no paths."]),
                "track": {"ue_track_start": {str(u["id"]): int(ticks[np.argmax(tpres[:, k])]) for k, u in enumerate(p.ues)},
                          "time": self.summary()["time"], "agents": agents, "ues": [{"id": u["id"], "agent": u["agent_id"]} for u in p.ues],
                          "ue_tracks": tracks, "passes": [n for n in TRACKED_PASSES if any(self.has_pass(bs, n) for bs in self.stations)],
                          "orientation_policy": p.policy, "complete": bool(self.info.get("complete", True))}}


# ----------------------------------------------------------------------------------------------- decoded blocks
@dataclass
class LinkBlock:
    """One link, one pass, one block, decoded and sorted by time: rows offs[i]:offs[i+1] are the paths of its i-th solution."""
    start: int
    offs: np.ndarray            # int64 [solutions + 1]
    chain: np.ndarray           # int32 [N]
    a: np.ndarray               # complex64 [N, R, T]
    tau: np.ndarray             # float64 [N]
    fd: np.ndarray              # float32 [N]
    power: np.ndarray           # float32 [N]
    k_t: np.ndarray             # float32 [N, 3] departure direction
    k_r: np.ndarray             # float32 [N, 3] arrival direction

    @property
    def n(self):
        return len(self.chain)

    def nbytes(self):
        return sum(x.nbytes for x in (self.offs, self.chain, self.a, self.tau, self.fd, self.power, self.k_t, self.k_r)) + 256


def _empty_block(start):
    return LinkBlock(start, np.zeros(1, np.int64), np.zeros(0, np.int32), np.zeros((0, 2, 2), np.complex64),
                     np.zeros(0), np.zeros(0, np.float32), np.zeros(0, np.float32), np.zeros((0, 3), np.float32),
                     np.zeros((0, 3), np.float32))


class Service:
    """Reads of tracked runs: frames, previews and curves over time, with the caches. One per Store."""

    def __init__(self, store, block_gb: float = 1.5):
        self.store = store
        self.blocks = engine.LRU(block_gb * 2 ** 30, lambda v: v.nbytes(), keep_oversized=True)
        self.previews = engine.LRU(PREVIEW_FILES, lambda v: 1)                      # preview files, by count
        self.kept = {}                                                              # check/series.npz of each run: (its time and size, arrays)
        self.jobs = {}
        self.workers = threading.BoundedSemaphore(JOBS_RUNNING)
        self.lock = threading.RLock()

    def run(self, run_id: str) -> TrackInfo:
        r = self.store.run(run_id)
        if not isinstance(r, TrackInfo):
            raise BadRequest(f"{run_id} is not a tracked run")
        return r

    def purge(self, uids):
        for c in (self.blocks, self.previews):
            c.drop(lambda k: k[0] in uids)
        with self.lock:
            for k in [k for k in self.jobs if k[0] in uids]:
                self.jobs.pop(k).cancel = True
            for k in [k for k in self.kept if k in uids]:
                self.kept.pop(k)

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

    def prefetch(self, info: TrackInfo, link: int, n: int, start: int):
        """Decode a block of a link in a background thread (playback reaches it next), once; no-op past the window."""
        key = (info.uid, link, n, start)
        if start > info.t1 or self.blocks.get(key) is not None:
            return
        with self.lock:
            busy = getattr(self, "_prefetching", None)
            if busy is None:
                busy = self._prefetching = set()
            if key in busy:
                return
            busy.add(key)

        def work():
            try:
                self.get_block(info, link, n, start)
            except Exception:  # noqa: BLE001 -- a failed prefetch is retried by the real request, which reports it
                pass
            finally:
                with self.lock:
                    busy.discard(key)
        threading.Thread(target=work, daemon=True, name=f"prefetch-{link}-{n}-{start}").start()

    def _decode(self, info: TrackInfo, link: int, n: int, start: int) -> LinkBlock:
        tr = info.trackrun()
        try:
            st = tr.link_store(link, n, start)
        except FileNotFoundError as e:
            raise DataError(f"{info.id}: block file for station {info.link[link]['station']} at {start} ms is missing "
                            f"({e.filename}); the run may be incomplete") from e
        if st is None or len(st["kn_chain"]) == 0:
            return _empty_block(start)
        ti = st["kn_tick"] - start * 1000 // info.us
        order = np.argsort(ti, kind="stable")                       # by tick, chains ascending within a tick
        ti = ti[order]
        nt = max(info.block_ms * 1000 // info.us, int(ti[-1]) + 1)
        offs = np.concatenate([[0], np.cumsum(np.bincount(ti, minlength=nt))]).astype(np.int64)
        a = st["kn_a"][order].astype(np.complex64)
        return LinkBlock(start, offs, st["kn_chain"][order].astype(np.int32), a, st["kn_tau"][order],
                         st["kn_fd"][order].astype(np.float32), omni_power(a).astype(np.float32),
                         st["kn_kt"][order].astype(np.float32), st["kn_kr"][order].astype(np.float32))

    def tick_rows(self, info: TrackInfo, link: int, n: int, tick: int):
        """The paths of one pass of a link at a tick as a dict of arrays (chain, a, tau, fd, k_t, k_r, power, and the
        chain-table rows types and objects), or None when the pass holds none."""
        bs = info.link[link]["station"]
        if not info.has_pass(bs, n):
            return None
        start = info.block_start(tick)
        lb = self.get_block(info, link, n, start)
        i = info.step(tick) - info.step(start)
        if tick - start >= info.block_ms // 2:                                  # past the middle: decode the next block meanwhile
            self.prefetch(info, link, n, start + info.block_ms)
        if i + 1 >= len(lb.offs):
            return None
        s, e = int(lb.offs[i]), int(lb.offs[i + 1])
        if e == s:
            return None
        ch = lb.chain[s:e].astype(np.int64)
        tab = info.tab(bs, n)
        return {"chain": ch, "a": lb.a[s:e], "tau": lb.tau[s:e], "fd": lb.fd[s:e], "k_t": lb.k_t[s:e], "k_r": lb.k_r[s:e],
                "power": lb.power[s:e], "types": tab["types"][ch], "objects": tab["objects"][ch]}

    def _objects(self, info, ids):
        return [info.obj_name.get(int(o), str(int(o))) for o in ids if int(o) >= 0]

    # ---------------------------------------------------------------- previews
    def preview_file(self, info: TrackInfo, bs: str, ptick: int) -> dict:
        key = (info.uid, bs, ptick)
        pv = self.previews.get(key)
        if pv is None:
            with info.preview_lock:
                pv = self.previews.get(key)
                if pv is None:
                    f = info.path / "preview" / bs / f"{ptick:07d}.npz"
                    try:
                        z = np.load(f)
                        pv = {k: z[k] for k in z.files}
                    except FileNotFoundError as e:
                        raise DataError(f"{info.id}: preview file {f.name} of station {bs} is missing") from e
                    if str(pv.get("format")) != "campus_rt.rt_run/4:preview/1":              # (the same in /5)
                        raise DataError(f"{f}: preview format {pv.get('format')!r} is not read by this viewer")
                    self.previews.put(key, pv)
        return pv

    @staticmethod
    def _points(pv, n, rows):
        """Interaction points of preview rows: {index in rows: [k, 3] float64}, k the number of interactions."""
        types, pts = pv[f"p{n}_types"][rows], pv[f"p{n}_points"][rows]
        return {j: pts[j, :int((types[j] != 0).sum())].astype(np.float64) for j in range(len(rows))}

    # ---------------------------------------------------------------- one link at one tick
    def link_at(self, info: TrackInfo, link_id, tick: int) -> dict:
        """The link as engine.compute_link takes it: the station, and the UE's position, orientation and velocity at the tick."""
        l = info.check_link(link_id)
        p = info.poses()
        k = p.ue_row[l["ue"]]
        pos, ort, vel, present = p.ue(tick)
        st = info.stations[l["station"]]
        v = vel[k]
        return {**l, "bs": l["station"], "position": pos[k].tolist(), "ue_orientation": ort[k].tolist(),
                "velocity": v.tolist(), "speed_mps": float(np.hypot(v[0], v[1])),
                "heading_deg": float(np.degrees(np.arctan2(v[1], v[0]))) if np.hypot(v[0], v[1]) > 1e-9 else 0.0,
                "d2d_m": float(np.hypot(*(pos[k][:2] - np.asarray(st["position"][:2], float)))),
                "present": bool(present[k]), "los": None, "road": None, "stored": {}}

    def link_paths(self, info: TrackInfo, link: dict, tick: int) -> engine.LinkPaths:
        """LinkPaths of a link at a tick: the per-ms paths of the first (and third) pass with the points of those the
        preview holds, and the diffuse paths of the preview. Row j of a pass is chain `chain[j]`."""
        lid, bs = link["id"], link["bs"]
        st = info.stations[bs]
        AS = info.lib.ArraySpec
        ports = st.get("traced_ports") or {}
        tx = lambda n: AS.from_dict(ports.get(f"pass{n}") or ports["pass1"])
        rx = AS(1, 1, 0.5, 0.5, "iso", "VH")                 # the UE side is traced upright, V and H
        ort = np.asarray(st["orientation"], float)
        # traced orientation of each pass (RUN_FORMAT_4.md): passes 1 and 3 upright at the station (orientation 0),
        # the diffuse pass at the station's real orientation; stations.json may state it (traced_orientation)
        tro = st.get("traced_orientation") or {}
        ort_of = lambda n: np.asarray(tro.get(f"pass{n}", ort if n == 2 else [0.0, 0.0, 0.0]), float)
        ptick = info.preview_tick(tick)
        pv = self.preview_file(info, bs, ptick)
        parts = []
        for n in TRACKED_PASSES:
            r = self.tick_rows(info, lid, n, tick)
            if r is None:
                if n == 1:
                    parts.append(engine.PassPaths(1, np.zeros((0, 2, 2), np.complex64), np.zeros(0), np.zeros((0, 3)),
                                                  np.zeros((0, 3)), np.zeros(0), np.zeros((0, 1), np.uint8),
                                                  np.zeros((0, 1), np.int32), tx(1), ort_of(1), rx, False, {},
                                                  np.zeros(0, np.int64)))
                continue
            verts = {}
            if f"p{n}_link" in pv:
                rows = np.flatnonzero(pv[f"p{n}_link"] == lid)
                if len(rows):
                    pc = pv[f"p{n}_chain"][rows]
                    o = np.argsort(pc)
                    pos = np.minimum(np.searchsorted(pc[o], r["chain"]), len(pc) - 1)
                    hit = np.flatnonzero(pc[o][pos] == r["chain"])
                    pts = self._points(pv, n, rows[o[pos[hit]]])
                    verts = {int(j): pts[m] for m, j in enumerate(hit)}
            parts.append(engine.PassPaths(
                n, r["a"], r["tau"].astype(np.float64), r["k_t"].astype(np.float64), r["k_r"].astype(np.float64),
                r["fd"].astype(np.float64), r["types"], r["objects"].astype(np.int32), tx(n), ort_of(n), rx, False, verts,
                r["chain"]))
        if "p2_link" in pv and "pass2" in ports:             # the diffuse pass: the preview's strongest paths
            rows = np.flatnonzero(pv["p2_link"] == lid)
            if len(rows):
                parts.append(engine.PassPaths(
                    2, pv["p2_a"][rows], pv["p2_tau"][rows].astype(np.float64), pv["p2_k_t"][rows].astype(np.float64),
                    pv["p2_k_r"][rows].astype(np.float64), np.full(len(rows), np.nan), pv["p2_types"][rows],
                    pv["p2_objects"][rows].astype(np.int32), tx(2), ort_of(2), rx, True, self._points(pv, 2, rows),
                    pv["p2_chain"][rows]))
        return engine.assemble(info, link, parts, tick)

    def link_track(self, info: TrackInfo, link: dict, tick: int, lp: engine.LinkPaths) -> dict:
        """What a tracked response adds: the world at the tick and where the geometry and the diffuse paths come from."""
        ptick = info.preview_tick(tick)
        pv = self.preview_file(info, link["bs"], ptick)
        ks = {}
        try:
            ks = json.loads(str(pv["kept_power_share"]))
        except Exception:  # noqa: BLE001
            pass
        share = lambda n: (ks.get(f"pass{n}") or {}).get(str(link["id"]))
        tracked = [p for p in lp.passes if p.k in TRACKED_PASSES]
        n_per_ms = int(sum(len(p.tau) for p in tracked))
        n_geom = int(sum(len(p.verts) for p in tracked))
        n_diffuse = int(sum(len(p.tau) for p in lp.passes if p.k == 2))
        return {"tick": tick, "preview_tick": ptick, "preview_distance_ms": ptick - tick, "paths_per_ms": n_per_ms,
                "with_points": n_geom, "diffuse_kept": n_diffuse, "kept_share": {"pass1": share(1), "pass2": share(2),
                                                                                   "pass3": share(3)},
                "world": self.world(info, tick)}

    # ---------------------------------------------------------------- the world
    def world(self, info: TrackInfo, tick: int) -> dict:
        p = info.poses()
        pos, yaw, _, _, present = p.pose(tick)
        up, uo, _, upres = p.ue(tick)
        ag = np.flatnonzero(present)
        ue = np.flatnonzero(upres)
        return {"tick": tick, "agents": {"id": [p.agents[k]["id"] for k in ag], "x": np.round(pos[ag, 0], 3).tolist(),
                                          "y": np.round(pos[ag, 1], 3).tolist(), "yaw": np.round(yaw[ag], 4).tolist()},
                "ues": {"id": [p.ues[k]["id"] for k in ue], "pos": np.round(up[ue], 3).tolist(),
                        "ort": np.round(uo[ue], 4).tolist()}}

    def world_at(self, run_id: str, tick) -> dict:
        info = self.run(run_id)
        return self.world(info, info.check_tick(tick))

    # ---------------------------------------------------------------- curves over time
    def stored(self, info: TrackInfo, link: int, name: str):
        """A curve of a link from the run's check record, one value per solution, or None if the record lacks it (a run not
        checked yet, or checked by tools before the curves existed)."""
        z = self._record(info)
        if name not in z or "link" not in z:
            return None
        row = np.flatnonzero(z["link"] == link)
        return z[name][row[0]] if len(row) else None

    def _record(self, info: TrackInfo) -> dict:
        """The arrays of check/series.npz, read again when the file has changed ({} without one)."""
        f = info.path / "check" / "series.npz"
        try:
            st = f.stat(); stamp = (st.st_mtime_ns, st.st_size)
        except OSError:
            return {}
        with self.lock:
            if self.kept.get(info.uid, (None,))[0] != stamp:
                try:
                    with np.load(f) as z:
                        self.kept[info.uid] = (stamp, {k: z[k] for k in z.files})
                except (OSError, ValueError):                      # being written, or damaged
                    return {}
            return self.kept[info.uid][1]

    def stored_gain(self, info: TrackInfo, link: dict, settings: dict | None):
        """(gain in dB every `step` ms, step) of one layer over the run's own antennas, stored with the run, if `settings`
        ask for exactly those antennas, frequencies and all paths; else None. Noise and power may be anything."""
        g = self.stored(info, link["id"], "gain_db")
        if g is None:
            return None
        s, sy = engine.merge(engine.DEFAULTS, settings or {}), info.system()
        same = lambda ask, have: all(v is None or v == have.get(k) for k, v in ask.items() if k != "orientation_deg")
        f, fr = s["filters"], s["freq"]
        own = np.degrees(np.asarray(info.stations[link["station"]]["orientation"], float))
        turned = s["bs"].get("orientation_deg")
        if (not same(s["bs"], sy["panel"]) or not same(s["ue"], sy["ue"]) or s["ue"].get("orientation_deg") is not None
                or turned is not None and np.abs(np.asarray(turned, float) - own).max() > 1e-6
                or not same({"num_prb": fr.get("num_prb"), "rbg_size": fr.get("rbg_size"),
                             "scs_hz": None if fr.get("scs_khz") is None else fr["scs_khz"] * 1e3}, sy)
                or set(f["classes"]) != set(engine.CLASSES) or f.get("depths") is not None or f.get("materials_off") or f.get("prune_channel")):
            return None
        return g, float(self._record(info)["gain_step_ms"])

    def series(self, run_id: str, link, kind: str = "total", keys=None, start: int = 0, settings=None) -> dict:
        """State of the power-over-time job of a link (started on first call) and its samples from index `start`.
        kind total: total power, power per class, the strongest path, and the number of paths, per solution.
        kind curves: delay and angular spreads, K factor, Doppler and switched power, as stored with the run.
        kind paths: the power of single paths per solution; keys [[pass, chain], ...] or, without keys, the five paths
        with the most energy over the window.
        kind snr: the SNR of the Metrics card (engine.compute_link with `settings`), every SNR_STEP_MS; for the run's own
        antennas from the stored gain. What the run stores (check/series.npz) is ready at once; the rest is read from its blocks."""
        info = self.run(run_id)
        l = info.check_link(link)
        if kind not in ("total", "paths", "snr", "curves"):
            raise BadRequest(f"series kind must be total, paths, snr or curves, got {kind!r}")
        if kind == "snr":
            keys = json.dumps(settings or {}, sort_keys=True)          # one job per link and Parameters
        if keys is not None and kind != "snr":
            try:
                keys = tuple((int(n), int(c)) for n, c in keys)
            except (TypeError, ValueError):
                raise BadRequest("keys must be a list of [pass, chain] pairs") from None
        jk = (info.uid, l["id"], kind, keys)
        with self.lock:
            job = self.jobs.get(jk)
            if job is None or job.error and job.retry:
                self._make_room()
                job = self.jobs[jk] = SeriesJob(self, info, l["id"], kind, keys, settings if kind == "snr" else None)
                job.start()
                fresh = True
            else:
                fresh = False
        if fresh:
            job.thread.join(0.3)                                        # stored curves are ready in this answer
        return job.state(max(0, int(start)))

    def _make_room(self):
        """Before a new job: the oldest ones are let go, so that JOBS_KEPT stay and fewer than JOBS_RUNNING still work."""
        working = [k for k, j in self.jobs.items() if j.thread.is_alive()]
        for k in [*list(self.jobs)[:max(0, len(self.jobs) - JOBS_KEPT + 1)], *working[:max(0, len(working) - JOBS_RUNNING + 1)]]:
            if k in self.jobs:
                self.jobs.pop(k).cancel = True


class SeriesJob:
    """Fills the series of one link in a background thread: from the run's stored curves, else block by block as it goes."""

    def __init__(self, svc: Service, info: TrackInfo, link: int, kind: str, keys, settings=None):
        self.svc, self.info, self.link, self.kind, self.keys = svc, info, link, kind, keys
        self.settings = settings
        self.step = max(SNR_STEP_MS, info.us / 1000) if kind == "snr" else info.us / 1000      # ms between samples
        self.T = int((info.t1 - info.t0) / self.step + 1e-9) + 1       # samples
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
        elif kind == "snr":
            self._alloc(["snr"])
        elif kind == "curves":
            self._alloc(CURVES)
        self.thread = threading.Thread(target=self._guard, daemon=True)

    def _alloc(self, names):
        self.names = list(names)
        self.arrays = {k: np.full(self.T, np.nan, np.float32) for k in names}

    def start(self):
        self.thread.start()

    def _guard(self):
        try:
            with self.svc.workers:
                self._stop_if_cancelled()
                if self.kind == "total":
                    self._run_total()
                elif self.kind == "snr":
                    self._run_snr()
                elif self.kind == "curves":
                    self._run_curves()
                else:
                    self._run_paths()
            self.finished = True
        except Exception as e:  # noqa: BLE001
            self.error = f"{type(e).__name__}: {e}"
            self.retry = isinstance(e, (DataError, FileNotFoundError))
            print(f"series job {self.info.id} link {self.link} {self.kind} failed: {self.error}", flush=True)
        self.phase = "done" if self.error is None else "error"

    def _stop_if_cancelled(self):
        if self.cancel:
            raise RuntimeError("cancelled")

    def _blocks(self):
        info = self.info
        for s in range(info.t0, info.t1 + 1, info.block_ms):
            self._stop_if_cancelled()
            yield info.step(s), min(info.block_ms * 1000 // info.us, info.steps - info.step(s)), s

    def _run_curves(self):
        for k in CURVES:
            v = self.svc.stored(self.info, self.link, k)
            if v is None:
                raise BadRequest("this run stores no such curves; write them with sim/cli.py check <run> --series")
            self.arrays[k][:] = v
        self.done = self.T

    def _run_total(self, ranking: bool = False):
        """ranking: also the energy of every path over the window, which only the blocks tell."""
        info = self.info
        got = {k: self.svc.stored(info, self.link, "power_v" if k == "total" else k) for k in self.names}
        if not ranking and all(v is not None and len(v) == self.T for v in got.values()):
            for k, v in got.items():
                self.arrays[k][:] = v if k == "count" else _db(v)
            self.done = self.T
            return
        self.phase = "reading blocks"
        tabs = {n: info.tab(self.bs, n) for n in self.passes}
        for n in self.passes:
            self.energy[n] = np.zeros(len(tabs[n]["cls"]))
        for i0, nt, s in self._blocks():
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

    def _run_snr(self):
        """The Metrics card's SNR, exactly (the same engine.compute_link), every `step` ms. It shares the
        engine with the page, so it fills a sample at a time and yields between samples."""
        info = self.info
        kept = self.svc.stored_gain(info, info.link[self.link], self.settings)
        if kept is not None and kept[1] == self.step and len(kept[0]) == self.T:
            s, sy = engine.merge(engine.DEFAULTS, self.settings or {}), info.system()
            n = s["noise"]
            self.arrays["snr"][:] = info.lib.metrics.snr_db(kept[0].astype(float) - 10 * math.log10(32), n["p_tot_dbm"], n["noise_dbm_hz"],
                                                            n["nf_db"], n["iot_db"], sy["num_prb"] * 12 * sy["scs_hz"])
            self.done = self.T
            return
        self.phase = "computing"
        for i in range(self.T):
            self._stop_if_cancelled()
            t = info.check_tick(info.t0 + i * self.step)
            out = engine.compute_link(self.svc.store, info.id, self.link, self.settings or {}, want_h=False, tick=t)
            m = out["metrics"]["panel"]
            self.arrays["snr"][i] = float(np.ravel(m["snr_db"])[0])
            self.done = i + 1
            time.sleep(0.002)                                          # let a page request in between

    def top_keys(self, k: int = 5):
        cand = [(float(e[c]), n, int(c)) for n, e in self.energy.items() for c in np.argsort(-e)[:k] if e[c] > 0]
        cand.sort(reverse=True)
        return [(n, c) for _, n, c in cand[:k]]

    def _run_paths(self):
        info = self.info
        keys = self.keys
        if keys is None:
            self.phase = "ranking paths"
            tjob = SeriesJob(self.svc, info, self.link, "total", None)
            tjob._run_total(ranking=True)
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
        for i0, nt, s in self._blocks():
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
               "error": self.error, "kind": self.kind, "t0": self.info.t0, "step": self.step, "total": self.T, "done": done,
               "from": start,
               "names": self.names, "meta": self.meta,
               "series": {k: engine.b64(v[start:done]) for k, v in self.arrays.items()}}
        return out


def service(store) -> Service:
    with store.lock:
        if getattr(store, "track", None) is None:
            store.track = Service(store)
        return store.track
