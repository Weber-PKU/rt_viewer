"""The HTTP layer and the project convention: status codes, same-origin checks, manifest validation, run checks."""
from __future__ import annotations

import http.client
import json
import shutil
import threading

import pytest

from conftest import BASE_RUN, PROJECT, TMP

import engine as E
import projects as P
import server


@pytest.fixture(scope="module")
def srv(synth):
    keep, P.RECENT = P.RECENT, TMP / "recent.json"              # the user's recent projects stay untouched
    store = E.Store([PROJECT], cache_gb=1)
    s, key, proj = synth
    store.open_project(proj, allow_outside_lib=True)            # the synthetic project, trusted like --project
    httpd = server.make_server(store, "127.0.0.1", 0)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    yield httpd.server_address[1], store
    httpd.shutdown()
    P.RECENT = keep


def req(port, method, path, body=None, headers=None, raw=None):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=120)
    h = {"Host": f"localhost:{port}"}
    if body is not None:
        raw = json.dumps(body).encode()
        h["Content-Type"] = "application/json"
    h.update(headers or {})
    c.request(method, path, body=raw, headers=h)
    r = c.getresponse()
    data = r.read()
    try:
        out = json.loads(data)
    except ValueError:
        out = data
    return r.status, out


def run_id(store):
    key = next(k for k, p in store.projects.items() if p.path == PROJECT.resolve())
    return f"{key}:{BASE_RUN}"


def test_link_ok(srv):
    port, store = srv
    rid = run_id(store)
    lid = sorted(store.run(rid).link)[0]
    st, out = req(port, "POST", "/api/link", {"run": rid, "link": lid, "settings": {"time": {"span_ms": 0}}})
    assert st == 200, out
    assert out["link"]["id"] == lid


@pytest.mark.parametrize("case,code", [
    ("bad_json", 400), ("text_plain", 415), ("bad_settings", 400), ("missing_run", 400), ("unknown_run", 404),
    ("unknown_link", 404), ("bad_link", 400), ("huge", 413), ("cross_origin", 403), ("foreign_host", 403),
    ("scene_xml", 404), ("run_no_id", 400), ("misaligned", 422), ("close_unknown", 404), ("open_missing", 400)])
def test_status_codes(srv, case, code):
    port, store = srv
    rid = run_id(store)
    lid = sorted(store.run(rid).link)[0]
    synth_key = next(k for k, p in store.projects.items() if p.path != PROJECT.resolve())
    if case == "bad_json":
        st, _ = req(port, "POST", "/api/link", raw=b"{bad json", headers={"Content-Type": "application/json"})
    elif case == "text_plain":                      # a CORS "simple" request: refused before anything runs
        st, _ = req(port, "POST", "/api/link", raw=json.dumps({"run": rid, "link": lid}).encode(),
                    headers={"Content-Type": "text/plain"})
    elif case == "bad_settings":
        st, _ = req(port, "POST", "/api/link", {"run": rid, "link": lid, "settings": {"filters": {"classes": ["bogus"]}}})
    elif case == "missing_run":
        st, _ = req(port, "POST", "/api/link", {"link": lid})
    elif case == "unknown_run":
        st, _ = req(port, "POST", "/api/link", {"run": "nope:x", "link": lid})
    elif case == "unknown_link":
        st, _ = req(port, "POST", "/api/link", {"run": rid, "link": 99999})
    elif case == "bad_link":
        st, _ = req(port, "POST", "/api/link", {"run": rid, "link": "abc"})
    elif case == "huge":
        st, _ = req(port, "POST", "/api/link", raw=b"{}", headers={"Content-Type": "application/json",
                                                                    "Content-Length": str(server.MAX_BODY + 1)})
    elif case == "cross_origin":
        st, _ = req(port, "POST", "/api/projects/open", {"path": str(PROJECT)}, headers={"Origin": "http://evil.example"})
    elif case == "foreign_host":                    # DNS rebinding: another name pointing at 127.0.0.1
        st, _ = req(port, "GET", "/api/runs", headers={"Host": f"evil.example:{port}"})
    elif case == "scene_xml":
        st, _ = req(port, "GET", f"/api/scene?run={rid}&file=scene.xml")
    elif case == "run_no_id":
        st, _ = req(port, "GET", "/api/run")
    elif case == "misaligned":
        mid = f"{synth_key}:site/grp/misaligned"
        st, _ = req(port, "POST", "/api/link", {"run": mid, "link": store.run(mid).station_links["J"][0]})
    elif case == "close_unknown":
        st, _ = req(port, "POST", "/api/projects/close", {"key": "nope"})
    elif case == "open_missing":
        st, _ = req(port, "POST", "/api/projects/open", {"path": str(TMP / "does_not_exist")})
    assert st == code, case


