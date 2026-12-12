"""Accuracy check: run every labelled question through the assistant and score it.

Run: python -m app.accuracy          (from backend/)
A "confident mistake" is an answer about the wrong service, or about a service when we
should have said "I don't know". Those cost a family a wasted trip, so the target is zero.
"""

import json
from collections import Counter
from pathlib import Path

from . import assistant

DATA = Path(__file__).resolve().parent.parent / "data" / "utterances.json"
INFO = {"scheme_info", "certificate_info"}


def evaluate() -> dict:
    rows = json.loads(DATA.read_text(encoding="utf-8"))
    failures, confident, by_lang, ok_by_lang = [], [], Counter(), Counter()
    for r in rows:
        got = assistant.respond(r["q"], r["lang"])
        intent = "info" if got["intent"] in INFO else got["intent"]
        scheme = (got.get("scheme") or {}).get("id")
        suggested = got.get("suggested_scheme")  # "Did you mean X?" asks; it never answers for X
        ok = intent == r["intent"] and (scheme or suggested) == r["scheme"]
        by_lang[r["lang"]] += 1
        ok_by_lang[r["lang"]] += ok
        if not ok:
            failures.append({**r, "got_intent": intent, "got_scheme": scheme})
        if scheme is not None and scheme != r["scheme"]:
            confident.append(r["q"])
    total = len(rows)
    return {
        "total": total,
        "correct": total - len(failures),
        "accuracy": (total - len(failures)) / total,
        "confident_mistakes": confident,
        "by_lang": {lang: (ok_by_lang[lang], n) for lang, n in by_lang.items()},
        "failures": failures,
    }


if __name__ == "__main__":
    res = evaluate()
    print(f"Accuracy: {res['correct']}/{res['total']} = {res['accuracy']:.0%}")
    for lang, (ok, n) in res["by_lang"].items():
        print(f"  {lang}: {ok}/{n}")
    print(f"Confident mistakes (wrong service): {len(res['confident_mistakes'])}")
    for f in res["failures"]:
        print(f"  MISS [{f['lang']}] {f['q']!r}: want {f['intent']}/{f['scheme']}, got {f['got_intent']}/{f['got_scheme']}")
