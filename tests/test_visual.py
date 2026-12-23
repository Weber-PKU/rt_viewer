"""The realistic view as far as it can be tested without a graphics card: which projects offer it, what is served from their
visual/ folder, the movement of the world, and the first guess of the quality. How it looks and how fast it is are checked in
a browser (docs/DEVELOPMENT.md)."""
from __future__ import annotations

import http.client
import json
import shutil
import subprocess
import threading
from pathlib import Path

import numpy as np
import pytest

import engine
import server
from conftest import TRACKED
from test_track import dec

JS = Path(__file__).resolve().parents[1] / "static" / "js"
NODE = shutil.which("node")
RUN = "p%3Apilot_8s"


@pytest.fixture(scope="module")
def srv(tmp_path_factory):
    """A server on a project that points at the tracked run and brings a visual/ folder; and the folder."""
    if not (TRACKED / ".rtviewer").exists():
        pytest.skip("no pilot track run")
    d = tmp_path_factory.mktemp("visual_project")
    (d / "visual" / "trees").mkdir(parents=True)
    (d / "visual" / "scene.json").write_text('{"trees": [], "attribution": "whose data"}')
    (d / "visual" / "trees" / "a_0.glb").write_bytes(b"glTF")
    (d / "secret.txt").write_text("no")
    (d / ".rtviewer").write_text(json.dumps({"rtviewer": 1, "name": "p", "runs": [str(TRACKED / "runs" / "campus_pku")]}))
    store = engine.Store([d], 0.5)
    s = server.make_server(store, port=0)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    yield s.server_address[1], d
    s.shutdown()


def get(port, path):
    c = http.client.HTTPConnection("localhost", port, timeout=60)
    c.request("GET", path)
    r = c.getresponse()
    return r.status, r.getheader("Content-Type"), r.read()


def test_the_view_is_offered_where_the_project_brings_it(srv):
    port, d = srv
    assert json.loads(get(port, f"/api/run?id={RUN}")[2])["visual"] == {"attribution": "whose data"}
    st, kind, body = get(port, f"/api/visual/{RUN}/trees/a_0.glb?v=1234")
    assert (st, kind, body) == (200, "model/gltf-binary", b"glTF")
    (d / "visual" / "scene.json").rename(d / "visual" / "off.json")
    try:
        assert json.loads(get(port, f"/api/run?id={RUN}")[2])["visual"] is None
        assert get(port, f"/api/visual/{RUN}/trees/a_0.glb")[0] == 404
    finally:
        (d / "visual" / "off.json").rename(d / "visual" / "scene.json")


@pytest.mark.parametrize("name", ["../secret.txt", "..%2Fsecret.txt", "trees/../../secret.txt", "C:/Windows/win.ini", "none.glb", ""])
def test_nothing_outside_the_folder_is_served(srv, name):
    assert get(srv[0], f"/api/visual/{RUN}/{name}")[0] in (400, 403, 404)


def test_the_movement_of_a_run(srv):
    m = json.loads(get(srv[0], f"/api/track/motion?run={RUN}")[2])
    state, present = np.array(dec(m["state"])), np.array(dec(m["present"]))
    assert m["start_ms"] == 0 and m["stop_ms"] == 8000 and state.shape[:2] == present.shape == (m["steps"], len(m["agents"])) == (81, 100)
    assert {a["class"] for a in m["agents"]} == {"pedestrian", "standing", "cyclist", "car"} and len(m["users"]) == 16


@pytest.mark.skipif(NODE is None, reason="node not installed")
def test_the_first_guess_of_the_quality():
    cards = {"ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Ti SUPER Direct3D11)": "medium", "ANGLE (AMD, AMD Radeon RX 7800 XT)": "medium", "Apple M3 Max": "medium",
             "ANGLE (Intel, Intel(R) UHD Graphics 770)": "low", "ANGLE (AMD, AMD Radeon(TM) Graphics)": "low", "Google SwiftShader": "low", "": "low"}
    src = f"import {{ guess }} from '{(JS / 'realquality.js').as_uri()}'; console.log(JSON.stringify({json.dumps(list(cards))}.map(guess)))"
    r = subprocess.run([NODE, "--input-type=module", "-e", src], capture_output=True, text=True, timeout=60)
    assert json.loads(r.stdout) == list(cards.values()), r.stderr


