"""Two things that tests need and no project has: the bands and the materials in the answer of `options`, where the engine that is here does not give them
yet, and a run with a site of three sectors, made from a run with plain stations.

    python -s tests/contract.py --port 8790 --projects-root <folder> [--projects-root <folder>]      # a viewer with it, on this computer only
"""
from __future__ import annotations

import copy
import json
import math
import re
import shutil
import sys
from pathlib import Path

import numpy as np

BANDS = [("n41", "2.6 GHz", 2.6e9), ("n78", "3.5 GHz", 3.5e9), ("n79", "4.9 GHz", 4.9e9), ("n104", "7 GHz", 7e9)]
MATERIALS = [("concrete_wall", "Concrete wall", 5.24, 0.0462, 0.7822), ("brick_wall", "Brick wall", 3.91, 0.0238, 0.16), ("window_glass", "Window glass", 6.31, 0.0036, 1.3394), ("lawn_ground", "Lawn", 15.0, 0.035, 1.63)]


def extra() -> dict:
    """`bands` and `materials` as the engine is to give them."""
    kinds = ("measured", "formula", "estimated")
    return {"bands": [{"id": i, "label": l, "carrier_hz": hz, "what": f"Band {i}"} for i, l, hz in BANDS],
            "materials": [{"id": m, "label": l, "bands": {i: {"eps_r": eps, "sigma": round(c * (hz / 1e9) ** d, 4), "kind": kinds[(k + (hz > 5e9)) % 3], "source": "ITU-R P.2040-3, Table 3" if k % 2 == 0 else "Measured at the site"}
                                                              for i, _, hz in BANDS}} for k, (m, l, eps, c, d) in enumerate(MATERIALS)]}


def stand_in():
    """Puts it into the viewer of this process, as far as the engine does not have it."""
    import newrun
    options = newrun.options

    def more(store):
        told = options(store)
        return told if "problem" in told else {**extra(), **told}
    newrun.options = more


def run_with_site(src: Path, dst: Path, station: str = "J", site: str = "M"):
    """A copy of a still run whose `station` has become the site with three sectors. All three have its paths, so nothing about their diffuse paths is right."""
    shutil.copytree(src, dst)
    rd, wr = (lambda f: json.loads((dst / f).read_text(encoding="utf-8"))), (lambda f, x: (dst / f).write_text(json.dumps(x), encoding="utf-8"))
    names, links, H = [f"{site}-{k}" for k in (1, 2, 3)], sorted(rd("links.json"), key=lambda l: l["id"]), np.load(dst / "H.npy")
    metrics, turned = {m["id"]: m for m in rd("metrics.json")}, lambda yaw, k: (yaw + 2 * math.pi * k / 3 + math.pi) % (2 * math.pi) - math.pi
    rows = [(l, h) for l, h in zip(links, H) if l["station"] != station]
    rows += [({**l, "id": l["id"] + 10000 * k, "station": n}, h) for k, n in enumerate(names) for l, h in zip(links, H) if l["station"] == station]
    rows.sort(key=lambda r: r[0]["id"])
    stations = []
    for s in rd("stations.json"):
        if s["name"] != station:
            stations.append(s)
            continue
        for k, n in enumerate(names):
            yaw = turned(s["orientation"][0], k)
            stations.append({**copy.deepcopy(s), "name": n, "orientation": [yaw, *s["orientation"][1:]], "azimuth_deg": math.degrees(yaw), "site": site, "sector": k + 1})
    for f in sorted((dst / "raw").glob(f"{station}_pass*")):
        for k, n in enumerate(names):
            to = f.with_name(re.sub(f"^{station}_", f"{n}_", f.name))
            shutil.copy(f, to)
            if f.suffix == ".json":
                m = rd(f"raw/{f.name}")
                m["tx"] = {**m["tx"], "name": n, "orientation": [turned(m["tx"]["orientation"][0], k), *m["tx"]["orientation"][1:]]}
                wr(f"raw/{to.name}", m)
        f.unlink()
    wr("stations.json", stations)
    wr("links.json", [l for l, _ in rows])
    wr("metrics.json", [{**metrics[l["id"] % 10000], "id": l["id"]} for l, _ in rows])
    np.save(dst / "H.npy", np.stack([h for _, h in rows]))
    wr("run.json", {**rd("run.json"), "name": dst.name, "stations": [s["name"] for s in stations], "links": len(rows)})


if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    import server
    stand_in()
    server.main()
