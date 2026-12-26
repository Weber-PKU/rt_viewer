"""Runs of moving scenes for the RT viewer.

Such a run holds one window of time in which every path is solved at a fixed step (`solve_ms`: 1 ms, or another length). A tick
is a time in ms, whole or not; a step counts solutions (step k is the time k * solve_ms). The page and the channel code are
those of a still run; this module turns "link L at tick t" into what they take, with the engine's reader (reader.py):
    paths/<station>/<start>.npz    the solutions of one station, one block per file, decoded once per link and block and then
                                   kept compactly in a byte-bounded cache: the paths of the first and third pass at the tick
    chains/<station>_pass<n>.npz   what each path is (types, stable object ids)
    preview/<station>/<tick>.npz   the strongest paths of every pass with their interaction points, every preview_ms: the
                                   points of the paths that the preview holds, and the diffuse pass (second pass)
    check/series.npz               curves over time of every link, computed once after the run (sim/data/curves.py)
    world/, world.json             who is where (World)
    scene/*.ply, scene/agents/*.ply  buildings and the parts of bodies

The paths of a step carry no interaction points, so a path is drawn from the preview nearest in time, and a path the preview
lacks is counted but not drawn. The diffuse paths come from the preview as well: their count is its own, and they stand
for the preview tick. The orientation of a user is the world's at the tick.

The module has no HTTP code: server.py routes /api/run, /api/link (with a tick) and /api/track/* to it.
"""
from __future__ import annotations

import json
import math
import threading
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np

import engine
import reader
from engine import BadRequest, DataError, NotFound

JOBS_KEPT = 48                                               # series jobs whose curves stay in memory
JOBS_RUNNING = 12                                            # of them, how many work at the same time (a page asks for up to eight)
TRACKED_PASSES = (1, 3)                 # stored at every step: the first pass and, where something lets waves through, the third
CLASSES = ("los", "specular", "diffraction", "transmission")      # classes of the power-over-time plot
SEQ_LETTER = {1: "R", 2: "S", 4: "T", 8: "D"}      # reflection, diffuse scattering, transmission, diffraction
TRACK_STEP_MS = 10                                  # spacing of the points of a user's way on the map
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


# ----------------------------------------------------------------------------------------------- the world
class World:
    """Who is where at any time: the bodies of a generated world and the users they carry, or users alone, who stand or walk
    along straight lines. users(t_ms) is the engine's (sim/data/users.py: Users, those present); bodies its Trajectories, None
    without bodies."""

    def __init__(self, users, bodies=None):
        self.users, self.bodies = users, bodies
        self.agents = bodies.agents if bodies else []

    @classmethod
    def generated(cls, folder: Path) -> "World":
        """A world of the site, before any run: the folder with agents.json and traj.npz."""
        bodies = reader.load().module("users").Trajectories(folder)
        return cls(bodies.users, bodies)

    @classmethod
    def of_run(cls, run) -> "World":
        """The world of a moving run (the reader's MovingRun), with the users that have links."""
        folder = run.folder / "world"
        policy = (run.info.get("world") or {}).get("ue_orientation", "random")
        return cls(run.users, reader.load().module("users").Trajectories(folder, policy) if (folder / "traj.npz").exists() else None)

    def carrier(self, ue: int) -> int | None:
        """The body that carries a user, None for a user without one."""
        return int(self.bodies.carrier[ue]) if self.bodies else None

    def motion(self, start_ms: int = 0, stop_ms: int | None = None, step_ms: int = MOTION_STEP_MS) -> dict:
        """The movement for the page, which interpolates it to its own frame rate (motion.js): `state`, float32 [steps, rows, 8]
        with x, y, z, yaw and their rates per second every step_ms from start_ms on, and `present` [steps, rows]. The rows are
        the bodies (`agents`: told()), then the users without one. `users` names the row of each and where it is on it."""
        end = self.bodies.duration_ms if self.bodies else stop_ms
        stop_ms = end if stop_ms is None else min(stop_ms, end)
        t = np.arange(start_ms, stop_ms + step_ms, step_ms)
        at = np.minimum(t, end)
        if self.bodies:
            p = self.bodies.pose(at)
            state, present = np.concatenate([p.position, p.yaw[..., None], p.velocity, p.yaw_rate[..., None]], -1), p.present
            users = [{"id": k, "row": self.carrier(k), "mount": self.bodies.mount[k].tolist()} for k in range(len(self.bodies.ues))]
        else:
            seen = [self.users(x) for x in at.tolist()]
            still = np.zeros((len(seen[0].ids), 1))
            state = np.stack([np.concatenate([u.position, still, u.velocity, still], -1) for u in seen])
            present = np.ones(state.shape[:2], bool)
            users = [{"id": k, "row": i, "mount": [0, 0, 0]} for i, k in enumerate(seen[0].ids)]
        return {"start_ms": start_ms, "stop_ms": stop_ms, "step_ms": step_ms, "steps": len(t), "state": engine.b64(state), "present": engine.b64(present),
                "agents": [self.told(a) for a in self.agents], "users": users}

    @staticmethod
    def told(a: dict) -> dict:
        """A body for the page; one inside a building has its name and the floor, 1 for the ground floor."""
        return {"id": a["id"], "class": a["class"], "asset": a["asset_id"], **{k: a[k] for k in ("building", "floor") if k in a}}


