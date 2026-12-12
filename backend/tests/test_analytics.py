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
