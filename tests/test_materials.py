"""Changed materials: the sets that are kept under a name, and that the engine takes what the page writes. The window itself: sites_check.mjs."""
from __future__ import annotations

import json
import threading

import pytest

import engine as E
import materials

SET = {"brick_wall": {"model": {"law": [5.1, 0, 0.029, 0]}, "thickness_m": 1, "rt_thickness_m": 1, "scattering": {"S": 0.4, "pattern": "directive", "alpha_r": 4, "K_x": 0.2}}}


@pytest.fixture
def own(tmp_path, monkeypatch):
    monkeypatch.setattr(materials, "OWN", tmp_path / "remembered" / "materials.json")
    return materials.OWN


def test_sets_are_kept_replaced_renamed_and_deleted(own):
    assert materials.own()["own"] == []
    r = materials.save({"name": " old   facades ", "materials": SET, "carrier_hz": 3.5e9})
    assert [(x["name"], x["materials"], x["carrier_hz"]) for x in r["own"]] == [("old facades", SET, 3.5e9)] and r["at"] < materials.own()["at"]
    with pytest.raises(E.BadRequest, match="there is a set of materials 'old facades' already"):
        materials.save({"name": "old facades", "materials": SET, "carrier_hz": 3.5e9})
    new = materials.save({"name": "old facades", "materials": {"lawn_ground": {"thickness_m": 1}}, "carrier_hz": 28e9, "replace": True})
    assert len(new["own"]) == 1 and new["item"]["rev"] != r["item"]["rev"]
    with pytest.raises(E.BadRequest, match="changed meanwhile"):
        materials.delete({"name": "old facades", "rev": r["item"]["rev"]})
    assert materials.rename({"name": "old facades", "to": "new"})["item"]["name"] == "new"
    assert materials.delete({"name": "new"})["own"] == []
    with pytest.raises(E.NotFound):
        materials.delete({"name": "new"})


@pytest.mark.parametrize("bad", [{"materials": {}}, {"materials": [1]}, {"materials": {"brick_wall": 3}}, {"materials": {"brick_wall": {"thickness_m": float("nan")}}}, {"carrier_hz": "3.5"}, {"carrier_hz": True},
                                 {"name": " "}, {"name": 5}, {"materials": {"x": {"notes": "a" * 30_000}}}])
def test_what_is_no_set_is_not_kept(own, bad):
    with pytest.raises(E.BadRequest):
        materials.save({"name": "a", "materials": SET, "carrier_hz": 3.5e9, **bad})
    assert not own.exists()


def test_a_damaged_row_hides_no_other_and_a_damaged_file_is_not_written_over(own):
    own.parent.mkdir(parents=True)
    own.write_text(json.dumps([{"name": "good", "materials": SET, "carrier_hz": 3.5e9}, {"name": "empty"}, 7]))
    told = materials.own()["own"]
    assert told[0]["materials"] == SET and all(x["problem"] for x in told[1:])
    own.write_text("{")
    assert materials.own()["own"] == []
    with pytest.raises(E.BadRequest, match="cannot be read"):
        materials.save({"name": "a", "materials": SET, "carrier_hz": 3.5e9})
    assert own.read_text() == "{"


def test_over_http(own):
    import server
    from conftest import PROJECT
    from test_server import req
    s = server.make_server(E.Store([PROJECT], cache_gb=1), port=0)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    try:
        port = s.server_address[1]
        assert req(port, "GET", "/api/materials")[1]["own"] == []
        assert req(port, "POST", "/api/materials/save", {"name": "a", "materials": SET, "carrier_hz": 3.5e9})[1]["item"]["name"] == "a"
        assert req(port, "POST", "/api/materials/save", {"name": "a", "materials": SET, "carrier_hz": 3.5e9})[0] == 400
        assert req(port, "POST", "/api/materials/delete", {"name": "b"})[0] == 404 and req(port, "POST", "/api/materials/delete", {"name": "a"})[1]["own"] == []
    finally:
        s.shutdown(), s.server_close()
