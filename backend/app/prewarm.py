"""Find and read official forms ahead of time, so the app opens them instantly (and offline) on demo day.

Run from backend/:  .venv/bin/python -m app.prewarm
Uses the same find and read steps as the MCP tools; results are saved in data/forms.json and data/forms_read.json.
Forms already saved are skipped, so it is safe to run again.
"""

import hashlib
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor

from . import main  # noqa: F401  (loads the project's .env: the Claude key)
from . import forms

STATE_LANG = {"Andhra Pradesh": "te", "Telangana": "te", "Uttar Pradesh": "hi", "Tamil Nadu": "ta", "Karnataka": "kn",
              "Maharashtra": "mr", "Kerala": "ml"}  # one or two states per app language keeps the cost down
STATE_RUN = [s["id"] for s in forms.BY_ID.values() if s.get("state_portals")]
NATIONAL = [s["id"] for s in forms.BY_ID.values() if not s.get("state_portals")]


def job(scheme_id: str, state: str, langs: list[str]) -> tuple[str, dict | None, dict]:
    key = f"{scheme_id}|{state.lower() or '*'}"
    try:
        found = forms.find_official_form(scheme_id, state)
    except forms.FormError as e:
        print(f"  {key}: no form ({e.code})", file=sys.stderr)
        return key, None, {}
    reads = {}
    for lang in langs:
        rkey = f"read:{lang}:" + hashlib.sha256(found["url"].encode()).hexdigest()[:24]
        try:
            got = forms._recall(rkey) or forms._read_form(found["url"], lang)
            if len(got["fields"]) < 3:
                raise forms.FormError("no_text_layer", "too few fields")
            reads[rkey] = got
            print(f"  {key} [{lang}]: {len(reads[rkey]['fields'])} fields  {found['url']}", file=sys.stderr)
        except forms.FormError as e:
            print(f"  {key} [{lang}]: read failed ({e.code}) {found['url']}", file=sys.stderr)
    return key, {"url": found["url"], "title": found["title"]}, reads


def _write(path, text: str) -> None:
    """Write then swap, so the worker threads reading the file never see it half written."""
    tmp = path.with_suffix(".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def main_() -> None:
    forms.analytics.REDIS_URL = ""  # results go to the repo files below, not to Redis
    targets = [(sid, st, sorted({lang, "en"})) for sid in STATE_RUN for st, lang in STATE_LANG.items()]
    targets += [(sid, "", ["en", "te", "hi"]) for sid in NATIONAL if sid != "pm-kisan"]  # PM-Kisan is applied online
    seed = json.loads(forms.SEED_PATH.read_text(encoding="utf-8"))
    reads = json.loads(forms.SEED_READ_PATH.read_text(encoding="utf-8")) if forms.SEED_READ_PATH.exists() else {}
    with ThreadPoolExecutor(max_workers=6) as pool:
        for key, found, rd in pool.map(lambda t: job(*t), targets):
            if found:
                seed.setdefault(key, found)
            reads.update(rd)
            _write(forms.SEED_PATH, json.dumps(seed, indent=1, ensure_ascii=False))
            _write(forms.SEED_READ_PATH, json.dumps(reads, ensure_ascii=False))
    print(f"saved {len(seed)} forms, {len(reads)} read layouts", file=sys.stderr)


if __name__ == "__main__":
    main_()
