import os

os.environ["WHISPER_ENABLED"] = "false"

from fastapi.testclient import TestClient  # noqa: E402

from app import assistant, eligibility, main  # noqa: E402

client = TestClient(main.app)


def find(profile: dict, language: str = "en") -> dict:
    r = client.post("/api/eligibility", json={**profile, "language": language})
    assert r.status_code == 200, r.text
    return r.json()


def ids(result: dict) -> list[str]:
    return [m["scheme_id"] for m in result["matches"]]


def test_every_rule_uses_a_known_profile_field():
    for s in assistant.SCHEMES:
        for rule in s.get("match", []):
            assert rule["field"] in eligibility.FIELDS, (s["id"], rule)
            assert {"min", "max", "in", "is"} & rule.keys(), (s["id"], rule)
        for rel in s.get("related", []):
            assert rel in assistant.BY_ID, (s["id"], rel)


def test_elderly_low_income_woman_gets_pension_and_ration_card():
    res = find({"age": 67, "gender": "female", "occupation": "homemaker", "low_income": True})
    assert {"old-age-pension", "ration-card"} <= set(ids(res))
    assert all(m["status"] == "likely" for m in res["matches"][:2])
    pension = next(m for m in res["matches"] if m["scheme_id"] == "old-age-pension")
    assert pension["status"] == "likely"
    assert any("60" in r for r in pension["reasons"])
    assert "national-scholarship" not in ids(res) and "pm-kisan" not in ids(res)
    assert "pmmvy-maternity" not in ids(res)  # a 67-year-old is not asked about maternity support


def test_young_person_does_not_get_pension():
    res = find({"age": 30, "low_income": True})
    assert "old-age-pension" not in ids(res)


def test_farmer_gets_pm_kisan_with_reason_in_telugu():
    res = find({"age": 45, "occupation": "farmer"}, language="te")
    kisan = next(m for m in res["matches"] if m["scheme_id"] == "pm-kisan")
    assert kisan["name"] == assistant.BY_ID["pm-kisan"]["name"]["te"]
    assert any("రైతు" in r for r in kisan["reasons"])


def test_student_gets_scholarship_and_related_certificates():
    res = find({"age": 19, "occupation": "student"})
    assert ids(res)[0] == "national-scholarship"
    related = res["matches"][0]["related"]
    assert {r["scheme_id"] for r in related} >= {"income-certificate", "caste-certificate"}


def test_pregnant_woman_gets_maternity_scheme():
    res = find({"age": 24, "gender": "female", "pregnant": True})
    assert "pmmvy-maternity" in ids(res)
    assert "pmmvy-maternity" not in ids(find({"age": 24, "gender": "male"}))


def test_unknown_answers_give_maybe_not_a_promise():
    # Age 70 but income not said: pension is possible, not likely, and income is listed to confirm.
    res = find({"age": 70})
    pension = next(m for m in res["matches"] if m["scheme_id"] == "old-age-pension")
    assert pension["status"] == "maybe"
    assert "low_income" in pension["to_confirm"]


def test_likely_ranks_before_maybe():
    res = find({"age": 70, "occupation": "farmer"})
    statuses = [m["status"] for m in res["matches"]]
    assert statuses == sorted(statuses, key=lambda s: s != "likely")


def test_nobody_matches_gets_an_honest_message():
    res = find({"age": 35, "gender": "male", "occupation": "worker", "low_income": False})
    assert res["matches"] == []
    assert res["message"]


def test_empty_profile_is_allowed_and_matches_nothing():
    res = find({})
    assert res["matches"] == []


def test_results_carry_source_and_disclaimer():
    res = find({"age": 67, "low_income": True}, language="hi")
    assert res["disclaimer"]
    for m in res["matches"]:
        assert "official_source" in m and "last_verified" in m


def test_bad_input_is_rejected():
    assert client.post("/api/eligibility", json={"age": -1}).status_code == 422
    assert client.post("/api/eligibility", json={"age": 200}).status_code == 422
    assert client.post("/api/eligibility", json={"occupation": "astronaut"}).status_code == 422
    assert client.post("/api/eligibility", json={"language": "fr"}).status_code == 422


# --- read-aloud fallback ------------------------------------------------

def test_tts_returns_audio(monkeypatch):
    import sys
    import types

    class FakeTTS:
        def __init__(self, text, lang, tld):
            self.text, self.lang = text, lang

        def write_to_fp(self, fp):
            fp.write(f"mp3:{self.lang}:{self.text}".encode())

    monkeypatch.setitem(sys.modules, "gtts", types.SimpleNamespace(gTTS=FakeTTS))
    main._synthesise.cache_clear()
    r = client.post("/api/tts", json={"text": "మీకు పెన్షన్ రావచ్చు", "language": "te"})
    assert r.status_code == 200
    assert r.headers["content-type"] == "audio/mpeg"
    assert r.content.startswith(b"mp3:te:")


def test_tts_reports_missing_package_and_bad_input(monkeypatch):
    import sys

    monkeypatch.setitem(sys.modules, "gtts", None)  # import fails as if not installed
    main._synthesise.cache_clear()
    assert client.post("/api/tts", json={"text": "hello", "language": "en"}).status_code == 503
    assert client.post("/api/tts", json={"text": "", "language": "te"}).status_code == 422
    assert client.post("/api/tts", json={"text": "x" * 2001, "language": "te"}).status_code == 422


def test_low_income_woman_gets_sourced_ujjwala_with_source():
    res = find({"age": 32, "gender": "female", "low_income": True})
    ujjwala = next(m for m in res["matches"] if m["scheme_id"] == "pm-ujjwala")
    assert ujjwala["status"] == "likely"
    assert ujjwala["official_source"] == "https://www.pmuy.gov.in/about.html"
    assert ujjwala["last_verified"] == "2026-12-12"
    assert "pm-ujjwala" not in ids(find({"age": 32, "gender": "male", "low_income": True}))


def test_aadhaar_update_is_not_shown_as_also_needed():
    res = find({"age": 32, "gender": "female", "low_income": True})
    for m in res["matches"]:
        assert "aadhaar-update" not in [r["scheme_id"] for r in m["related"]]


def test_eligibility_question_hands_off_to_the_finder_only_when_it_can_decide():
    from app.assistant import respond
    assert respond("మా అమ్మకు పెన్షన్ వస్తుందా?", "te")["check_in_finder"] is True
    assert respond("Who is eligible for an income certificate?")["check_in_finder"] is False  # no finder rules
    assert respond("What documents for old age pension?")["check_in_finder"] is False  # not an eligibility question


def test_finder_says_when_the_asked_scheme_did_not_come_up():
    young = find({"age": 30, "low_income": True, "focus": "old-age-pension"})
    assert "office" in young["message"] and "pension" in young["message"].lower()
    old = find({"age": 70, "low_income": True, "focus": "old-age-pension"})
    assert any(m["scheme_id"] == "old-age-pension" for m in old["matches"]) and "did not come up" not in old["message"]


def test_scheme_asked_about_comes_first():
    res = find({"age": 67, "gender": "female", "occupation": "homemaker", "low_income": True, "focus": "old-age-pension"})
    assert ids(res)[0] == "old-age-pension"
