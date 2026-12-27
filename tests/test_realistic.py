"""The realistic view in a browser, on a small scene made here: whatever rests on the screen holds every tree in view, trunk and
leaves alike (realistic_check.mjs says how it looks). And moving about in it and in the other views (views_check.mjs). Skipped without
Node or without Chrome."""
from __future__ import annotations

import hashlib
import json
import math
import os
import shutil
import struct
import subprocess
import threading
import zlib
from pathlib import Path

import numpy as np
import pytest

import engine
import server
from conftest import PROJECT, TRACKED
from test_bench import site  # noqa: F401  (a fixture)

CHECK, VIEWS, NODE = Path(__file__).with_name("realistic_check.mjs"), Path(__file__).with_name("views_check.mjs"), shutil.which("node")
SPOT = (400.0, 0.0)                                       # where the camera stands for the near look, away from the stations
ROAD = (-150, 25, 150, 25)                                # between the trees, 24 m wide and 30 cm above the lawn
CROWN, TRUNK = 2.5, 4.5                                   # radius of a crown and length of a trunk in metres


def png(rgba: np.ndarray) -> bytes:
    chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    h, w = rgba.shape[:2]
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)) + chunk(
        b"IDAT", zlib.compress(b"".join(b"\0" + row.tobytes() for row in rgba.astype(np.uint8)))) + chunk(b"IEND", b"")


def leaf_picture(n: int = 64) -> bytes:
    """A green disc; what lies beside it is cut out, as with a picture of leaves."""
    y, x = np.mgrid[:n, :n] - (n - 1) / 2
    out = np.zeros((n, n, 4))
    out[...] = (40, 120, 30, 0)
    out[np.hypot(x, y) < 0.48 * n, 3] = 255
    return png(out)


def glb(*parts, picture: bytes | None = None) -> bytes:
    """A glTF file of parts (material, corners [n, 3] with z up, triangles [m, 3], texture coordinates or None)."""
    views, accessors, primitives, blob = [], [], [], b""

    def put(data: bytes, **about) -> int:
        nonlocal blob
        views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(data), **about})
        blob += data + b"\0" * (-len(data) % 4)
        return len(views) - 1

    def accessor(a: np.ndarray, kind: str, component: int) -> int:
        limits = {"min": a.min(0).tolist(), "max": a.max(0).tolist()} if kind == "VEC3" else {}
        accessors.append({"bufferView": put(a.tobytes()), "componentType": component, "count": len(a) if kind != "SCALAR" else a.size, "type": kind, **limits})
        return len(accessors) - 1
    for k, (_, corners, triangles, uv) in enumerate(parts):
        p = np.asarray(corners, float)
        at = {"POSITION": accessor(np.stack([p[:, 0], p[:, 2], -p[:, 1]], 1).astype(np.float32), "VEC3", 5126)}
        if uv is not None:
            at["TEXCOORD_0"] = accessor(np.asarray(uv, np.float32), "VEC2", 5126)
        primitives.append({"attributes": at, "indices": accessor(np.asarray(triangles, np.uint32), "SCALAR", 5125), "material": k})
    j = {"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}], "meshes": [{"primitives": primitives}], "materials": [m for m, *_ in parts]}
    if picture:
        j.update(images=[{"bufferView": put(picture), "mimeType": "image/png"}], textures=[{"source": 0}])
    j.update(accessors=accessors, bufferViews=views, buffers=[{"byteLength": len(blob)}])
    text = json.dumps(j).encode()
    text += b" " * (-len(text) % 4)
    return struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(blob)) + struct.pack("<I4s", len(text), b"JSON") + text + struct.pack("<I4s", len(blob), b"BIN\0") + blob


def box(x0, x1, y0, y1, z0, z1):
    corners = [(x, y, z) for x in (x0, x1) for y in (y0, y1) for z in (z0, z1)]
    return corners, [(0, 1, 3), (0, 3, 2), (4, 6, 7), (4, 7, 5), (0, 4, 5), (0, 5, 1), (2, 3, 7), (2, 7, 6), (0, 2, 6), (0, 6, 4), (1, 5, 7), (1, 7, 3)]


