"""Second chance for questions the rules did not understand, using a free open model (NVIDIA Nemotron).

For one of our services the model only picks the service id and question type; the answer is built from
data/schemes.json. For anything else (EAMCET, passport, PAN...) it writes a short answer that the app labels
as an unverified AI answer.
Before sending, digit runs (phone, Aadhaar, account numbers) are masked; questions the rules understand never leave.

Key: OPENROUTER_API_KEY (sk-or-...) for OpenRouter, or NVIDIA_API_KEY (nvapi-...) for NVIDIA's own API.
OPENAI_API_KEY is also accepted when it holds one of those two kinds of key.
"""

import hashlib
import json
import logging
import os
import re
import urllib.request
from pathlib import Path

from . import analytics
from .assistant import SCHEMES

log = logging.getLogger("bhashabuddy.understand")

MODEL = os.getenv("NEMOTRON_MODEL", "nvidia/nemotron-3-ultra-550b-a55b:free")
TIMEOUT = float(os.getenv("NEMOTRON_TIMEOUT", "30"))
INTENTS = ("documents", "eligibility", "application_steps", "info")


def _provider() -> tuple[str, str, str] | None:
    """(name, base url, key) from whichever key is set, or None."""
    for var in ("OPENROUTER_API_KEY", "NVIDIA_API_KEY", "OPENAI_API_KEY"):
        key = os.getenv(var, "").strip()
        if key.startswith("sk-or-"):
            return "openrouter", "https://openrouter.ai/api/v1", key
        if key.startswith("nvapi-"):
            return "nvidia", "https://integrate.api.nvidia.com/v1", key
    return None


def provider_name() -> str | None:
    p = _provider()
    return p[0] if p else None


LANG_NAMES = {"en": "English", "hi": "Hindi", "te": "Telugu", "ta": "Tamil", "kn": "Kannada", "mr": "Marathi", "ml": "Malayalam"}
SERVICES = "\n".join(f"- {s['id']}: {s['name']['en']} (also said as: {', '.join(k for k in s['keywords'][:6])})" for s in SCHEMES)
SYSTEM = (
    "You help Indian citizens with government services: schemes, certificates, ID cards, entrance exams, pensions, "
    "ration, farming, health, transport, public offices. The question may be in English, Hindi, Telugu, Tamil, Kannada, "
    "Marathi or Malayalam, in any script, or mixed.\n"
    "If the question is about exactly one of these services, name it and stop, because BhashaBuddy has checked facts for "
    "them. A different service that only shares a word (voter ID, life certificate, Kisan Credit Card) is none:\n"
    f"{SERVICES}\n\n"
    "Reply in exactly this format:\n"
    "SERVICE: <id from the list, or none>\n"
    "TYPE: <documents | eligibility | application_steps | info>\n"
    "ANSWER: <only when SERVICE is none>\n\n"
    "Rules for ANSWER: write in {language}, plain text, no markdown, no links in brackets. At most 6 short lines, each "
    "starting with \"• \". Say what to carry or do, and end with one line naming the official website (domain only). "
    "If the rules differ by state, say so. If you are not sure of a fact, leave it out. If the question is not about a "
    "government service, write one line saying BhashaBuddy only helps with government services."
)
_answers: dict[str, str] = {}  # ponytail: in-memory per process; data/open_answers.json holds the prewarmed ones
ANSWERS_PATH = Path(__file__).resolve().parent.parent / "data" / "open_answers.json"
if ANSWERS_PATH.is_file():
    _answers.update(json.loads(ANSWERS_PATH.read_text(encoding="utf-8")))


def cache_key(text: str, lang: str) -> str:
    return f"{lang}|" + " ".join(re.sub(r"[?.!,।]", " ", text.lower()).split())


def ask(text: str, lang: str = "en") -> tuple[str, str] | str | None:
    """(scheme id, intent) when it is one of our services, else a short unverified answer, or None on no key or failure."""
    key = cache_key(text, lang)
    if key in _answers:
        return _answers[key]
    if (hit := _cached(key)) is not None:
        return hit
    question = re.sub(r"\d{4,}", "#", text)[:300]  # never send a phone, Aadhaar or account number
    system = SYSTEM.replace("{language}", LANG_NAMES.get(lang, "English"))
    messages = [{"role": "system", "content": system}, {"role": "user", "content": question}]
    # Groq first (about 1 s), then Nemotron (free but often 30 s+); both free tiers
    reply = groq_chat(messages) or chat(messages, max_tokens=2500)  # reasoning tokens count too
    if reply is None:
        return None
    got = parse(reply)
    if isinstance(got, str):
        _answers[key] = got
    if got is not None:
        _cache(key, got)
    return got


# Redis keeps every model result (answers and routings) for 30 days: a question asked once is instant for everyone after.
CACHE_SECONDS = 30 * 24 * 3600


def _redis_key(key: str) -> str:
    return "bb:ai:" + hashlib.sha256(key.encode()).hexdigest()[:24]


