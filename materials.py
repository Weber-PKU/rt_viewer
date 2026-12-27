"""Sets of changed materials that the user keeps under a name (kept.py), for Simulation. A set is what a job holds as `material_overrides`:
{material: {property: value}}. Whether a job can use the values is the engine's to say, which checks the whole job (sim/cli.py describe)."""
from __future__ import annotations

import json
import math
import time

import kept
import projects
from engine import BadRequest

OWN = projects.SETTINGS / "materials.json"
MOST, LONGEST = 200, 20_000                            # materials of a set, and letters of it as JSON


def own() -> dict:
    """{own: [{name, rev, materials, carrier_hz, saved} or {name, rev, problem}], at}, as Kept.own()."""
    return SETS.own()


def save(b: dict) -> dict:
    """Keep a set: body {name, materials, carrier_hz: the carrier it was made for}; `replace`: true to write over one of that name."""
    return SETS.save(b.get("name"), {**_set(b), "saved": time.strftime("%Y-%m-%d %H:%M")}, b.get("replace"))


def rename(b: dict) -> dict:
    return SETS.rename(b)


def delete(b: dict) -> dict:
    return SETS.delete(b)


def _set(row: dict) -> dict:
    materials, carrier = row.get("materials"), row.get("carrier_hz")
    if not isinstance(materials, dict) or not materials or len(materials) > MOST or not all(isinstance(v, dict) and v for v in materials.values()):
        raise BadRequest("materials must be an object, {material: {property: value}}, that is not empty")
    try:
        if len(json.dumps(materials, allow_nan=False)) > LONGEST:
            raise BadRequest("the set is too large")
    except ValueError:
        raise BadRequest("a value is not a number") from None
    if isinstance(carrier, bool) or not isinstance(carrier, (int, float)) or not math.isfinite(carrier) or not 1e8 <= carrier <= 1e12:
        raise BadRequest("carrier_hz must be a frequency in Hz")
    return {"materials": materials, "carrier_hz": carrier}


SETS = kept.Kept(lambda: OWN, "set of materials", lambda row: {**_set(row), "saved": str(row.get("saved") or "")})
