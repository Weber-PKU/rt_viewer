"""Projects of the RT viewer: a folder holding a `.rtviewer` manifest (PROJECT_FORMAT.md).

The manifest names the folders that hold the runs, the run formats they follow and the rtlib folder that reads them.
Each project's rtlib is imported under a private module name, so projects that pin different rtlib versions can be
open at the same time without mixing their own modules. Their dependencies (Sionna, mitsuba, torch, eiwmac) are the
viewer's environment and are shared.

Trust. Opening a project imports and runs its rtlib with the viewer's permissions. The server therefore opens
projects only on request of the local page or the command line, and an rtlib outside the project folder only when
the project is given on the command line (server.py --project).
"""
from __future__ import annotations

import hashlib
import importlib
import importlib.metadata
import importlib.util
import json
import os
import re
import subprocess
import sys
import threading
from dataclasses import dataclass, field
from pathlib import Path

MANIFEST = ".rtviewer"
MANIFEST_VERSION = 1
SUPPORTED_FORMATS = {"campus_rt.rt_run/1", "campus_rt.rt_run/2",    # run formats this viewer reads (engine.Run); /2 adds
                     "campus_rt.rt_run/4", "campus_rt.rt_run/5"}    # the transmission pass raw/<bs>_pass3; /4 and /5
                                                                    # are tracked worlds (track.py), /5 at any time step
HERE = Path(__file__).resolve().parent
VERSION = (HERE / "VERSION").read_text(encoding="utf-8").strip()       # of the code this process runs
RECENT = Path.home() / ".rtviewer" / "recent.json"
# What the viewer takes from a project's rtlib (PROJECT_FORMAT.md, "The rtlib interface")
REQUIRED = {"devices": ["ArraySpec"], "rawpaths": ["RawPaths"],
            "synth": ["port_weights", "element_positions", "synthesize"],
            "metrics": ["propagation_metrics", "panel_metrics", "snr_db"]}
DEPENDENCIES = ("sionna-rt", "mitsuba", "drjit", "torch", "numpy")

_LOCK = threading.RLock()                             # library imports and the recent-projects file


class ProjectError(Exception):
    pass


def environment() -> dict:
    """Versions of what every rtlib depends on, in this viewer's Python."""
    out = {}
    for d in DEPENDENCIES:
        try:
            out[d] = importlib.metadata.version(d)
        except importlib.metadata.PackageNotFoundError:
            out[d] = None
    return out


@dataclass
class Lib:
    """The rtlib of one project, imported under a private name."""
    path: Path                     # the rtlib package folder
    name: str                      # private module name
    devices: object
    rawpaths: object
    synth: object
    metrics: object
    version: str | None = None
    commit: str | None = None

    @property
    def ArraySpec(self):
        return self.devices.ArraySpec

    @property
    def RawPaths(self):
        return self.rawpaths.RawPaths

    def describe(self) -> dict:
        return {"path": str(self.path), "version": self.version, "commit": self.commit, "environment": environment()}


_LIBS: dict[str, Lib] = {}


def load_rtlib(folder: Path) -> Lib:
    """The reader of a project: <folder>/rtlib, or folder itself if it is the package."""
    folder = Path(folder).resolve()
    return load_reader(folder if (folder / "__init__.py").exists() and folder.name == "rtlib" else folder / "rtlib")


def load_reader(pkg: Path) -> Lib:
    """Import a reader package (a project's rtlib, or the engine's sim/data, which it is a copy of) under a private name;
    cached per path. Checks that it offers what the viewer uses (REQUIRED)."""
    pkg = Path(pkg).resolve()
    if not (pkg / "__init__.py").exists():
        raise ProjectError(f"no reader package at {pkg}")
    key = str(pkg)
    with _LOCK:
        if key in _LIBS:
            return _LIBS[key]
        name = "rtlib_" + hashlib.sha1(key.encode()).hexdigest()[:10]
        try:
            spec = importlib.util.spec_from_file_location(name, pkg / "__init__.py", submodule_search_locations=[str(pkg)])
            mod = importlib.util.module_from_spec(spec)
            sys.modules[name] = mod
            spec.loader.exec_module(mod)
            sub = {m: importlib.import_module(f"{name}.{m}") for m in REQUIRED}
        except Exception as e:  # noqa: BLE001
            for m in [m for m in sys.modules if m == name or m.startswith(name + ".")]:
                sys.modules.pop(m, None)
            raise ProjectError(f"cannot import rtlib at {pkg}: {e!r} (imports inside rtlib must be relative)") from e
        missing = [f"{m}.{a}" for m, attrs in REQUIRED.items() for a in attrs if not hasattr(sub[m], a)]
        if not hasattr(getattr(sub["rawpaths"], "RawPaths", None), "load"):
            missing.append("rawpaths.RawPaths.load")
        if missing:
            for m in [m for m in sys.modules if m == name or m.startswith(name + ".")]:
                sys.modules.pop(m, None)
            raise ProjectError(f"rtlib at {pkg} lacks {', '.join(missing)}")
        commit = None
        try:
            commit = subprocess.run(["git", "-C", str(pkg), "log", "-1", "--format=%h", "--", "."], capture_output=True,
                                    text=True, timeout=5).stdout.strip() or None
        except Exception:  # noqa: BLE001
            pass
        lib = Lib(pkg, name, sub["devices"], sub["rawpaths"], sub["synth"], sub["metrics"],
                  getattr(mod, "__version__", None), commit)
        _LIBS[key] = lib
        return lib


