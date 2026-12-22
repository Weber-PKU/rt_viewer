"""Projects of the RT viewer: a folder holding a `.rtviewer` manifest (docs/PROJECT_FORMAT.md), which names the folders that hold
its runs. The runs are read with the engine's reader (reader.py). Nothing in a project is executed.
"""
from __future__ import annotations

import hashlib
import importlib.metadata
import json
import os
import re
import threading
from dataclasses import dataclass, field
from pathlib import Path

MANIFEST = ".rtviewer"
MANIFEST_VERSION = 1
HERE = Path(__file__).resolve().parent
VERSION = (HERE / "VERSION").read_text(encoding="utf-8").strip()       # of the code this process runs
SETTINGS = Path(os.environ.get("RTV_SETTINGS") or Path.home() / ".rtviewer")       # what this viewer remembers from one session to the next
RECENT = SETTINGS / "recent.json"
DEPENDENCIES = ("sionna-rt", "mitsuba", "drjit", "torch", "numpy")

_LOCK = threading.RLock()                             # the recent-projects file


class ProjectError(Exception):
    pass


def environment() -> dict:
    """Versions of what the viewer computes with, in its Python."""
    out = {}
    for d in DEPENDENCIES:
        try:
            out[d] = importlib.metadata.version(d)
        except importlib.metadata.PackageNotFoundError:
            out[d] = None
    return out


def _slug(s: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]+", "-", s).strip("-") or "project"


@dataclass
class Project:
    path: Path                     # the project folder
    manifest: dict
    key: str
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
        kinds = {"tracked" if r.moving else "static" for r in self.runs.values()}
        return self.manifest.get("kind") or (kinds.pop() if len(kinds) == 1 else "mixed" if kinds else "empty")

    def summary(self) -> dict:
        return {"key": self.key, "name": self.name, "kind": self.kind, "path": str(self.path), "description": self.manifest.get("description", ""),
                "maintainer": self.manifest.get("maintainer"), "runs": len(self.runs), "default_run": self.manifest.get("default_run"),
                "skipped": self.skipped}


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
    if "runs" not in m:
        raise ProjectError(f"{f}: missing field 'runs'")
    if not isinstance(m["runs"], list) or not m["runs"] or not all(isinstance(r, str) and r for r in m["runs"]):
        raise ProjectError(f"{f}: runs must be a non-empty list of folder names")
    for k in ("name", "description", "maintainer", "default_run"):
        if k in m and m[k] is not None and not isinstance(m[k], str):
            raise ProjectError(f"{f}: {k} must be a string")
    return m


def open_project(folder: Path, taken: set[str]) -> Project:
    """The project in a folder, from its manifest (errors raise ProjectError). The key is the manifest name, with a suffix from
    the folder path when another open project has that name (stable over sessions)."""
    folder = Path(folder).resolve()
    m = read_manifest(folder)
    base = _slug(m.get("name") or folder.name)
    key = base if base not in taken else f"{base}-{hashlib.sha1(str(folder).encode()).hexdigest()[:6]}"
    if key in taken:
        raise ProjectError(f"a project with key {key!r} is already open")
    return Project(folder, m, key)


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
