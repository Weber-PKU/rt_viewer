"""The HTTP layer and the project convention: status codes, same-origin checks, manifest validation, run checks."""
from __future__ import annotations

import http.client
import io
import json
import shutil
import socket
import sys
import threading
import time
import zipfile

import pytest

from conftest import BASE_RUN, PROJECT, TMP

import engine as E
import projects as P
import reader
import server


@pytest.fixture(scope="module")
def srv(synth):
    keep, P.RECENT = P.RECENT, TMP / "recent.json"              # the user's recent projects stay untouched
    store = E.Store([PROJECT], cache_gb=1)
    s, key, proj = synth
    store.open_project(proj)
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
    for given, allowed in (({}, False), ({"key": "k" * 20}, False), ({"allow_remote_projects": True}, False), ({"allow_remote_projects": True, "key": "k" * 20}, True)):
        h = type("H", (server.Handler,), {"bind_host": "0.0.0.0", **given})
        assert h.__new__(h)._may_open() is allowed, given


# ------------------------------------------------------------------------------------------- manifests
def _manifest(tmp, m, name="p"):
    d = tmp / name
    d.mkdir(parents=True, exist_ok=True)
    (d / ".rtviewer").write_text(m if isinstance(m, str) else json.dumps(m), encoding="utf-8")
    return d


@pytest.mark.parametrize("m,msg", [
    ("{not json", "not valid JSON"), ([], "JSON object"), ({"rtviewer": 2, "runs": ["r"]}, "version"),
    ({"rtviewer": 1}, "missing field 'runs'"),
    ({"rtviewer": 1, "runs": "rt_runs"}, "runs must be"),
    ({"rtviewer": 1, "runs": ["r"], "name": 5}, "name must be")])
def test_manifest_validation(m, msg):
    tmp = TMP / "manifests"
    d = _manifest(tmp, m)
    try:
        with pytest.raises(P.ProjectError, match=msg):
            P.read_manifest(d)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def test_nothing_of_a_project_is_executed():
    """A project brings its own reader and code for Python anywhere. The viewer reads its runs without them."""
    tmp = TMP / "foreign"
    d = _manifest(tmp, {"rtviewer": 1, "name": "foreign", "runs": ["rt_runs"], "library": {"rtlib": "."}})
    shutil.copytree(PROJECT / "rt_runs", d / "rt_runs")
    mark = tmp / "it_ran"
    for package in ("rtlib", "code/sim"):
        (d / package).mkdir(parents=True)
        for f in ("__init__.py", "devices.py", "run.py", "exportspec.py"):
            (d / package / f).write_text(f"open({str(mark)!r}, 'w')\n", encoding="utf-8")
    try:
        store = E.Store([d], cache_gb=0.5)
        rid = f"foreign:{BASE_RUN}"
        lid = min(store.run(rid).link)
        assert E.compute_link(store, rid, lid, {"time": {"span_ms": 0}}, want_h=False)["counts"]["total"]["all"] > 0
        import export
        assert export.plan(store, {"run": rid, "links": [lid]})["links"] == 1 and not mark.exists()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def test_what_is_not_read_is_named_in_one_sentence():
    tmp = TMP / "older"
    d = _manifest(tmp, {"rtviewer": 1, "name": "older", "runs": ["rt_runs"]})
    for name in ("earlier", "torn"):
        shutil.copytree(PROJECT / "rt_runs" / BASE_RUN, d / "rt_runs" / name)
    f = d / "rt_runs/earlier/run.json"
    f.write_text(json.dumps({**json.loads(f.read_text(encoding="utf-8")), "format": "campus_rt.rt_run/1"}), encoding="utf-8")
    (d / "rt_runs/torn/raw/J_pass2.npz").unlink()
    try:
        (p,) = E.Store([d], cache_gb=0.5).projects.values()
        why = {s["path"].replace("\\", "/").rsplit("/", 1)[1]: s["reason"] for s in p.summary()["skipped"]}
        assert p.summary()["runs"] == 0 and "campus_rt.rt_run/1" in why["earlier"] and "still/1" in why["earlier"]
        assert "damaged" in why["torn"] and "J_pass2.npz" in why["torn"]
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def test_project_keys_are_stable():
    a = P.open_project(PROJECT, set())
    b = P.open_project(PROJECT, {a.key})
    assert a.key == "base" and b.key.startswith("base-") and b.key == P.open_project(PROJECT, {a.key}).key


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
    assert req(port, "GET", "/api/runs")[1]["viewer"] == {"version": P.VERSION, "read_only": None, "problem": None}
    monkeypatch.setattr(P, "VERSION", "0.9.0")                         # a server that started before an update of the files
    assert req(port, "GET", "/api/runs")[1]["viewer"]["version"] == "0.9.0" and 'content="0.9.0"' not in req(port, "GET", "/")[1].decode()


