"""Official government forms: find the real PDF on a government website, read its fields, draw its pages.

Used by the MCP server (app/mcp_server.py) and by the app's /api/forms routes, so both see the same tools.
Claude does two jobs here, only when ANTHROPIC_API_KEY is set:
  1. find: search government sites (gov.in, nic.in) for the scheme's application form PDF.
  2. read: decide which printed labels on the PDF are fields to fill, their type, and the question to ask in 7 languages.
Box positions come from the PDF's own text layer, not from the model. Values a person fills in never reach this module.
"""

import hashlib
import io
import json
import logging
import os
import re
import threading
import time
import urllib.parse
import urllib.request
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field

from . import analytics
from .assistant import BY_ID

log = logging.getLogger("bhashabuddy.forms")

MODEL = "claude-opus-5-5"
FALLBACK_BETA = "server-side-fallback-2026-07-01"
GOV_SUFFIXES = (".gov.in", ".nic.in")
MAX_PDF_BYTES = 15 * 1024 * 1024
MAX_PAGES = 4
# Forms found by search are saved, so a scheme and state is searched once. Seeded forms live in data/forms.json.
SEED_PATH = Path(__file__).resolve().parent.parent / "data" / "forms.json"
PDF_DIR = SEED_PATH.parent / "pdfs"
FOUND_PATH = Path("/tmp/bhashabuddy-forms.json" if os.getenv("VERCEL") else SEED_PATH.with_name("forms_found.json"))
# ponytail: in-process daily cap on Claude calls so a public URL cannot run up the bill; per-caller limits if it gets real traffic
DAILY_CLAUDE_CALLS = int(os.getenv("FORMS_DAILY_CLAUDE_CALLS", "200"))
_calls = {"day": "", "n": 0}
_lock = threading.Lock()


class FormError(Exception):
    def __init__(self, code: str, message: str, retryable: bool = False):
        super().__init__(message)
        self.code, self.message, self.retryable = code, message, retryable

    def as_dict(self) -> dict:
        return {"error": {"code": self.code, "message": self.message, "retryable": self.retryable}}


def is_gov_url(url: str) -> bool:
    u = urllib.parse.urlparse(url)
    host = (u.hostname or "").lower()
    return u.scheme == "https" and any(host.endswith(s) for s in GOV_SUFFIXES)


def _claude():
    if not os.getenv("ANTHROPIC_API_KEY"):
        raise FormError("not_configured", "Finding and reading new forms needs ANTHROPIC_API_KEY on the server.")
    today = time.strftime("%Y-%m-%d")
    with _lock:
        if _calls["day"] != today:
            _calls.update(day=today, n=0)
        if _calls["n"] >= DAILY_CLAUDE_CALLS:
            raise FormError("rate_limited", "Today's limit for reading new forms is used up. Saved forms still work.", True)
        _calls["n"] += 1
    import anthropic  # imported here so the app starts without the package when forms are unused

    return anthropic.Anthropic()


# --- saved results: Redis when configured (survives Vercel restarts), else a local JSON file ----------------

def _remember(key: str, value: dict) -> None:
    if analytics.REDIS_URL:
        try:
            analytics._redis([["SET", f"bb:form:{key}", json.dumps(value, ensure_ascii=False)]])
            return
        except Exception:
            log.exception("Could not save form to Redis")
    found = json.loads(FOUND_PATH.read_text(encoding="utf-8")) if FOUND_PATH.exists() else {}
    found[key] = value
    FOUND_PATH.write_text(json.dumps(found, indent=1, ensure_ascii=False), encoding="utf-8")


SEED_READ_PATH = SEED_PATH.with_name("forms_read.json")  # forms read ahead of time by app/prewarm.py, saved in the repo


def _recall(key: str) -> dict | None:
    if key.startswith("read:") and SEED_READ_PATH.exists() and (hit := json.loads(SEED_READ_PATH.read_text(encoding="utf-8")).get(key)):
        return hit
    if analytics.REDIS_URL:
        try:
            raw = analytics._redis([["GET", f"bb:form:{key}"]])[0]
            if raw:
                return json.loads(raw)
        except Exception:
            log.exception("Could not read form from Redis")
    found = json.loads(FOUND_PATH.read_text(encoding="utf-8")) if FOUND_PATH.exists() else {}
    return found.get(key)


# --- find -------------------------------------------------------------------

