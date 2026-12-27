"""A run with a site of three sectors, made from a run with plain stations, for the tests."""
from __future__ import annotations

import copy
import json
import math
import re
import shutil
from pathlib import Path

import numpy as np


STEP_DB = 6.0


def run_with_site(src: Path, dst: Path, station: str = "J", site: str = "M"):
    """A copy of a still run whose `station` has become the site with three sectors. All three have its paths, so nothing about their diffuse paths is right,
    but each sector is weaker than the one before by STEP_DB: a mix-up of sectors shows in every number."""
    shutil.copytree(src, dst)
    rd, wr = (lambda f: json.loads((dst / f).read_text(encoding="utf-8"))), (lambda f, x: (dst / f).write_text(json.dumps(x), encoding="utf-8"))
    names, links, H = [f"{site}-{k}" for k in (1, 2, 3)], sorted(rd("links.json"), key=lambda l: l["id"]), np.load(dst / "H.npy")
    metrics, turned = {m["id"]: m for m in rd("metrics.json")}, lambda yaw, k: (yaw + 2 * math.pi * k / 3 + math.pi) % (2 * math.pi) - math.pi
    weaker = lambda k: 10 ** (-STEP_DB * k / 20)
    rows = [(l, h) for l, h in zip(links, H) if l["station"] != station]
    rows += [({**l, "id": l["id"] + 10000 * k, "station": n}, h * weaker(k)) for k, n in enumerate(names) for l, h in zip(links, H) if l["station"] == station]
    rows.sort(key=lambda r: r[0]["id"])
    stations = []
    for s in rd("stations.json"):
        if s["name"] != station:
            stations.append(s)
            continue
        for k, n in enumerate(names):
            yaw = turned(s["orientation"][0], k)
            stations.append({**copy.deepcopy(s), "name": n, "orientation": [yaw, *s["orientation"][1:]], "azimuth_deg": math.degrees(yaw), "site": site, "sector": k + 1})
            if "pass2" in stations[-1].get("traced_orientation", {}):                 # diffuse paths belong to the way each sector looks
                stations[-1]["traced_orientation"]["pass2"] = stations[-1]["orientation"]
    for f in sorted((dst / "raw").glob(f"{station}_pass*")):
        for k, n in enumerate(names):
            to = f.with_name(re.sub(f"^{station}_", f"{n}_", f.name))
            if f.suffix == ".npz":
                z = dict(np.load(f))
                a = "a_scale" if "a_scale" in z else "a"                    # packed or not
                np.savez(to, **{**z, a: z[a] * np.float32(weaker(k))})
            else:
                m = rd(f"raw/{f.name}")
                m["tx"] = {**m["tx"], "name": n, "orientation": [turned(m["tx"]["orientation"][0], k), *m["tx"]["orientation"][1:]]}
                wr(f"raw/{to.name}", m)
        f.unlink()
    wr("stations.json", stations)
    wr("links.json", [l for l, _ in rows])
    wr("metrics.json", [{**(m := metrics[l["id"] % 10000]), "id": l["id"], **{q: m[q] - STEP_DB * (l["id"] // 10000) for q in ("path_gain_db", "panel_power_db")}} for l, _ in rows])
    np.save(dst / "H.npy", np.stack([h for _, h in rows]))
    wr("run.json", {**rd("run.json"), "name": dst.name, "stations": [s["name"] for s in stations], "links": len(rows)})
