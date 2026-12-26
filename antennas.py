"""The antenna designer: the engine's presets, and the antennas that the user keeps under a name.

What an antenna is, which presets there are and what may be asked for is the engine's (sim/data/antenna.py, presets.py). The user's
own antennas are kept with the other things this viewer remembers (projects.SETTINGS), so they serve every project. One that is
a preset with its settings is kept as such and made anew for the carrier of the run; one whose elements were changed keeps its
places in metres.
"""
from __future__ import annotations

import json
import os
import threading
import time
import unicodedata

import engine
import projects
import reader
from engine import BadRequest

OWN = projects.SETTINGS / "antennas.json"
MOST, LONGEST = 200, 60                                # own antennas, and letters of a name
_LOCK = threading.RLock()


def offered() -> dict:
    """The presets with their settings, the kinds of elements in words, and the user's own antennas."""
    p = reader.load().module("presets")
    return {"presets": p.PRESETS, "patterns": p.PATTERN_INFO, "polarizations": p.POLARIZATION_INFO,
            "most_elements": reader.load().module("antenna").MOST_ELEMENTS, "own": own()}


def build(b: dict) -> dict:
    """{antenna, outline} of a preset: body {preset, params, carrier_hz}."""
    params = b.get("params") or {}
    if not isinstance(params, dict):
        raise BadRequest("params must be an object")
    return _engine("presets", lambda p: p.build(str(b.get("preset")), params, _carrier(b)))


def own() -> list:
    try:
        with _LOCK:                                    # Windows does not replace a file that is being read
            return _read()
    except BadRequest:                                 # said when something is to be written
        return []


def save(b: dict) -> list:
    """Keep an antenna: body {name, for: "station" or "user", carrier_hz} with {preset, params} or {antenna, outline}; `replace` to write over
    one of that name. Returns all own antennas."""
    name = _name(b.get("name"))
    kept = {"name": name, "for": b.get("for") if b.get("for") in ("station", "user") else "station", "saved": time.strftime("%Y-%m-%d %H:%M")}
    if b.get("preset") is not None:
        antenna = build(b)["antenna"]
        kept.update(preset=str(b["preset"]), params=b.get("params") or {})
    else:
        antenna = b.get("antenna")
        if not isinstance(antenna, dict):
            raise BadRequest("antenna must be an object")
        antenna = {k: v for k, v in antenna.items() if v is not None}
        _engine("exportspec", lambda x: x.check_antenna(antenna, _carrier(b)))                  # refuses what a request would
        engine._angles(antenna.get("orientation_deg"), "antenna.orientation_deg")
        kept.update(antenna=antenna, outline=_outline(b.get("outline")))
    kept["elements"] = len(_engine("presets", lambda p: p.as_elements(antenna, _carrier(b)))["elements"])
    with _LOCK:
        rows = _read()
        if any(r["name"] == name for r in rows) and not b.get("replace"):
            raise BadRequest(f"there is an antenna {name!r} already")
        rows = [r for r in rows if r["name"] != name] + [kept]
        if len(rows) > MOST:
            raise BadRequest(f"{MOST} antennas are kept at most: delete some")
        return _write(rows)


def rename(b: dict) -> list:
    """Body {name, to}."""
    to = _name(b.get("to"))
    with _LOCK:
        rows = _read()
        one = _find(rows, b.get("name"))
        if to != one["name"] and any(r["name"] == to for r in rows):
            raise BadRequest(f"there is an antenna {to!r} already")
        one["name"] = to
        return _write(rows)


def delete(b: dict) -> list:
    """Body {name}."""
    with _LOCK:
        rows = _read()
        one = _find(rows, b.get("name"))
        return _write([r for r in rows if r is not one])


# ----------------------------------------------------------------------------------------------- the file
def _read() -> list:
    try:
        rows = json.loads(OWN.read_text(encoding="utf-8"))
        if not isinstance(rows, list) or not all(isinstance(r, dict) and isinstance(r.get("name"), str) for r in rows):
            raise ValueError("not a list of antennas")
        return rows
    except FileNotFoundError:
        return []
    except (OSError, ValueError) as e:                 # what cannot be read must not be written over
        raise BadRequest(f"{OWN} cannot be read ({e}): repair it or move it away") from None


def _write(rows: list) -> list:
    rows = sorted(rows, key=lambda r: r["name"].lower())
    OWN.parent.mkdir(parents=True, exist_ok=True)
    new = OWN.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp")
    new.write_text(json.dumps(rows, indent=1), encoding="utf-8")
    os.replace(new, OWN)
    return rows


# ----------------------------------------------------------------------------------------------- what a body may hold
def _engine(module: str, ask):
    try:
        return ask(reader.load().module(module))
    except (ValueError, TypeError, KeyError) as e:
        raise BadRequest(str(e)) from None


def _carrier(b: dict) -> float:
    return engine._num(b.get("carrier_hz"), "carrier_hz", 1e8, 1e12)


def _name(v) -> str:
    v = " ".join(v.split()) if isinstance(v, str) else ""
    if not 0 < len(v) <= LONGEST:
        raise BadRequest(f"a name needs 1 to {LONGEST} letters")
    if any(unicodedata.category(c) == "Cc" for c in v):
        raise BadRequest("a name holds no control characters")
    return v


def _find(rows: list, name) -> dict:
    for r in rows:
        if r["name"] == name:
            return r
    raise engine.NotFound(f"there is no antenna {name!r}")


def _outline(boxes) -> list | None:
    if boxes is None:
        return None
    good = isinstance(boxes, list) and len(boxes) <= 256 and all(isinstance(x, dict) for x in boxes)
    if not good:
        raise BadRequest("outline must be a list of boxes")
    three = lambda v, what: [engine._num(x, what, -1e4, 1e4) for x in v] if isinstance(v, list) and len(v) == 3 else engine._num(None, what)
    out = [{"center": three(x.get("center"), "outline[].center"), "size": three(x.get("size"), "outline[].size")} for x in boxes]
    if any(min(x["size"]) < 0 or max(x["size"]) == 0 for x in out):
        raise BadRequest("outline[].size must be three lengths, none negative and not all 0")
    return out
