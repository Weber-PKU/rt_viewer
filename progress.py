"""Simulations under way in the folders this viewer opens, from what the engine writes beside them: progress.json, replaced at
every summary, and summary.log, one line per summary ("What a running simulation tells others" in the engine's manual,
https://github.com/Weber-PKU/sionna-rt-weber/blob/weber/main/doc/source/simulation/developing.md).
The viewer sees them when it runs beside the simulation, or when the folder is on a shared disk. It only reads.
"""
from __future__ import annotations

import json
import time
from pathlib import Path

LOG_LINES = 6                                            # newest lines of summary.log that are sent
DONE_FOR_S = 48 * 3600                                   # a finished run stays in the list for this long
FIELDS = ("state", "stage", "done_ms", "total_ms", "elapsed_s", "left_s", "bytes", "warnings", "updated", "sessions")


def runs(store) -> list[dict]:
    """The runs under way and those that ended lately, newest first."""
    out = []
    for root in store.roots:
        for status in Path(root).glob("*/STATUS"):
            item = _run(status)
            if item:
                item["project"] = next((p.key for p in store.snapshot()[0] if p.path == status.parent), None)
                out.append(item)
    return sorted(out, key=lambda x: x.pop("changed"), reverse=True)


def _run(status: Path) -> dict | None:
    folder = status.parent
    try:
        line, changed = status.read_text(encoding="utf-8").strip(), status.stat().st_mtime
    except OSError:
        return None
    word = line.split(" ")[0]
    if word == "DONE" and time.time() - changed > DONE_FOR_S:
        return None
    file = next(iter(folder.glob("runs/*/*/progress.json")), None)
    told = _json(file) if file else {}
    item = {"name": folder.name, "path": str(folder), "status": line, **{k: told.get(k) for k in FIELDS}, "log": _tail(file.with_name("summary.log")) if file else []}
    # STATUS is written by what drives the run and is right when the run itself can no longer say so
    if word in ("DONE", "FAILED"):
        item["state"] = word.lower()
    item["state"] = item["state"] or word.lower()
    item["changed"] = max(changed, file.stat().st_mtime if file else 0)
    return item


def _json(f: Path) -> dict:
    try:
        return json.loads(f.read_text(encoding="utf-8"))
    except (OSError, ValueError):                         # being replaced
        return {}


def _tail(f: Path) -> list[str]:
    try:
        with open(f, "rb") as h:
            h.seek(max(0, f.stat().st_size - 4096))
            return h.read().decode("utf-8", "replace").splitlines()[-LOG_LINES:]
    except OSError:
        return []
