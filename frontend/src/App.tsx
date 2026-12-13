import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertCircle, BarChart3, Check, ClipboardCheck, Copy, Ear, ExternalLink, Info, Loader2, Lock, MapPin, Mic, MicOff,
  RefreshCw, RotateCcw, SendHorizontal, ShieldCheck, Square, ThumbsDown, ThumbsUp, Trash2,
  PenLine, Sparkles, UserRoundCheck, UserRoundPlus, Volume2, WifiOff, X,
} from "lucide-react";
import { CounterKit } from "./CounterKit";
import { EligibilityFinder } from "./EligibilityFinder";
import { UnderTheHood } from "./UnderTheHood";
import { HandsFree } from "./HandsFree";
import { api, ApiError, newSession, type ChatResponse, type SchemeDetail, type SttStatus } from "./api";
import { useBrowserRecognition, useRecorder, useSpeech, type MicError } from "./hooks";
import { LANGS, STRINGS, type Lang, type Strings } from "./i18n";
import { addVisit, classifyYesNo, formatDate, readLog } from "./text";
import { HelperReport } from "./HelperReport";
import { Analytics } from "./Analytics";
import { BackButton, useBackToClose } from "./back";
import { listenOnce, type VoiceMode } from "./voice";
import { VisitPlan } from "./VisitPlan";
import { OfficialFormView } from "./OfficialFormView";
import { CAT_TEXT, Categories } from "./Categories";

type Msg =
  | { id: string; role: "user"; text: string; /** What was sent, when it differs from what the user said ("yes" -> the offered question). */ query?: string }
  | { id: string; role: "assistant"; data: ChatResponse; feedback?: boolean }
  | { id: string; role: "error"; text: string; retry: string; userId: string };
type AssistantMsg = Extract<Msg, { role: "assistant" }>;
type Phase = "idle" | "recording" | "transcribing" | "review" | "thinking";
type ServerState = SttStatus | "checking" | "offline";

const uid = () => Math.random().toString(36).slice(2);

// Browser storage can throw (private mode, blocked site data); the app must work without it.
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* not kept */ } },
};
const today = () => new Date().toLocaleDateString("en-CA"); // local YYYY-MM-DD