def test_same_origin_page_requests_pass(srv):
    port, store = srv
    st, out = req(port, "GET", "/api/runs", headers={"Origin": f"http://localhost:{port}"})
    assert st == 200 and out["runs"]
    st, out = req(port, "POST", "/api/projects/open", {"path": str(PROJECT)}, headers={"Origin": f"http://localhost:{port}"})
    assert st == 200, out                            # opening a project by typing its folder keeps working
    st, out = req(port, "GET", f"/api/scene?run={run_id(store)}&file=" + out["runs"][0]["id"])
    assert st == 404


def test_remote_server_refuses_project_changes():
    store = E.Store((), cache_gb=0.1)
    h = type("H", (server.Handler,), {"store": store, "bind_host": "0.0.0.0", "allow_remote_projects": False})
    inst = h.__new__(h)
    assert not inst._may_open()
    h2 = type("H2", (server.Handler,), {"store": store, "bind_host": "0.0.0.0", "allow_remote_projects": True})
    assert h2.__new__(h2)._may_open()


# ------------------------------------------------------------------------------------------- manifests
def _manifest(tmp, m, name="p"):
    d = tmp / name
    d.mkdir(parents=True, exist_ok=True)
    (d / ".rtviewer").write_text(m if isinstance(m, str) else json.dumps(m), encoding="utf-8")
    return d


@pytest.mark.parametrize("m,msg", [
    ("{not json", "not valid JSON"), ([], "JSON object"), ({"rtviewer": 2, "runs": ["r"], "library": {"rtlib": "."}}, "version"),
    ({"rtviewer": 1, "library": {"rtlib": "."}}, "missing field 'runs'"),
    ({"rtviewer": 1, "runs": "rt_runs", "library": {"rtlib": "."}}, "runs must be"),
    ({"rtviewer": 1, "runs": ["r"], "library": "rtlib"}, "library.rtlib"),
    ({"rtviewer": 1, "runs": ["r"], "library": {"rtlib": 3}}, "library.rtlib"),
    ({"rtviewer": 1, "runs": ["r"], "library": {"rtlib": "."}, "name": 5}, "name must be"),
    ({"rtviewer": 1, "runs": ["r"], "library": {"rtlib": "."}, "formats": ["x"]}, "formats must")])
def test_manifest_validation(m, msg):
    tmp = TMP / "manifests"
    d = _manifest(tmp, m)
    try:
        with pytest.raises(P.ProjectError, match=msg):
            P.read_manifest(d)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def test_rtlib_outside_the_project_needs_trust():
    tmp = TMP / "outside"
    lib = (PROJECT / json.loads((PROJECT / ".rtviewer").read_text())["library"]["rtlib"]).resolve()   # the folder holding rtlib
    d = _manifest(tmp, {"rtviewer": 1, "runs": ["r"], "library": {"rtlib": str(lib)}})
    try:
        with pytest.raises(P.ProjectError, match="outside the project folder"):
            P.open_project(d, set())
        assert P.open_project(d, set(), allow_outside_lib=True).lib is not None
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def test_rtlib_capabilities_are_checked():
    tmp = TMP / "badlib"
    d = _manifest(tmp, {"rtviewer": 1, "runs": ["r"], "library": {"rtlib": "."}})
    pkg = d / "rtlib"
    pkg.mkdir()
    (pkg / "__init__.py").write_text("", encoding="utf-8")
    for m in ("devices", "rawpaths", "synth", "metrics"):
        (pkg / f"{m}.py").write_text("", encoding="utf-8")
    try:
        with pytest.raises(P.ProjectError, match="lacks"):
            P.open_project(d, set())
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def test_project_keys_are_stable():
    o = dict(allow_outside_lib=True)              # campus_rt's rtlib lives in sionna-rt-weber/rtflow (trusted via --project)
    a = P.open_project(PROJECT, set(), **o)
    b = P.open_project(PROJECT, {a.key}, **o)
    assert a.key == "base" and b.key.startswith("base-") and b.key == P.open_project(PROJECT, {a.key}, **o).key