def _cached(key: str) -> tuple[str, str] | str | None:
    if not analytics.REDIS_URL:
        return None
    try:
        raw = analytics._redis([["GET", _redis_key(key)]])[0]
    except Exception as e:
        log.warning("Redis read failed: %s", type(e).__name__)
        return None
    if not raw:
        return None
    data = json.loads(raw)
    if "answer" in data:
        _answers[key] = data["answer"]
        return data["answer"]
    return tuple(data["route"])  # type: ignore[return-value]


def _cache(key: str, got: tuple[str, str] | str) -> None:
    if not analytics.REDIS_URL:
        return
    value = {"answer": got} if isinstance(got, str) else {"route": list(got)}
    try:
        analytics._redis([["SET", _redis_key(key), json.dumps(value, ensure_ascii=False), "EX", CACHE_SECONDS]])
    except Exception as e:  # a cache must never break an answer
        log.warning("Redis write failed: %s", type(e).__name__)


GROQ_MODEL = os.getenv("GROQ_CHAT_MODEL", "openai/gpt-oss-120b")


def groq_chat(messages: list[dict], timeout: float = 12) -> str | None:
    """A quick answer from Groq's free tier (GROQ_API_KEY); None without a key, on a limit or on any failure."""
    key = os.getenv("GROQ_API_KEY", "").strip()
    if not key:
        return None
    body = {"model": GROQ_MODEL, "temperature": 0.2, "reasoning_effort": "low", "max_completion_tokens": 1200, "messages": messages}
    req = urllib.request.Request("https://api.groq.com/openai/v1/chat/completions", data=json.dumps(body).encode(), method="POST",
                                 headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json",
                                          "User-Agent": "BhashaBuddy/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return json.load(res)["choices"][0]["message"]["content"] or None
    except Exception as e:
        log.warning("Groq call failed: %s", type(e).__name__)
        return None


def chat(messages: list[dict], max_tokens: int = 2500, timeout: float = TIMEOUT, model: str | None = None, effort: str | None = None) -> str | None:
    """One chat completion from the free model (OpenRouter or NVIDIA). None when there is no key or the call fails."""
    p = _provider()
    if p is None:
        return None
    name, base, api_key = p
    model = model or MODEL
    model = model.removesuffix(":free") if name == "nvidia" else model
    body = {"model": model, "temperature": 0.2, "max_tokens": max_tokens, "messages": messages}
    if effort and name == "openrouter":  # "none": no thinking before a long, mechanical answer (it can use up all tokens)
        body["reasoning"] = {"enabled": False} if effort == "none" else {"effort": effort}
    req = urllib.request.Request(f"{base}/chat/completions", data=json.dumps(body).encode(), method="POST",
                                 headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json",
                                          "X-Title": "BhashaBuddy"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:  # ponytail: blocking; callers run in the threadpool
            reply = json.load(res)["choices"][0]["message"]["content"] or ""
    except Exception as e:
        log.warning("Free model call failed: %s", type(e).__name__)
        return None
    return re.sub(r"<think>.*?</think>", "", reply, flags=re.S)  # reasoning models may think out loud first


def parse(reply: str) -> tuple[str, str] | str | None:
    reply = re.sub(r"<think>.*?</think>", "", reply, flags=re.S)  # reasoning models may think out loud first
    service = re.search(r"SERVICE:\s*([\w-]+)", reply)
    kind = re.search(r"TYPE:\s*(\w+)", reply)
    if service and service.group(1) in {s["id"] for s in SCHEMES}:
        k = kind.group(1) if kind else "info"
        return service.group(1), k if k in INTENTS else "info"
    answer = re.search(r"ANSWER:\s*(.+)", reply, flags=re.S)
    if not answer:
        return None
    text = re.sub(r"\*\*|__|`", "", answer.group(1)).strip()
    text = re.sub(r"\[([^\]]+)\]\((https?://[^)]+)\)", r"\1", text)  # markdown links: keep the words
    return text[:1500] or None


if __name__ == "__main__":  # python -m app.understand: answer the home screen's example questions ahead of time
    import sys
    from concurrent.futures import ThreadPoolExecutor

    from dotenv import load_dotenv

    load_dotenv(Path(__file__).resolve().parents[2] / ".env")
    # ponytail: reads the questions straight from the frontend file, the one place they are written
    src = (Path(__file__).resolve().parents[2] / "frontend" / "src" / "Categories.tsx").read_text(encoding="utf-8")
    order = sys.argv[1:] or ["en", "te", "hi", "ta", "kn", "mr", "ml"]
    todo = [(lang, q) for lang in order for l2, arr in re.findall(r'\n\s+(en|hi|te|ta|kn|mr|ml): \[(".*?)\],', src)
            if l2 == lang for q in re.findall(r'"([^"]+)"', arr) if cache_key(q, lang) not in _answers]
    print(f"{len(todo)} to answer")

    def one(item):
        lang, q = item
        got = ask(q, lang)
        print(lang, "ok " if isinstance(got, str) else f"-- {got}", q, flush=True)
        if isinstance(got, str):
            tmp = ANSWERS_PATH.with_suffix(".tmp")
            tmp.write_text(json.dumps(_answers, ensure_ascii=False, indent=1), encoding="utf-8")
            tmp.replace(ANSWERS_PATH)

    with ThreadPoolExecutor(3) as pool:
        list(pool.map(one, todo))