def test_an_engine_that_does_not_fit_is_named(srv, monkeypatch, tmp_path):
    import tools
    port, store = srv
    a = req(port, "GET", "/api/about")[1]
    assert a["tools"]["problem"] is None and a["tools"]["interface"] >= reader.NEEDS and a["version"] == P.VERSION
    monkeypatch.setattr(reader, "NEEDS", 99)
    assert "older than this viewer needs" in req(port, "GET", "/api/about")[1]["tools"]["problem"]
    spec = {"spec": {"run": run_id(store)}}
    st, out = req(port, "POST", "/api/export/plan", spec)
    assert st == 422 and "update sionna-rt-weber" in out["error"]
    monkeypatch.setattr(reader, "SIM", tmp_path / "none")
    assert "clone github.com/Weber-PKU/sionna-rt-weber" in req(port, "GET", "/api/about")[1]["tools"]["problem"]


def test_a_static_export_is_checked_before_it_starts(srv):
    port, store = srv
    ask = lambda **s: req(port, "POST", "/api/export/plan", {"spec": {"run": run_id(store), "diffuse": "full", **s}})
    assert ask()[0] == 200
    for spec, words in (({"settings": {"bs": {"polarization": "V"}}}, "hold for a cross-polarised station only"), ({"settings": {"bs": {"orientation_deg": [1, 2, 3]}}}, "own orientation"),
                        ({"settings": {"bs": {"polarisation": "V"}}}, "polarisation"), ({"filters": {"classes": []}}, "selection is empty")):
        st, out = ask(**spec)
        assert st == 400 and words in out["error"], (spec, out)
    assert ask(settings={"bs": {"polarization": "V"}}, diffuse="none")[0] == 200


def test_a_static_export_is_the_channel_the_page_shows(srv, monkeypatch):
    """A still run goes through the engine's tool like any other, all its diffuse paths included, and its record says what it is of."""
    import base64

    import numpy as np

    import export
    port, store = srv
    monkeypatch.setattr(export, "TIMES", TMP / "times.json")
    rid = run_id(store)
    links = sorted(store.run(rid).link)[:2]
    st, job = req(port, "POST", "/api/export/start", {"spec": {"run": rid, "name": "still", "links": links, "diffuse": "full", "device": "cpu"}})
    assert st == 200, job
    t0 = time.time()
    while (x := req(port, "GET", f"/api/exports?run={rid}")[1]["exports"][0])["status"] == "running" and time.time() - t0 < 100:
        time.sleep(0.2)
    assert x["status"] == "done" and x["links"] == 2 and x["error"] is None, x
    out = P.Path(x["path"])
    record = json.loads((out / "export.json").read_text(encoding="utf-8"))
    assert record["run"]["digest"] == store.run(rid).data.identity["digest"] and record["sizes"]
    for lid in links:
        a = req(port, "POST", "/api/link", {"run": rid, "link": lid, "settings": {"time": {"span_ms": 0}}, "want_h": False})[1]["H0"]
        page = np.frombuffer(base64.b64decode(a["b64"]), np.float32).reshape(a["shape"])
        page = page[..., 0] + 1j * page[..., 1]
        H = np.load(out / f"H_link{lid}.npy")[0].reshape(page.shape)
        assert np.linalg.norm(H - page) < 3e-5 * np.linalg.norm(page)
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
    c.request("GET", f"/api/export/download?run={rid}&id={x['id']}")
    r = c.getresponse()
    data = r.read()
    assert r.status == 200 and len(data) == int(r.headers["Content-Length"]) and x["id"] in r.headers["Content-Disposition"]
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        top, = {n.split("/")[0] for n in z.namelist()}
        assert z.testzip() is None and len(z.namelist()) > 2 and {n.removeprefix(top + "/"): z.read(n) for n in z.namelist()} == {f.relative_to(out).as_posix(): f.read_bytes() for f in out.rglob("*") if f.is_file()}
    opened = []
    monkeypatch.setattr(export, "show", lambda store, run, id: opened.append(id) or {"ok": True})
    for screen, code in ((True, 200), (False, 403)):         # a page on this computer opens the folder; through a tunnel to a server it cannot
        monkeypatch.setattr(export, "has_screen", lambda: screen)
        assert req(port, "GET", f"/api/exports?run={rid}")[1]["at_hand"] is screen
        assert req(port, "POST", "/api/export/show", {"run": rid, "id": x["id"]})[0] == code
    assert opened == [x["id"]]
    (out / "export.json").write_text(json.dumps({**record, "status": "stopped"}), encoding="utf-8")
    for wrong, code in ((x["id"], 400), ("..", 404), ("../runs", 404), ("", 400)):
        assert req(port, "GET", f"/api/export/download?run={rid}&id={wrong}")[0] == code, wrong
    shutil.rmtree(out)