def test_access_key(srv):
    """With a key set, nothing is answered without it; the link that carries it stores a cookie and hides the key."""
    _, store = srv
    key = "k3y" * 8
    httpd = server.make_server(store, "127.0.0.1", 0, key=key)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    port = httpd.server_address[1]
    try:
        for path in ("/", "/api/runs", "/static/js/main.js", "/?key=wrong", "/api/runs?key="):
            assert req(port, "GET", path)[0] == 401
        assert req(port, "POST", "/api/projects/close", {"key": key})[0] == 401     # the body is no place for it
        c = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
        c.request("GET", f"/?view=export&key={key}", headers={"Host": f"localhost:{port}"})
        r = c.getresponse()
        assert r.status == 303 and r.getheader("Location") == "/?view=export" and "HttpOnly" in r.getheader("Set-Cookie")
        cookie = {"Cookie": r.getheader("Set-Cookie").split(";")[0]}
        assert req(port, "GET", "/api/runs", headers=cookie)[0] == 200
        assert req(port, "GET", "/api/runs", headers={"Cookie": cookie["Cookie"] + "x"})[0] == 401
    finally:
        httpd.shutdown()


def test_the_page_and_the_server_say_their_version(srv, monkeypatch):
    port, store = srv
    page = req(port, "GET", "/")[1].decode()
    assert f'<meta name="rtv-version" content="{P.VERSION}">' in page
    assert req(port, "GET", "/api/runs")[1]["viewer"] == {"version": P.VERSION}
    monkeypatch.setattr(P, "VERSION", "0.9.0")                         # a server that started before an update of the files
    assert req(port, "GET", "/api/runs")[1]["viewer"]["version"] == "0.9.0" and 'content="0.9.0"' not in req(port, "GET", "/")[1].decode()


def test_an_engine_that_does_not_fit_is_named(srv, monkeypatch, tmp_path):
    import tools
    port, store = srv
    a = req(port, "GET", "/api/about")[1]
    assert a["tools"]["problem"] is None and a["tools"]["interface"] >= tools.NEEDS and a["version"] == P.VERSION
    monkeypatch.setattr(tools, "NEEDS", 99)
    assert "older than this viewer needs" in req(port, "GET", "/api/about")[1]["tools"]["problem"]
    spec = {"spec": {"run": run_id(store)}}
    st, out = req(port, "POST", "/api/export/plan", spec)
    assert st == 422 and "update sionna-rt-weber" in out["error"]
    monkeypatch.setattr(tools, "SIM", tmp_path / "none")
    assert "clone github.com/Weber-PKU/sionna-rt-weber" in req(port, "GET", "/api/about")[1]["tools"]["problem"]


def test_a_static_export_is_checked_before_it_starts(srv):
    port, store = srv
    ask = lambda **s: req(port, "POST", "/api/export/plan", {"spec": {"run": run_id(store), "diffuse": "full", **s}})
    assert ask()[0] == 200
    for spec, words in (({"settings": {"bs": {"polarization": "V"}}}, "hold for cross-polarised"), ({"settings": {"bs": {"orientation_deg": [1, 2, 3]}}}, "own orientation"),
                        ({"settings": {"bs": {"polarisation": "V"}}}, "polarisation"), ({"filters": {"classes": ["diffuse"]}, "diffuse": "none"}, "selection is empty")):
        st, out = ask(**spec)
        assert st == 400 and words in out["error"], (spec, out)
    assert ask(settings={"bs": {"polarization": "V"}}, diffuse="none")[0] == 200


def test_jobs_and_trials_only_for_who_may_use_this_computer(monkeypatch):
    """On localhost or with the access key; a server that others reach without one shows the page but writes no job and uses no GPU."""
    import trial
    monkeypatch.setattr(trial, "problem", lambda: None)
    h = type("H", (server.Handler,), {"__init__": lambda self: None})()
    for host, key, allowed in (("127.0.0.1", None, True), ("0.0.0.0", None, False), ("0.0.0.0", "k" * 20, True)):
        h.bind_host, h.key = host, key
        assert (h._trial_problem() is None) is allowed
        if not allowed:
            for what in ("save", "trial"):
                with pytest.raises(server.HttpError) as e:
                    h._new_post(what, {"job": {}, "rays": 1e6, "links": [["N", 0]]})
                assert e.value.code == 403 and "key" in str(e.value)


def test_a_refused_body_does_not_cost_the_answer(srv):
    """A request refused before its body was read is still answered, every time, also with a body that fills the buffers."""
    port, _ = srv
    for k in range(60):
        c = http.client.HTTPConnection("localhost", port, timeout=20)
        c.request("POST", "/api/link", body=b"x" * 500_000, headers={"Content-Type": "text/plain"} if k % 2 else {"Content-Type": "application/json", "Origin": "http://elsewhere"})
        r = c.getresponse()
        assert r.status == (415 if k % 2 else 403) and b"error" in r.read()
