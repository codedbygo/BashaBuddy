import { useEffect, useRef, useState } from "react";
import { ArrowRight, BadgeCheck, ClipboardCheck, ExternalLink, HelpCircle, Loader2, Mic, RotateCcw, Route, Square, UserPlus, Users, Volume2, X } from "lucide-react";
import { BackButton, useBackToClose } from "./back";
import { api, ApiError, type EligibilityResult, type Profile } from "./api";
import type { Lang, Strings } from "./i18n";
import { classifyYesNo, formatDate, genderOf, isSkip, parseAge, parseGender, parseOccupation, parseRelation, type Relation } from "./text";
import { listenOnce, speakAsync, type VoiceMode } from "./voice";
import { VisitPlan } from "./VisitPlan";

type Key = keyof Profile | "who";
/** undefined = not asked yet; null = "I don't know" (never excludes a scheme). `who` is never sent to the server. */
type Answers = Partial<Profile> & { who?: Relation | null };
type Value = Answers[Key];
/** A family member already checked: who, the label shown on the plan, and their results. */
type Member = { label: string; result: EligibilityResult };
type Busy = "speaking" | "listening" | "loading" | null;

/** The questions still relevant to these answers, in order. Pregnancy is skipped for men and outside 15 to 50. */
function questions(a: Answers): Key[] {
  const askPregnant = a.gender !== "male" && a.gender !== "other" && (a.age == null || (a.age >= 19 && a.age <= 50));
  return ["who", "age", "gender", ...(askPregnant ? (["pregnant"] as Key[]) : []), "occupation", "low_income"];
}
const nextKey = (a: Answers) => questions(a).find((k) => !(k in a));

/** A spoken answer for one question. undefined = not understood. */
function parse(key: Key, text: string): Value | undefined {
  if (!text.trim()) return undefined;
  if (isSkip(text)) return null;
  if (key === "who") return parseRelation(text) ?? undefined;
  if (key === "age") return parseAge(text) ?? undefined;
  if (key === "gender") return parseGender(text) ?? undefined;
  if (key === "occupation") return parseOccupation(text) ?? undefined;
  const yn = classifyYesNo(text);
  return yn === null ? undefined : yn === "yes";
}

/** Record an answer. Choosing "mother" or "son" also answers the gender question. */
function withAnswer(a: Answers, key: Key, value: Value): Answers {
  const next = { ...a, [key]: value };
  const g = key === "who" && value ? genderOf(value as Relation) : undefined;
  return g && !("gender" in a) ? { ...next, gender: g } : next;
}

/**
 * "Which schemes can I get?": five short questions, by voice or by tap, then the schemes that may fit
 * with the reason for each. Answers stay in this component; they are sent once to /api/eligibility and not stored.
 */
