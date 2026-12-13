"""Eligibility finder: match a short spoken profile against each scheme's `match` rules.

A rule fails only when the user's answer contradicts it. An unanswered field never
excludes a scheme; it makes the match "maybe" and is listed under `to_confirm`.
Wording always says "may qualify": the official office decides, not us.
"""

from typing import Literal

from pydantic import BaseModel, Field

from .assistant import BY_ID, PACKS, SCHEMES, T, Lang
from .plan import NOT_A_PREREQUISITE

Gender = Literal["female", "male", "other"]
Occupation = Literal["student", "farmer", "worker", "homemaker", "other"]


class Profile(BaseModel):
    age: int | None = Field(default=None, ge=0, le=120)
    gender: Gender | None = None
    occupation: Occupation | None = None
    low_income: bool | None = None  # BPL card or low household income, as the user says it
    pregnant: bool | None = None  # pregnant or a new mother
    language: Lang = "en"
    focus: str | None = None  # the scheme the user asked about in chat ("will my mother get a pension?")


class Related(BaseModel):
    scheme_id: str
    name: str


class Match(BaseModel):
    scheme_id: str
    name: str
    status: Literal["likely", "maybe"]
    reasons: list[str]
    to_confirm: list[str]
    related: list[Related]
    official_source: str | None
    last_verified: str | None


class EligibilityResult(BaseModel):
    matches: list[Match]
    message: str
    disclaimer: str


FIELDS = {"age", "gender", "occupation", "low_income", "pregnant"}

# Why a rule matched, per language. Keyed by (field, value) or (field, "min").
REASONS: dict[tuple[str, object], dict[str, str]] = {
    ("age", "min"): {"en": "you are {min} or older", "hi": "आपकी उम्र {min} या उससे अधिक है",
                     "te": "మీ వయస్సు {min} లేదా అంతకంటే ఎక్కువ"},
    ("occupation", "student"): {"en": "you are a student", "hi": "आप छात्र हैं", "te": "మీరు విద్యార్థి"},
    ("occupation", "farmer"): {"en": "you are a farmer", "hi": "आप किसान हैं", "te": "మీరు రైతు"},
    ("gender", "female"): {"en": "you are a woman", "hi": "आप महिला हैं", "te": "మీరు మహిళ"},
    ("low_income", True): {"en": "your household has low income", "hi": "आपके परिवार की आय कम है",
                           "te": "మీ కుటుంబ ఆదాయం తక్కువ"},
    ("pregnant", True): {"en": "you are pregnant or a new mother", "hi": "आप गर्भवती हैं या हाल ही में माँ बनी हैं",
                         "te": "మీరు గర్భిణీ లేదా ఇటీవల తల్లి అయ్యారు"},
}

MESSAGES = {
    "found": {"en": "You may qualify for these. The office will confirm.",
              "hi": "आप इनके लिए पात्र हो सकते हैं। अंतिम फैसला कार्यालय करेगा।",
              "te": "మీరు వీటికి అర్హులు కావచ్చు. కార్యాలయం నిర్ధారిస్తుంది."},
    "none": {"en": "I could not find a scheme for these answers in my list. Ask at your village or ward office.",
             "hi": "इन जवाबों के लिए मेरी सूची में कोई योजना नहीं मिली। अपने ग्राम या वार्ड कार्यालय में पूछें।",
             "te": "ఈ సమాధానాలకు నా జాబితాలో పథకం దొరకలేదు. మీ గ్రామ లేదా వార్డు కార్యాలయంలో అడగండి."},
    # The scheme asked about in chat did not come up: say so, then send them to the office.
    "focus_none": {"en": "{name} did not come up for these answers. Ask at your village or ward office to be sure.",
                   "hi": "इन जवाबों से {name} के लिए पात्रता नहीं दिखी। पक्का जानने के लिए अपने ग्राम या वार्ड कार्यालय में पूछें।",
                   "te": "ఈ సమాధానాలతో {name} కి అర్హత కనిపించలేదు. ఖచ్చితంగా తెలుసుకోవడానికి మీ గ్రామ లేదా వార్డు కార్యాలయంలో అడగండి."},
}


# Other languages come from their pack in data/lang/.
_PACK_REASONS = {("age", "min"): "reason_age_min", ("occupation", "student"): "reason_student",
                 ("occupation", "farmer"): "reason_farmer", ("gender", "female"): "reason_female",
                 ("low_income", True): "reason_low_income", ("pregnant", True): "reason_pregnant"}
for _code, _pack in PACKS.items():
    for _key, _name in _PACK_REASONS.items():
        REASONS[_key][_code] = _pack["text"][_name]
    MESSAGES["found"][_code] = _pack["text"]["elig_found"]
    MESSAGES["none"][_code] = _pack["text"]["elig_none"]
    MESSAGES["focus_none"][_code] = _pack["text"]["elig_focus_none"]


def _check(rule: dict, value: object) -> bool | None:
    """True if the answer satisfies the rule, False if it contradicts it, None if unanswered."""
    if value is None:
        return None
    if "min" in rule:
        return isinstance(value, int) and value >= rule["min"]
    if "max" in rule:
        return isinstance(value, int) and value <= rule["max"]
    if "in" in rule:
        return value in rule["in"]
    return bool(value == rule["is"])


def _reason(rule: dict, value: object, lang: str) -> str | None:
    key: tuple[str, object] = (rule["field"], "min") if "min" in rule else (rule["field"], value)
    template = REASONS.get(key)
    return template[lang].format(min=rule.get("min")) if template else None


def _message(focus: str | None, matches: list[Match], lang: str) -> str:
    if focus in BY_ID and all(m.scheme_id != focus for m in matches):
        return MESSAGES["focus_none"][lang].format(name=BY_ID[focus]["name"][lang])
    return MESSAGES["found" if matches else "none"][lang]


def find(profile: Profile) -> EligibilityResult:
    lang = profile.language
    answers = profile.model_dump()
    matches: list[Match] = []
    for scheme in SCHEMES:
        rules = scheme.get("match", [])
        results = [(rule, _check(rule, answers[rule["field"]])) for rule in rules]
        if not results or any(ok is False for _, ok in results) or not any(ok for _, ok in results):
            continue  # no rules, a contradicted rule, or nothing confirmed: not a match
        reasons = [r for rule, ok in results if ok and (r := _reason(rule, answers[rule["field"]], lang))]
        to_confirm = [rule["field"] for rule, ok in results if ok is None]
        matches.append(Match(
            scheme_id=scheme["id"],
            name=scheme["name"][lang],
            status="maybe" if to_confirm else "likely",
            reasons=reasons,
            to_confirm=to_confirm,
            related=[Related(scheme_id=r, name=BY_ID[r]["name"][lang]) for r in scheme.get("related", []) if r not in NOT_A_PREREQUISITE],
            official_source=scheme.get("official_source"),
            last_verified=scheme.get("last_verified"),
        ))
    # Likely before maybe, then the ones with more confirmed reasons first.
    # The scheme asked about in chat first ("will my mother get a pension?"), then likely before maybe, more reasons first.
    matches.sort(key=lambda m: (m.scheme_id != profile.focus, m.status != "likely", -len(m.reasons)))
    return EligibilityResult(
        matches=matches,
        message=_message(profile.focus, matches, lang),
        disclaimer=T["disclaimer"][lang],
    )
