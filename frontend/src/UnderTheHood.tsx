import { useEffect, useState } from "react";
import { ArrowDown, Cpu, Ear, FileText, Loader2, Lock, MessageSquareText, ScanSearch, ShieldCheck, Sparkles, Volume2, X } from "lucide-react";
import { BackButton, useBackToClose } from "./back";
import { api, type Stats } from "./api";
import { LANGS } from "./i18n";
import type { VoiceMode } from "./voice";

/**
 * For mentors and judges: what runs behind each answer, with live numbers from the server.
 * English only on purpose; it describes the system, not a service for citizens.
 */
export function UnderTheHood({ voiceMode, onClose }: { voiceMode: VoiceMode; onClose: () => void }) {
  const [stats, setStats] = useState<Stats | null>(null);
  const back = useBackToClose(onClose);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    api.stats().then((s) => live && setStats(s)).catch(() => live && setFailed(true));
    return () => { live = false; };
  }, []);

  const pct = (ok: number, n: number) => (n ? Math.round((ok / n) * 100) : 0);
  const hearing = voiceMode === "whisper" ? "Whisper on our server" : voiceMode === "browser" ? "Browser speech recognition" : "Typing";

  const steps = [
    { icon: Ear, title: "Hear", body: "Speech in seven languages (Telugu, Hindi, Tamil, Kannada, Marathi, Malayalam, English), including mixed speech such as \"income certificate ki documents enti\".",
      chain: ["Whisper (self-hosted)", "Browser speech recognition", "Typing"], now: hearing },
    { icon: MessageSquareText, title: "Confirm", body: "Nothing is answered unchecked. The user sees and edits the transcript; voice-only mode reads it back and waits for a spoken yes or no.",
      chain: ["Spoken yes / no", "Large Yes / No buttons"] },
    { icon: ShieldCheck, title: "Safety first", body: `${stats?.safety_checks.length ?? 4} checks run before anything else: emergencies (112, Tele-MANAS), OTP and PIN sharing, prompt injection, and requests to submit or track applications.` },
    { icon: ScanSearch, title: "Understand", body: `Rules first, in every language. Detects the question type (${stats?.question_types.length ?? 5} types) and matches the service by keywords in five Indian scripts and romanized spellings. Remembers the last service for follow-ups, but never reuses it when a new service is named. Only when the rules do not understand, a free AI model (Groq, then NVIDIA Nemotron) names the service, so the answer still comes from our data, or writes a short answer for other government questions, marked as an unverified AI answer. Numbers are masked before sending and every AI reply is cached in Redis.`,
      chain: ["Rules (instant, offline)", "Groq GPT-OSS", "NVIDIA Nemotron", "\"I don't know\""] },
    { icon: Cpu, title: "Answer or find", body: `Answers come only from the dataset (${stats ? `${stats.schemes} services` : "every service"}), with the official source. Loose words or spelling mistakes ("college fees", "pention") get "Did you mean…?" with choices, never an answer. A service outside our data: an AI answer labelled as unverified, or "I don't have verified information". The eligibility finder applies per-scheme rules; an unanswered question makes a scheme "maybe", never excludes it. The visit plan orders prerequisite certificates first and merges shared documents into one list.` },
    { icon: FileText, title: "Fill the official form", body: "Finds the real application PDF on a government site (gov.in, nic.in only), checks it is an application form for that service and state, reads its boxes and asks each one by voice in the user's language. A photo of the Aadhaar, PAN or passbook fills matching boxes, read on this computer by local OCR. The answers are written onto the real PDF for printing.",
      chain: ["Saved official form", "Today's form (web search)", "Older official form", "BhashaBuddy standard form"] },
    { icon: Volume2, title: "Speak", body: "Never reads an Indian language with an English voice.",
      chain: ["Device voice", stats?.read_aloud_server === false ? "Server voice (off)" : "Server voice", "Text on screen"] },
  ];

  return (
    <div role="dialog" aria-modal="true" aria-label="Under the hood" className="fixed inset-0 z-50 overflow-y-auto bg-cream" lang="en">
      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-black/5 bg-white/75 px-4 py-3 backdrop-blur-xl">
        <div className="flex min-w-0 items-center gap-2">
          <BackButton label="Back" onClick={back} />
          <p className="flex min-w-0 items-center gap-2 truncate font-semibold"><Sparkles className="size-5 shrink-0 text-brand" aria-hidden />Under the hood</p>
        </div>
        <button onClick={back} className="grid size-10 place-items-center rounded-full hover:bg-black/5" aria-label="Close"><X className="size-5" /></button>
      </div>

      <div className="mx-auto max-w-2xl space-y-6 p-4 pb-16">
        <section>
          <h2 className="font-display text-3xl font-bold leading-tight">Facts come from data, never from an AI. Every answer can be traced to a line of data.</h2>
          <p className="mt-2 text-muted">A wrong eligibility rule costs a family a day's wages, so our services are answered only from checked data. Free AI models help only where rules cannot: questions outside our services, labelled as unverified.</p>
        </section>

        {!stats ? (
          <p className="flex items-center gap-2 text-muted" role="status">
            {failed ? "Live numbers are unavailable (server offline)." : <><Loader2 className="size-4 animate-spin" aria-hidden />Loading live numbers…</>}
          </p>
        ) : (
          <section aria-label="Live numbers" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Tile value={`${pct(stats.accuracy.correct, stats.accuracy.total)}%`} label={`correct on ${stats.accuracy.total} real-style questions`} />
            <Tile value={String(stats.accuracy.confident_mistakes)} label="answers about the wrong service" />
            <Tile value={String(stats.schemes)} label={`services, ${stats.schemes_with_rules} with eligibility rules`} />
            <Tile value={String(stats.languages.length)} label="languages, plus mixed speech" />
          </section>
        )}

        {stats && (
          <section aria-label="Accuracy by language" className="rounded-3xl bg-white p-5 shadow-card ring-1 ring-black/5">
            <h3 className="font-semibold">Accuracy by language</h3>
            <ul className="mt-3 space-y-3">
              {Object.entries(stats.accuracy.by_language).map(([lang, { correct, total }]) => (
                <li key={lang}>
                  <div className="flex justify-between text-sm"><span>{LANGS.find((l) => l.code === lang)?.label ?? lang}</span><span className="tabular-nums text-muted">{correct}/{total}</span></div>
                  <div className="mt-1 h-2 rounded-full bg-sand"><div className="h-2 rounded-full bg-brand" style={{ width: `${pct(correct, total)}%` }} /></div>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-muted">Measured live by running the labelled question set through the same code that answers you. Run it yourself: <code>python -m app.accuracy</code></p>
          </section>
        )}

        <section aria-label="What happens to a question">
          <h3 className="mb-3 font-semibold">What happens to a question</h3>
          <ol className="space-y-2">
            {steps.map(({ icon: Icon, title, body, chain, now }, i) => (
              <li key={title}>
                <div className="rounded-3xl bg-white p-4 shadow-card ring-1 ring-black/5">
                  <p className="flex items-center gap-2 font-semibold"><span className="grid size-8 place-items-center rounded-xl bg-brand-soft text-brand"><Icon className="size-4" aria-hidden /></span>{title}</p>
                  <p className="mt-2 text-sm leading-relaxed text-muted">{body}</p>
                  {chain && (
                    <p className="mt-3 flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="font-semibold text-muted">Fallbacks:</span>
                      {chain.map((c, j) => (
                        <span key={c} className="flex items-center gap-1.5">
                          {j > 0 && <span aria-hidden className="text-muted">→</span>}
                          <span className={`rounded-full px-2 py-0.5 ${c === now ? "bg-brand text-white" : "bg-sand"}`}>{c}</span>
                        </span>
                      ))}
                    </p>
                  )}
                </div>
                {i < steps.length - 1 && <ArrowDown className="mx-auto my-1 size-4 text-muted" aria-hidden />}
              </li>
            ))}
          </ol>
        </section>

        <section className="rounded-3xl bg-white p-5 shadow-card ring-1 ring-black/5">
          <h3 className="flex items-center gap-2 font-semibold"><Lock className="size-4 text-brand" aria-hidden />Privacy</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted">
            <li>No accounts, no stored conversations. Audio is processed in memory and discarded.</li>
            <li>Eligibility answers are used for one reply and never saved.</li>
            <li>Form details spoken for the counter draft never leave the phone.</li>
            <li>Never asks for an OTP, PIN or password. An uploaded Aadhaar card is read on this computer, is never sent anywhere and is never saved; the Aadhaar number is written on the form but never read aloud.</li>
            <li>Helper mode (one phone, many citizens): "Next person" wipes the conversation, finder answers and plan. Only a count of people helped today stays on the phone.</li>
          </ul>
        </section>
      </div>
    </div>
  );
}

function Tile({ value, label }: { value: string; label: string }) {
  return (
    <div className="rounded-3xl bg-white p-4 shadow-card ring-1 ring-black/5">
      <p className="font-display text-3xl font-bold tabular-nums text-brand">{value}</p>
      <p className="mt-1 text-xs leading-snug text-muted">{label}</p>
    </div>
  );
}

