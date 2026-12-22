"""Simulations under way, and those that ended lately, in the folders this viewer opens. How a run stands is the engine's to say: its
doctor (tools.judge) looks at a project and tells in one word whether all is well, why, and what to do.

The viewer sees runs when it is beside the simulation, or when the folder is on a shared disk. It only reads.
"""
from __future__ import annotations

import time
from pathlib import Path

import engine
import tools

DONE_FOR_S = 48 * 3600                                   # a finished run stays in the list for this long
_JUDGED: dict[Path, tuple[float, dict]] = {}             # finished projects do not change: (time they were done, verdict)


def runs(store) -> list[dict]:
    """[{name, path, project: its key if it is open}], the one that changed last first."""
    opened, found = {p.path: p.key for p in store.snapshot()[0]}, []
    for folder in {f for root in store.roots for f in _simulated(Path(root))}:
        done, changed = _is_done(folder)
        if not done or time.time() - changed < DONE_FOR_S:
            found.append((changed, {"name": folder.name, "path": str(folder), "project": opened.get(folder)}))
    return [item for _, item in sorted(found, key=lambda x: -x[0])]


def judge(store, path: str) -> dict:
    """The doctor's verdict on one of these projects."""
    folder = next((Path(r["path"]) for r in runs(store) if r["path"] == path), None)
    if folder is None:
        raise engine.NotFound("no such run in the folders this viewer opens")
    done, changed = _is_done(folder)
    if done and _JUDGED.get(folder, (None,))[0] == changed:
        return _JUDGED[folder][1]
    said = tools.judge(folder)
    if done:
        _JUDGED[folder] = (changed, said)
    return said


def _simulated(root: Path) -> list[Path]:
    """Projects made by scripts/pipeline.sh, which writes STATUS, or by `sim run` alone, which writes progress.json."""
    return [*(f.parent for f in root.glob("*/STATUS")), *(f.parents[3] for f in root.glob("*/runs/*/*/progress.json"))]


def _is_done(folder: Path) -> tuple[bool, float]:
    """Whether nothing more happens to a project, and since when it stands as it does. Packing is the last step of `sim run` alone."""
    status, packed = folder / "STATUS", folder / ".rtviewer"
    try:
        return (status.read_text(encoding="utf-8").startswith("DONE"), status.stat().st_mtime) if status.exists() else (packed.exists(), (packed if packed.exists() else folder).stat().st_mtime)
    except OSError:                                       # being replaced
        return False, time.time()
