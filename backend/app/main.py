import io
import logging
import os
import threading
from contextlib import asynccontextmanager

from functools import lru_cache

from fastapi import FastAPI, File, Form, Header, HTTPException, Query, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, field_validator

from . import accuracy, analytics, assistant, eligibility, plan
from .assistant import Lang

log = logging.getLogger("bhashabuddy")
logging.basicConfig(level=logging.INFO)

WHISPER_ENABLED = os.getenv("WHISPER_ENABLED", "true").lower() == "true"
WHISPER_MODEL = os.getenv("WHISPER_MODEL", "base")
WHISPER_DEVICE = os.getenv("WHISPER_DEVICE", "cpu")
WHISPER_COMPUTE = os.getenv("WHISPER_COMPUTE_TYPE", "int8")
MAX_AUDIO_BYTES = int(os.getenv("MAX_AUDIO_MB", "10")) * 1024 * 1024
ALLOWED_ORIGINS = [o.strip() for o in os.getenv("ALLOWED_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",") if o.strip()]
ALLOWED_ORIGIN_REGEX = os.getenv("ALLOWED_ORIGIN_REGEX") or None  # e.g. https://bhashabuddy.*\.vercel\.app

stt = {"status": "disabled" if not WHISPER_ENABLED else "loading", "model": None}
# ponytail: one transcription at a time keeps memory flat on a small free host; use a worker pool if traffic grows.
stt_lock = threading.Lock()


def load_whisper() -> None:
    try:
        from faster_whisper import WhisperModel

        stt["model"] = WhisperModel(WHISPER_MODEL, device=WHISPER_DEVICE, compute_type=WHISPER_COMPUTE)
        stt["status"] = "ready"
        log.info("Whisper model '%s' loaded", WHISPER_MODEL)
    except Exception:  # model download failed, out of memory, missing libs: keep text chat alive
        log.exception("Whisper model failed to load; voice input disabled")
        stt["status"] = "error"


@asynccontextmanager
async def lifespan(_: FastAPI):
    if WHISPER_ENABLED:
        threading.Thread(target=load_whisper, daemon=True).start()
    yield


app = FastAPI(title="BhashaBuddy API", version="1.0.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_origin_regex=ALLOWED_ORIGIN_REGEX,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type", "X-Session"],
)



class ChatContext(BaseModel):
    last_scheme_id: str | None = Field(default=None, max_length=64)


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=1000)
    language: Lang = "en"
    context: ChatContext | None = None
    voice: bool = False  # asked by voice; counted for analytics only
    replay: bool = False  # the same question re-asked in another language; not counted again

    @field_validator("message")
    @classmethod
    def not_blank(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("message must not be empty")
        return v.strip()


class TtsRequest(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    language: Lang = "en"


class FeedbackRequest(BaseModel):
    helpful: bool
    intent: str | None = Field(default=None, max_length=40)
    scheme_id: str | None = Field(default=None, max_length=64)


@app.get("/health")
def health():
    return {"status": "ok", "speech_to_text": stt["status"], "whisper_model": WHISPER_MODEL if WHISPER_ENABLED else None,
            "schemes": len(assistant.SCHEMES)}


@app.get("/api/schemes")
def list_schemes(language: Lang = "en"):
    return [assistant.localize(s, language) for s in assistant.SCHEMES]


@app.get("/api/schemes/{scheme_id}")
def get_scheme(scheme_id: str, language: Lang = "en"):
    scheme = assistant.BY_ID.get(scheme_id)
    if scheme is None:
        raise HTTPException(404, "Scheme not found")
    return assistant.localize(scheme, language)


@lru_cache(maxsize=1)
def _accuracy() -> dict:
    res = accuracy.evaluate()
    return {"correct": res["correct"], "total": res["total"], "confident_mistakes": len(res["confident_mistakes"]),
            "by_language": {lang: {"correct": ok, "total": n} for lang, (ok, n) in res["by_lang"].items()}}


@app.get("/api/stats")
def stats() -> dict:
    """Numbers for the "under the hood" screen, computed live from the code and data that are running."""
    return {
        "schemes": len(assistant.SCHEMES),
        "schemes_with_rules": sum(1 for s in assistant.SCHEMES if s.get("match")),
        "languages": list(assistant.LANGS),
        "question_types": [name for name, _ in assistant.QUESTION_INTENTS] + ["find_schemes"],
        "safety_checks": [name for name, _ in assistant.SAFETY_INTENTS],
        "accuracy": _accuracy(),
        "read_aloud_server": _tts_available(),
        "speech_to_text": stt["status"],
    }


def _tts_available() -> bool:
    try:
        import gtts  # noqa: F401
    except ImportError:
        return False
    return True


@app.get("/api/analytics")
def usage(days: int = Query(14, ge=1, le=90)) -> dict:
    """App-wide usage counts for the analytics dashboard. Counts only, no text."""
    return analytics.summary(days)


@app.post("/api/analytics/reset")
def reset_usage() -> dict:
    """Clear the counts before a demo. Local runs only; the hosted site refuses."""
    if not analytics.resettable():
        raise HTTPException(403, "Analytics can be reset only on a local run.")
    analytics.reset()
    return analytics.summary()


@app.post("/api/chat")
def chat(req: ChatRequest, x_session: str | None = Header(None)):
    last = req.context.last_scheme_id if req.context else None
    res = assistant.respond(req.message, req.language, last)
    scheme = res.get("scheme")
    if not req.replay:
        analytics.record(("chat", "all"), ("language", res["language"]), ("intent", res["intent"]),
                         *([("voice", "all")] if req.voice else []),
                         *([("service", scheme["id"]), ("topic", f"{scheme['id']}|{res['intent']}")] if scheme else []),
                         session=x_session)
    return res


def _transcribe(data: bytes, language: str) -> dict:
    with stt_lock:
        segments, info = stt["model"].transcribe(io.BytesIO(data), language=language, beam_size=1, vad_filter=True)
        text = " ".join(s.text.strip() for s in segments).strip()
    return {"transcript": text, "detected_language": info.language, "status": "ok" if text else "empty"}


@app.post("/api/transcribe")
async def transcribe(audio: UploadFile = File(...), language: Lang = Form("en")):
    if stt["status"] != "ready":
        detail = {"loading": "Speech model is still loading. Please try again in a minute or type your question.",
                  "disabled": "Voice input is turned off on this server. Please type your question.",
                  "error": "Voice input is unavailable on this server. Please type your question."}[stt["status"]]
        raise HTTPException(503, detail)
    ctype = (audio.content_type or "").split(";")[0].strip()
    if not (ctype.startswith("audio/") or ctype in ("video/webm", "video/mp4")):
        raise HTTPException(415, "Unsupported file type. Please upload an audio recording.")
    # Read one byte past the limit so oversize uploads are rejected without buffering them fully.
    data = await audio.read(MAX_AUDIO_BYTES + 1)
    if len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(413, f"Recording is too large (max {MAX_AUDIO_BYTES // (1024 * 1024)} MB).")
    if not data:
        raise HTTPException(400, "The recording is empty.")
    try:
        # Audio stays in memory only; nothing is written to disk or kept after the request.
        return await run_in_threadpool(_transcribe, data, language)
    except Exception:
        log.exception("Transcription failed")
        raise HTTPException(422, "Could not understand the recording. Please try again or type your question.")


@app.post("/api/eligibility", response_model=eligibility.EligibilityResult)
def find_eligible(profile: eligibility.Profile, x_session: str | None = Header(None)) -> eligibility.EligibilityResult:
    # The profile is used for this answer only; only the count of finder runs is kept.
    analytics.record(("finder", "all"), session=x_session)
    return eligibility.find(profile)


@lru_cache(maxsize=64)  # replaying the same answer (demo, "listen again") costs nothing
def _synthesise(text: str, language: str) -> bytes:
    from gtts import gTTS  # imported here so a missing package only disables this endpoint

    buf = io.BytesIO()
    gTTS(text, lang=language, tld="co.in").write_to_fp(buf)
    return buf.getvalue()


@app.post("/api/tts")
async def tts(req: TtsRequest) -> Response:
    """Read-aloud fallback for devices with no voice for the language (desktop Chrome has no Telugu).
    Only the answer text is sent to the speech service, never personal details."""
    try:
        audio = await run_in_threadpool(_synthesise, req.text.strip(), req.language)
    except ImportError:
        raise HTTPException(503, "Read-aloud is not available on this server.")
    except Exception:
        log.exception("Text-to-speech failed")
        raise HTTPException(502, "Read-aloud is unavailable right now.")
    return Response(audio, media_type="audio/mpeg", headers={"Cache-Control": "private, max-age=3600"})


@app.post("/api/plan", response_model=plan.Plan, response_model_by_alias=True)
def visit_plan(req: plan.PlanRequest) -> plan.Plan:
    """One trip for several schemes: certificates to get first, then one combined document list."""
    return plan.build(req)


@app.post("/api/feedback")
def feedback(req: FeedbackRequest):
    # Only counts are kept. No message text or personal data is stored.
    analytics.record(("feedback", "helpful" if req.helpful else "not_helpful"))
    return {"status": "received"}


# Docker image: serve the built frontend from the same origin. Mounted last so API routes win.
STATIC_DIR = os.getenv("STATIC_DIR")
if STATIC_DIR and os.path.isdir(STATIC_DIR):
    from fastapi.staticfiles import StaticFiles

    app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="frontend")
