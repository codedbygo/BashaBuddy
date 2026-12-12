import { useEffect, useRef, useState } from "react";
import { Check, Ear, Loader2, Mic, Square, Volume2, X } from "lucide-react";
import { BackButton, useBackToClose } from "./back";
import { api, ApiError, type ChatResponse } from "./api";
import type { Lang, Strings } from "./i18n";
import { classifyYesNo } from "./text";
import { listenOnce, speakAsync, type VoiceMode } from "./voice";

type Phase = "idle" | "listening" | "speaking" | "thinking" | "confirm";

/**
 * Voice-only mode for people who cannot read comfortably: speak, hear the question read back,
 * answer yes or no by voice, hear the answer, then hear an offer for the next step.
 * The mic only opens right after the user taps the big button or right after a spoken yes/no prompt.
 */
export function HandsFree({ lang, t, voiceMode, onClose, onFinder }: { lang: Lang; t: Strings; voiceMode: VoiceMode; onClose: () => void; onFinder: (focus?: string) => void }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [heard, setHeard] = useState("");
  const [answer, setAnswer] = useState<ChatResponse | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const run = useRef<AbortController | null>(null);
  const lastScheme = useRef<string | undefined>(undefined);
  const canSpeak = useRef(true);
  const back = useBackToClose(onClose); // unmounting aborts the voice run (effect below)

  const cancel = () => {
    run.current?.abort();
    run.current = null;
    setPhase("idle");
  };
  useEffect(() => () => run.current?.abort(), []);

  // Greet once when the mode opens (the user just tapped to open it).
  useEffect(() => {
    const ctrl = new AbortController();
    run.current = ctrl;
    say(t.hfIntro, ctrl.signal).then(() => !ctrl.signal.aborted && setPhase("idle"));
    return () => ctrl.abort();
  }, []);

  async function say(text: string, signal: AbortSignal): Promise<boolean> {
    setPhase("speaking");
    const result = await speakAsync(text, lang, signal);
    if (result !== "ok") {
      canSpeak.current = false;
      setNotice(t.hfNoVoice);
    }
    return result === "ok";
  }

  async function hear(signal: AbortSignal): Promise<string> {
    setPhase("listening");
    const r = await listenOnce(lang, voiceMode, signal);
    if (r.error && !signal.aborted) {
      setNotice(r.error === "denied" ? t.errMicDenied : r.error === "missing" ? t.errMicMissing : r.error === "unsupported" ? t.errMicUnsupported : t.errGeneric);
      throw new Error("mic");
    }
    return r.text;
  }

  /** Speak a yes/no prompt and listen for the reply. null = could not tell (show buttons). */
  async function askYesNo(prompt: string, signal: AbortSignal): Promise<"yes" | "no" | null> {
    const spoken = await say(prompt, signal);
    if (!spoken) return null; // the user cannot hear the prompt, so do not open the mic blindly
    for (let attempt = 0; attempt < 2 && !signal.aborted; attempt++) {
      const reply = classifyYesNo(await hear(signal));
      if (reply) return reply;
    }
    return null;
  }

  async function answerQuestion(question: string, signal: AbortSignal): Promise<void> {
    setPhase("thinking");
    const data = await api.chat(question, lang, lastScheme.current, { voice: true });
    if (signal.aborted) return;
    if (data.intent === "find_schemes" || data.check_in_finder) {
      // "Which schemes can I get?" or "Can I get a pension?": switch to the finder, which asks its questions aloud.
      run.current?.abort();
      onFinder(data.check_in_finder ? data.scheme?.id : undefined);
      return;
    }
    lastScheme.current = data.scheme?.id;
    setAnswer(data);
    await say(data.answer, signal);
    if (signal.aborted) return;
    if (data.follow_up && data.follow_up_query) {
      const reply = await askYesNo(data.follow_up, signal);
      if (reply === "yes") return answerQuestion(data.follow_up_query, signal);
    }
    if (canSpeak.current) await say(t.hfMore, signal);
  }

  /** One full turn, started by a tap on the big button. */
  async function startTurn() {
    run.current?.abort();
    const ctrl = new AbortController();
    run.current = ctrl;
    const { signal } = ctrl;
    setNotice(canSpeak.current ? null : t.hfNoVoice);
    try {
      for (;;) {
        const text = await hear(signal);
        if (signal.aborted) return;
        if (!text) {
          if (canSpeak.current) await say(t.hfNotHeard, signal);
          else setNotice(t.errEmptyAudio);
          break;
        }
        setHeard(text);
        setAnswer(null);
        const reply = await askYesNo(t.hfYouAsked.replace("{q}", text), signal);
        if (signal.aborted) return;
        if (reply === "no") {
          await say(t.hfAgain, signal);
          continue; // listen again for the corrected question
        }
        if (reply === null) {
          setPhase("confirm"); // show big Yes / No buttons instead
          return;
        }
        await answerQuestion(text, signal);
        break;
      }
    } catch (e) {
      if (signal.aborted) return;
      if (e instanceof ApiError) setNotice(e.status === 0 ? t.offlineHelp : e.message || t.errGeneric);
    }
    if (!signal.aborted) setPhase("idle");
  }

  async function confirmByTap(yes: boolean) {
    if (!yes) return startTurn();
    run.current?.abort();
    const ctrl = new AbortController();
    run.current = ctrl;
    try {
      await answerQuestion(heard, ctrl.signal);
    } catch (e) {
      if (!ctrl.signal.aborted && e instanceof ApiError) setNotice(e.status === 0 ? t.offlineHelp : e.message || t.errGeneric);
    }
    if (!ctrl.signal.aborted) setPhase("idle");
  }

  const busy = phase === "listening" || phase === "speaking" || phase === "thinking";
  const label = { idle: t.hfTapToSpeak, listening: t.listening, speaking: t.hfSpeaking, thinking: t.thinking, confirm: t.reviewTitle }[phase];

  return (
    <div role="dialog" aria-modal="true" aria-label={t.handsFree} lang={lang} className="fixed inset-0 z-50 flex flex-col bg-brand text-white">
      <div className="mx-auto flex w-full max-w-2xl items-center justify-between px-4 pt-[max(1rem,env(safe-area-inset-top))]">
        <div className="flex min-w-0 items-center gap-2">
          <BackButton label={t.back} onClick={back} dark />
          <p className="flex min-w-0 items-center gap-2 truncate font-semibold"><Ear className="size-5 shrink-0" aria-hidden />{t.handsFree}</p>
        </div>
        <button onClick={back} className="grid size-12 place-items-center rounded-full bg-white/10 hover:bg-white/20" aria-label={t.close}>
          <X className="size-6" />
        </button>
      </div>

      <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center overflow-y-auto px-4 pb-8 pt-6">
        <button
          onClick={busy ? cancel : startTurn}
          disabled={phase === "confirm"}
          aria-label={busy ? t.hfStop : t.hfTapToSpeak}
          className={`relative grid size-52 shrink-0 place-items-center rounded-full bg-white text-brand shadow-2xl transition active:scale-95 disabled:opacity-60 sm:size-60 ${phase === "listening" ? "animate-ring" : ""}`}
        >
          {phase === "listening" ? <Mic className="size-24 text-red-600" /> : phase === "thinking" ? <Loader2 className="size-20 animate-spin" /> : phase === "speaking" ? <Volume2 className="size-24" /> : <Mic className="size-24" strokeWidth={1.75} />}
        </button>
        <p className="mt-6 text-center text-3xl font-bold" role="status" aria-live="polite">{label}</p>
        {busy && <p className="mt-2 flex items-center gap-1.5 text-white/80"><Square className="size-3.5 fill-current" aria-hidden />{t.hfStop}</p>}

        {phase === "confirm" && (
          <div className="mt-6 grid w-full max-w-md grid-cols-2 gap-4">
            <button onClick={() => confirmByTap(true)} className="flex h-20 items-center justify-center gap-2 rounded-3xl bg-white text-2xl font-bold text-brand"><Check className="size-8" aria-hidden />{t.hfYes}</button>
            <button onClick={() => confirmByTap(false)} className="flex h-20 items-center justify-center gap-2 rounded-3xl bg-white/15 text-2xl font-bold"><X className="size-8" aria-hidden />{t.hfNo}</button>
          </div>
        )}

        {notice && <p role="alert" className="mt-6 w-full max-w-md rounded-2xl bg-white/15 px-4 py-3 text-center">{notice}</p>}

        {heard && (
          <div className="mt-8 w-full rounded-3xl bg-white/10 p-4">
            <p className="text-sm uppercase tracking-wide text-white/70">{t.hfHeard}</p>
            <p className="mt-1 text-xl">{heard}</p>
          </div>
        )}
        {answer && (
          <div className="mt-4 w-full rounded-3xl bg-white p-5 text-ink">
            <p className="whitespace-pre-line text-lg leading-relaxed">{answer.answer.split("\n").filter((l) => !/https?:\/\//.test(l)).join("\n").trim()}</p>
          </div>
        )}
      </div>
    </div>
  );
}