export function EligibilityFinder({ lang, t, voiceMode, autoVoice, focus, onKit, onClose }: {
  lang: Lang; t: Strings; voiceMode: VoiceMode; autoVoice: boolean; focus?: string; onKit: (schemeId: string) => void; onClose: () => void;
}) {
  const [answers, setAnswers] = useState<Answers>({});
  const back = useBackToClose(() => { stop(); onClose(); }); // stop is declared below; only called after render
  const [ageText, setAgeText] = useState("");
  const [busy, setBusy] = useState<Busy>(null);
  const [voiceOn, setVoiceOn] = useState(false);
  const [result, setResult] = useState<EligibilityResult | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [planOpen, setPlanOpen] = useState(false);
  const [members, setMembers] = useState<Member[]>([]); // family mode: people already checked
  const run = useRef<AbortController | null>(null);

  useEffect(() => () => run.current?.abort(), []);
  // Opened from voice-only mode: the user is already talking, so start asking at once.
  useEffect(() => {
    if (autoVoice && voiceMode !== "none") startVoice();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const begin = () => {
    run.current?.abort();
    const ctrl = new AbortController();
    run.current = ctrl;
    setNotice(null);
    return ctrl.signal;
  };
  const stop = () => {
    run.current?.abort();
    setBusy(null);
    setVoiceOn(false);
  };

  async function say(text: string, signal: AbortSignal) {
    setBusy("speaking");
    await speakAsync(text, lang, signal); // no voice on this phone: the text is on screen anyway
    if (!signal.aborted) setBusy(null);
  }

  function summary(r: EligibilityResult): string {
    const missed = focus && !r.matches.some((m) => m.scheme_id === focus); // the scheme asked about in chat did not come up
    if (!r.matches.length) return r.message;
    const items = r.matches.map((m) => t.efSpeakItem.replace("{name}", m.name).replace("{reasons}", m.reasons.join(", ")));
    return [...(missed ? [r.message] : []), t.efSpeakFound.replace("{n}", String(r.matches.length)), ...items, t.efSpeakEnd].join(" ");
  }

  async function finish(a: Answers, speak: boolean, signal: AbortSignal) {
    setBusy("loading");
    try {
      const { who: _who, ...profile } = a; // who it is for stays on the phone
      const r = await api.eligibility(profile, lang, focus);
      if (signal.aborted) return;
      setResult(r);
      setBusy(null);
      if (speak) await say(summary(r), signal);
    } catch (e) {
      if (signal.aborted) return;
      setBusy(null);
      setNotice(e instanceof ApiError && e.status !== 0 && e.message ? e.message : t.offlineHelp);
    }
  }

  /** Ask each remaining question aloud and listen, until done or an answer is not understood twice. */
  async function voiceLoop(start: Answers, signal: AbortSignal) {
    let a = start;
    for (let key = nextKey(a); key; key = nextKey(a)) {
      let value: Value | undefined;
      for (let attempt = 0; attempt < 2 && value === undefined; attempt++) {
        await say(t.efQ[key], signal);
        if (signal.aborted) return;
        setBusy("listening");
        const r = await listenOnce(lang, voiceMode, signal);
        if (signal.aborted) return;
        setBusy(null);
        if (r.error) {
          setNotice(r.error === "denied" ? t.errMicDenied : r.error === "missing" ? t.errMicMissing : r.error === "unsupported" ? t.errMicUnsupported : t.errGeneric);
          setVoiceOn(false);
          return;
        }
        value = parse(key, r.text);
      }
      if (value === undefined) {
        setNotice(t.efNotUnderstood); // the tap buttons are on screen; the user carries on from there
        await say(t.efNotUnderstood, signal);
        return;
      }
      a = withAnswer(a, key, value);
      setAnswers(a);
    }
    await finish(a, true, signal);
  }

  const startVoice = () => {
    setVoiceOn(true);
    voiceLoop(answers, begin());
  };

  const answer = (key: Key, value: Value) => {
    const signal = begin();
    const a = withAnswer(answers, key, value);
    setAnswers(a);
    if (!nextKey(a)) finish(a, voiceOn, signal);
    else if (voiceOn) voiceLoop(a, signal);
  };

  const restart = () => {
    stop();
    setMembers([]);
    setAnswers({});
    setAgeText("");
    setResult(null);
    setNotice(null);
  };

  // Label for the person just checked: "Mother", or "Daughter 2" for a second daughter.
  const labelFor = (who: Relation | null | undefined, taken: string[]) => {
    const base = who ? t.efWho[who] : t.efWho.other;
    let label = base;
    for (let n = 2; taken.includes(label); n++) label = `${base} ${n}`;
    return label;
  };
  const currentLabel = labelFor(answers.who, members.map((m) => m.label));
  const family = result ? [...members, { label: currentLabel, result }] : members;

  const addMember = () => {
    if (!result) return;
    setMembers(family);
    setAnswers({});
    setAgeText("");
    setResult(null);
    if (voiceOn) voiceLoop({}, begin());
    else stop();
  };

  const key = nextKey(answers);
  const qs = questions(answers);
  const voiceAvailable = voiceMode !== "none";
  const options: Record<Exclude<Key, "age">, { label: string; value: Value }[]> = {
    who: (["me", "mother", "father", "wife", "husband", "son", "daughter", "other"] as Relation[]).map((r) => ({ label: t.efWho[r], value: r })),
    gender: [{ label: t.efOpt.female, value: "female" }, { label: t.efOpt.male, value: "male" }, { label: t.efOpt.other, value: "other" }],
    pregnant: [{ label: t.efOpt.yes, value: true }, { label: t.efOpt.no, value: false }],
    occupation: [
      { label: t.efOpt.student, value: "student" }, { label: t.efOpt.farmer, value: "farmer" }, { label: t.efOpt.homemaker, value: "homemaker" },
      { label: t.efOpt.worker, value: "worker" }, { label: t.efOpt.otherWork, value: "other" },
    ],
    low_income: [{ label: t.efOpt.yes, value: true }, { label: t.efOpt.no, value: false }],
  };
  const age = parseAge(ageText);

  return (
    <div role="dialog" aria-modal="true" aria-label={t.efTitle} lang={lang} className="fixed inset-0 z-40 overflow-y-auto bg-cream">
      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-black/5 bg-white/75 px-4 py-3 backdrop-blur-xl">
        <div className="flex min-w-0 items-center gap-2">
          <BackButton label={t.back} onClick={back} />
          <p className="min-w-0 truncate font-semibold">{t.efTitle}</p>
        </div>
        <button onClick={back} className="grid size-10 place-items-center rounded-full hover:bg-black/5" aria-label={t.close}><X className="size-5" /></button>
      </div>

      <div className="mx-auto max-w-2xl space-y-4 p-4 pb-16">
        {result ? (
          <section aria-labelledby="ef-results" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="ef-results" className="font-display text-2xl font-bold">{t.efResultsTitle}</h2>
              <div className="flex gap-2">
                <button onClick={() => (busy === "speaking" ? stop() : say(summary(result), begin()))} className="flex h-10 items-center gap-1.5 rounded-full bg-brand-soft px-3 text-sm font-semibold text-brand">
                  {busy === "speaking" ? <Square className="size-3.5 fill-current" aria-hidden /> : <Volume2 className="size-4" aria-hidden />}{busy === "speaking" ? t.stopListening : t.listen}
                </button>
                <button onClick={restart} className="flex h-10 items-center gap-1.5 rounded-full bg-sand px-3 text-sm font-semibold"><RotateCcw className="size-4" aria-hidden />{t.efRestart}</button>
              </div>
            </div>
            {(members.length > 0 || (answers.who && answers.who !== "me")) && <p className="-mt-2 font-semibold text-brand">{t.efFor.replace("{who}", currentLabel)}</p>}
            <p className="text-muted" role="status">{result.message}</p>
            {members.length > 0 && (
              <div className="rounded-3xl bg-white/80 p-4 shadow-card ring-1 ring-black/5">
                <p className="flex items-center gap-2 text-sm font-semibold text-muted"><Users className="size-4" aria-hidden />{t.efFamily}</p>
                <ul className="mt-2 flex flex-wrap gap-2">
                  {family.map((m) => (
                    <li key={m.label} className="rounded-full bg-brand-soft px-3 py-1.5 text-sm font-semibold text-brand">{m.label} · {m.result.matches.length}</li>
                  ))}
                </ul>
              </div>
            )}
            <button onClick={addMember} className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-white font-semibold text-brand shadow-card ring-1 ring-brand/20 hover:bg-brand-soft">
              <UserPlus className="size-5" aria-hidden />{t.efAddMember}
            </button>
            {family.some((m) => m.result.matches.length > 0) && (
              <button onClick={() => { stop(); setPlanOpen(true); }} className="flex w-full items-center gap-3 rounded-3xl bg-linear-to-br from-saffron to-saffron-deep p-4 text-left text-white shadow-glow-saffron transition hover:-translate-y-0.5 hover:brightness-105">
                <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-white/20"><Route className="size-6" aria-hidden /></span>
                <span className="text-lg font-bold leading-snug">{members.length > 0 ? t.planFamilyCta : t.planCta}</span>
              </button>
            )}
            {result.matches.map((m) => (
              <article key={m.scheme_id} className="rounded-3xl bg-white p-5 shadow-card ring-1 ring-black/5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h3 className="text-lg font-bold leading-snug">{m.name}</h3>
                  <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${m.status === "likely" ? "bg-brand text-white" : "bg-saffron-soft text-[#7a4510]"}`}>
                    {m.status === "likely" ? <BadgeCheck className="size-3.5" aria-hidden /> : <HelpCircle className="size-3.5" aria-hidden />}
                    {m.status === "likely" ? t.efLikely : t.efMaybe}
                  </span>
                </div>
                {m.reasons.length > 0 && (
                  <p className="mt-2"><span className="font-semibold">{t.efWhy}: </span>{m.reasons.join(", ")}</p>
                )}
                {m.to_confirm.length > 0 && (
                  <p className="mt-1 text-sm text-muted"><span className="font-semibold">{t.efConfirm}: </span>{m.to_confirm.map((f) => t.efField[f]).join(", ")}</p>
                )}
                {m.related.length > 0 && (
                  <div className="mt-3">
                    <p className="text-sm font-semibold text-muted">{t.efAlsoNeed}</p>
                    <div className="mt-1.5 flex flex-wrap gap-2">
                      {m.related.map((r) => (
                        <button key={r.scheme_id} onClick={() => { stop(); onKit(r.scheme_id); }} className="rounded-full border border-brand/25 bg-brand-soft/50 px-3 py-1.5 text-sm font-medium text-brand hover:bg-brand-soft">{r.name}</button>
                      ))}
                    </div>
                  </div>
                )}
                {m.official_source?.startsWith("https://") && (
                  <a href={m.official_source} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-brand underline underline-offset-2">
                    {t.source}: {new URL(m.official_source).hostname}{m.last_verified && ` · ${formatDate(m.last_verified, lang)}`} <ExternalLink className="size-3.5" aria-hidden />
                  </a>
                )}
                <button onClick={() => { stop(); onKit(m.scheme_id); }} className="mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-brand px-3 py-2 font-semibold text-white hover:bg-brand-dark">
                  <ClipboardCheck className="size-5" aria-hidden />{t.efDocs}
                </button>
              </article>
            ))}
            <p className="pt-2 text-center text-xs leading-relaxed text-muted">{result.disclaimer}</p>
          </section>
        ) : busy === "loading" ? (
          <p className="flex items-center justify-center gap-2 py-20 text-muted" role="status"><Loader2 className="size-5 animate-spin" aria-hidden />{t.thinking}</p>
        ) : !key ? (
          <button onClick={() => finish(answers, false, begin())} className="mx-auto mt-16 flex h-12 items-center gap-2 rounded-full bg-brand px-5 font-semibold text-white">
            <RotateCcw className="size-4" aria-hidden />{t.retry}
          </button>
        ) : (
          <section className="space-y-5 pt-2">
            <p className="text-sm text-muted">{t.efHint}</p>
            {!voiceOn && voiceAvailable && Object.keys(answers).length === 0 && (
              <button onClick={startVoice} className="flex w-full items-center gap-3 rounded-2xl bg-linear-to-br from-brand-bright to-brand-dark p-4 text-left text-white shadow-glow hover:brightness-110">
                <span className="grid size-11 shrink-0 place-items-center rounded-full bg-white/15"><Mic className="size-6" aria-hidden /></span>
                <span className="text-lg font-semibold">{t.efStart}</span>
              </button>
            )}

            <div className="rounded-3xl bg-white p-5 shadow-card ring-1 ring-black/5">
              <p className="text-sm font-semibold text-muted">{t.efStep.replace("{n}", String(qs.indexOf(key) + 1)).replace("{total}", String(qs.length))}</p>
              {key !== "who" && answers.who && answers.who !== "me" && <p className="font-semibold text-brand">{t.efFor.replace("{who}", currentLabel)}</p>}
              <h2 className="mt-1 font-display text-2xl font-bold leading-snug" aria-live="polite">{t.efQ[key]}</h2>

              {key === "age" ? (
                <form onSubmit={(e) => { e.preventDefault(); if (age !== null) answer("age", age); }} className="mt-4 flex gap-2">
                  <label htmlFor="ef-age" className="sr-only">{t.efAgeLabel}</label>
                  <input id="ef-age" value={ageText} onChange={(e) => setAgeText(e.target.value)} inputMode="numeric" maxLength={3} placeholder={t.efAgeLabel} autoComplete="off"
                    className="h-14 min-w-0 flex-1 rounded-2xl border border-black/10 bg-cream px-4 text-xl focus:border-brand focus:outline-none" />
                  <button type="submit" disabled={age === null} className="flex h-14 items-center gap-2 rounded-2xl bg-brand px-5 font-semibold text-white disabled:opacity-40">{t.efNext}<ArrowRight className="size-5" aria-hidden /></button>
                </form>
              ) : (
                <div className="mt-4 grid grid-cols-2 gap-2">
                  {options[key].map((o) => (
                    <button key={String(o.value)} onClick={() => answer(key, o.value)} className="min-h-14 rounded-2xl bg-brand-soft px-3 py-2 text-lg font-semibold text-brand hover:bg-brand/15">{o.label}</button>
                  ))}
                </div>
              )}
              <button onClick={() => answer(key, null)} className="mt-3 h-11 w-full rounded-2xl text-muted hover:bg-black/5">{t.efSkip}</button>
            </div>

            {voiceAvailable && (
              <button onClick={busy ? stop : startVoice} className={`flex h-12 w-full items-center justify-center gap-2 rounded-full font-semibold ${busy === "listening" ? "animate-ring bg-red-600 text-white" : "bg-white text-brand ring-1 ring-brand/20"}`}>
                {busy === "listening" ? <><Mic className="size-5" aria-hidden />{t.listening}</> : busy === "speaking" ? <><Volume2 className="size-5" aria-hidden />{t.hfStop}</> : <><Mic className="size-5" aria-hidden />{t.efVoice}</>}
              </button>
            )}
          </section>
        )}
        {notice && <p role="alert" className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200">{notice}</p>}
      </div>
      {planOpen && result && (
        <VisitPlan lang={lang} t={t} onClose={() => setPlanOpen(false)}
          request={members.length > 0
            ? { members: family.filter((m) => m.result.matches.length).map((m) => ({ label: m.label, scheme_ids: m.result.matches.map((x) => x.scheme_id) })) }
            : { scheme_ids: result.matches.map((m) => m.scheme_id) }} />
      )}
    </div>
  );
}