export default function App() {
  const [lang, setLang] = useState<Lang>(() => (store.get("bb-lang") as Lang) || "te");
  const t = STRINGS[lang];
  const [messages, setMessages] = useState<Msg[]>([]);
  const [phase, setPhase] = useState<Phase>("idle");
  const [draft, setDraft] = useState("");
  const [transcript, setTranscript] = useState("");
  const [micError, setMicError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [server, setServer] = useState<ServerState>("checking");
  const [overlay, setOverlay] = useState<{ kind: "handsfree" } | { kind: "kit"; schemeId: string; form: boolean; draft?: boolean; title?: string; detail?: SchemeDetail } | null>(null);
  // The finder stays open under the counter kit, so closing the kit returns to the results.
  const [finder, setFinder] = useState<{ voice: boolean; focus?: string } | null>(null);
  const openFinderRef = useRef<(voice: boolean, focus?: string) => void>(() => {});
  const [hoodOpen, setHoodOpen] = useState(false);
  // #analytics opens the dashboard directly, e.g. on a projector. Back closes it like every other page.
  const [analyticsOpen, setAnalyticsOpen] = useState(() => location.hash === "#analytics");
  useEffect(() => {
    const onHash = () => location.hash === "#analytics" && setAnalyticsOpen(true); // typed into the address bar
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const closeAnalytics = () => {
    if (location.hash) history.replaceState(history.state, "", location.pathname + location.search); // reload should not reopen it
    setAnalyticsOpen(false);
  };
  // Helper mode: one phone, many citizens. Only per-day counts are kept on the device, never what anyone asked.
  const [helper, setHelper] = useState(() => store.get("bb-helper") === "1");
  const [log, setLog] = useState(() => readLog(store.get("bb-log")));
  const [reportOpen, setReportOpen] = useState(false);
  const [served, setServed] = useState(false); // did this person use anything yet (finder, kit, voice-only)?
  const [cleared, setCleared] = useState(false);
  const speech = useSpeech();
  const endRef = useRef<HTMLDivElement>(null);
  const reviewRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    store.set("bb-lang", lang);
    document.documentElement.lang = lang;
  }, [lang]);

  const checkHealth = useCallback(async () => {
    try {
      setServer((await api.health()).speech_to_text);
    } catch {
      setServer("offline");
    }
  }, []);

  // Poll while the speech model is still loading so the badge updates by itself.
  useEffect(() => {
    checkHealth();
  }, [checkHealth]);
  useEffect(() => {
    if (server !== "loading") return;
    const id = setInterval(checkHealth, 5000);
    return () => clearInterval(id);
  }, [server, checkHealth]);

  useEffect(() => {
    if (messages.length) endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, phase]);

  // Follow-ups like "What documents are needed?" refer to the service in the latest answer.
  // If that answer had no service (e.g. "I don't have information about passports"), there is no context.
  const lastAnswer = messages.findLast((m): m is AssistantMsg => m.role === "assistant")?.data;
  const lastSchemeId = lastAnswer?.scheme?.id;
  // "Did you mean Ration card?" / "Shall I tell you the documents?": a typed or spoken "yes" asks the offered question.
  const offered = lastAnswer?.follow_up_query ?? undefined;

  const speakMsg = useCallback(
    (id: string, data: ChatResponse, onDone?: (finished: boolean) => void) => {
      const result = speech.speak(id, data.answer, data.language, onDone);
      setNotice(result === "ok" ? null : result === "no-voice" ? t.noVoice : t.noTts);
      return result;
    },
    [speech, t],
  );

  // Every answer is read aloud with its offer ("Shall I tell you how to apply?"), however the question was asked,
  // so someone who cannot read hears everything. Once the person has used the mic in this conversation, the offer
  // is also answered by voice: the mic opens for yes or no. Someone who only types never gets an unexpected mic.
  const voiceConvo = useRef(false);
  const followRun = useRef<AbortController | null>(null);
  const [followListening, setFollowListening] = useState(false);
  const stopFollow = () => {
    followRun.current?.abort();
    followRun.current = null;
    setFollowListening(false);
  };
  const askRef = useRef<(text: string, viaVoice?: boolean) => void>(() => {});
  const voiceTurn = (id: string, data: ChatResponse, listen: boolean) => {
    stopFollow();
    const offer = data.follow_up_query && data.follow_up ? data.follow_up : null;
    // finished is false when reading failed or was stopped, so the mic never opens after an offer nobody heard.
    speakMsg(id, offer && offer !== data.answer ? { ...data, answer: `${data.answer}\n${offer}` } : data, async (finished) => {
      if (!finished || !offer || !listen || voiceMode === "none") return; // stopped, nothing offered, typing only, or no mic: the Yes button stays
      const ctrl = new AbortController();
      followRun.current = ctrl;
      setFollowListening(true);
      for (let attempt = 0; attempt < 2 && !ctrl.signal.aborted; attempt++) {
        const reply = classifyYesNo((await listenOnce(data.language, voiceMode, ctrl.signal)).text);
        if (ctrl.signal.aborted) return;
        if (reply === "yes") {
          setFollowListening(false);
          return askRef.current(data.follow_up_query!, true);
        }
        if (reply === "no") break;
      }
      if (followRun.current === ctrl) stopFollow(); // unclear twice: leave the Yes button for a tap
    });
  };

  const ask = useCallback(
    async (text: string, viaVoice = false) => {
      const q = text.trim();
      if (!q || phase === "thinking") return;
      speech.stop();
      stopFollow();
      setNotice(null);
      setMicError(null);
      const userId = uid();
      const query = offered && classifyYesNo(q) === "yes" ? offered : q;
      setMessages((m) => [...m, { id: userId, role: "user", text: q, ...(query !== q && { query }) }]);
      setDraft("");
      setPhase("thinking");
      try {
        const data = await api.chat(query, lang, lastSchemeId, { voice: viaVoice });
        const id = uid();
        setMessages((m) => [...m, { id, role: "assistant", data }]);
        if (server === "offline") checkHealth();
        if (viaVoice) voiceConvo.current = true;
        // "Which schemes can I get?" or "Can my mother get a pension?": go straight to the finder,
        // which asks age and the rest (aloud if the user is speaking). It sends them to the office if nothing fits.
        if (data.intent === "find_schemes" || data.check_in_finder) openFinderRef.current(voiceConvo.current, data.check_in_finder ? data.scheme?.id : undefined);
        else voiceTurn(id, data, voiceConvo.current);
      } catch (e) {
        const offline = e instanceof ApiError && e.status === 0;
        if (offline) setServer("offline");
        setMessages((m) => [...m, { id: uid(), role: "error", text: offline ? t.offlineHelp : (e as ApiError).message || t.errGeneric, retry: q, userId }]);
      } finally {
        setPhase("idle");
      }
    },
    [phase, lang, lastSchemeId, offered, server, speech, speakMsg, checkHealth, t],
  );
  askRef.current = ask;

  const onRecorded = useCallback(
    async (blob: Blob) => {
      setPhase("transcribing");
      try {
        const res = await api.transcribe(blob, lang);
        if (!res.transcript) {
          setMicError(t.errEmptyAudio);
          setPhase("idle");
          return;
        }
        setTranscript(res.transcript);
        setPhase("review");
        setTimeout(() => reviewRef.current?.focus(), 50);
      } catch (e) {
        const err = e as ApiError;
        if (err.status === 0) setServer("offline");
        if (err.status === 503) checkHealth();
        setMicError(err.status === 0 ? t.offlineHelp : err.message || t.errGeneric);
        setPhase("idle");
      }
    },
    [lang, t, checkHealth],
  );
  const recorder = useRecorder(onRecorded);
  const micErrorText: Record<MicError, string> = { denied: t.errMicDenied, missing: t.errMicMissing, unsupported: t.errMicUnsupported, generic: t.errGeneric };
  const browserStt = useBrowserRecognition((text, err) => {
    if (err) setMicError(micErrorText[err]);
    else if (!text) setMicError(t.errEmptyAudio);
    if (err || !text) return setPhase("idle");
    setTranscript(text);
    setPhase("review");
    setTimeout(() => reviewRef.current?.focus(), 50);
  });
  // Whisper on our server when it is up (better for accents); otherwise the browser's recognizer (Vercel-only hosting).
  const voiceMode: VoiceMode = server === "ready" ? "whisper" : browserStt.supported ? "browser" : "none";

  const startRecording = async () => {
    speech.stop();
    stopFollow();
    setMicError(null);
    setNotice(null);
    const err = voiceMode === "whisper" ? await recorder.start() : browserStt.start(lang);
    if (err) setMicError(micErrorText[err]);
    else setPhase("recording");
  };
  const stopRecording = () => (voiceMode === "whisper" ? recorder.stop() : browserStt.stop());
  const cancelVoice = () => {
    recorder.cancel();
    browserStt.cancel();
    setTranscript("");
    setPhase("idle");
  };
  // Each language keeps its own chat: a Kannada question never shows up in the Telugu chat.
  // Switching saves the current chat and brings back the other language's chat (empty the first time).
  const chats = useRef<Partial<Record<Lang, Msg[]>>>({});
  const changeLang = (next: Lang) => {
    if (next === lang) return;
    speech.stop();
    stopFollow();
    cancelVoice();
    chats.current[lang] = messages;
    setMessages(chats.current[next] ?? []);
    voiceConvo.current = false;
    setNotice(null);
    setMicError(null);
    setLang(next);
  };
  const toggleHelper = () => {
    store.set("bb-helper", helper ? "0" : "1");
    setHelper(!helper);
  };
  const nextPerson = () => {
    if (served || messages.length) {
      const answers = messages.flatMap((m) => (m.role === "assistant" ? [m.data] : []));
      const next = addVisit(readLog(store.get("bb-log")), today(), {
        services: answers.flatMap((d) => (d.scheme ? [d.scheme.id] : [])),
        lang,
        notCovered: answers.some((d) => d.intent === "unknown"),
      });
      store.set("bb-log", JSON.stringify(next));
      setLog(next);
    }
    newSession(); // the next citizen counts as a new person in analytics
    voiceConvo.current = false;
    speech.stop();
    stopFollow();
    cancelVoice();
    setOverlay(null);
    setFinder(null);
    setHoodOpen(false);
    setMessages([]);
    chats.current = {}; // the next person sees no one's questions, in any language
    setDraft("");
    setTranscript("");
    setNotice(null);
    setMicError(null);
    setServed(false);
    setCleared(true);
    setTimeout(() => setCleared(false), 3000);
    window.scrollTo({ top: 0 });
  };
  const clearChat = () => {
    voiceConvo.current = false;
    speech.stop();
    stopFollow();
    setMessages([]);
    setNotice(null);
    setMicError(null);
  };

  const voiceAvailable = voiceMode !== "none";
  const openOverlay = (o: NonNullable<typeof overlay>) => {
    speech.stop();
    stopFollow();
    cancelVoice();
    setServed(true);
    setOverlay(o);
  };
  const openFinder = (voice: boolean, focus?: string) => {
    speech.stop();
    stopFollow();
    cancelVoice();
    setOverlay(null);
    setServed(true);
    setFinder({ voice, focus });
  };
  openFinderRef.current = openFinder;
  const micDisabled = phase === "thinking" || phase === "transcribing";
  const onMic = () => {
    if (speech.speakingId) return speech.stop();
    if (phase === "recording") return stopRecording();
    startRecording();
  };

  return (
    <div className="flex min-h-dvh flex-col">
      {messages.length > 0 && <ChatBack onBack={clearChat} />}
      <Header t={t} lang={lang} setLang={changeLang} onBack={messages.length ? () => history.back() : undefined}server={server === "offline" || server === "checking" || !voiceAvailable ? server : "ready"} onRetry={checkHealth} onClear={messages.length ? clearChat : undefined} onHandsFree={voiceAvailable ? () => openOverlay({ kind: "handsfree" }) : undefined} helper={helper} onHelper={toggleHelper} />

      <main className="mx-auto w-full max-w-2xl flex-1 px-4 pb-40 pt-4">
        {helper && (
          <section aria-label={t.helper} className="mb-3 flex items-center gap-3 rounded-2xl bg-brand p-3 pl-4 text-white shadow-card">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold uppercase tracking-wide text-white/75">{t.helper}</p>
              <p className="font-semibold" aria-live="polite">{cleared ? t.helperCleared : t.helpedToday.replace("{n}", String(log[today()]?.n ?? 0))}</p>
            </div>
            <button onClick={() => setReportOpen(true)} className="grid size-11 shrink-0 place-items-center rounded-full bg-white/15 hover:bg-white/25" aria-label={t.report} title={t.report}>
              <BarChart3 className="size-5" aria-hidden />
            </button>
            <button onClick={nextPerson} className="flex h-11 shrink-0 items-center gap-1.5 rounded-full bg-white px-4 font-semibold text-brand hover:bg-brand-soft">
              <UserRoundPlus className="size-5" aria-hidden />{t.nextPerson}
            </button>
          </section>
        )}
        <p role="note" className="mx-auto flex w-fit max-w-full items-start gap-1.5 rounded-full bg-saffron-soft px-3 py-1.5 text-xs text-[#7a4510] ring-1 ring-saffron/25">
          <Info className="mt-px size-3.5 shrink-0" aria-hidden />
          {t.demoBanner}
        </p>

        {messages.length === 0 ? (
          <Hero t={t} lang={lang} voiceMode={voiceMode} phase={phase} speaking={!!speech.speakingId} voiceAvailable={voiceAvailable} disabled={micDisabled} onMic={onMic} onAsk={ask} micError={micError} onHandsFree={() => openOverlay({ kind: "handsfree" })} onFinder={() => openFinder(false)} onHood={() => setHoodOpen(true)} onAnalytics={() => setAnalyticsOpen(true)} onHelper={helper ? undefined : toggleHelper} />
        ) : (
          <section aria-label="Conversation" aria-live="polite" className="mt-5 space-y-4">
            {messages.map((m) =>
              m.role === "user" ? (
                <div key={m.id} className="animate-rise flex justify-end">
                  <p className="max-w-[85%] whitespace-pre-line rounded-3xl rounded-br-md bg-brand px-4 py-3 text-white shadow-sm">{m.text}</p>
                </div>
              ) : m.role === "error" ? (
                <div key={m.id} role="alert" className="animate-rise flex max-w-[92%] items-start gap-3 rounded-3xl rounded-bl-md border border-red-200 bg-red-50 p-4 text-red-900">
                  {m.text === t.offlineHelp ? <WifiOff className="mt-0.5 size-5 shrink-0" aria-hidden /> : <AlertCircle className="mt-0.5 size-5 shrink-0" aria-hidden />}
                  <div className="space-y-2">
                    <p>{m.text}</p>
                    <button onClick={() => { setMessages((all) => all.filter((x) => x.id !== m.id && x.id !== m.userId)); ask(m.retry); }} className="inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-sm font-medium ring-1 ring-red-200 hover:bg-red-100">
                      <RefreshCw className="size-4" aria-hidden /> {t.retry}
                    </button>
                  </div>
                </div>
              ) : (
                <AssistantCard
                  key={m.id}
                  msg={m}
                  t={t}
                  speaking={speech.speakingId === m.id}
                  onSpeak={() => (speech.speakingId === m.id ? speech.stop() : speakMsg(m.id, m.data))}
                  onAsk={ask}
                  onKit={(form, schemeId) => {
                    const id = schemeId ?? m.data.scheme?.id;
                    if (id) return openOverlay({ kind: "kit", schemeId: id, form });
                    // An AI answer: the question names the form, the answer's points are what to show the officer.
                    const before = messages.slice(0, messages.indexOf(m)).findLast((x) => x.role === "user");
                    const title = before?.role === "user" ? before.text : "";
                    const points = m.data.answer.split("\n").map((l) => l.replace(/^[•\-\s]+/, "").trim()).filter(Boolean);
                    openOverlay({ kind: "kit", schemeId: "", form, title,
                      detail: { id: "", name: title, description: "", required_documents: points, application_steps: [], official_source: null } });
                  }}
                  onFinder={() => openFinder(false, m.data.check_in_finder ? m.data.scheme?.id : undefined)}
                  onFeedback={(helpful) => {
                    api.feedback(helpful, m.data.intent, m.data.scheme?.id);
                    setMessages((all) => all.map((x) => (x.id === m.id ? { ...x, feedback: helpful } : x)));
                  }}
                />
              ),
            )}
            {phase === "thinking" && (
              <div className="flex items-center gap-3 text-muted" role="status">
                <span className="flex gap-1 rounded-3xl rounded-bl-md bg-white px-4 py-3 ring-1 ring-black/5">
                  {[0, 1, 2].map((i) => (
                    <span key={i} className="size-2 animate-bounce rounded-full bg-brand/60" style={{ animationDelay: `${i * 0.15}s` }} />
                  ))}
                </span>
                <span className="text-sm">{t.thinking}</span>
              </div>
            )}
            {followListening && (
              <div className="animate-rise flex items-center gap-3 rounded-2xl bg-red-50 px-4 py-3 ring-1 ring-red-200" role="status">
                <span className="relative grid size-9 shrink-0 place-items-center rounded-full bg-red-600 text-white">
                  <span className="absolute inset-0 animate-ping rounded-full bg-red-400/60" aria-hidden />
                  <Mic className="relative size-4" aria-hidden />
                </span>
                <p className="flex-1 font-medium text-red-800">{t.followListening}</p>
                <button onClick={stopFollow} className="grid size-9 place-items-center rounded-full text-red-800 hover:bg-red-100" aria-label={t.cancel}><X className="size-4" /></button>
              </div>
            )}
            {notice && <p className="flex items-start gap-2 rounded-2xl bg-sand px-4 py-3 text-sm text-muted" role="status"><Info className="mt-0.5 size-4 shrink-0" aria-hidden />{notice}</p>}
            <p className="pt-2 text-center text-xs leading-relaxed text-muted">{t.disclaimer}</p>
            <p className="flex justify-center gap-4">
              <button onClick={() => setHoodOpen(true)} className="text-xs font-medium text-brand underline underline-offset-2">{t.howItWorks}</button>
              <button onClick={() => setAnalyticsOpen(true)} className="text-xs font-medium text-brand underline underline-offset-2">{t.analytics}</button>
            </p>
          </section>
        )}
        <div ref={endRef} />
      </main>

      <Dock>
        {phase === "recording" ? (
          <div className="flex items-center gap-3" role="status" aria-label={t.listening}>
            <span className="relative flex size-3"><span className="absolute inline-flex size-full animate-ping rounded-full bg-red-500 opacity-75" /><span className="relative size-3 rounded-full bg-red-600" /></span>
            <div className="min-w-0 flex-1">
              {voiceMode === "whisper" ? (
                <>
                  <p className="font-medium">{t.listening} <span className="tabular-nums text-muted">0:{String(recorder.seconds).padStart(2, "0")}</span></p>
                  <Waveform analyser={recorder.analyser} />
                </>
              ) : (
                <>
                  <p className="font-medium">{t.listening}</p>
                  <p className="truncate text-sm text-muted">{browserStt.interim || "…"}</p>
                </>
              )}
            </div>
            <button onClick={cancelVoice} className="grid size-12 place-items-center rounded-full bg-sand text-ink hover:bg-black/10" aria-label={t.cancel} title={t.cancel}><X className="size-5" /></button>
            <button onClick={stopRecording} className="flex h-12 items-center gap-2 rounded-full bg-red-600 px-5 font-semibold text-white hover:bg-red-700"><Square className="size-4 fill-current" aria-hidden />{t.stop}</button>
          </div>
        ) : phase === "transcribing" ? (
          <div className="flex items-center gap-3 py-2" role="status"><Loader2 className="size-5 animate-spin text-brand" aria-hidden /><p className="font-medium">{t.transcribing}</p></div>
        ) : phase === "review" ? (
          <form onSubmit={(e) => { e.preventDefault(); const q = transcript; setTranscript(""); ask(q, true); }} className="space-y-3">
            <div>
              <label htmlFor="transcript" className="font-semibold">{t.reviewTitle}</label>
              <p className="text-sm text-muted">{t.reviewHint}</p>
            </div>
            <textarea id="transcript" ref={reviewRef} value={transcript} onChange={(e) => setTranscript(e.target.value)} rows={2} maxLength={1000}
              className="w-full resize-none rounded-2xl border border-black/10 bg-cream px-4 py-3 text-lg focus:border-brand focus:outline-none" />
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={!transcript.trim()} className="flex h-12 flex-1 items-center justify-center gap-2 rounded-full bg-brand px-5 font-semibold text-white hover:bg-brand-dark disabled:opacity-40"><SendHorizontal className="size-5" aria-hidden />{t.sendQuestion}</button>
              <button type="button" onClick={() => { setTranscript(""); startRecording(); }} className="flex h-12 items-center gap-2 rounded-full bg-brand-soft px-4 font-medium text-brand hover:bg-brand/15"><RotateCcw className="size-4" aria-hidden />{t.recordAgain}</button>
              <button type="button" onClick={cancelVoice} className="grid size-12 place-items-center rounded-full bg-sand hover:bg-black/10" aria-label={t.cancel} title={t.cancel}><X className="size-5" /></button>
            </div>
          </form>
        ) : (
          <>
            {micError && messages.length > 0 && <p role="alert" className="mb-2 flex items-start gap-2 text-sm text-red-800"><MicOff className="mt-0.5 size-4 shrink-0" aria-hidden />{micError}</p>}
            <form onSubmit={(e) => { e.preventDefault(); ask(draft); }} className="flex items-center gap-2">
              <button type="button" onClick={onMic} disabled={micDisabled || (!voiceAvailable && !speech.speakingId)}
                className="grid size-12 shrink-0 place-items-center rounded-full bg-brand text-white shadow-sm hover:bg-brand-dark disabled:bg-black/20"
                aria-label={speech.speakingId ? t.stopListening : t.tapToSpeak} title={voiceAvailable ? t.tapToSpeak : t.voiceOff}>
                {speech.speakingId ? <Square className="size-4 fill-current" /> : voiceAvailable ? <Mic className="size-5" /> : <MicOff className="size-5" />}
              </button>
              <label htmlFor="question" className="sr-only">{t.placeholder}</label>
              <input id="question" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={t.placeholder} maxLength={1000} autoComplete="off" enterKeyHint="send"
                className="h-12 min-w-0 flex-1 rounded-full border border-black/10 bg-cream px-5 text-base focus:border-brand focus:outline-none" />
              <button type="submit" disabled={!draft.trim() || phase === "thinking"} className="grid size-12 shrink-0 place-items-center rounded-full bg-saffron text-white hover:brightness-95 disabled:opacity-40" aria-label={t.send}>
                {phase === "thinking" ? <Loader2 className="size-5 animate-spin" /> : <SendHorizontal className="size-5" />}
              </button>
            </form>
          </>
        )}
      </Dock>

      {reportOpen && <HelperReport t={t} lang={lang} log={log} day={today()} onClose={() => setReportOpen(false)} />}
      {analyticsOpen && <Analytics onClose={closeAnalytics} />}
      {hoodOpen && <UnderTheHood voiceMode={voiceMode} onClose={() => setHoodOpen(false)} />}
      {finder && (
        <EligibilityFinder lang={lang} t={t} voiceMode={voiceMode} autoVoice={finder.voice} focus={finder.focus} onKit={(schemeId) => setOverlay({ kind: "kit", schemeId, form: false })} onClose={() => setFinder(null)} />
      )}
      {overlay?.kind === "handsfree" && <HandsFree lang={lang} t={t} voiceMode={voiceMode} onClose={() => setOverlay(null)} onFinder={(focus) => openFinder(true, focus)} />}
      {overlay?.kind === "kit" && overlay.form && !overlay.draft ? (
        <OfficialFormView lang={lang} t={t} schemeId={overlay.schemeId} title={overlay.title} voiceMode={voiceMode} onClose={() => setOverlay(null)} />
      ) : overlay?.kind === "kit" && (
        <CounterKit lang={lang} t={t} schemeId={overlay.schemeId} detail={overlay.detail} startWithForm={overlay.form} voiceMode={voiceMode} onClose={() => setOverlay(null)}
          onForm={overlay.schemeId ? () => setOverlay({ ...overlay, form: true, draft: false }) : undefined} />
      )}
    </div>
  );
}

/** While a conversation is open, Back (on screen, browser or phone gesture) returns to the home screen. */
function ChatBack({ onBack }: { onBack: () => void }) {
  useBackToClose(onBack);
  return null;
}

function Header({ t, lang, setLang, server, onRetry, onClear, onHandsFree, helper, onHelper, onBack }: { t: Strings; lang: Lang; setLang: (l: Lang) => void; server: ServerState; onRetry: () => void; onClear?: () => void; onHandsFree?: () => void; helper: boolean; onHelper: () => void; onBack?: () => void }) {
  const badge = {
    ready: { text: t.voiceReady, cls: "bg-emerald-50 text-emerald-800 ring-emerald-200", dot: "bg-emerald-500" },
    loading: { text: t.voiceLoading, cls: "bg-amber-50 text-amber-800 ring-amber-200", dot: "bg-amber-500 animate-pulse" },
    checking: { text: "…", cls: "bg-sand text-muted ring-black/5", dot: "bg-black/30 animate-pulse" },
    disabled: { text: t.voiceOff, cls: "bg-sand text-muted ring-black/5", dot: "bg-black/30" },
    error: { text: t.voiceOff, cls: "bg-sand text-muted ring-black/5", dot: "bg-black/30" },
    offline: { text: t.offline, cls: "bg-red-50 text-red-800 ring-red-200", dot: "bg-red-500" },
  }[server];
  return (
    <header className="sticky top-0 z-20 border-b border-black/5 bg-cream/70 backdrop-blur-xl">
      <div className="mx-auto max-w-2xl space-y-3 px-4 py-3">
        <div className="flex items-center gap-3">
          {onBack ? <BackButton label={t.back} onClick={onBack} /> : <img src="/favicon.svg" alt="" className="size-10 rounded-xl" />}
          <div className={`min-w-0 flex-1 ${onBack ? "invisible sm:visible" : ""}`}>
            <h1 className="truncate text-lg font-bold leading-tight tracking-tight">BhashaBuddy</h1>
            <p className="truncate text-xs text-muted">{t.tagline}</p>
          </div>
          <button onClick={server === "offline" ? onRetry : undefined} className={`inline-flex shrink-0 items-center gap-1.5 rounded-full p-2 text-xs font-medium ring-1 sm:px-2.5 sm:py-1 ${badge.cls}`} title={badge.text} aria-live="polite" tabIndex={server === "offline" ? 0 : -1}>
            <span className={`size-2 rounded-full ${badge.dot}`} aria-hidden />
            {/* Phones: dot only (the hero and mic button already say when voice is off). */}
            <span className="sr-only sm:not-sr-only">{badge.text}</span>
          </button>
          {onHandsFree && (
            <button onClick={onHandsFree} className="grid size-10 place-items-center rounded-full text-brand hover:bg-brand-soft" aria-label={t.handsFree} title={t.handsFree}>
              <Ear className="size-5" />
            </button>
          )}
          <button onClick={onHelper} aria-pressed={helper} className={`grid size-10 place-items-center rounded-full ${helper ? "bg-brand text-white" : "text-brand hover:bg-brand-soft"}`} aria-label={t.helper} title={`${t.helper}: ${t.helperHint}`}>
            <UserRoundCheck className="size-5" aria-hidden />
          </button>
          {onClear && (
            <button onClick={onClear} className="grid size-10 place-items-center rounded-full text-muted hover:bg-black/5" aria-label={t.clear} title={t.clear}>
              <Trash2 className="size-5" />
            </button>
          )}
        </div>
        <div role="radiogroup" aria-label="Language / భాష / भाषा" className="grid grid-cols-4 gap-1 rounded-2xl bg-sand p-1 sm:grid-cols-7 sm:rounded-full">
          {LANGS.map((l) => (
            <button key={l.code} role="radio" aria-checked={lang === l.code} onClick={() => setLang(l.code)}
              className={`h-10 truncate rounded-full px-1 text-sm font-semibold transition ${lang === l.code ? "bg-white text-brand shadow-sm" : "text-muted hover:text-ink"}`}>
              {l.label}
            </button>
          ))}
        </div>
      </div>
    </header>
  );
}

function Hero({ t, lang, voiceMode, phase, speaking, voiceAvailable, disabled, onMic, onAsk, micError, onHandsFree, onFinder, onHood, onAnalytics, onHelper }: { t: Strings; lang: Lang; voiceMode: VoiceMode; phase: Phase; speaking: boolean; voiceAvailable: boolean; disabled: boolean; onMic: () => void; onAsk: (q: string) => void; micError: string | null; onHandsFree: () => void; onFinder: () => void; onHood: () => void; onAnalytics: () => void; onHelper?: () => void }) {
  const recording = phase === "recording";
  return (
    <div className="animate-rise">
      <section className="pb-8 pt-6 text-center">
        <h2 className="text-balance font-display text-4xl font-bold leading-[1.1] sm:text-5xl">{t.headline}</h2>
        <p className="mx-auto mt-3 max-w-md text-pretty text-muted">{t.subtitle}</p>

        <div className="mt-8 flex flex-col items-center gap-3">
          <button onClick={onMic} disabled={disabled || (!voiceAvailable && !speaking && !recording)}
            aria-label={recording ? t.stop : t.tapToSpeak}
            className={`relative grid size-28 place-items-center rounded-full text-white transition active:scale-95 disabled:bg-none disabled:bg-black/20 disabled:shadow-none ${recording ? "animate-ring bg-red-600" : "bg-linear-to-br from-brand-bright to-brand-dark shadow-glow hover:brightness-110"}`}>
            {!recording && !disabled && voiceAvailable && <span aria-hidden className="animate-halo absolute -inset-3 -z-10 rounded-full bg-brand/25" />}
            {phase === "transcribing" ? <Loader2 className="size-11 animate-spin" /> : recording || speaking ? <Square className="size-9 fill-current" /> : voiceAvailable ? <Mic className="size-12" strokeWidth={1.75} /> : <MicOff className="size-11" />}
          </button>
          <p className="font-semibold text-brand">{recording ? t.listening : phase === "transcribing" ? t.transcribing : voiceAvailable ? t.tapToSpeak : t.voiceOff}</p>
          <p className="text-sm text-muted">{t.orType} ↓</p>
          {micError && <p role="alert" className="flex max-w-sm items-start gap-2 rounded-2xl bg-red-50 px-4 py-3 text-left text-sm text-red-800 ring-1 ring-red-200"><MicOff className="mt-0.5 size-4 shrink-0" aria-hidden />{micError}</p>}
        </div>
      </section>

      <Categories lang={lang} voiceMode={voiceMode} onAsk={onAsk} />

      {/* Two bigger paths, after the everyday categories: find my schemes, and a no-reading mode. */}
      <div className={`mt-6 grid gap-3 ${voiceAvailable ? "sm:grid-cols-2" : ""}`}>
        <button onClick={onFinder} className="flex w-full items-center gap-4 rounded-3xl bg-linear-to-br from-saffron to-saffron-deep p-4 text-left text-white shadow-glow-saffron transition hover:-translate-y-0.5 hover:brightness-105">
          <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-white/20"><Sparkles className="size-7" aria-hidden /></span>
          <span className="min-w-0">
            <span className="block text-lg font-bold leading-snug">{t.efTitle}</span>
            <span className="block text-sm text-white/90">{t.efHint}</span>
          </span>
        </button>
        {voiceAvailable && (
          <button onClick={onHandsFree} className="flex w-full items-center gap-4 rounded-3xl bg-linear-to-br from-brand-bright to-brand-dark p-4 text-left text-white shadow-glow transition hover:-translate-y-0.5 hover:brightness-110">
            <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-white/20"><Ear className="size-7" aria-hidden /></span>
            <span className="min-w-0">
              <span className="block text-lg font-bold leading-snug">{t.handsFree}</span>
              <span className="block text-sm text-white/90">{t.handsFreeHint}</span>
            </span>
          </button>
        )}
      </div>

      <section className="mt-6 rounded-3xl bg-white/60 p-5 ring-1 ring-black/5">
        <h3 className="flex items-center gap-2 font-semibold"><ShieldCheck className="size-5 text-brand" aria-hidden />{t.trustTitle}</h3>
        <ul className="mt-3 space-y-2.5 text-sm text-muted">
          {[{ i: Lock, s: t.trust1 }, { i: MicOff, s: t.trust2 }, { i: Info, s: t.trust3 }].map(({ i: I, s }) => (
            <li key={s} className="flex items-start gap-2.5"><I className="mt-0.5 size-4 shrink-0 text-brand/70" aria-hidden />{s}</li>
          ))}
        </ul>
        <p className="mt-4 border-t border-black/5 pt-4 text-xs leading-relaxed text-muted">{t.disclaimer}</p>
        <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
          <button onClick={onHood} className="text-sm font-medium text-brand underline underline-offset-2">{t.howItWorks}</button>
          <button onClick={onAnalytics} className="text-sm font-medium text-brand underline underline-offset-2">{t.analytics}</button>
        </div>
        {onHelper && (
          <button onClick={onHelper} className="mt-3 flex w-full items-start gap-2 rounded-2xl bg-brand-soft p-3 text-left text-sm font-medium text-brand">
            <UserRoundCheck className="mt-0.5 size-4 shrink-0" aria-hidden />{t.helperTurnOn}
          </button>
        )}
      </section>
    </div>
  );
}

/** Answer text as the eye reads it: "•" lines become a list, "Heading:" lines bold, the rest paragraphs. Text only, never HTML. */
function AnswerBody({ text }: { text: string }) {
  const blocks: { list: boolean; lines: string[] }[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const item = /^[•\-*]\s*/.test(line);
    const last = blocks[blocks.length - 1];
    if (last && last.list === item && item) last.lines.push(line.replace(/^[•\-*]\s*/, ""));
    else blocks.push({ list: item, lines: [item ? line.replace(/^[•\-*]\s*/, "") : line] });
  }
  return (
    <div className="space-y-2.5 text-[16px] leading-relaxed">
      {blocks.map((b, i) => b.list ? (
        <ul key={i} className="space-y-1.5">
          {b.lines.map((l, j) => <li key={j} className="flex gap-2.5"><span aria-hidden className="mt-2.5 size-1.5 shrink-0 rounded-full bg-brand" />{l}</li>)}
        </ul>
      ) : (
        <p key={i} className={/[:：]$/.test(b.lines[0]) ? "font-semibold text-ink" : ""}>{b.lines[0]}</p>
      ))}
    </div>
  );
}

function AssistantCard({ msg, t, speaking, onSpeak, onAsk, onKit, onFinder, onFeedback }: { msg: AssistantMsg; t: Strings; speaking: boolean; onSpeak: () => void; onAsk: (q: string) => void; onKit: (form: boolean, schemeId?: string) => void; onFinder: () => void; onFeedback: (h: boolean) => void }) {
  const { data } = msg;
  const [copied, setCopied] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  // Source is shown as a link below, so drop the plain-text line from the body.
  const body = data.answer.split("\n").filter((l) => !/https?:\/\//.test(l)).join("\n").trim();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(data.answer);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked: nothing useful to do */ }
  };
  return (
    <article className="animate-rise max-w-[95%] rounded-3xl rounded-bl-md bg-white p-4 shadow-card ring-1 ring-black/5 sm:p-5" lang={data.language}>
      {data.scheme && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-brand-soft px-2.5 py-1 text-xs font-semibold text-brand">{data.scheme.name}</span>
          {data.understood_by && (
            <span className="inline-flex items-center gap-1 rounded-full bg-violet-50 px-2.5 py-1 text-xs font-semibold text-violet-800 ring-1 ring-violet-200" title="Understood by NVIDIA Nemotron; the answer comes from BhashaBuddy's data">
              <Sparkles className="size-3.5" aria-hidden />AI · Nemotron
            </span>
          )}
          {data.scheme.verification_status === "sourced" && data.scheme.last_verified ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800 ring-1 ring-emerald-200">
              <ShieldCheck className="size-3.5" aria-hidden />{t.sourcedOn.replace("{date}", formatDate(data.scheme.last_verified, data.language))}
            </span>
          ) : (
            <span className="rounded-full bg-saffron-soft px-2.5 py-1 text-xs font-medium text-[#7a4510]">{t.demoUnverified}</span>
          )}
        </div>
      )}
      {!data.scheme && data.verification_status === "ai" && (
        <p className="mb-3 inline-flex items-center gap-1 rounded-full bg-violet-50 px-2.5 py-1 text-xs font-semibold text-violet-800 ring-1 ring-violet-200">
          <Sparkles className="size-3.5" aria-hidden />{CAT_TEXT.aiChip[data.language]}
        </p>
      )}
      <AnswerBody text={body} />
      {/* With no verified URL, the answer text already ends with "Please verify through the official portal". */}
      {data.scheme?.official_source && (
        <p className="mt-3 text-sm">
          <a href={data.scheme.official_source} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-brand underline underline-offset-2">
            {t.source}: {new URL(data.scheme.official_source).hostname} <ExternalLink className="size-3.5" aria-hidden />
          </a>
        </p>
      )}
      {data.scheme?.state_portals && (
        <div className="mt-2 text-sm">
          <p className="font-medium text-muted">{data.scheme.state_portals.label}</p>
          <ul className="mt-1.5 flex flex-wrap gap-1.5">
            {data.scheme.state_portals.links.map((p) => (
              <li key={p.url}>
                <a href={p.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-full bg-sand px-2.5 py-1 text-xs font-medium text-brand ring-1 ring-black/5 hover:bg-brand-soft">
                  {p.state} <ExternalLink className="size-3.5" aria-hidden />
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
      {data.schemes && data.scheme_names && data.schemes.length > 1 ? (
        <div className="mt-4 space-y-2">
          {data.schemes.map((id, i) => (
            <div key={id} className="rounded-2xl bg-brand-soft/50 p-2">
              <p className="px-1 pb-1.5 text-sm font-semibold text-brand">{data.scheme_names?.[i]}</p>
              <div className="grid grid-cols-2 gap-2">
                <button onClick={() => onKit(false, id)} className="flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-brand px-3 py-2 text-sm font-semibold text-white hover:bg-brand-dark">
                  <ClipboardCheck className="size-5 shrink-0" aria-hidden />{t.showOfficer}
                </button>
                <button onClick={() => onKit(true, id)} className="flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-brand-soft px-3 py-2 text-sm font-semibold text-brand hover:bg-brand/15">
                  <PenLine className="size-5 shrink-0" aria-hidden />{t.fillForm}
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (data.scheme || data.verification_status === "ai") && (
        <div className="mt-4 grid grid-cols-2 gap-2">
          <button onClick={() => onKit(false)} className="flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-brand px-3 py-2 text-sm font-semibold text-white hover:bg-brand-dark">
            <ClipboardCheck className="size-5 shrink-0" aria-hidden />{t.showOfficer}
          </button>
          <button onClick={() => onKit(true)} className="flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-brand-soft px-3 py-2 text-sm font-semibold text-brand hover:bg-brand/15">
            <PenLine className="size-5 shrink-0" aria-hidden />{t.fillForm}
          </button>
        </div>
      )}
      {(data.intent === "find_schemes" || data.check_in_finder) && (
        <button onClick={onFinder} className="mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-linear-to-br from-saffron to-saffron-deep px-3 py-2 font-semibold text-white shadow-glow-saffron hover:brightness-105">
          <Sparkles className="size-5 shrink-0" aria-hidden />{t.efTitle}
        </button>
      )}
      {data.schemes && data.schemes.length > 1 && (
        <button onClick={() => setPlanOpen(true)} className="mt-2 flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-brand-soft px-3 py-2 text-sm font-semibold text-brand hover:bg-brand/15">
          <MapPin className="size-5 shrink-0" aria-hidden />{t.planCta}
        </button>
      )}
      {planOpen && data.schemes && (
        <VisitPlan lang={data.language} t={t} request={{ scheme_ids: data.schemes }} onClose={() => setPlanOpen(false)} />
      )}
      <div className="mt-4 flex flex-wrap items-center gap-1 border-t border-black/5 pt-3">
        <Action onClick={onSpeak} label={speaking ? t.stopListening : t.listen} active={speaking}>{speaking ? <Square className="size-3.5 fill-current" /> : <Volume2 className="size-4" />}</Action>
        <Action onClick={copy} label={copied ? t.copied : t.copy}>{copied ? <Check className="size-4" /> : <Copy className="size-4" />}</Action>
        <span className="ml-auto flex gap-1">
          {msg.feedback === undefined ? (
            <>
              <IconAction onClick={() => onFeedback(true)} label={t.helpful}><ThumbsUp className="size-4" /></IconAction>
              <IconAction onClick={() => onFeedback(false)} label={t.notHelpful}><ThumbsDown className="size-4" /></IconAction>
            </>
          ) : (
            <span className="px-2 text-xs text-muted" role="status">{t.thanks}</span>
          )}
        </span>
      </div>
      {data.follow_up_query && data.follow_up && (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-2xl bg-brand-soft/60 p-3">
          {/* "Did you mean X?" is already the answer text; other answers offer their next step here. */}
          {data.follow_up !== data.answer && <p className="flex-1 font-medium text-brand">{data.follow_up}</p>}
          <button onClick={() => onAsk(t.hfYes)} className="inline-flex h-11 items-center gap-2 rounded-full bg-linear-to-br from-brand-bright to-brand-dark px-5 font-semibold text-white shadow-glow hover:brightness-110">
            <Check className="size-4" aria-hidden />{t.hfYes}
          </button>
        </div>
      )}
      {data.suggestions.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {data.suggestions.map((s) => (
            <button key={s} onClick={() => onAsk(s)} className="rounded-full border border-brand/25 bg-brand-soft/50 px-3.5 py-2 text-left text-sm font-medium text-brand hover:bg-brand-soft">
              {s}
            </button>
          ))}
        </div>
      )}
    </article>
  );
}

function Action({ onClick, label, active, children }: { onClick: () => void; label: string; active?: boolean; children: ReactNode }) {
  return (
    <button onClick={onClick} className={`inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-sm font-medium transition ${active ? "bg-brand text-white" : "text-muted hover:bg-black/5 hover:text-ink"}`}>
      {children}
      {label}
    </button>
  );
}

function IconAction({ onClick, label, children }: { onClick: () => void; label: string; children: ReactNode }) {
  return (
    <button onClick={onClick} aria-label={label} title={label} className="grid size-9 place-items-center rounded-full text-muted hover:bg-black/5 hover:text-ink">
      {children}
    </button>
  );
}

function Dock({ children }: { children: ReactNode }) {
  return (
    <div className="fixed inset-x-0 bottom-0 z-20 border-t border-black/5 bg-white/80 backdrop-blur-xl pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 shadow-[0_-8px_24px_-12px_rgb(0_0_0/0.15)] backdrop-blur">
      <div className="mx-auto max-w-2xl px-4">{children}</div>
    </div>
  );
}

function Waveform({ analyser }: { analyser: AnalyserNode | null }) {
  const bars = useRef<(HTMLSpanElement | null)[]>([]);
  useEffect(() => {
    if (!analyser) return;
    const data = new Uint8Array(analyser.frequencyBinCount);
    let raf = 0;
    const draw = () => {
      analyser.getByteFrequencyData(data);
      bars.current.forEach((el, i) => {
        if (el) el.style.transform = `scaleY(${Math.max(0.12, data[i + 1] / 255)})`;
      });
      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [analyser]);
  return (
    <div className="mt-1 flex h-6 items-center gap-[3px]" aria-hidden>
      {Array.from({ length: 24 }, (_, i) => (
        <span key={i} ref={(el) => { bars.current[i] = el; }} className="h-full w-1 origin-center rounded-full bg-red-500/80 transition-transform duration-75" style={{ transform: "scaleY(0.12)" }} />
      ))}
    </div>
  );
}