def run_js(module: str, body: str, given=None):
    src = f"import * as M from '{(JS / module).as_uri()}';\nlet s = ''; for await (const c of process.stdin) s += c;\nconst given = JSON.parse(s);\nconsole.log(JSON.stringify((() => {{ {body} }})()));\n"
    r = subprocess.run([NODE, "--input-type=module", "-e", src], input=json.dumps(given), capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


@pytest.mark.skipif(NODE is None, reason="node not installed")
def test_one_level_of_a_tree_takes_over_from_the_other():
    """Level and share of the next one: full up to a little before the limit, a steady change around it, never a jump."""
    got = run_js("realquality.js", "return Array.from({length: 3001}, (_, i) => M.levelAt(i / 10, [70, 200]))")
    x = np.array([l + n for l, n in got])
    assert x[0] == 0 and x[590] == 0 and x[700] == pytest.approx(0.5, abs=0.01) and x[810] == 1 and x[2000] == pytest.approx(1.5, abs=0.01) and x[-1] == 2
    assert (np.diff(x) >= 0).all() and np.diff(x).max() < 0.01
    assert run_js("realquality.js", "return [M.levelAt(0, [0, 40]), M.levelAt(50, [0, 40])]") == [[1, 0], [2, 0]]          # Low: the full trees are never drawn


@pytest.mark.skipif(NODE is None, reason="node not installed")
def test_smaller_versions_of_the_leaves_keep_their_area():
    """Two cells, one full of thin stripes and one nearly closed: each version keeps the share of leaf of each cell, within what
    its few pixels can show, and the colour of leaves next to the gaps. Plain averaging loses the stripes."""
    n = 256
    a = np.zeros((n, 2 * n), np.uint8)
    a[:, :n][:, np.arange(n) % 8 < 3] = 255                                     # 3 of 8 columns: 37.5 %
    a[:, n:] = 255
    a[:, n:][::16] = 0                                                          # 15 of 16 rows
    px = np.dstack([np.where(a > 0, 60, 255), np.where(a > 0, 120, 255), np.where(a > 0, 40, 255), a]).astype(np.uint8)       # white behind the leaves
    chain = run_js("cutout.js", "return M.coverageChain(given.px, given.w, given.h, 256).map(l => ({w: l.width, h: l.height, d: Array.from(l.data)}))", {"px": px.reshape(-1).tolist(), "w": 2 * n, "h": n})
    assert [(l["w"], l["h"]) for l in chain[:3]] == [(512, 256), (256, 128), (128, 64)] and chain[-1]["h"] == 2
    for l in chain[1:6]:
        d = np.array(l["d"]).reshape(l["h"], l["w"], 4)
        half = l["w"] // 2
        over = d[..., 3] > 127
        assert over[:, half:].mean() == pytest.approx(15 / 16, abs=0.08)
        if l["w"] >= 128:                                                       # stripes 3 px wide are still told apart
            assert over[:, :half].mean() == pytest.approx(0.375, abs=0.13)
        assert abs(d[..., 0][over].astype(int) - 60).max() <= 3 and d[..., 1].max() <= 124        # no white bleeds in


def test_the_crowns_that_a_run_counted_are_told(tmp_path):
    from types import SimpleNamespace as Run
    assert server.crowns_of(Run(path=tmp_path)) is None
    (tmp_path / "propagation").mkdir()
    (tmp_path / "propagation/foliage.json").write_text(json.dumps({"season": "bare", "center": [[1, 2, 9], [4, 5, 8]], "radii": [[3, 3, 4], [2, 2, 2]], "db_per_m": 1.1}))
    assert server.crowns_of(Run(path=tmp_path)) == {"season": "bare", "crowns": [[1, 2, 9, 3, 3, 4], [4, 5, 8, 2, 2, 2]]}