@pytest.fixture
def started(srv):
    """Starts further servers on the same store: started(key=..., bind_host=...) -> server; bind_host is what it believes to listen on."""
    servers = []

    def start(bind_host="127.0.0.1", **kw):
        httpd = server.make_server(srv[1], "127.0.0.1", 0, **kw)
        httpd.RequestHandlerClass.bind_host = bind_host
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        servers.append(httpd)
        return httpd
    yield start
    for s in servers:
        s.shutdown()
        s.server_close()


def test_without_a_key_others_may_only_look(srv, started, monkeypatch):
    """A server that others reach without a key shows the runs. It starts, stops, deletes, saves and opens nothing."""
    import trial
    monkeypatch.setattr(trial, "problem", lambda: None)
    rid, open_, keyed = run_id(srv[1]), started("0.0.0.0").server_address[1], started("0.0.0.0", key="k" * 20).server_address[1]
    everything = {"run": rid, "id": "none", "spec": {"run": rid}, "job": {}, "rays": 1e6, "links": [["N", 0]], "path": str(TMP / "none"), "key": "none"}
    assert {"/api/export/start", "/api/export/stop", "/api/export/resume", "/api/export/discard", "/api/export/test", "/api/new/save", "/api/new/trial"} <= server.WRITES
    for path in server.WRITES:
        st, out = req(open_, "POST", path, everything)
        assert st == 403 and "--key-file" in out["error"], path
        assert req(keyed, "POST", path, everything)[0] == 401
    assert req(open_, "GET", "/api/runs")[1]["viewer"]["read_only"] and req(open_, "GET", f"/api/exports?run={rid}")[0] == 200
    assert req(open_, "POST", "/api/export/plan", {"spec": {"run": rid}})[0] == 200
    cookie = {"Cookie": f"rtv_key_{keyed}={'k' * 20}"}
    assert req(keyed, "GET", "/api/runs", headers=cookie)[1]["viewer"]["read_only"] is None
    assert req(keyed, "POST", "/api/export/discard", everything, headers=cookie)[0] == 404              # it may, and there is no such export


@pytest.mark.parametrize("given,said", [
    (["--host", "0.0.0.0"], "--key-file"), (["--host", "", "--port", "1"], "--key-file"), (["--read-only"], "others reach"),
    (["--host", "0.0.0.0", "--read-only", "--allow-remote-projects"], "without --allow-remote-projects"), (["--host", "0.0.0.0", "--read-only", "--key-file", "k"], "not allowed with"),
    (["--host", "0.0.0.0", "--read-only"], "--projects-root or --project"), (["--host", "0.0.0.0", "--key-file", "k"], "--projects-root or --project")])
def test_an_open_address_needs_a_key_or_a_word(monkeypatch, capsys, given, said):
    monkeypatch.setattr(sys, "argv", ["server.py", *given])
    monkeypatch.setattr(server, "make_server", lambda *a: pytest.fail("it would listen"))
    with pytest.raises(SystemExit) as e:
        server.main()
    assert e.value.code == 2 and said in capsys.readouterr().err


def test_the_projects_of_the_last_session_are_not_opened_for_others(monkeypatch, tmp_path):
    """Also where its page may open any: it begins empty."""
    seen = []
    (tmp_path / "key").write_text("k" * 20)
    monkeypatch.setattr(P, "recent", lambda: [str(PROJECT)])
    monkeypatch.setattr(P, "remember_all", lambda folders: None)

    def make(store, *a):
        seen.append(len(store.projects))
        raise OSError("no")
    monkeypatch.setattr(server, "make_server", make)
    for given in ([], ["--host", "0.0.0.0", "--allow-remote-projects", "--key-file", str(tmp_path / "key")]):
        monkeypatch.setattr(sys, "argv", ["server.py", *given])
        with pytest.raises(SystemExit):
            server.main()
    assert seen == [1, 0]


# ------------------------------------------------------------------------------------------- slow and many requests
def say(port, text: bytes, seconds=10.0):
    s = socket.create_connection(("127.0.0.1", port), timeout=seconds)
    s.sendall(text)
    return s


def rest(s) -> bytes:
    out = b""
    while piece := s.recv(1 << 16):
        out += piece
    return out


