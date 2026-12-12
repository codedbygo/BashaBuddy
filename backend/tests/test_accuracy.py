import os

os.environ["WHISPER_ENABLED"] = "false"

from accuracy.run import evaluate  # noqa: E402


def test_accuracy_on_real_style_questions():
    res = evaluate()
    misses = "\n".join(f"[{f['lang']}] {f['q']}: got {f['got_intent']}/{f['got_scheme']}" for f in res["failures"])
    assert res["accuracy"] >= 0.9, f"{res['correct']}/{res['total']}\n{misses}"


def test_no_confident_mistakes():
    # Answering about the wrong service sends a family on a wasted trip. Zero allowed.
    assert evaluate()["confident_mistakes"] == []
