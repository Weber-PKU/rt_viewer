"""The reader of runs: the data package of the simulation engine (sim/data), with which this viewer reads every run.

A packed project carries a copy of it as rtlib/, for Python on any computer. The viewer leaves that copy alone and runs no
code from a project, so looking at somebody else's project needs no trust in it. The reader comes from the engine beside the
viewer (RTV_ENGINE), which also makes simulations and exports (tools.py). It is imported by its folder and under a name of
its own: it needs no Sionna RT, and an installed one stays out of it.
"""
from __future__ import annotations

import hashlib
import importlib
import importlib.util
import os
import subprocess
import sys
import threading
from dataclasses import dataclass
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPOSITORY = "github.com/Weber-PKU/sionna-rt-weber"
FOLDERS = ("sionna_rt_weber", "sionna-rt-weber")               # next to this folder: our name, and the name `git clone` gives
NEEDS = 10                                                     # INTERFACE of sim/data/exportspec.py this viewer was written for
_LOCK = threading.RLock()
_LOADED: dict[Path, "Reader"] = {}


class DataError(RuntimeError):
    """Files are inconsistent or not read by this viewer, or the engine that reads them is missing (HTTP 422)."""


def _find() -> Path:
    if os.environ.get("RTV_ENGINE"):
        return Path(os.environ["RTV_ENGINE"])
    found = [p for f in FOLDERS if (p := HERE.parent / f / "src/sionna/rt/sim").is_dir()]
    return (found or [HERE.parent / FOLDERS[0] / "src/sionna/rt/sim"])[0]


SIM = _find()                                                  # the engine: sim/cli.py and sim/data/


@dataclass(frozen=True)
class Reader:
    """The package as this viewer uses it."""
    path: Path
    name: str                      # the private name it is imported under
    commit: str | None

    def module(self, name: str):
        return importlib.import_module(f"{self.name}.{name}")

    def open(self, folder: Path):
        """The run in a folder (sim/data/run.py, StillRun or MovingRun)."""
        return self.module("run").Run.open(folder)

    @property
    def ArraySpec(self):
        return self.module("devices").ArraySpec

    @property
    def formats(self) -> tuple[str, str]:
        """The format of a still run and that of a moving run."""
        f = self.module("formats")
        return f.STILL, f.MOVING


def load() -> Reader:
    """The engine's reader. DataError, with what to do, when there is no engine or an older one."""
    folder = (SIM / "data").resolve()
    with _LOCK:
        if folder not in _LOADED:
            _LOADED[folder] = _import(folder)
        reader = _LOADED[folder]
    have = getattr(reader.module("exportspec"), "INTERFACE", 1)
    if have < NEEDS:
        raise DataError(f"the engine at {SIM} is older than this viewer needs (interface {have}, needed {NEEDS}): update sionna-rt-weber")
    return reader


def _import(folder: Path) -> Reader:
    if not (folder / "__init__.py").exists():
        raise DataError(f"this viewer reads runs with the simulation engine, and there is none at {SIM}: clone {REPOSITORY} next to "
                        "this viewer, or set RTV_ENGINE to its folder src/sionna/rt/sim")
    name = "rt_reader_" + hashlib.sha1(str(folder).encode()).hexdigest()[:10]
    spec = importlib.util.spec_from_file_location(name, folder / "__init__.py", submodule_search_locations=[str(folder)])
    module = sys.modules[name] = importlib.util.module_from_spec(spec)
    try:
        spec.loader.exec_module(module)
        for part in ("antenna", "channel", "devices", "exportlock", "exportspec", "formats", "metrics", "presets", "rawpaths", "run", "synth", "users"):
            importlib.import_module(f"{name}.{part}")
    except Exception as e:  # noqa: BLE001 -- whatever is wrong with it, it is not the engine this viewer needs
        for m in [m for m in sys.modules if m == name or m.startswith(name + ".")]:
            sys.modules.pop(m)
        raise DataError(f"the engine at {SIM} cannot be used, or is older than this viewer needs: update sionna-rt-weber ({e!r})") from e
    return Reader(folder, name, _commit(folder))


def _commit(folder: Path) -> str | None:
    try:
        return subprocess.run(["git", "-C", str(folder), "log", "-1", "--format=%h", "--", "."], capture_output=True, text=True,
                              timeout=5).stdout.strip() or None
    except (OSError, subprocess.TimeoutExpired):
        return None
