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
    (d / ".rtviewer").write_text(json.dumps({"rtviewer": 1, "name": "p", "runs": [str(TRACKED / "runs" / "campus_pku")], "library": {"rtlib": str(TRACKED)}}))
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
