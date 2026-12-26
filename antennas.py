"""The antenna designer: the engine's presets, and the antennas that the user keeps under a name.

What an antenna is, which presets there are and what may be asked for is the engine's (sim/data/antenna.py, presets.py). The user's
own antennas are kept with the other things this viewer remembers (projects.SETTINGS), so they serve every project. One that is
a preset with its settings is kept as such and made anew for the carrier of the run; one whose elements were changed keeps its
places in metres. What an array leaves out is the run's, and the page fills it in when the antenna is chosen.

Every kept antenna is checked by the engine (exportspec.check_antenna) when it is saved and again when the file is read, for the file may be older or
changed by hand. One that cannot be used stays in the file and is listed with its `problem`, so that it can be looked at or deleted.
"""
from __future__ import annotations

import functools
import hashlib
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
TRIED_AT_HZ = 3.5e9                                    # what is kept is tried at this carrier; the run's own may still refuse it, which the page says then
_LOCK = threading.RLock()
_last = 0                                              # the number of the last list that was given out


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
    """{own: the kept antennas, at: a number that grows with every list}. A page that gets answers in another order than they were given keeps the one
    with the largest number. An antenna: {name, rev, for, saved} and either {preset, params} or {antenna, outline}, or `problem`: why it cannot be
    used. `rev` changes with whatever is kept under the name."""
    with _LOCK:                                        # Windows does not replace a file that is being read
        try:
            rows = _read()
        except BadRequest:                             # said when something is to be written
            rows = []
        return _told(rows)


def save(b: dict) -> dict:
    """Keep an antenna: body {name, for: "station" or "user", carrier_hz} with {preset, params} or {antenna, outline}; `replace`: true to write over
    one of that name. Returns own() and `item`, {name, rev} of the antenna."""
    if b.get("replace") not in (None, True, False) or isinstance(b.get("replace"), (int, float)) and not isinstance(b["replace"], bool):
        raise BadRequest("replace must be true or false")
    name, carrier = _name(b.get("name")), _carrier(b)
    row = {"for": b.get("for") if b.get("for") in ("station", "user") else "station", "saved": time.strftime("%Y-%m-%d %H:%M")}
    if b.get("preset") is not None:
        build(b)
        row.update(preset=str(b["preset"]), params=b.get("params") or {})
    else:
        row.update(_antenna(b.get("antenna"), b.get("outline"), carrier))
    with _LOCK:
        rows = _read()
        if any(_named(r, name) for r in rows) and b.get("replace") is not True:
            raise BadRequest(f"there is an antenna {name!r} already")
        rows = [r for r in rows if not _named(r, name)] + [{"name": name, **row}]
        if len(rows) > MOST:
            raise BadRequest(f"{MOST} antennas are kept at most: delete some")
        return {**_write(rows), "item": {"name": name, "rev": _rev(row)}}


def rename(b: dict) -> dict:
    """Body {name, to}, and `rev` to be sure that it is still the antenna that was seen. Returns own() and `item`."""
    to = _name(b.get("to"))
    with _LOCK:
        rows = _read()
        one = _find(rows, b)
        if any(r is not one and _named(r, to) for r in rows):
            raise BadRequest(f"there is an antenna {to!r} already")
        one["name"] = to
        return {**_write(rows), "item": {"name": to, "rev": _rev(one)}}


def delete(b: dict) -> dict:
    """Body {name}, and `rev` as for rename(). Returns own()."""
    with _LOCK:
        rows = _read()
        one = _find(rows, b)
        return _write([r for r in rows if r is not one])


# ----------------------------------------------------------------------------------------------- the file
def _read() -> list:
    try:
        rows = json.loads(OWN.read_text(encoding="utf-8"))
        if not isinstance(rows, list):
            raise ValueError("not a list of antennas")
        return rows
    except FileNotFoundError:
        return []
    except (OSError, ValueError) as e:                 # what cannot be read must not be written over
        raise BadRequest(f"{OWN} cannot be read ({e}): repair it or move it away") from None


def _write(rows: list) -> dict:
    rows = sorted(rows, key=lambda r: _title(r).lower())
    OWN.parent.mkdir(parents=True, exist_ok=True)
    new = OWN.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp")
    new.write_text(json.dumps(rows, indent=1), encoding="utf-8")
    os.replace(new, OWN)
    return _told(rows)


def _told(rows: list) -> dict:
    global _last
    _last = max(_last + 1, time.time_ns() // 1000)     # grows also from one start of the viewer to the next
    return {"own": [{"name": _title(r), "rev": _rev(r), **_usable(json.dumps(r, sort_keys=True))} for r in rows], "at": _last}


def _title(row) -> str:
    return row["name"] if isinstance(row, dict) and isinstance(row.get("name"), str) and row["name"].strip() else "(without a name)"


def _named(row, name: str) -> bool:
    return isinstance(row, dict) and row.get("name") == name


def _rev(row) -> str:
    what = {k: v for k, v in row.items() if k != "name"} if isinstance(row, dict) else row
    return hashlib.sha1(json.dumps(what, sort_keys=True).encode()).hexdigest()[:12]


def _find(rows: list, b: dict):
    name, rev = b.get("name"), b.get("rev")
    same = [r for r in rows if _title(r) == name]
    for r in same:
        if rev is None or _rev(r) == rev:
            return r
    raise BadRequest(f"the antenna {name!r} was changed meanwhile") if same else engine.NotFound(f"there is no antenna {name!r}")


@functools.lru_cache(2 * MOST)
def _usable(text: str) -> dict:
    """What the page needs of a row of the file, checked, or {problem}."""
    row = json.loads(text)
    try:
        if not isinstance(row, dict):
            raise BadRequest("it is no antenna")
        _name(row.get("name"))
        about = {"for": row.get("for") if row.get("for") in ("station", "user") else "station", "saved": str(row.get("saved") or "")}
        if row.get("preset") is None:
            if row.get("antenna") is None:
                raise BadRequest("it holds no antenna")
            return {**about, **_antenna(row.get("antenna"), row.get("outline"), TRIED_AT_HZ)}
        build({**row, "carrier_hz": TRIED_AT_HZ})
        return {**about, "preset": row["preset"], "params": row.get("params") or {}}
    except (BadRequest, OverflowError) as e:                              # one bad row must not hide the others
        return {"problem": str(e)}


# ----------------------------------------------------------------------------------------------- what a body may hold
def _engine(module: str, ask):
    try:
        return ask(reader.load().module(module))
    except (ValueError, TypeError, KeyError, OverflowError) as e:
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