def _saved(key: str) -> dict | None:
    return json.loads(SEED_PATH.read_text(encoding="utf-8")).get(key) or _recall(f"find:{key}")


class FoundForm(BaseModel):
    url: str = Field(description="Direct https link to the PDF on a gov.in or nic.in site")
    title: str = Field(description="The form's printed title")


class SearchResult(BaseModel):
    forms: list[FoundForm] = Field(description="Best first. Empty if no official PDF form exists (online-only services).")


def _local_copy(url: str) -> Path:
    return PDF_DIR / (hashlib.sha256(url.encode()).hexdigest()[:24] + ".pdf")


SEARXNG_URL = os.getenv("SEARXNG_URL", "http://localhost:8888")  # the local SearXNG from docker-compose.yml


GROQ_MODEL = os.getenv("GROQ_SEARCH_MODEL", "openai/gpt-oss-120b")
_groq_pause = {"until": 0.0}  # after a 429 (free tier: ~5 searches a day, each reads ~40K tokens of results), skip Groq a while


def _search_groq(ask: str) -> list[FoundForm]:
    """GPT-OSS 120B on Groq with its built-in browser search (Exa): free, and the model opens pages to find the PDF."""
    key = os.getenv("GROQ_API_KEY", "").strip()
    if not key or time.time() < _groq_pause["until"]:
        return []
    body = {"model": GROQ_MODEL, "reasoning_effort": "low", "tools": [{"type": "browser_search"}], "max_completion_tokens": 1500,
            "messages": [{"role": "user", "content": ask + " Only PDFs on gov.in or nic.in websites count. Reply with the direct "
                          "PDF links only, best first, one per line. If there is no PDF form (online-only service), reply NONE."}]}
    req = urllib.request.Request("https://api.groq.com/openai/v1/chat/completions", data=json.dumps(body).encode(),
                                 headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json", "User-Agent": "BhashaBuddy"})
    try:
        with urllib.request.urlopen(req, timeout=60) as res:  # ponytail: blocking; routes run in the threadpool
            msg = json.load(res)["choices"][0]["message"]
    except urllib.error.HTTPError as e:
        if e.code == 429:
            _groq_pause["until"] = time.time() + 600
        log.warning("Groq search failed: HTTP %s", e.code)
        return []
    except Exception as e:
        log.warning("Groq search failed: %s", type(e).__name__)
        return []
    # the links it answers with first, then PDFs it opened while searching
    text = (msg.get("content") or "") + "\n" + "\n".join(str(t.get("output", "")) for t in msg.get("executed_tools") or [])
    urls = dict.fromkeys(u.rstrip(").,;]") for u in re.findall(r"https://[^\s<>\"'`】]+", text))
    return [FoundForm(url=u, title="") for u in urls if is_gov_url(u) and (u.lower().endswith(".pdf") or u in (msg.get("content") or ""))][:6]


def _search_free(name: str, where: str, older: bool) -> list[FoundForm]:
    """Free search for government PDFs: the local SearXNG (several engines), else DuckDuckGo's HTML page. No key.
    Only scheme and state names are sent, never anything about the user."""
    found: list[FoundForm] = []

    def add(url: str, title: str) -> None:
        if is_gov_url(url) and all(f.url != url for f in found):
            found.append(FoundForm(url=url, title=(title or name)[:200]))

    for site in ("gov.in", "nic.in"):
        q = " ".join(f"{name} {where} {'old model' if older else ''} application form filetype:pdf site:{site}".split())
        try:
            with urllib.request.urlopen(f"{SEARXNG_URL}/search?format=json&q={urllib.parse.quote(q)}", timeout=20) as res:
                for r in json.load(res).get("results", []):
                    add(r.get("url", ""), r.get("title", ""))
            continue
        except Exception as e:
            log.warning("SearXNG search failed (%s), trying DuckDuckGo", type(e).__name__)
        req = urllib.request.Request("https://html.duckduckgo.com/html/", data=urllib.parse.urlencode({"q": q}).encode(),
                                     headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64)"})
        try:
            with urllib.request.urlopen(req, timeout=15) as res:  # ponytail: blocking; routes run in the threadpool
                html = res.read(500_000).decode("utf-8", "replace")
        except Exception as e:
            log.warning("Free search failed: %s", type(e).__name__)
            continue
        for url in re.findall(r'href="(https?://[^"]+?\.pdf)"', html, flags=re.I):
            add(url, re.sub(r"[_\-]+", " ", urllib.parse.unquote(url.rsplit("/", 1)[-1])[:-4]))
    return found[:6]  # each candidate is downloaded and checked, so keep the list short


# Words that must appear on a scheme's form; else its multi-word English keywords ("income certificate").
PHRASES = {"national-scholarship": ["scholarship"], "aadhaar-update": ["aadhaar"], "pm-kisan": ["kisan"],
           "pmmvy-maternity": ["maternity", "matru vandana"], "pm-ujjwala": ["ujjwala", "lpg"], "old-age-pension": ["old age", "pension"]}
NOT_A_FORM = ("step 1", "affidavit", "instruction", "guideline", "notification", "circular", "manual", "frequently asked", "annual report", "gazette")


# How each state's own sites are named, for checking a search result belongs to the state asked for.
STATE_HOSTS = {"andhra pradesh": (".ap.gov.in", ".ap.nic.in", "apsche", "meeseva"), "telangana": ("telangana", ".ts.", ".tg."),
               "tamil nadu": (".tn.gov.in", ".tn.nic.in", "tamilnadu"), "karnataka": ("karnataka",), "kerala": ("kerala",),
               "maharashtra": ("maharashtra", "mahaonline"), "uttar pradesh": (".up.gov.in", ".up.nic.in", "uttarpradesh"),
               "bihar": ("bihar",), "madhya pradesh": (".mp.gov.in", ".mp.nic.in", "mponline"), "rajasthan": ("rajasthan",),
               "delhi": ("delhi",)}


def _right_state(data: bytes, url: str, state: str) -> bool:
    """For a state service: the state is named on the first two pages, or the file is on that state's site."""
    import pypdfium2 as pdfium

    host, state = urllib.parse.urlsplit(url).hostname or "", state.lower()
    if any(h in host for h in STATE_HOSTS.get(state, (state.replace(" ", ""),))):
        return True
    try:
        doc = pdfium.PdfDocument(data)
        text = " ".join(doc[i].get_textpage().get_text_range().lower() for i in range(min(2, len(doc))))
    except Exception:
        return False
    return state in " ".join(text.split())


def _looks_like_form(data: bytes, scheme: dict) -> bool:
    """A search result is used only if page 1 names the service, is not a notice or guide, and has blanks to fill."""
    import pypdfium2 as pdfium

    try:
        text = " ".join(pdfium.PdfDocument(data)[0].get_textpage().get_text_range().lower().split())
    except Exception:
        return False
    phrases = PHRASES.get(scheme["id"]) or [k.lower() for k in scheme["keywords"] if k.isascii() and " " in k]
    blanks, colons = len(re.findall(r"[._…]{5,}", text)), text.count(":")
    return (any(p in text for p in phrases) and not any(w in text[:400] for w in NOT_A_FORM)
            and ("application" in text or "form" in text) and (blanks >= 4 or colons >= 8))


def _search(ask: str) -> list[FoundForm]:
    """Claude searches gov.in and nic.in sites; returns the PDF links it found, best first."""
    client = _claude()
    messages: list = [{"role": "user", "content": ask + " Only a PDF published on a government website (gov.in or nic.in) counts. "
                       "If the service is applied for online only and has no PDF form, return an empty list."}]
    tools = [{"type": "web_search_20260209", "name": "web_search", "allowed_domains": ["gov.in", "nic.in"], "max_uses": 5}]
    for _ in range(3):  # a long search can pause; send it back to continue
        res = client.beta.messages.parse(model=MODEL, max_tokens=4000, betas=[FALLBACK_BETA], fallbacks="default",
                                         tools=tools, messages=messages, output_format=SearchResult)
        if res.stop_reason != "pause_turn":
            break
        messages.append({"role": "assistant", "content": res.content})
    return res.parsed_output.forms if res.parsed_output else []


def _archive(url: str) -> bool:
    """Saves the Internet Archive's copy of a government PDF as the local copy _download uses. False if there is none."""
    if not is_gov_url(url):
        return False
    req = urllib.request.Request(f"https://web.archive.org/web/2026id_/{url}", headers={"User-Agent": "Mozilla/5.0 (BhashaBuddy form reader)"})
    try:
        with urllib.request.urlopen(req, timeout=30) as res:  # ponytail: blocking; routes run in the threadpool
            data = res.read(MAX_PDF_BYTES + 1)
    except Exception:
        return False
    if len(data) > MAX_PDF_BYTES or not data.startswith(b"%PDF"):
        return False
    PDF_DIR.mkdir(parents=True, exist_ok=True)
    _local_copy(url).write_bytes(data)
    _download.cache_clear()
    return True


def official_states(scheme_id: str) -> list[str]:
    """States whose official form for this service is saved, so they open instantly and without any AI."""
    seed = json.loads(SEED_PATH.read_text(encoding="utf-8"))
    reads = json.loads(SEED_READ_PATH.read_text(encoding="utf-8")) if SEED_READ_PATH.exists() else {}
    readable = {k.split(":", 2)[2] for k in reads}  # forms whose boxes are located (scanned PDFs are not)
    return sorted(k.split("|", 1)[1] for k, v in seed.items() if k.startswith(f"{scheme_id}|") and not k.endswith("|*")
                  and hashlib.sha256(v["url"].encode()).hexdigest()[:24] in readable)


NO_FORM = "No official PDF form was found for this service. It may be online-only: use the state portal."
_no_form: dict[str, float] = {}  # search key -> time until which "no form" is remembered


def find_official_form(scheme_id: str, state: str | None = None) -> dict:
    scheme = BY_ID.get(scheme_id)
    if scheme is None:
        raise FormError("not_found", f"No scheme with id {scheme_id!r}. Known ids: {', '.join(BY_ID)}")
    # National schemes have one form everywhere; only state-run services (they list state portals) depend on the state.
    state = (state or "").strip()[:40] if scheme.get("state_portals") else ""
    if scheme.get("state_portals") and not state:  # issued by each state: another state's form would be wrong
        raise FormError("needs_state", "This service is run by each state. Choose your state to get its official form.")
    keys = [f"{scheme_id}|{state.lower()}"] if state else [f"{scheme_id}|*"]  # never another state's form
    for key in keys:
        if hit := _saved(key):
            return {"scheme_id": scheme_id, "state": state or None, **hit, "source": "saved"}

    miss_key = keys[0]
    if time.time() < _no_form.get(miss_key, 0):  # searched recently and found nothing: answer at once, save the free quota
        raise FormError("no_form", NO_FORM)
    where = f" in the state of {state}" if state else " (a national scheme)"
    name = scheme["name"]["en"]
    # 1. today's form; 2. any earlier official version (offices usually accept the same details); 3. caller uses the standard form
    for older, ask in ((False, f"Find the official application form PDF for \"{name}\"{where}, India. Prefer the latest version."),
                       (True, f"Find any official application form PDF for \"{name}\"{where}, India, including older or previous "
                              "versions still published on government websites, or a model form issued by the central government.")):
        place = state or "India"
        candidates = _search_groq(ask)  # Groq first when its key is set, then SearXNG; every link is still checked below
        candidates += [f for f in _search_free(name, place, older) if all(f.url != c.url for c in candidates)]
        if not candidates and os.getenv("ANTHROPIC_API_KEY"):  # the paid search only when the free one found nothing
            candidates = _search(ask)
        for f in candidates:
            if not is_gov_url(f.url):
                continue
            had_copy = _local_copy(f.url).is_file()
            try:
                data = _download(f.url)  # a dead or blocked link falls back to the Internet Archive's copy of that file
            except FormError:
                continue
            if not _looks_like_form(data, scheme) or (state and not _right_state(data, f.url, state)):
                continue
            archived = not had_copy and _local_copy(f.url).is_file()
            entry = {"url": f.url, "title": (f.title or f"{name}{where}")[:200], **({"older": True} if older or archived else {})}
            _remember(f"find:{scheme_id}|{state.lower() or '*'}", entry)
            return {"scheme_id": scheme_id, "state": state or None, **entry, "source": "search"}
    _no_form[miss_key] = time.time() + 6 * 3600  # ponytail: per process; a restart searches again
    raise FormError("no_form", NO_FORM)


# --- read -------------------------------------------------------------------

@lru_cache(maxsize=16)
def _download(url: str) -> bytes:
    if not is_gov_url(url):
        raise FormError("invalid_input", "Only https links on gov.in or nic.in sites are read.")
    # Copies kept in the repo: older official forms taken from the Internet Archive, and sites that block downloads.
    local = _local_copy(url)
    if local.is_file():
        return local.read_bytes()
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (BhashaBuddy form reader)"})
    try:
        with urllib.request.urlopen(req, timeout=20) as res:  # ponytail: blocking; routes are sync and run in the threadpool
            data = res.read(MAX_PDF_BYTES + 1)
    except Exception as e:
        if _archive(url):  # the site is down or blocks us: the Internet Archive's copy of the same file
            return local.read_bytes()
        raise FormError("backend_unavailable", f"Could not download the form: {type(e).__name__}", True) from e
    if not data.startswith(b"%PDF") and _archive(url):  # a bot wall or error page instead of the PDF
        return local.read_bytes()
    if len(data) > MAX_PDF_BYTES or not data.startswith(b"%PDF"):
        raise FormError("invalid_input", "That link is not a PDF form (or is larger than 15 MB).")
    return data


DOTS = re.compile(r"[.…_]{3,}")


def _runs(page) -> list[list]:
    """Printed text as runs [x0, y0, x1, y1, text], top-left origin in PDF points. pdfium gives one box per letter.
    Dotted or underlined blanks ("Name: ........") become runs of their own: that is where the answer is written."""
    w, h = page.get_size()
    tp, groups = page.get_textpage(), []
    text = tp.get_text_range()
    space = False
    for i in range(min(tp.count_chars(), len(text))):
        ch = text[i]
        if not ch.strip():
            space = True  # spaces have no useful box; remember one so words keep their spaces
            continue
        l, b, r, t = tp.get_charbox(i)
        box = (l, h - t, r, h - b)
        g = groups[-1] if groups else None
        if g:
            top, bottom = min(c[1][1] for c in g), max(c[1][3] for c in g)
            gap = box[0] - g[-1][1][2]
            same_line = box[1] < bottom and box[3] > top  # overlaps vertically: raised "*" and low dots stay on the line
            if same_line and -1 <= gap <= (7 if space else 4.5):
                if space:
                    g.append((" ", box))
                g.append((ch, box))
                space = False
                continue
        groups.append([(ch, box)])
        space = False
    out = []
    for g in groups:
        # one entry per character, so a dotted blank can be cut out of "Door No *: ......" with its own position
        chars = g
        text = "".join(ch for ch, _ in chars)
        cuts = [0] + [i for m in DOTS.finditer(text) for i in m.span()] + [len(text)]
        for a, b in zip(cuts, cuts[1:]):
            part = chars[a:b]
            txt = " ".join("".join(ch for ch, _ in part).split())
            if txt:
                bx = [c[1] for c in part]
                out.append([round(min(x[0] for x in bx), 1), round(min(x[1] for x in bx), 1),
                            round(max(x[2] for x in bx), 1), round(max(x[3] for x in bx), 1), txt])
    return out


def _is_blank(run: list) -> bool:
    return bool(DOTS.fullmatch(run[4].replace(" ", "")))


Langs = Literal["en", "hi", "te", "ta", "kn", "mr", "ml"]


LANG_NAMES = {"en": "English", "hi": "Hindi", "te": "Telugu", "ta": "Tamil", "kn": "Kannada", "mr": "Marathi", "ml": "Malayalam"}


class Label(BaseModel):
    en: str = Field(description="In English")
    local: str = Field(description="The same in the applicant's language (as named in the instructions)")

    def for_app(self, lang: str) -> dict:
        """Every app language gets a value: the applicant's language, English for the rest."""
        return {code: self.local if code == lang else self.en for code in LANG_NAMES}


class Choice(BaseModel):
    value: str = Field(description="Short id, e.g. 'sc'")
    option_index: int = Field(description="Index of the printed option text in the list")
    label: Label
    words: list[str] = Field(description="Up to 6 words people may say for this option, in English and the applicant's language")


class ReadField(BaseModel):
    key: str = Field(description="Short snake_case id")
    label_index: int = Field(description="Index of the printed label in the list")
    kind: Literal["text", "digits", "date", "choice"]
    question: Label = Field(description="Short spoken question for this field")
    optional: bool
    private: bool = Field(description="True for Aadhaar, bank account, card or PIN numbers")
    max: int | None = None
    choices: list[Choice] | None = None


class ReadResult(BaseModel):
    title: str
    fields: list[ReadField] = Field(description="Fields the applicant fills, in the order printed. Skip office-use-only parts.")


def _layout(runs_by_page: list[list[list]], parsed: ReadResult, widths: list[float], lang: str) -> list[dict]:
    """Where each answer goes: from the end of its label to the next printed text on the same line."""
    flat = [(p, r) for p, runs in enumerate(runs_by_page) for r in runs]
    fields = []
    for f in parsed.fields:
        if not 0 <= f.label_index < len(flat):
            continue
        page, (x0, y0, x1, y1, _) = flat[f.label_index]
        mid = (y0 + y1) / 2
        # runs to the right on the same line (a label's box can overlap the start of its dots by a few points)
        right = sorted((r for p, r in flat if p == page and r[0] > (x0 + x1) / 2 and r[2] > x1 + 2 and r[1] < y1 + 2 and r[3] > y0 - 2),
                       key=lambda r: r[0])
        start = x1 + 4
        while right and right[0][4].strip() in (":", "-", ":-", "*"):  # "Name of Father  :  ______": the colon is not the end
            start = right.pop(0)[2] + 4
        if right and _is_blank(right[0]):  # "Name: ......": write on the dots, a little above them
            span, mid = [right[0][0], right[0][2]], right[0][3] - 6
        else:
            span = [start, (right[0][0] if right else widths[page] - 25) - 3]
        out = {"key": f.key, "kind": f.kind, "label": f.question.for_app(lang), "page": page, "y": round(mid, 1),
               "x": [round(span[0], 1), round(span[1], 1)],
               "optional": f.optional, "private": f.private, "max": f.max}
        if f.choices:
            out["choices"] = [{"value": c.value, "x": round(flat[c.option_index][1][0] - 7, 1), "label": c.label.for_app(lang), "words": c.words[:20]}
                              for c in f.choices if 0 <= c.option_index < len(flat) and flat[c.option_index][0] == page]
        fields.append(out)
    return fields


@lru_cache(maxsize=32)
def read_form(url: str, lang: str = "en") -> dict:
    lang = lang if lang in LANG_NAMES else "en"
    key = f"read:{lang}:" + hashlib.sha256(url.encode()).hexdigest()[:24]
    if hit := _recall(key):
        return hit
    result = _read_form(url, lang)
    _remember(key, result)
    return result


def _read_form(url: str, lang: str) -> dict:
    import pypdfium2 as pdfium

    doc = pdfium.PdfDocument(_download(url))
    pages = [doc[i] for i in range(min(len(doc), MAX_PAGES))]
    sizes = [p.get_size() for p in pages]
    runs_by_page = [_runs(p) for p in pages]
    if sum(len(r) for r in runs_by_page) < 15:
        raise FormError("no_text_layer", "This PDF is a scanned image, so its boxes cannot be located. Use the voice draft instead.")
    flat = [(p, r) for p, rs in enumerate(runs_by_page) for r in rs]
    listing = "\n".join(f"{i}\tp{p + 1}\t{r[4]}" for i, (p, r) in enumerate(flat) if not _is_blank(r))  # blanks are not labels
    from . import understand

    try:  # the free model first; Claude (paid) only when it is set up and the free read failed
        if not understand.provider_name():
            raise FormError("not_configured", "No free model key.")
        parsed = _read_free(listing, lang)
        if len(parsed.fields) < 3 and os.getenv("ANTHROPIC_API_KEY"):
            raise FormError("backend_unavailable", "The free read found too few fields.", True)
    except FormError:
        if not os.getenv("ANTHROPIC_API_KEY"):
            raise
        parsed = _read_claude(listing, lang)
    if len(parsed.fields) < 3:  # text that does not extract (custom fonts) or not really a form
        raise FormError("no_text_layer", "The boxes of this form could not be read, so BhashaBuddy's standard form is used.")
    return {"url": url, "title": parsed.title[:200],
            "pages": [{"width": round(w, 2), "height": round(h, 2)} for w, h in sizes],
            "fields": _layout(runs_by_page, parsed, [w for w, _ in sizes], lang)}


READ_TASK = ("Below is every printed text run of a government application form, as index<TAB>page<TAB>text, in no fixed order. "
             "Pick the runs that are labels of things the applicant writes (name, date of birth, address parts, numbers) "
             "or choices they tick (each printed option is its own run). Ignore headings, instructions, office-use sections, "
             "declarations and tables of family members. For each field give a short spoken question, as a helper would ask an "
             "applicant who cannot read, in English and in {language} (the 'local' field).")


FREE_READ_MODEL = os.getenv("FORMS_FREE_MODEL", "")  # empty: the same free model as the chat (NEMOTRON_MODEL)


def _read_free(listing: str, lang: str) -> ReadResult:
    """The same reading with the free open model, in a compact one-line-per-field reply (long JSON is slow and breaks)."""
    from . import understand

    labels = {int(i): t for i, _, t in (line.split("\t", 2) for line in listing.splitlines())}
    local = LANG_NAMES[lang]
    prompt = (READ_TASK.replace("{language}", local) +
              "\nReply with the title printed at the top of page 1 on the first line, then one line per field, nothing else:\n"
              "index | key | kind | optional | private | choices | question\n"
              "kind is text, digits, date or choice. optional and private are yes or no (private: Aadhaar, bank account, "
              "card or PIN numbers). choices only for kind choice, as value:index pairs separated by commas, else -. "
              f"question is the short spoken question in {local}.\n"
              "Example: 12 | full_name | text | no | no | - | <question>\n"
              "Example: 15 | gender | choice | no | no | male:16,female:17 | <question>\n\n" + listing)
    reply = understand.chat([{"role": "user", "content": prompt}], max_tokens=8000, timeout=170,
                            model=FREE_READ_MODEL or None, effort="none")
    if reply is None:
        raise FormError("not_configured" if not understand.provider_name() else "backend_unavailable",
                        "Reading new forms needs the free model key (OPENROUTER_API_KEY) or ANTHROPIC_API_KEY.", True)
    reply = re.sub(r"<think>.*?</think>", "", reply, flags=re.S)
    lines = [ln.strip() for ln in reply.strip().splitlines() if ln.strip()]
    fields: list[ReadField] = []
    for ln in lines[1:]:
        parts = [p.strip() for p in ln.split("|")]
        if len(parts) < 7 or not parts[0].isdigit() or int(parts[0]) not in labels:
            continue
        idx, key, kind, opt, priv, choices, question = int(parts[0]), parts[1], parts[2], parts[3], parts[4], parts[5], "|".join(parts[6:])
        printed = labels[idx].strip(" :*.").strip()
        options = []
        for pair in choices.split(",") if kind == "choice" else []:
            value, _, oi = pair.strip().partition(":")
            if oi.strip().isdigit() and int(oi) in labels:
                text = labels[int(oi)].strip(" :*.□").strip()
                options.append(Choice(value=value.strip()[:30] or text.lower(), option_index=int(oi), label=Label(en=text, local=text), words=[text.lower()]))
        fields.append(ReadField(key=re.sub(r"\W+", "_", key.lower())[:40] or f"field_{idx}", label_index=idx,
                                kind=kind if kind in ("text", "digits", "date", "choice") and (kind != "choice" or options) else "text",
                                question=Label(en=f"{printed}?", local=question or f"{printed}?"),
                                optional=opt.lower() in ("yes", "true", "y"), private=priv.lower() in ("yes", "true", "y"), choices=options or None))
    if not lines:
        raise FormError("backend_unavailable", "The form could not be read. Please try again.", True)
    return ReadResult(title=lines[0][:200], fields=fields)


def _read_claude(listing: str, lang: str) -> ReadResult:
    client = _claude()
    try:
        with client.beta.messages.stream(  # streamed: a long form's field list can be a big reply
            model=MODEL, max_tokens=32000, betas=[FALLBACK_BETA], fallbacks="default", output_format=ReadResult,
            output_config={"effort": "low"},  # picking labels from a list is extraction, not reasoning: faster
            messages=[{"role": "user", "content": READ_TASK.replace("{language}", LANG_NAMES[lang]) + "\n\n" + listing}],
        ) as stream:
            res = stream.get_final_message()
    except ValueError as e:  # pydantic ValidationError: the reply was cut off or malformed
        raise FormError("backend_unavailable", "The form could not be read completely. Please try again.", True) from e
    if res.parsed_output is None:
        raise FormError("backend_unavailable", f"The form could not be read (stop reason {res.stop_reason}).", True)
    return res.parsed_output


@lru_cache(maxsize=32)
def page_image(url: str, page: int) -> bytes:
    """One page of the official PDF as a JPEG, for the app to draw answers over."""
    import pypdfium2 as pdfium

    doc = pdfium.PdfDocument(_download(url))
    if not 0 <= page < min(len(doc), MAX_PAGES):
        raise FormError("not_found", f"The form has {len(doc)} pages.")
    buf = io.BytesIO()
    doc[page].render(scale=2).to_pil().convert("RGB").save(buf, "JPEG", quality=80)
    return buf.getvalue()


# --- read a document the applicant uploads (Aadhaar card, ration card, passbook...) to fill the form ---------

MAX_UPLOAD_BYTES = 10 * 1024 * 1024


def upload_image(data: bytes, content_type: str) -> bytes:
    """A photo as is; a PDF's first page rendered as a JPEG for OCR."""
    image = data
    if content_type == "application/pdf" or data.startswith(b"%PDF"):
        import pypdfium2 as pdfium

        try:
            page = pdfium.PdfDocument(data)[0]
        except Exception as e:  # e-Aadhaar PDFs are locked with a password
            raise FormError("invalid_input", "This PDF is locked or damaged. Upload a photo or screenshot of the card instead.") from e
        buf = io.BytesIO()
        page.render(scale=3).to_pil().convert("RGB").save(buf, "JPEG", quality=90)
        image = buf.getvalue()
    return image


def extract_values(data: bytes, content_type: str, fields: list[dict]) -> dict[str, str]:
    """Values for the given form fields, read from one photo or PDF, on this computer (local OCR). Kept in memory only:
    nothing is saved, logged or sent anywhere. fields: [{key, label, kind, choices?}], Aadhaar and bank fields included."""
    from . import docread

    if not data or len(data) > MAX_UPLOAD_BYTES:
        raise FormError("invalid_input", "Upload one photo or PDF up to 10 MB.")
    fields = fields[:60]
    if not fields:
        raise FormError("invalid_input", "This form has no fields to fill from a document.")
    image = upload_image(data, content_type)
    try:
        values = docread.match(fields, docread.facts(docread.read_lines(image)))
    except FormError:
        raise
    except Exception as e:
        raise FormError("invalid_input", "That file is not a photo or PDF.") from e
    if values or not os.getenv("ANTHROPIC_API_KEY"):
        return values
    return _extract_claude(data, content_type, fields)


def _extract_claude(data: bytes, content_type: str, fields: list[dict]) -> dict[str, str]:
    """Paid fallback when local OCR found nothing and ANTHROPIC_API_KEY is set (handwriting, Indian-script-only cards)."""
    if content_type == "application/pdf" or data.startswith(b"%PDF"):
        import base64

        block = {"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": base64.b64encode(data).decode()}}
    else:
        import base64

        from PIL import Image, ImageOps

        try:
            img = ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("RGB")
        except Exception as e:
            raise FormError("invalid_input", "That file is not a photo or PDF.") from e
        img.thumbnail((1800, 1800))  # phone photos are large; this keeps text readable and the request small
        buf = io.BytesIO()
        img.save(buf, "JPEG", quality=85)
        block = {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": base64.b64encode(buf.getvalue()).decode()}}

    keys = [f["key"] for f in fields]
    schema = {"type": "object", "additionalProperties": False, "required": ["values"], "properties": {"values": {
        "type": "array", "items": {"type": "object", "additionalProperties": False, "required": ["key", "value"],
                                   "properties": {"key": {"type": "string", "enum": keys}, "value": {"type": "string"}}}}}}
    lines = []
    for f in fields:
        extra = f" one of: {', '.join(c['value'] + ' (' + c['label'] + ')' for c in f['choices'])}" if f.get("choices") else ""
        fmt = {"date": " as DDMMYYYY", "digits": " digits only"}.get(f.get("kind"), "")
        lines.append(f"- {f['key']}: {f['label']}{fmt}{extra}")
    client = _claude()
    res = client.beta.messages.create(
        model=MODEL, max_tokens=4000, betas=[FALLBACK_BETA], fallbacks="default",
        output_config={"effort": "low", "format": {"type": "json_schema", "schema": schema}},
        messages=[{"role": "user", "content": [block, {"type": "text", "text": (
            "This is a document an applicant uploaded to fill a government form (an Aadhaar card, ration card, passbook, "
            "certificate or similar). Fill only the fields below that the document clearly shows; leave out the rest. "
            "Write names and addresses in English capital letters, transliterated if printed in an Indian script. "
            "Return an Aadhaar, bank account or ID number only when a field below asks for exactly that.\n"
            + "\n".join(lines))}]}],
    )
    text = next((b.text for b in res.content if getattr(b, "type", "") == "text"), "")
    try:
        values = json.loads(text)["values"]
    except (json.JSONDecodeError, KeyError, TypeError) as e:
        raise FormError("backend_unavailable", "The document could not be read. Please try a clearer photo.", True) from e
    return {v["key"]: str(v["value"]).strip()[:120] for v in values if v.get("key") in keys and str(v.get("value", "")).strip()}