def test_nothing_is_read_from_who_has_no_key(started):
    """The answer comes at once although the announced body never does, and the connection is soon let go."""
    httpd = started(key="k" * 20)
    t0 = time.time()
    s = say(httpd.server_address[1], b"POST /api/link HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n")
    assert b" 401 " in rest(s) and time.time() - t0 < 1.5
    while httpd.threads._value < server.REQUESTS and time.time() - t0 < 10:
        time.sleep(0.05)
    assert time.time() - t0 < server.LINGER_S + 2


@pytest.mark.parametrize("head", [b"", b"POST /api/link HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n"])
def test_a_request_that_trickles_in_is_given_up(started, monkeypatch, head):
    """The time counts for the whole request: a byte now and then does not extend it."""
    monkeypatch.setattr(server, "READ_S", 1.0)
    httpd = started()
    s, t0 = say(httpd.server_address[1], head), time.time()

    def trickle():
        try:
            while time.time() - t0 < 8:
                s.sendall(b"x")
                time.sleep(0.1)
        except OSError:
            pass
    threading.Thread(target=trickle, daemon=True).start()
    try:
        got = rest(s)
    except ConnectionError:
        got = b""
    assert time.time() - t0 < 4 and (b" 408 " in got if head else b" 200 " not in got)


def test_only_so_many_requests_at_a_time(started, monkeypatch):
    monkeypatch.setattr(server, "REQUESTS", 3)
    monkeypatch.setattr(server, "READ_S", 2.0)
    port = started().server_address[1]
    held = [say(port, b"GET /api/status HTTP/1.1\r\n") for _ in range(3)]
    time.sleep(0.3)
    t0 = time.time()
    assert b" 503 " in rest(say(port, b"GET /api/status HTTP/1.1\r\nHost: localhost\r\n\r\n")) and time.time() - t0 < 1
    held[0].sendall(b"Host: localhost\r\n\r\n")
    assert b" 200 " in rest(held[0])
    time.sleep(0.2)
    assert req(port, "GET", "/api/status")[0] == 200
    time.sleep(2.2)                                                      # the two others have been given up
    assert all(req(port, "GET", "/api/status")[0] == 200 for _ in range(4))


def test_several_pages_may_open_at_once(srv):
    """Connections that arrive while the server is busy wait for it: a page asks for its files all at once, and a refused one is missing."""
    httpd = server.make_server(srv[1], "127.0.0.1", 0)
    try:
        waiting = [say(httpd.server_address[1], b"GET /api/status HTTP/1.1\r\nHost: localhost\r\n\r\n", seconds=2) for _ in range(40)]
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        assert all(b" 200 " in rest(s) for s in waiting)
        httpd.shutdown()
    finally:
        httpd.server_close()


def test_costly_requests_take_turns(srv, started, monkeypatch):
    """While the places for costly requests are taken, the cheap ones are still answered; every place is given back, also after an error."""
    monkeypatch.setattr(server, "TURN_S", 0.5)
    httpd, rid = started(), run_id(srv[1])
    port, ask = httpd.server_address[1], {"run": rid, "link": sorted(srv[1].run(rid).link)[0], "settings": {"time": {"span_ms": 0}}}
    for _ in range(server.WORKERS):
        httpd.places.acquire()
    assert req(port, "POST", "/api/link", ask)[0] == 503 and req(port, "GET", "/api/status")[0] == 200
    for _ in range(server.WORKERS):
        httpd.places.release()
    assert [req(port, "POST", "/api/link", {**ask, "link": x})[0] for x in (ask["link"], 99999, "abc")] == [200, 404, 400]
    assert httpd.places._value == server.WORKERS


def test_who_does_not_read_the_answer_is_let_go(started, monkeypatch):
    monkeypatch.setattr(server, "WRITE_S", 0.5)
    monkeypatch.setattr(server.Handler, "_get", lambda self: self._send(200, bytes(64 << 20)))
    httpd = started()
    s = say(httpd.server_address[1], b"GET /api/status HTTP/1.1\r\nHost: localhost\r\n\r\n")
    t0 = time.time()
    time.sleep(0.2)
    while httpd.threads._value < server.REQUESTS and time.time() - t0 < 10:
        time.sleep(0.05)
    assert time.time() - t0 < 3
    s.close()


def test_a_refused_body_does_not_cost_the_answer(srv):
    """A request refused before its body was read is still answered, every time, also with a body that fills the buffers."""
    port, _ = srv
    for k in range(60):
        c = http.client.HTTPConnection("localhost", port, timeout=20)
        c.request("POST", "/api/link", body=b"x" * 500_000, headers={"Content-Type": "text/plain"} if k % 2 else {"Content-Type": "application/json", "Origin": "http://elsewhere"})
        r = c.getresponse()
        assert r.status == (415 if k % 2 else 403) and b"error" in r.read()
