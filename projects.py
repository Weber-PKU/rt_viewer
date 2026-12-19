"""Projects of the RT viewer: a folder holding a `.rtviewer` manifest (PROJECT_FORMAT.md).

The manifest names the folders that hold the runs, the run formats they follow and the rtlib folder that reads them.
Each project's rtlib is imported under a private module name, so projects that pin different rtlib versions can be
open at the same time without mixing their physics.
"""
from __future__ import annotations

import hashlib
import importlib
import importlib.util
import json
import re
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

MANIFEST = ".rtviewer"
MANIFEST_VERSION = 1
SUPPORTED_FORMATS = {"campus_rt.rt_run/1"}           # run formats this viewer reads (engine.Run)
RECENT = Path.home() / ".rtviewer" / "recent.json"


class ProjectError(Exception):
    pass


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
        return {"path": str(self.path), "version": self.version, "commit": self.commit}


_LIBS: dict[str, Lib] = {}


def load_rtlib(folder: Path) -> Lib:
    """Import <folder>/rtlib (or folder itself if it is the package) under a private name; cached per path."""
    folder = Path(folder).resolve()
    pkg = folder if (folder / "__init__.py").exists() and folder.name == "rtlib" else folder / "rtlib"
    if not (pkg / "__init__.py").exists():
        raise ProjectError(f"no rtlib package at {pkg}")
    key = str(pkg)
    if key in _LIBS:
        return _LIBS[key]
    name = "rtlib_" + hashlib.sha1(key.encode()).hexdigest()[:10]
    spec = importlib.util.spec_from_file_location(name, pkg / "__init__.py", submodule_search_locations=[str(pkg)])
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    sub = {m: importlib.import_module(f"{name}.{m}") for m in ("devices", "rawpaths", "synth", "metrics")}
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

    @property
    def name(self) -> str:
        return self.manifest.get("name") or self.path.name

    def run_roots(self) -> list[Path]:
        return [(self.path / r).resolve() for r in self.manifest.get("runs", ["."])]

    def summary(self) -> dict:
        fm = self.manifest.get("formats", {})
        return {"key": self.key, "name": self.name, "path": str(self.path), "description": self.manifest.get("description", ""),
                "maintainer": self.manifest.get("maintainer"), "formats": fm,
                "supported": [f for f in fm if f in SUPPORTED_FORMATS], "runs": len(self.runs),
                "default_run": self.manifest.get("default_run"), "library": self.lib.describe() if self.lib else None,
                "error": self.error}


def read_manifest(folder: Path) -> dict:
    f = Path(folder) / MANIFEST
    if not f.exists():
        raise ProjectError(f"{folder} has no {MANIFEST} file")
    try:
        m = json.loads(f.read_text(encoding="utf-8"))
    except json.JSONDecodeError as e:
        raise ProjectError(f"{f}: not valid JSON ({e})") from e
    if m.get("rtviewer") != MANIFEST_VERSION:
        raise ProjectError(f"{f}: manifest version {m.get('rtviewer')!r}, this viewer reads version {MANIFEST_VERSION}")
    for k in ("runs", "library"):
        if k not in m:
            raise ProjectError(f"{f}: missing field {k!r}")
    if "rtlib" not in m["library"]:
        raise ProjectError(f"{f}: library.rtlib (the folder holding rtlib) is required")
    return m


def open_project(folder: Path, taken: set[str]) -> Project:
    """Read the manifest and import the project's rtlib (errors raise ProjectError)."""
    folder = Path(folder).resolve()
    m = read_manifest(folder)
    key = base = _slug(m.get("name") or folder.name)
    i = 2
    while key in taken:
        key, i = f"{base}-{i}", i + 1
    p = Project(folder, m, key)
    p.lib = load_rtlib((folder / m["library"]["rtlib"]).resolve())
    return p


def recent() -> list[str]:
    try:
        return [p for p in json.loads(RECENT.read_text(encoding="utf-8")) if isinstance(p, str)]
    except Exception:  # noqa: BLE001
        return []


def remember(folder: Path) -> None:
    folder = str(Path(folder).resolve())
    items = [folder] + [p for p in recent() if p != folder]
    RECENT.parent.mkdir(parents=True, exist_ok=True)
    RECENT.write_text(json.dumps(items[:12], indent=1), encoding="utf-8")


def forget(folder: Path) -> None:
    folder = str(Path(folder).resolve())
    items = [p for p in recent() if p != folder]
    RECENT.parent.mkdir(parents=True, exist_ok=True)
    RECENT.write_text(json.dumps(items, indent=1), encoding="utf-8")