def _slug(s: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]+", "-", s).strip("-") or "project"


@dataclass
class Project:
    path: Path                     # the project folder
    manifest: dict
    key: str
    lib: Lib | None = None
    error: str | None = None
    runs: dict = field(default_factory=dict)
    skipped: list = field(default_factory=list)   # run folders not listed, with the reason

    @property
    def name(self) -> str:
        return self.manifest.get("name") or self.path.name

    def run_roots(self) -> list[Path]:
        return [(self.path / r).resolve() for r in self.manifest.get("runs", ["."])]

    @property
    def kind(self) -> str:
        """"tracked", "static" or, for a site folder that holds both, "mixed"."""
        kinds = {"tracked" if getattr(r, "kind", None) == "track" else "static" for r in self.runs.values()}
        return self.manifest.get("kind") or (kinds.pop() if len(kinds) == 1 else "mixed" if kinds else "empty")

    def summary(self) -> dict:
        fm = self.manifest.get("formats", {})
        return {"key": self.key, "name": self.name, "kind": self.kind, "path": str(self.path), "description": self.manifest.get("description", ""),
                "maintainer": self.manifest.get("maintainer"), "formats": fm,
                "supported": [f for f in fm if f in SUPPORTED_FORMATS], "runs": len(self.runs),
                "default_run": self.manifest.get("default_run"), "library": self.lib.describe() if self.lib else None,
                "skipped": self.skipped, "error": self.error}


def read_manifest(folder: Path) -> dict:
    f = Path(folder) / MANIFEST
    if not Path(folder).is_dir():
        raise ProjectError(f"{folder} is not a folder")
    if not f.exists():
        raise ProjectError(f"{folder} has no {MANIFEST} file")
    try:
        m = json.loads(f.read_text(encoding="utf-8"))
    except json.JSONDecodeError as e:
        raise ProjectError(f"{f}: not valid JSON ({e})") from e
    if not isinstance(m, dict):
        raise ProjectError(f"{f}: the manifest must be a JSON object")
    if m.get("rtviewer") != MANIFEST_VERSION:
        raise ProjectError(f"{f}: manifest version {m.get('rtviewer')!r}, this viewer reads version {MANIFEST_VERSION}")
    for k in ("runs", "library"):
        if k not in m:
            raise ProjectError(f"{f}: missing field {k!r}")
    if not isinstance(m["runs"], list) or not m["runs"] or not all(isinstance(r, str) and r for r in m["runs"]):
        raise ProjectError(f"{f}: runs must be a non-empty list of folder names")
    if not isinstance(m["library"], dict) or not isinstance(m["library"].get("rtlib"), str):
        raise ProjectError(f"{f}: library.rtlib (the folder holding rtlib, a string) is required")
    for k in ("name", "description", "maintainer", "default_run"):
        if k in m and m[k] is not None and not isinstance(m[k], str):
            raise ProjectError(f"{f}: {k} must be a string")
    if "formats" in m and (not isinstance(m["formats"], dict) or not all(isinstance(v, str) for v in m["formats"].values())):
        raise ProjectError(f"{f}: formats must map format ids to document paths")
    return m


def open_project(folder: Path, taken: set[str], allow_outside_lib: bool = False) -> Project:
    """Read the manifest and import the project's rtlib (errors raise ProjectError). The key is the manifest name,
    with a suffix from the folder path when another open project has that name (stable over sessions)."""
    folder = Path(folder).resolve()
    m = read_manifest(folder)
    base = _slug(m.get("name") or folder.name)
    key = base if base not in taken else f"{base}-{hashlib.sha1(str(folder).encode()).hexdigest()[:6]}"
    if key in taken:
        raise ProjectError(f"a project with key {key!r} is already open")
    lib_dir = (folder / m["library"]["rtlib"]).resolve()
    if not allow_outside_lib and lib_dir != folder and folder not in lib_dir.parents:
        raise ProjectError(f"library.rtlib {lib_dir} lies outside the project folder; open this project with "
                           f"server.py --project {folder} to trust it")
    p = Project(folder, m, key)
    p.lib = load_rtlib(lib_dir)
    return p


def recent() -> list[str]:
    try:
        return [p for p in json.loads(RECENT.read_text(encoding="utf-8")) if isinstance(p, str)]
    except Exception:  # noqa: BLE001
        return []


def _write_recent(items: list[str]) -> None:
    RECENT.parent.mkdir(parents=True, exist_ok=True)
    tmp = RECENT.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp")
    tmp.write_text(json.dumps(items[:12], indent=1), encoding="utf-8")
    os.replace(tmp, RECENT)


def remember(folder: Path) -> None:
    """Put a folder first in the recent list."""
    folder = str(Path(folder).resolve())
    with _LOCK:
        _write_recent([folder] + [p for p in recent() if p != folder])


def remember_all(folders: list) -> None:
    """Put these folders first, in this order (the projects opened at start keep their order across sessions)."""
    fs = [str(Path(f).resolve()) for f in folders]
    with _LOCK:
        _write_recent(fs + [p for p in recent() if p not in fs])


def forget(folder: Path) -> None:
    folder = str(Path(folder).resolve())
    with _LOCK:
        _write_recent([p for p in recent() if p != folder])
