"""The page's beam-domain and walk computations (static/js/dsp.js), run in node and checked against numpy.

Beam domain: for random panels of odd and even sizes and oversampling 1, 2 and 4, the JavaScript result equals
numpy's fftshift(|fft2|^2) over the panel with rows ordered bottom to top; a constant panel peaks at u = v = 0 and a
plane wave at its own (u, v). Skipped without node.
"""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import numpy as np
import pytest

DSP = (Path(__file__).resolve().parents[1] / "static" / "js" / "dsp.js").as_uri()
NODE = shutil.which("node")
pytestmark = pytest.mark.skipif(NODE is None, reason="node not installed")


def run_js(body: str):
    src = f"import * as D from '{DSP}';\nconst out = (() => {{ {body} }})();\nconsole.log(JSON.stringify(out));\n"
    r = subprocess.run([NODE, "--input-type=module", "-e", src], capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def panel_to_H(P):
    """[F, rows, cols] complex -> flat Float32 list in the response layout [1 frame, F, K = M, 2] (Sionna order)."""
    F, rows, cols = P.shape
    M = rows * cols
    H = np.zeros((1, F, M, 2), np.float32)
    for c in range(cols):
        for r in range(rows):
            H[0, :, c * rows + r, 0] = P[:, r, c].real
            H[0, :, c * rows + r, 1] = P[:, r, c].imag
    return H.reshape(-1).tolist()


def js_beam(P, O):
    F, rows, cols = P.shape
    out = run_js(f"const H = Float32Array.from({json.dumps(panel_to_H(P))});"
                 f"const b = D.beamDomain(H, 0, {F}, {rows * cols}, 0, {rows}, {cols}, {O});"
                 f"return {{data: Array.from(b.data), rows: b.rows, cols: b.cols,"
                 f" uf: Array.from({{length: b.cols}}, (_, i) => D.binFreq(i, b.cols)),"
                 f" vf: Array.from({{length: b.rows}}, (_, i) => D.binFreq(i, b.rows)), xr: D.binRange(b.cols)}};")
    return np.array(out["data"]).reshape(out["rows"], out["cols"]), np.array(out["uf"]), np.array(out["vf"]), out["xr"]


@pytest.mark.parametrize("rows,cols", [(3, 5), (4, 5), (3, 8), (1, 1), (4, 8), (1, 8), (5, 1)])
@pytest.mark.parametrize("O", [1, 2, 4])
def test_beam_domain_equals_numpy(rows, cols, O):
    rng = np.random.default_rng(rows * 100 + cols * 10 + O)
    P = (rng.normal(size=(3, rows, cols)) + 1j * rng.normal(size=(3, rows, cols))).astype(np.complex64)
    got, uf, vf, xr = js_beam(P, O)
    up = P[:, ::-1, :]                                        # rows bottom to top: v > 0 points up
    want = np.fft.fftshift((np.abs(np.fft.fft2(up, s=(O * rows, O * cols))) ** 2).mean(0))
    assert np.isfinite(got).all()
    assert np.allclose(got, 10 * np.log10(want + 1e-300), atol=1e-3)
    assert np.allclose(uf, np.fft.fftshift(np.fft.fftfreq(O * cols)))
    assert np.allclose(vf, np.fft.fftshift(np.fft.fftfreq(O * rows)))
    n = O * cols
    assert abs((xr[0] + xr[1]) / 2 - (uf[0] + uf[-1]) / 2) < 1e-12 and abs(xr[1] - xr[0] - 1) < 1e-12


@pytest.mark.parametrize("rows,cols", [(3, 5), (4, 8), (1, 1)])
def test_constant_panel_peaks_at_zero(rows, cols):
    got, uf, vf, _ = js_beam(np.ones((2, rows, cols), np.complex64), 1)
    i, j = np.unravel_index(np.argmax(got), got.shape)
    assert uf[j] == 0 and vf[i] == 0


def test_plane_wave_peaks_at_its_direction():
    rows, cols = 3, 5
    u0, v0 = 1 / cols, -1 / rows                              # one bin right, one bin down (a downward ray)
    n = np.arange(rows)[::-1][:, None]                        # height index of row r: rows - 1 - r
    c = np.arange(cols)[None, :]
    P = np.exp(2j * np.pi * (u0 * c + v0 * n))[None].astype(np.complex64)
    got, uf, vf, _ = js_beam(P, 1)
    i, j = np.unravel_index(np.argmax(got), got.shape)
    assert abs(uf[j] - u0) < 1e-9 and abs(vf[i] - v0) < 1e-9


def test_arc_length_and_nearest():
    out = run_js("return {a: D.arcLength([[0,0,0],[1,0,0],[1,1,0],[0,0,0]]), n: [D.nearest([0, 1, 2], 1.4), "
                 "D.nearest([0, 1, 2], 7), D.nearest([], 1)]};")
    assert np.allclose(out["a"], [0, 1, 2, 2 + 2 ** 0.5])
    assert out["n"] == [1, 2, -1]