def level(x0, y0, x1, y1, z, piece=100.0):
    """A level area in square pieces: over one triangle of kilometres a renderer in software is centimetres wrong."""
    xs, ys = (np.linspace(a, b, max(1, math.ceil((b - a) / piece)) + 1) for a, b in ((x0, x1), (y0, y1)))
    n = len(ys)
    return [(x, y, z) for x in xs for y in ys], [t for i in range(len(xs) - 1) for j in range(n - 1) for k in (i * n + j,) for t in ((k, k + n, k + n + 1), (k, k + n + 1, k + 1))]


def material(name: str, colour, **more) -> dict:
    return {"name": name, "pbrMetallicRoughness": {"baseColorFactor": [*colour, 1], "metallicFactor": 0, "roughnessFactor": 1}, **more}


def tree() -> bytes:
    z = TRUNK + CROWN
    ball = np.array([(CROWN, 0, z), (-CROWN, 0, z), (0, CROWN, z), (0, -CROWN, z), (0, 0, z + CROWN), (0, 0, z - CROWN)])
    leaf = material("leaves", (1, 1, 1), alphaMode="MASK", alphaCutoff=0.5)
    leaf["pbrMetallicRoughness"]["baseColorTexture"] = {"index": 0}
    return glb((material("bark", (0.25, 0.12, 0.05)), *box(-0.6, 0.6, -0.6, 0.6, 0, TRUNK + 0.5), None),
               (leaf, ball, [(0, 2, 4), (2, 1, 4), (1, 3, 4), (3, 0, 4), (2, 0, 5), (1, 2, 5), (3, 1, 5), (0, 3, 5)], ball[:, :2] / (2 * CROWN) + 0.5), picture=leaf_picture())


def places() -> list[tuple[float, float]]:
    """Trees of which none hides another: a loose grid for the look from above, and a fan before SPOT with a tree at every
    distance, so that all levels of detail are in use."""
    out, turn = [(x, y) for x in range(-100, 101, 50) for y in range(-100, 101, 50)], -20.0
    for r in (24, 40, 65, 100, 150, 230, 340, 480):
        half = math.degrees(math.atan(CROWN / r)) + 0.5
        turn += half
        out.append((SPOT[0] + r * math.cos(math.radians(turn)), SPOT[1] + r * math.sin(math.radians(turn))))
        turn += half
    return out


def park(d: Path, runs: Path):
    """Makes the folder `d` a project with these runs that brings a realistic view of a lawn, one house and some trees."""
    (d / "visual" / "trees").mkdir(parents=True)
    models, crown = ("round", "other"), {"center": [0, 0, TRUNK + CROWN], "radii": [CROWN] * 3}
    x0, y0, x1, y1 = ROAD
    files = {"ground.glb": glb((material("lawn", (0.45, 0.6, 0.35)), *level(-600, -600, 1000, 600, 0), None), (material("road", (0.01, 0.01, 0.01)), *level(x0, y0 - 12, x1, y1 + 12, 0.3), None)),
             "buildings.glb": glb((material("wall", (0.7, 0.68, 0.65)), *box(-340, -310, -15, 15, 0, 15), None)),
             **{f"trees/{m}_{lod}.glb": tree() for m in models for lod in range(3)}}
    for name, data in files.items():
        (d / "visual" / name).write_bytes(data)
    trees = [{"model": models[i % 2], "x": x, "y": y, "z": 0, "yaw": 0.3 * i, "scale": [1, 1, 1], "radio": True, "crown": {**crown, "center": [x, y, TRUNK + CROWN]}} for i, (x, y) in enumerate(places())]
    (d / "visual" / "scene.json").write_text(json.dumps({"axes": {"gltf_to_scene": [[1, 0, 0], [0, 0, -1], [0, 1, 0]]}, "sun_direction": {"towards_sun": [-0.63, -0.55, 0.54]}, "attribution": "",
                                                         "files": {n: {"sha256": hashlib.sha256(b).hexdigest()} for n, b in files.items()}, "tree_lods": 3, "tree_models": {m: {} for m in models}, "trees": trees}))
    (d / ".rtviewer").write_text(json.dumps({"rtviewer": 1, "name": "park", "runs": [str(runs)]}))


