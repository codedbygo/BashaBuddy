"""Every language is complete: no English fallbacks hidden in a Tamil or Kannada answer."""

import pytest

from app import assistant, eligibility, plan
from app.assistant import BY_ID, LANGS, SCHEME_FIELDS, SCHEMES, T, respond


def test_all_seven_languages_loaded():
    assert set(LANGS) == {"en", "hi", "te", "ta", "kn", "mr", "ml"}


@pytest.mark.parametrize("lang", LANGS)
def test_every_text_and_scheme_field_is_translated(lang):
    for key, texts in T.items():
        assert texts.get(lang), (key, lang)
    for s in SCHEMES:
        for f in SCHEME_FIELDS:
            assert s[f].get(lang), (s["id"], f, lang)
            if isinstance(s[f]["en"], list):
                # The visit plan merges documents by position, so lists must line up with English.
                assert len(s[f][lang]) == len(s[f]["en"]), (s["id"], f, lang)
    for key in eligibility.REASONS:
        assert eligibility.REASONS[key].get(lang), (key, lang)
    assert eligibility.MESSAGES["found"][lang] and eligibility.MESSAGES["none"][lang]
    assert plan.FAMILY[lang]
    assert len(assistant.DEFAULT_SUGGESTIONS[lang]) == 3


@pytest.mark.parametrize("lang", [c for c in LANGS if c in assistant.PACKS])
def test_pack_scheme_names_are_found_in_their_own_script(lang):
    # Asking for a scheme by its translated name finds that scheme.
    for s in SCHEMES:
        res = respond(s["name"][lang], lang)
        assert res["scheme"] and res["scheme"]["id"] == s["id"], (lang, s["name"][lang], res["intent"])


@pytest.mark.parametrize("lang", [c for c in LANGS if c in assistant.PACKS])
def test_pack_suggestions_answer_with_a_scheme(lang):
    for q in assistant.DEFAULT_SUGGESTIONS[lang]:
        res = respond(q, lang)
        assert res["scheme"] is not None, (lang, q, res["intent"])
        assert res["language"] == lang


def test_saying_the_language_switches_to_it():
    assert respond("தமிழில் சொல்லுங்கள்", "en")["language"] == "ta"
    assert respond("ಕನ್ನಡದಲ್ಲಿ ಹೇಳಿ", "en")["language"] == "kn"
    assert respond("in marathi please", "en")["language"] == "mr"
    assert respond("in malayalam", "en")["language"] == "ml"
    assert BY_ID  # loaded


def test_a_place_name_does_not_switch_language():
    assert respond("ration card in Tamil Nadu", "en")["language"] == "en"
