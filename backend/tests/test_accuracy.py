import os

os.environ["WHISPER_ENABLED"] = "false"

from app.accuracy import evaluate  # noqa: E402


def test_accuracy_on_real_style_questions():
    res = evaluate()
    misses = "\n".join(f"[{f['lang']}] {f['q']}: got {f['got_intent']}/{f['got_scheme']}" for f in res["failures"])
    assert res["accuracy"] >= 0.9, f"{res['correct']}/{res['total']}\n{misses}"


def test_no_confident_mistakes():
    # Answering about the wrong service sends a family on a wasted trip. Zero allowed.
    assert evaluate()["confident_mistakes"] == []


def test_stats_endpoint_reports_live_numbers():
    from fastapi.testclient import TestClient

    from app import assistant, main

    r = TestClient(main.app).get("/api/stats")
    assert r.status_code == 200
    body = r.json()
    assert body["schemes"] == len(assistant.SCHEMES)
    assert 0 < body["schemes_with_rules"] <= body["schemes"]
    assert body["accuracy"]["total"] >= 100
    assert set(body["accuracy"]["by_language"]) == set(body["languages"])
    assert "sensitive_info" in body["safety_checks"]