@pytest.fixture(scope="module")
def address(tmp_path_factory):
    """A viewer on the small static run in a park."""
    d = tmp_path_factory.mktemp("park")
    park(d, PROJECT / "rt_runs")
    s = server.make_server(engine.Store([d], 0.5), port=0)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    yield f"http://localhost:{s.server_address[1]}/"
    s.shutdown()


@pytest.mark.skipif(NODE is None, reason="node not installed")
@pytest.mark.parametrize("late", [False, True], ids=["at once", "late files"])
def test_every_tree_in_view_rests_on_the_screen(address, late):
    """After a cold start, after every change of quality and near the ground: the picture that stays is the one that belongs there.
    From 900 m above a road is seen whole, although it lies only 30 cm above the lawn."""
    camera = f"{SPOT[0]},{SPOT[1]},3,{SPOT[0] + 100},{SPOT[1]},2.9"
    shots = os.environ.get("RTV_SHOTS")
    r = subprocess.run([NODE, str(CHECK), address, "--trees", "--camera", camera, "--road", ",".join(map(str, ROAD)), "--starts", "2", *(["--slow"] if late else []), *(["--shots", shots] if shots else [])],
                       capture_output=True, text=True, encoding="utf-8", timeout=280)
    if r.returncode == 2:
        pytest.skip(r.stderr.strip()[-200:])
    found = [json.loads(line) for line in r.stdout.splitlines()]
    assert r.returncode == 0, "\n".join([*(json.dumps(x) for x in found if not x["ok"]), r.stderr])
    assert len(found) == 2 * 7 and {x["level"] for x in found} == {"low", "medium", "high"}
    assert all(all(x["by_detail"]) for x in found if x["what"] == "near" and x["level"] != "low")          # every level of detail was seen


@pytest.mark.skipif(NODE is None or not (TRACKED / ".rtviewer").exists(), reason="needs node, and a world for Simulation")
def test_every_view_shows_the_same_place_and_moves_by_the_keys(address, site):
    r = subprocess.run([NODE, str(VIEWS), address], capture_output=True, text=True, encoding="utf-8", timeout=420)
    if r.returncode == 2:
        pytest.skip(r.stderr.strip()[-200:])
    found = [json.loads(line) for line in r.stdout.splitlines()]
    assert r.returncode == 0 and len(found) >= 17, "\n".join([*(json.dumps(x) for x in found if not x["ok"]), r.stderr])


@pytest.mark.skipif(NODE is None or not (TRACKED / ".rtviewer").exists(), reason="needs node, and a world for Simulation")
def test_users_inside_buildings(address, site):
    """Step 3 of Simulation with the real engine, and what an opened building looks like in the plain and in the realistic scene."""
    r = subprocess.run([NODE, str(Path(__file__).with_name("users_check.mjs")), address, *(["--shots", os.environ["RTV_SHOTS"]] if "RTV_SHOTS" in os.environ else [])], capture_output=True, text=True, encoding="utf-8", timeout=420)
    if r.returncode == 2:
        pytest.skip(r.stderr.strip()[-200:])
    found = [json.loads(line) for line in r.stdout.splitlines()]
    assert r.returncode == 0 and len(found) == 17, "\n".join([*(json.dumps(x) for x in found if not x["ok"]), r.stderr])


@pytest.mark.skipif(NODE is None or not (TRACKED / ".rtviewer").exists(), reason="needs node, and a world for Simulation")
def test_nothing_jumps(address, site):
    r = subprocess.run([NODE, str(Path(__file__).with_name("steady_check.mjs")), address], capture_output=True, text=True, encoding="utf-8", timeout=240)
    if r.returncode == 2:
        pytest.skip(r.stderr.strip()[-200:])
    found = [json.loads(line) for line in r.stdout.splitlines()]
    assert r.returncode == 0 and len(found) == 7, "\n".join([*(json.dumps(x) for x in found if not x["ok"]), r.stderr])
