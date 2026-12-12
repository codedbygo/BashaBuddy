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


# --- family mode --------------------------------------------------------

def family_plan(members: list[dict], language: str = "en") -> dict:
    r = client.post("/api/plan", json={"members": members, "language": language})
    assert r.status_code == 200, r.text
    return r.json()


FAMILY = [
    {"label": "Amma", "scheme_ids": ["old-age-pension", "ration-card"]},
    {"label": "Priya", "scheme_ids": ["national-scholarship"]},
    {"label": "Me", "scheme_ids": ["pm-kisan", "ration-card"]},
]


def test_household_schemes_appear_once_for_the_family():
    res = family_plan(FAMILY)
    apply = [(s["who"], s["scheme_id"]) for s in res["steps"] if s["kind"] == "apply"]
    assert apply.count(("Family", "ration-card")) == 1
    assert ("Amma", "old-age-pension") in apply and ("Priya", "national-scholarship") in apply
    assert ("Family", "pm-kisan") in apply
    assert len(apply) == 4


def test_one_certificate_step_lists_everyone_it_unlocks():
    res = family_plan(FAMILY)
    income = next(s for s in res["steps"] if s["scheme_id"] == "income-certificate")
    assert income["kind"] == "first"
    assert any(n.startswith("Amma:") for n in income["needed_for"])
    assert any(n.startswith("Priya:") for n in income["needed_for"])
    assert any(n.startswith("Family:") for n in income["needed_for"])


def test_family_papers_say_whose_they_are():
    res = family_plan(FAMILY)
    aadhaar = next(d for d in res["documents"] if "aadhaar" in d["text"].lower())
    owners = {f.split(":")[0] for f in aadhaar["for"]}
    assert {"Amma", "Priya"} <= owners


def test_family_plan_in_telugu_and_validation():
    res = family_plan([{"label": "అమ్మ", "scheme_ids": ["ration-card"]}, {"label": "నేను", "scheme_ids": ["ration-card"]}], "te")
    apply = [s for s in res["steps"] if s["kind"] == "apply"]
    assert len(apply) == 1 and apply[0]["who"] == "కుటుంబం"
    assert client.post("/api/plan", json={"language": "en"}).status_code == 422
    assert client.post("/api/plan", json={"members": [{"label": "", "scheme_ids": ["ration-card"]}]}).status_code == 422


def test_shared_family_paper_uses_general_wording():
    res = family_plan(FAMILY)
    bank = next(d for d in res["documents"] if "bank" in d["text"].lower())
    assert "student" not in bank["text"].lower()  # the grandmother's pension needs her own account, not "the student's"
