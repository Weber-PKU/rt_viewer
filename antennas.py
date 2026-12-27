"""The antenna designer: the engine's presets, and the antennas that the user keeps under a name.

What an antenna is, which presets there are and what may be asked for is the engine's (sim/data/antenna.py, presets.py). The user's
own antennas are kept under a name (kept.py), so they serve every project. One that is a preset with its settings is kept as such and made anew for
the carrier of the run; one whose elements were changed keeps its places in metres. What an array leaves out is the run's, and the page fills it in
when the antenna is chosen. Every kept antenna is checked by the engine (exportspec.check_antenna).
"""
from __future__ import annotations

import time

import engine
import kept
import projects
import reader
from engine import BadRequest

OWN = projects.SETTINGS / "antennas.json"
TRIED_AT_HZ = 3.5e9                                    # what is kept is tried at this carrier; the run's own may still refuse it, which the page says then


def offered() -> dict:
    """The presets with their settings, the kinds of elements in words, and the user's own antennas as own() has them."""
    p = reader.load().module("presets")
    return {"presets": p.PRESETS, "patterns": p.PATTERN_INFO, "polarizations": p.POLARIZATION_INFO,
            "most_elements": reader.load().module("antenna").MOST_ELEMENTS, **own()}


def build(b: dict) -> dict:
    """{antenna, outline} of a preset: body {preset, params, carrier_hz}."""
    params = b.get("params") or {}
    if not isinstance(params, dict):
        raise BadRequest("params must be an object")
    return _engine("presets", lambda p: p.build(str(b.get("preset")), params, _carrier(b)))


def own() -> dict:
    """{own: [{name, rev, for, saved} with {preset, params} or {antenna, outline}, or {name, rev, problem}], at}, as Kept.own()."""
    return ANTENNAS.own()


def save(b: dict) -> dict:
    """Keep an antenna: body {name, for: "station" or "user", carrier_hz} with {preset, params} or {antenna, outline}; `replace`: true to write over
    one of that name. Returns own() and `item`, {name, rev} of the antenna."""
    carrier = _carrier(b)
    row = {"for": b.get("for") if b.get("for") in ("station", "user") else "station", "saved": time.strftime("%Y-%m-%d %H:%M")}
    if b.get("preset") is not None:
        build(b)
        row.update(preset=str(b["preset"]), params=b.get("params") or {})
    else:
        row.update(_antenna(b.get("antenna"), b.get("outline"), carrier))
    return ANTENNAS.save(b.get("name"), row, b.get("replace"))


def rename(b: dict) -> dict:
    return ANTENNAS.rename(b)


def delete(b: dict) -> dict:
    return ANTENNAS.delete(b)


def _usable(row: dict) -> dict:
    """What the page needs of a kept antenna."""
    about = {"for": row.get("for") if row.get("for") in ("station", "user") else "station", "saved": str(row.get("saved") or "")}
    if row.get("preset") is None:
        if row.get("antenna") is None:
            raise BadRequest("it holds no antenna")
        return {**about, **_antenna(row.get("antenna"), row.get("outline"), TRIED_AT_HZ)}
    build({**row, "carrier_hz": TRIED_AT_HZ})
    return {**about, "preset": row["preset"], "params": row.get("params") or {}}


ANTENNAS = kept.Kept(lambda: OWN, "antenna", _usable)


# ----------------------------------------------------------------------------------------------- what a body may hold
def _engine(module: str, ask):
    try:
        return ask(reader.load().module(module))
    except (ValueError, TypeError, KeyError, OverflowError) as e:
        raise BadRequest(str(e)) from None


def _carrier(b: dict) -> float:
    return engine._num(b.get("carrier_hz"), "carrier_hz", 1e8, 1e12)


def _antenna(antenna, outline, carrier_hz: float) -> dict:
    """{antenna, outline} as they are kept: what the engine makes of them, without empty fields."""
    if not isinstance(antenna, dict):
        raise BadRequest("antenna must be an object")
    if antenna.get("orientation_deg") is not None:
        raise BadRequest("an antenna is kept without orientation_deg: that belongs to the station or the user that carries it")
    antenna = _engine("exportspec", lambda x: x.check_antenna(antenna, carrier_hz))
    if not antenna:
        raise BadRequest("the antenna is empty")
    return {"antenna": antenna, "outline": _outline(outline)}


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
