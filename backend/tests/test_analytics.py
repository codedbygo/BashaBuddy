import os
import sqlite3

os.environ.setdefault("WHISPER_ENABLED", "false")

from fastapi.testclient import TestClient  # noqa: E402

from app import analytics, main  # noqa: E402

client = TestClient(main.app)


def _fresh(tmp_path, monkeypatch):
    monkeypatch.setattr(analytics, "DB_PATH", str(tmp_path / "a.db"))


def test_counts_chats_by_language_intent_service_and_voice(tmp_path, monkeypatch):
    _fresh(tmp_path, monkeypatch)
    client.post("/api/chat", json={"message": "ration card documents", "language": "en"})
    client.post("/api/chat", json={"message": "how to get a driving licence", "language": "en", "voice": True})
    client.post("/api/chat", json={"message": "ration card in marathi please", "language": "en"})
    client.post("/api/chat", json={"message": "ration card documents", "language": "hi", "replay": True})  # language switch
    client.post("/api/feedback", json={"helpful": True})
    client.post("/api/eligibility", json={"age": 70, "language": "ta"})
    s = client.get("/api/analytics").json()
    assert s["chats"] == 3 and s["voice"] == 1 and s["finder"] == 1
    assert s["languages"] == {"en": 2, "mr": 1}  # counted in the language the answer was given in
    assert s["services"]["ration-card"] == 2
    assert s["not_covered"] == s["intents"].get("unknown", 0)
    assert s["feedback"] == {"helpful": 1, "not_helpful": 0}
    assert len(s["days"]) == 14 and s["days"][-1]["day"] == analytics.today() and s["days"][-1]["chats"] == 3


def test_stores_counts_only_never_text(tmp_path, monkeypatch):
    _fresh(tmp_path, monkeypatch)
    client.post("/api/chat", json={"message": "my phone is 9876543210 ration card", "language": "en"})
    con = sqlite3.connect(analytics.DB_PATH)
    dump = " ".join(str(v) for row in con.execute("SELECT * FROM counts") for v in row)
    con.close()
    assert "9876543210" not in dump and "phone" not in dump


def test_a_broken_database_never_breaks_an_answer(tmp_path, monkeypatch):
    monkeypatch.setattr(analytics, "DB_PATH", str(tmp_path / "missing-dir" / "a.db"))
    r = client.post("/api/chat", json={"message": "ration card documents", "language": "en"})
    assert r.status_code == 200 and r.json()["scheme"]["id"] == "ration-card"
    assert client.get("/api/analytics").json()["chats"] == 0


def test_counts_people_by_visit_id_and_ranks_top_questions(tmp_path, monkeypatch):
    _fresh(tmp_path, monkeypatch)
    a, b = {"X-Session": "visit-aaaaaaaa"}, {"X-Session": "visit-bbbbbbbb"}
    client.post("/api/chat", json={"message": "ration card documents", "language": "en"}, headers=a)
    client.post("/api/chat", json={"message": "documents for ration card", "language": "te"}, headers=b)
    client.post("/api/chat", json={"message": "who can get old age pension", "language": "en"}, headers=a)
    client.post("/api/eligibility", json={"age": 70}, headers={"X-Session": "visit-cccccccc"})
    client.post("/api/chat", json={"message": "ration card documents"}, headers={"X-Session": "bad id!"})  # ignored
    s = client.get("/api/analytics").json()
    assert s["people"] == 3 and s["days"][-1]["people"] == 3
    assert s["top_questions"][0] == {"service": "ration-card", "intent": "documents", "n": 3}


def test_redis_storage_survives_restarts_and_matches_sqlite(monkeypatch):
    """Vercel path: counts go to Upstash Redis over its REST pipeline API. A fake Upstash server stands in for it."""
    import json
    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer

    hashes: dict[str, dict[str, int]] = {}
    hll: dict[str, set[str]] = {}
    auth: list[str] = []

    class Upstash(BaseHTTPRequestHandler):
        def do_POST(self):
            auth.append(self.headers["Authorization"])
            out = []
            for cmd, *args in json.loads(self.rfile.read(int(self.headers["Content-Length"]))):
                if cmd == "HINCRBY":
                    h = hashes.setdefault(args[0], {})
                    h[args[1]] = h.get(args[1], 0) + int(args[2])
                    out.append({"result": h[args[1]]})
                elif cmd == "HGETALL":
                    out.append({"result": [x for kv in hashes.get(args[0], {}).items() for x in (kv[0], str(kv[1]))]})
                elif cmd == "PFADD":
                    hll.setdefault(args[0], set()).update(args[1:])
                    out.append({"result": 1})
                elif cmd == "PFCOUNT":
                    out.append({"result": len(set().union(*(hll.get(k, set()) for k in args)))})
                else:  # EXPIRE
                    out.append({"result": 1})
            body = json.dumps(out).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass

    server = HTTPServer(("127.0.0.1", 0), Upstash)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setattr(analytics, "REDIS_URL", f"http://127.0.0.1:{server.server_port}")
    monkeypatch.setattr(analytics, "REDIS_TOKEN", "test-token")
    try:
        a, b = {"X-Session": "visit-aaaaaaaa"}, {"X-Session": "visit-bbbbbbbb"}
        client.post("/api/chat", json={"message": "ration card documents", "language": "ta", "voice": True}, headers=a)
        client.post("/api/chat", json={"message": "documents for ration card", "language": "te"}, headers=b)
        client.post("/api/chat", json={"message": "ration card documents", "language": "ta"}, headers=a)
        client.post("/api/feedback", json={"helpful": False})
        s = client.get("/api/analytics").json()
    finally:
        server.shutdown()
    assert auth and all(h == "Bearer test-token" for h in auth)
    assert s["storage"] == "redis"
    assert s["people"] == 2 and s["chats"] == 3 and s["voice"] == 1
    assert s["languages"] == {"ta": 2, "te": 1}
    assert s["top_questions"][0] == {"service": "ration-card", "intent": "documents", "n": 3}
    assert s["feedback"] == {"helpful": 0, "not_helpful": 1}
    assert s["days"][-1]["people"] == 2 and s["days"][-1]["chats"] == 3


def test_redis_down_never_breaks_an_answer(monkeypatch):
    monkeypatch.setattr(analytics, "REDIS_URL", "http://127.0.0.1:9")  # nothing listens here
    monkeypatch.setattr(analytics, "REDIS_TOKEN", "x")
    r = client.post("/api/chat", json={"message": "ration card documents", "language": "en"})
    assert r.status_code == 200 and r.json()["scheme"]["id"] == "ration-card"
    assert client.get("/api/analytics").json()["chats"] == 0


def test_reset_clears_counts_locally_and_is_refused_on_the_hosted_site(tmp_path, monkeypatch):
    _fresh(tmp_path, monkeypatch)
    client.post("/api/chat", json={"message": "ration card documents", "language": "en"}, headers={"X-Session": "a"})
    assert client.get("/api/analytics").json()["chats"] == 1
    after = client.post("/api/analytics/reset").json()
    assert after["chats"] == 0 and after["people"] == 0
    monkeypatch.setenv("VERCEL", "1")
    assert client.post("/api/analytics/reset").status_code == 403
