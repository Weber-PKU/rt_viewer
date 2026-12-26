"""Polarisation in the page (static/js/polar.js), run in node: the ellipse of hand-made Jones vectors, and the field and the
power that the page computes for a path against the engine, for every antenna pattern, polarisation and orientation."""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import numpy as np
import pytest

import engine as E
from conftest import BASE_RUN, PROJECT

POLAR = (Path(__file__).resolve().parents[1] / "static" / "js" / "polar.js").as_uri()
NODE = shutil.which("node")
pytestmark = pytest.mark.skipif(NODE is None, reason="node not installed")


def run_js(body: str, given=None):
    src = f"import * as P from '{POLAR}';\nlet s = ''; for await (const c of process.stdin) s += c;\nconst given = JSON.parse(s);\n" \
          f"console.log(JSON.stringify((() => {{ {body} }})(), (k, v) => v === Infinity ? 'inf' : v));\n"
    r = subprocess.run([NODE, "--input-type=module", "-e", src], input=json.dumps(given), capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


# A wave that comes from the east (the user looks towards +x): up is +z, the user's right hand is -y.
UP, RIGHT = np.array([0, 0, 1.0]), np.array([0, -1.0, 0])
JONES = [                               # (field, axial ratio in dB, tilt in degrees clockwise from the vertical, sense)
    ("vertical", UP + 0j, "inf", 0, "linear"),
    ("horizontal", RIGHT + 0j, "inf", 90, "linear"),
    ("slanted by 45 degrees to the right", (UP + RIGHT) * np.exp(1j * 0.7), "inf", 45, "linear"),
    ("slanted by 30 degrees to the left", np.cos(np.pi / 6) * UP - np.sin(np.pi / 6) * RIGHT + 0j, "inf", -30, "linear"),
    ("right circular", UP + 1j * RIGHT, 0, None, "right"),
    ("left circular", UP - 1j * RIGHT, 0, None, "left"),
    ("upright ellipse, 2 to 1", (2 * UP + 1j * RIGHT) * np.exp(-1j * 2.1), 20 * np.log10(2), 0, "right"),
    ("lying ellipse, 1 to 4", (UP - 4j * RIGHT) * np.exp(1j * 1.3), 20 * np.log10(4), 90, "left"),
]


@pytest.mark.parametrize("name,field,ratio,tilt,sense", JONES, ids=[j[0] for j in JONES])
def test_the_ellipse_of_a_hand_made_field(name, field, ratio, tilt, sense):
    """The field at time t is Re(E exp(j w t)): a wave whose field runs clockwise as seen along its way, that is, anticlockwise for
    the user who looks into it, is right-handed (IEEE)."""
    e = run_js("const e = P.ellipse(given, [1, 0, 0]); return {...e, points: P.ellipsePoints(e, [0, 0, 0], 1, 400)};",
               {"re": field.real.tolist(), "im": field.imag.tolist()})
    assert e["sense"] == sense
    if ratio == "inf":
        assert e["axialRatioDb"] == "inf"
    else:
        assert e["axialRatioDb"] == pytest.approx(ratio, abs=1e-6)
    if tilt is not None:
        assert (e["tiltDeg"] - tilt + 90) % 180 - 90 == pytest.approx(0, abs=1e-6)
    pts = np.array(e["points"])                                                # the drawn curve is the path of the field itself
    w = np.linspace(0, 2 * np.pi, 2001)
    true = np.real(field[None] * np.exp(1j * w)[:, None])
    true /= np.linalg.norm(true, axis=1).max()
    assert np.linalg.norm(pts[:, None] - true[None], axis=-1).min(1).max() < 5e-3
    if sense != "linear":                                                      # and it is run through in the true direction
        turn = lambda c: np.sign(np.sum(c[:-1] @ UP * np.diff(c @ RIGHT) - c[:-1] @ RIGHT * np.diff(c @ UP)))
        assert turn(pts) == turn(true) == (-1 if sense == "right" else 1)


@pytest.mark.parametrize("angle", [0, 30, 45, 60, 90])
def test_a_linear_field_and_a_turned_antenna_match_by_the_cosine_squared(angle):
    a = np.radians(angle)
    f = [0, 0, 2.0]                                                            # the length of f is the gain; it does not matter here
    field = {"re": (3 * np.cos(a) * UP + 3 * np.sin(a) * RIGHT).tolist(), "im": [0, 0, 0]}
    assert run_js("return P.match(given.f, given.E)", {"f": f, "E": field}) == pytest.approx(np.cos(a) ** 2, abs=1e-12)


def test_any_linear_antenna_takes_half_of_a_circular_field():
    for a in (0, 0.4, 1.3):
        f = (np.cos(a) * UP + np.sin(a) * RIGHT).tolist()
        assert run_js("return P.match(given.f, given.E)", {"f": f, "E": {"re": UP.tolist(), "im": RIGHT.tolist()}}) == pytest.approx(0.5)


@pytest.mark.parametrize("towards", [[0, 0, 1], [0, 0, -1], [1e-9, 0, 1]])
def test_a_wave_along_the_vertical_is_drawn_without_a_tilt(towards):
    """Up and right on the picture are unit vectors at right angles there too, so the ellipse keeps its shape; only the tilt has no meaning."""
    field = {"re": [2, 0, 0], "im": [0, 1, 0]}
    e, b, pts = run_js("const e = P.ellipse(given.E, given.k); return [e, P.lookingInto(given.k), P.ellipsePoints(e, [0, 0, 0], 10)]", {"E": field, "k": towards})
    assert e["tiltDeg"] is None and e["axialRatioDb"] == pytest.approx(20 * np.log10(2)) and b["vertical"]
    up, right, k = np.array(b["up"]), np.array(b["right"]), np.array(towards) / np.linalg.norm(towards)
    assert np.allclose([up @ up, right @ right, up @ right, up @ k, right @ k], [1, 1, 0, 0, 0], atol=1e-6)
    drawn = np.linalg.norm(np.array(pts) @ np.stack([right, up], 1), axis=1)
    assert drawn.max() == pytest.approx(10, abs=1e-3) and drawn.min() == pytest.approx(5, abs=0.02)
    slanted = run_js("return [P.ellipse(given.E, [0.6, 0, 0.8]).tiltDeg, P.lookingInto([0.6, 0, 0.8]).vertical]", {"E": field})
    assert slanted[0] is not None and slanted[1] is False


def test_cross_polar_ratios_belong_to_the_ports_that_were_traced():
    m = [[[1, 0], [0, 0.1]], [[0, 0.01], [0.5, 0]]]                            # [user V, H][station V, H]
    col = lambda k: [[row[k]] for row in m]
    ask = lambda m, pol: run_js("const r = P.crossPolarRatios({m: given.m}, {tx: {polarization: given.pol}}); return [r.vertical, r.horizontal]", {"m": m, "pol": pol})
    v, h = 40, 10 * np.log10(0.25 / 0.01)
    assert ask(m, "VH") == pytest.approx([v, h])
    assert ask(col(0), "V")[0] == pytest.approx(v) and ask(col(0), "V")[1] is None
    assert ask(col(1), "H")[1] == pytest.approx(h) and ask(col(1), "H")[0] is None
    assert ask([[[1, 0], [0, 0]], [[1e-9, 0], [1, 0]]], "VH") == [99, 99] and ask([[[1e-9, 0]], [[1, 0]]], "V")[0] == -99       # a limit, which the page names as one
    assert ask(m, "cross") == [None, None] and ask([[[0, 0]], [[0, 0]]], "V") == [None, None]


STORE = E.Store([PROJECT], cache_gb=1)
RUN = f"{next(iter(STORE.projects))}:{BASE_RUN}"
CASES = [
    {},
    {"bs": {"polarization": "VH", "orientation_deg": [40, 25, -30]}, "ue": {"pattern": "dipole", "polarization": "V", "orientation_deg": [10, 70, 20]}},
    {"bs": {"polarization": "H", "pattern": "hw_dipole", "orientation_deg": [-100, 5, 80]}, "ue": {"pattern": "tr38901", "polarization": "VH", "orientation_deg": [-170, -20, 100]}},
    {"bs": {"polarization": "V", "pattern": "iso"}, "ue": {"pattern": "hw_dipole", "polarization": "cross", "orientation_deg": [77, 12, -45]}},
]


@pytest.mark.parametrize("case", range(len(CASES)))
def test_the_page_computes_the_power_of_the_engine(case):
    """For each drawn path of a link and each pair of ports, |f . E|^2 in the page is the engine's path power."""
    q, s = (0, 1) if case == 0 else (0, 0)
    st = {**CASES[case], "time": {"span_ms": 0.0}, "port": {"user": q, "station": 32 * s}, "draw": {"n": 60, "rel_db": None}}
    r = E.compute_link(STORE, RUN, min(STORE.run(RUN).link), st, want_h=False)
    got = run_js("""const R = given.resolved, rad = a => a.map(x => x * Math.PI / 180), t = k => ({ tx: R.traced[k].tx, txOrientation: R.traced[k].tx_orientation });
        return given.rays.map(p => { const E = P.arrivingFields(p, t(p.pass), R.bs_array, rad(R.bs_orientation_deg), R.wavelength_m)[32 * given.s];
          return 10 * Math.log10(P.received(P.fieldsOf(R.ue_array, rad(R.ue_orientation_deg), p.kr, R.wavelength_m)[given.q], E)); });""",
                 {"resolved": r["resolved"], "rays": r["paths"]["rays"], "q": q, "s": s})
    want = [p["p_panel_db"] for p in r["paths"]["rays"]]
    pairs = [(a, b) for a, b in zip(got, want) if b is not None]
    assert len(pairs) >= 30 and max(p for _, p in pairs) > -150
    top = max(b for _, b in pairs)
    assert max(abs(a - b) for a, b in pairs if b > top - 60) < 0.01


def test_power_of_each_pair_of_ports():
    r = E.compute_link(STORE, RUN, min(STORE.run(RUN).link), {"time": {"span_ms": 0.0}, "port": {"user": 1, "station": 0}}, want_h=False)
    pair = np.array(r["metrics"]["panel"]["port_pair_db"])
    assert pair.shape == (1, 2, 2) and pair[0, 1, 0] == pytest.approx(r["metrics"]["panel"]["panel_power_db"][0], abs=1e-4)


ARRIVAL = """const R = given.resolved, rad = a => a.map(x => x * Math.PI / 180), t = k => ({ tx: R.traced[k].tx, txOrientation: R.traced[k].tx_orientation, diffuse: R.traced[k].diffuse });
    return given.rays.map(p => { const g = P.arrival(p, t(p.pass), {station: R.bs_array, stationAngles: rad(R.bs_orientation_deg), user: R.ue_array, userAngles: rad(R.ue_orientation_deg), lam: R.wavelength_m}, 0); return [p.pass, g.shape !== null, g.why, !!g.shares]; });"""


@pytest.mark.parametrize("bs", [{}, {"polarization": "V"}, {"polarization": "VH"}, {"orientation_deg": [10, 5, 0]}, "as traced", "a full turn more"])
def test_no_ellipse_for_a_diffuse_path_the_channel_leaves_out(bs):
    """The page judges a diffuse path as the engine does: what is left out of the channel because the antenna does not fit has no
    ellipse and no shares; every other path has them."""
    run = STORE.run(RUN)
    link = min(run.link)
    if isinstance(bs, str):
        ort = np.degrees(run.stations[run.link[link]["station"]]["orientation"]) + (360 if "turn" in bs else 0)
        bs = {"orientation_deg": ort.tolist()}
    r = E.compute_link(STORE, RUN, link, {"bs": bs, "time": {"span_ms": 0.0}, "draw": {"n": 3000, "rel_db": -120.0, "basis": "omni"}}, want_h=False)
    got = run_js(ARRIVAL, {"resolved": r["resolved"], "rays": r["paths"]["rays"]})
    assert {p for p, *_ in got} == {1, 2}
    out = set(r["excluded_passes"])
    for p, shape, why, shares in got:
        assert (shape, why, shares) == ((False, "antenna", False) if p in out else (True, None, True)), p


def test_a_pass_traced_with_h_alone_has_no_path_gain():
    """It says nothing about a V-polarised transmitter, so it must not pass for one."""
    AS = STORE.run(RUN).lib.ArraySpec
    p = lambda pol, ports: E.PassPaths(2, np.ones((3, 2, ports), np.complex64), *[None] * 6, AS(1, 1, pattern="iso", polarization=pol), None, None, True)
    assert not E.v_port(p("H", 1)).any() and np.allclose(E.v_port(p("cross", 2)), 1) and np.allclose(E.v_port(p("V", 1)), 1)


ONE = {"num_rows": 1, "num_cols": 1, "vertical_spacing": 0.5, "horizontal_spacing": 0.5, "pattern": "iso", "polarization": "V"}


def test_a_path_without_field_has_no_ellipse():
    path = {"m": [[[0, 0], [1, 0]], [[0, 0], [0, 1]]], "kt": [1, 0, 0], "kr": [-1, 0, 0]}          # the station's V port reaches nobody
    a = {"station": ONE, "stationAngles": [0, 0, 0], "user": ONE, "userAngles": [0, 0, 0], "lam": 0.1}
    g = run_js("return P.arrival(given.path, {tx: {polarization: 'VH'}, txOrientation: [0, 0, 0], diffuse: false}, given.a, 0)", {"path": path, "a": a})
    assert g["shape"] is None and g["why"] == "empty" and "shares" not in g