# ----------------------------------------------------------------------------------------------- the run
def _stamp(path: Path):
    """What identifies the content of the folder of a moving run: index files, and the size and time of the block folders."""
    out = []
    for f in ("run.json", "links.json", "stations.json", "objects.json", "world.json", "world/agents.json", "world/traj.npz"):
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


class TrackInfo(engine.RunIndex):
    """A run of a moving scene; blocks, chain tables, previews and the world are read on demand."""
    moving = True

    def __init__(self, project, root: Path, path: Path, stamp=None):
        super().__init__(project, root, path, stamp if stamp is not None else _stamp(path))
        tm = self.info["time"]
        try:
            self.t0, self.t1 = int(tm["start_ms"]), int(tm["stop_ms"])
            self.block_ms, self.preview_ms = int(tm["block_ms"]), int(tm["preview_ms"])
        except (KeyError, TypeError, ValueError) as e:
            raise DataError(f"run.json: time needs start_ms, stop_ms, block_ms and preview_ms ({e!r})") from e
        self.us = self.data.store.solve_us                                         # microseconds between two solutions
        if not (self.t1 >= self.t0 and self.block_ms > 0 and self.preview_ms > 0 and self.us > 0):
            raise DataError(f"run.json: inconsistent time {tm!r}")
        for l in self.links:
            if not isinstance(l.get("ue"), int) or not isinstance(l.get("tau_ref_s"), (int, float)):
                raise DataError(f"links.json: link {l['id']} needs an integer ue and a tau_ref_s")
        self.lock = threading.RLock()                    # TrackRun keeps one block in memory: one reader at a time
        self.preview_lock = threading.RLock()            # preview files: their own lock, so a block decode (e.g. a prefetch) never delays them
        self._world = self._ways = None
        self._tabs = {}

    @property
    def steps(self) -> int:
        """Solutions in the window."""
        return (self.t1 - self.t0) * 1000 // self.us + 1

    @property
    def snr_every(self) -> int:
        """Solutions between two samples of the SNR over time: about GAIN_MS, in whole solving steps, as in the stored gain."""
        return max(1, round(self.lib.module("curves").GAIN_MS * 1000 / self.us))

    def step(self, tick) -> int:
        """Index of the solution at a time of check_tick(), counted from the start of the window."""
        return int(round((tick - self.t0) * 1000 / self.us))

    # ---------------------------------------------------------------- readers
    def world(self) -> World:
        with self.lock:
            if self._world is None:
                self._world = World.of_run(self.data)
            return self._world

    def place(self, link: dict, tick) -> dict:
        """Where the user of a link is at a tick: position, orientation, velocity, distance to the station, and whether it is in the
        scene at all. One that is not stands where it was seen nearest in time, and does not move."""
        users, st = self.world().users(tick), np.asarray(self.stations[link["station"]]["position"][:2], float)
        k = users.row(link["ue"])
        if k is not None:
            p, o, v = users.position[k], users.orientation[k], users.velocity[k]
        else:
            t, way = self.seen(link["ue"])
            p, o, v = way[np.argmin(np.abs(t - tick))] if len(t) else np.zeros(3), np.zeros(3), np.zeros(3)
        return {"position": p, "ue_orientation": o, "velocity": v, "d2d_m": float(np.hypot(*(p[:2] - st))), "present": k is not None}

    def seen(self, ue: int) -> tuple[np.ndarray, np.ndarray]:
        """Where a user is during the window: ([n] times in ms, [n, 3] positions), every TRACK_STEP_MS while it is in the scene."""
        times = np.unique(np.r_[np.arange(self.t0, self.t1 + 1, TRACK_STEP_MS), self.t1]).tolist()
        with self.lock:
            if self._ways is None:
                users = [(x, self.world().users(x)) for x in times]
                self._ways = {k: ([x for x, u in users if k in u.ids], [u.position[u.row(k)] for x, u in users if k in u.ids]) for k in {l["ue"] for l in self.links}}
        t, p = self._ways[ue]
        return np.array(t), np.array(p).reshape(-1, 3)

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
                c = self.data.store.chains(bs, n)
                self._tabs[key] = {"types": c["types"], "objects": c["objects"], "cls": classify(c["types"]),
                                   "depth": (c["types"] != 0).sum(1).astype(np.int16)}
            return self._tabs[key]

    def block_start(self, tick) -> int:
        return self.data.store.block_start(tick)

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

    def summary(self) -> dict:
        return {**super().summary(), "time": {"start_ms": self.t0, "stop_ms": self.t1, "step_ms": self.us / 1000, "block_ms": self.block_ms,
                                              "preview_ms": self.preview_ms}}

    def details(self) -> dict:
        """What /api/run returns for a tracked run: the fields the page reads of a static run, plus `track`."""
        links = [{**l, **{k: np.round(v, 4).tolist() if k in ("position", "ue_orientation") else v for k, v in self.place(l, self.t0).items()},
                  "los": None, "road": None, "stored": {}} for l in self.links]
        parts = {}
        for o in self.objects.values():
            if o.get("agent") is not None:
                parts.setdefault(int(o["agent"]), []).append(o.get("part"))
        agents = [{**World.told(a), "parts": sorted(set(parts.get(a["id"], [])))} for a in self.world().agents]
        ways = {k: self.seen(k) for k in sorted({l["ue"] for l in self.links})}
        mats = {}
        for oid, o in sorted(self.objects.items()):
            key = engine.material_key(o["material"])
            mats.setdefault(key, {"key": key, "bound_as": o["material"], "objects": []})["objects"].append(
                {"id": oid, "name": o["name"]})
        scene = sorted(f.name for f in (self.path / "scene").glob("*.ply")) if (self.path / "scene").exists() else []
        return {"summary": self.summary(), "info": {k: v for k, v in self.info.items() if k != "blocks"}, "meta": {}, "stations": list(self.stations.values()),
                "links": links, "materials": list(mats.values()), "scene_files": scene, "passes": {}, "siblings": [],
                "system": self.system(), "defaults": engine.DEFAULTS, "project": self.project.summary(),
                "notes": self.notes + ([] if self.data.complete else ["This run is not marked complete: ticks beyond the last written block have no paths."]),
                "track": {"time": self.summary()["time"], "agents": agents, "ues": [{"id": k, "agent": self.world().carrier(k)} for k in ways],
                          "ue_tracks": {str(k): np.round(p, 2).tolist() for k, (_, p) in ways.items()},
                          "ue_track_start": {str(k): int(x[0]) if len(x) else self.t0 for k, (x, _) in ways.items()},
                          "passes": [n for n in TRACKED_PASSES if any(self.has_pass(bs, n) for bs in self.stations)],
                          "orientation_policy": (self.info.get("world") or {}).get("ue_orientation", "random"), "complete": self.data.complete}}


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
        try:
            st = info.data.store.link_store(link, n, start)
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
                    if str(pv.get("format")) != info.lib.module("formats").PREVIEW:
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
        at = info.place(l, tick)
        v = at["velocity"]
        speed = float(np.hypot(v[0], v[1]))
        return {**l, **{k: x.tolist() if isinstance(x, np.ndarray) else x for k, x in at.items()}, "speed_mps": speed,
                "heading_deg": float(np.degrees(np.arctan2(v[1], v[0]))) if speed > 1e-9 else 0.0, "los": None, "road": None, "stored": {}}

    def link_paths(self, info: TrackInfo, link: dict, tick: int) -> engine.LinkPaths:
        """LinkPaths of a link at a tick: the stored paths of the first (and third) pass with the points of those the
        preview holds, and the diffuse paths of the preview. Row j of a pass is chain `chain[j]`. A user who is not in the
        scene has no paths."""
        lid, bs = link["id"], link["station"]
        ports = {n: info.data.ports(bs, n) for n in info.data.passes}                     # what each pass was traced with
        ptick = info.preview_tick(tick)
        pv = self.preview_file(info, bs, ptick)
        parts = []
        for n in TRACKED_PASSES:
            r = self.tick_rows(info, lid, n, tick) if link["present"] else None
            if r is None:
                if n == 1:
                    parts.append(engine.PassPaths(1, np.zeros((0, 2, 2), np.complex64), np.zeros(0), np.zeros((0, 3)),
                                                  np.zeros((0, 3)), np.zeros(0), np.zeros((0, 1), np.uint8),
                                                  np.zeros((0, 1), np.int32), ports[1].station, ports[1].orientation, ports[1].user, False, {},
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
                r["fd"].astype(np.float64), r["types"], r["objects"].astype(np.int32), ports[n].station, ports[n].orientation, ports[n].user, False, verts,
                r["chain"]))
        if link["present"] and "p2_link" in pv:              # the diffuse pass: the preview's strongest paths, if the user has not left since
            rows = np.flatnonzero(pv["p2_link"] == lid)
            if len(rows):
                parts.append(engine.PassPaths(
                    2, pv["p2_a"][rows], pv["p2_tau"][rows].astype(np.float64), pv["p2_k_t"][rows].astype(np.float64),
                    pv["p2_k_r"][rows].astype(np.float64), np.full(len(rows), np.nan), pv["p2_types"][rows],
                    pv["p2_objects"][rows].astype(np.int32), ports[2].station, ports[2].orientation, ports[2].user, True, self._points(pv, 2, rows),
                    pv["p2_chain"][rows]))
        return engine.assemble(info, link, parts, tick)

    def link_track(self, info: TrackInfo, link: dict, tick: int, lp: engine.LinkPaths) -> dict:
        """What a tracked response adds: the world at the tick and where the geometry and the diffuse paths come from."""
        ptick = info.preview_tick(tick)
        pv = self.preview_file(info, link["station"], ptick)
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
        """The bodies and the users that are in the scene at a tick."""
        w, u = info.world(), info.world().users(tick)
        out = {"tick": tick, "agents": {"id": [], "x": [], "y": [], "z": [], "yaw": []},
               "ues": {"id": u.ids, "pos": np.round(u.position, 3).tolist(), "ort": np.round(u.orientation, 4).tolist()}}
        if w.bodies:
            p = w.bodies.pose(tick)
            here = np.flatnonzero(p.present)
            out["agents"] = {"id": [w.agents[k]["id"] for k in here], "x": np.round(p.position[here, 0], 3).tolist(),
                             "y": np.round(p.position[here, 1], 3).tolist(), "z": np.round(p.position[here, 2], 3).tolist(), "yaw": np.round(p.yaw[here], 4).tolist()}
        return out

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
        own, stations = np.degrees(np.asarray(info.stations[link["station"]]["orientation"], float)), s.get("stations") or {}
        bs = (stations[link["station"]] or {}) if link["station"] in stations else s["bs"]          # one of its own takes nothing from bs
        turned = bs.get("orientation_deg")
        if (not same(bs, sy["panel"]) or not same(s["ue"], sy["ue"]) or s["ue"].get("orientation_deg") is not None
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
        kind snr: the SNR of the Metrics card (engine.compute_link with `settings`), every TrackInfo.snr_every solutions; for the run's own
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
        every = info.snr_every if kind == "snr" else 1
        self.step = every * info.us / 1000                             # ms between samples
        self.T = (info.steps - 1) // every + 1                         # samples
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
        if kept is not None and abs(kept[1] - self.step) < 1e-6 and len(kept[0]) == self.T:
            s, sy = engine.merge(engine.DEFAULTS, self.settings or {}), info.system()
            n = s["noise"]
            self.arrays["snr"][:] = info.lib.module("metrics").snr_db(kept[0].astype(float) - 10 * math.log10(32), n["p_tot_dbm"], n["noise_dbm_hz"],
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
