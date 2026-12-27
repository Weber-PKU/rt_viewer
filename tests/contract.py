"""Stands in for what the engine gives with three-sector sites and bands, where the engine that is here does not give it yet: more keys in the answer of
`options`, a station with `sectors` in a job, `join_sectors` in an export. And a run with such a site, made from a run with plain stations.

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
PRESETS = [("macro", "Macro site", 3, 25, 30, 12), ("small", "Small site", 3, 10, 30, 10), ("panel", "Single panel", 1, 10, 0, 10)]
MATERIALS = [("concrete_wall", "Concrete wall", 5.24, 0.0462, 0.7822), ("brick_wall", "Brick wall", 3.91, 0.0238, 0.16), ("window_glass", "Window glass", 6.31, 0.0036, 1.3394), ("lawn_ground", "Lawn", 15.0, 0.035, 1.63)]


def extra() -> dict:
    """What `options` gives besides (contract of 2026-12-27)."""
    kinds = ("measured", "formula", "estimated")
    return {"bands": [{"id": i, "label": l, "carrier_hz": hz, "what": f"Band {i}"} for i, l, hz in BANDS],
            "materials": [{"id": m, "label": l, "bands": {i: {"eps_r": eps, "sigma": round(c * (hz / 1e9) ** d, 4), "kind": kinds[(k + (hz > 5e9)) % 3], "source": "ITU-R P.2040-3, Table 3" if k % 2 == 0 else "Measured at the site"}
                                                              for i, _, hz in BANDS}} for k, (m, l, eps, c, d) in enumerate(MATERIALS)],
            "site_presets": [{"id": i, "label": l, "what": f"{'Three sectors' if n > 1 else 'One panel'}, {h} m high", "sectors": n, "height_m": h, "azimuth_deg": a, "downtilt_deg": t, "source": "TR 38.901, Table 7.2-1"} for i, l, n, h, a, t in PRESETS]}


def expanded(stations: list) -> list:
    """The stations of a job with every site as its sectors."""
    out = []
    for s in stations:
        n = s.get("sectors", 1) if isinstance(s, dict) else 1
        plain = {k: v for k, v in s.items() if k != "sectors"} if isinstance(s, dict) else s
        out += [plain] if n == 1 else [{**plain, "name": f"{s['name']}-{k + 1}", "azimuth_deg": (s["azimuth_deg"] + 360 * k / n) % 360} for k in range(n)]
    return out


def stand_in():
    """Puts it into the viewer of this process, as far as the engine does not have it."""
    import export
    import newrun
    options, describe, plan = newrun.options, newrun.describe, export.plan

    def more_options(store):
        o = options(store)
        return o if "problem" in o else {**extra(), **o}

    def with_sectors(job, gpus=0):
        if not isinstance(job, dict):
            return describe(job, gpus)
        sites = {s["name"]: s["sectors"] for s in job.get("stations") or [] if isinstance(s, dict) and s.get("sectors", 1) > 1}
        told = describe({**job, "stations": expanded(job["stations"])} if sites else job, gpus)
        for s in told["stations"] or []:
            name, _, k = s["name"].rpartition("-")
            if name in sites and "site" not in s:
                s.update(site=name, sector=int(k))
        told["job"], hz = job, ((job.get("system") or {}).get("carrier_hz") or 3.5e9)
        if not told["problems"] and hz > 5e9 and not any("[system.carrier_hz" in a for a in told["advice"]):
            told["advice"] = [*told["advice"], f"Lawn: its values are known up to 5 GHz and are used at {hz / 1e9:g} GHz. [system.carrier_hz]"]
        return told

    def joined(store, spec):
        if not spec.get("join_sectors"):
            return plan(store, spec)
        run, spec = store.run(spec["run"]), {k: v for k, v in spec.items() if k != "join_sectors"}
        p, st = plan(store, spec), run.stations
        taken = {l["station"] for l in run.links if l["id"] in set(spec["links"])}
        for site in {st[n]["site"] for n in taken if "site" in st[n]}:
            if missing := [n for n in st if st[n].get("site") == site and n not in taken]:
                raise newrun.engine.BadRequest(f"Site {site}: choose all of its sectors to join them; {', '.join(missing)} is missing.")
        ants, out = p["facts"]["station_antennas"], {}
        for n in p["stations"]:
            into = st[n].get("site", n)
            out[into] = {**ants[n], **({k: ants[n][k] + out[into][k] for k in ("ports", "elements")} if into in out else {})}
        return {**p, "stations": list(out), "facts": {**p["facts"], "station_antennas": out}}

    newrun.options, newrun.describe, export.plan = more_options, with_sectors, joined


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
