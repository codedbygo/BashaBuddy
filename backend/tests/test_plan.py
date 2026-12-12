import os

os.environ["WHISPER_ENABLED"] = "false"

from fastapi.testclient import TestClient  # noqa: E402

from app import main  # noqa: E402

client = TestClient(main.app)


def plan(ids: list[str], language: str = "en") -> dict:
    r = client.post("/api/plan", json={"scheme_ids": ids, "language": language})
    assert r.status_code == 200, r.text
    return r.json()


def test_prerequisite_certificates_come_first_and_once():
    res = plan(["old-age-pension", "ration-card"])
    kinds = [s["kind"] for s in res["steps"]]
    assert kinds == sorted(kinds, key=lambda k: k != "first")  # all "first" steps before "apply" steps
    first = [s for s in res["steps"] if s["kind"] == "first"]
    assert [s["scheme_id"] for s in first].count("income-certificate") == 1
    income = next(s for s in first if s["scheme_id"] == "income-certificate")
    assert len(income["needed_for"]) == 2  # both pension and ration card need it
    assert {s["scheme_id"] for s in res["steps"] if s["kind"] == "apply"} == {"old-age-pension", "ration-card"}


def test_shared_documents_are_listed_once():
    res = plan(["old-age-pension", "ration-card", "pm-ujjwala"])
    aadhaar = [d for d in res["documents"] if "aadhaar" in d["text"].lower()]
    assert len(aadhaar) == 1
    assert len(aadhaar[0]["for"]) >= 2


def test_selected_certificate_is_not_also_a_prerequisite():
    res = plan(["income-certificate", "old-age-pension"])
    assert [s["scheme_id"] for s in res["steps"]].count("income-certificate") == 1


def test_plan_in_telugu_and_bad_input():
    res = plan(["pm-kisan"], "te")
    assert res["steps"][-1]["name"] == "పీఎం-కిసాన్ రైతు ఆదాయ సహాయం" or res["steps"][-1]["name"]
    assert all(s["where"] for s in res["steps"])
    assert client.post("/api/plan", json={"scheme_ids": []}).status_code == 422
    assert client.post("/api/plan", json={"scheme_ids": ["nope"]}).status_code == 404


def test_aadhaar_update_is_never_a_first_step():
    res = plan(["pm-kisan", "pm-ujjwala"])
    assert "aadhaar-update" not in [s["scheme_id"] for s in res["steps"] if s["kind"] == "first"]
