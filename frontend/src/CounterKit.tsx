import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BellRing, Check, CheckCircle2, Loader2, MapPin, Mic, Printer, Share2, Square, Volume2, X } from "lucide-react";
import { BackButton, useBackToClose } from "./back";
import { api, type SchemeDetail } from "./api";
import { STRINGS, type Lang, type Strings } from "./i18n";
import { classifyYesNo, digitsOnly, transliterate } from "./text";
import { listenOnce, speakAsync, type VoiceMode } from "./voice";

type FieldKey = keyof Strings["fields"];
const FIELDS: FieldKey[] = ["name", "relation", "age", "mobile", "village", "mandal", "district"];
const NUMERIC: FieldKey[] = ["age", "mobile"];
type Field = { value: string; spoken?: string };

/**
 * The paper the citizen carries to the counter: what they want (in their language and in English),
 * the documents they have ticked, and optionally an English draft of their details for the form.
 * Details stay in this component's state only: never sent to the server, never saved.
 */
export function CounterKit({ lang, t, schemeId, startWithForm, voiceMode, onClose, detail, onForm }: {
  lang: Lang; t: Strings; schemeId: string; startWithForm: boolean; voiceMode: VoiceMode; onClose: () => void;
  /** Opens the official government form for this scheme (same screen as "Fill form" in chat), instead of the English draft below. */
  onForm?: () => void;
  /** For an AI answer: its points become the checklist (no scheme in our data to load). */
  detail?: SchemeDetail;
}) {
  const en = STRINGS.en;
  const back = useBackToClose(() => { stop(); onClose(); }); // stop is declared below; only called after render
  const [schemes, setSchemes] = useState<{ en: SchemeDetail; local: SchemeDetail } | null>(detail ? { en: detail, local: detail } : null);
  const [loadError, setLoadError] = useState(false);
  const [have, setHave] = useState<Set<number>>(new Set());
  const [fields, setFields] = useState<Partial<Record<FieldKey, Field>>>({});
  const [listeningFor, setListeningFor] = useState<FieldKey | null>(null);
  // Read-back: each answer is read aloud and confirmed with a spoken yes, so nobody has to read the draft to check it.
  const [checking, setChecking] = useState<FieldKey | null>(null);
  const [confirmed, setConfirmed] = useState<Set<FieldKey>>(new Set());
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const [guided, setGuided] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const run = useRef<AbortController | null>(null);
  const formRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (detail) return;
    let live = true;
    Promise.all([api.scheme(schemeId, "en"), lang === "en" ? null : api.scheme(schemeId, lang)])
      .then(([e, l]) => live && setSchemes({ en: e, local: l ?? e }))
      .catch(() => live && setLoadError(true));
    return () => {
      live = false;
      run.current?.abort();
    };
  }, [schemeId, lang, detail]);

  useEffect(() => {
    if (startWithForm && schemes) formRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [startWithForm, schemes]);

  const unconfirm = (key: FieldKey) => setConfirmed((c) => (c.has(key) ? new Set([...c].filter((k) => k !== key)) : c));
  const store = (key: FieldKey, text: string): Field | undefined => {
    const raw = text.trim();
    if (!raw) return;
    let value: string;
    if (NUMERIC.includes(key)) value = digitsOnly(raw).slice(0, key === "age" ? 3 : 10);
    else value = transliterate(raw); // Telugu or Hindi script -> English letters; English is just capitalised
    const spoken = !NUMERIC.includes(key) && /[^\x00-\x7F]/.test(raw) ? raw : undefined; // shown so users can check the spelling
    const field = { value, spoken };
    fieldsRef.current = { ...fieldsRef.current, [key]: field }; // the read-back loop reads it before the next render
    setFields(fieldsRef.current);
    unconfirm(key);
    return field;
  };

  async function listenField(key: FieldKey, signal: AbortSignal) {
    setListeningFor(key);
    const r = await listenOnce(lang, voiceMode, signal);
    setListeningFor(null);
    if (r.error && !signal.aborted) {
      setNotice(r.error === "denied" ? t.errMicDenied : r.error === "unsupported" ? t.errMicUnsupported : t.errGeneric);
      throw new Error("mic");
    }
    return store(key, r.text);
  }

  /** How a value is read aloud: what the person said in their language, and a mobile number digit by digit. */
  const sayable = (key: FieldKey, f: Field) => (key === "mobile" ? f.value.split("").join(" ") : f.spoken ?? f.value);

  /** Read every filled field back; "yes" ticks it, "no" asks for it again and reads the new answer back. */
  async function checkAll(signal: AbortSignal) {
    if ((await speakAsync(t.formCheckIntro, lang, signal)) !== "ok") return setNotice(t.hfNoVoice);
    let allGood = true;
    for (const key of FIELDS) {
      let f = fieldsRef.current[key];
      if (!f?.value || signal.aborted) continue;
      let ok = false;
      for (let attempt = 0; attempt < 3 && !signal.aborted; attempt++) {
        setChecking(key);
        await speakAsync(t.formCheckItem.replace("{field}", t.fields[key]).replace("{value}", sayable(key, f)), lang, signal);
        if (signal.aborted) break;
        setListeningFor(key);
        const heard = await listenOnce(lang, voiceMode, signal);
        setListeningFor(null);
        if (heard.error && !signal.aborted) {
          setNotice(heard.error === "denied" ? t.errMicDenied : heard.error === "unsupported" ? t.errMicUnsupported : t.errGeneric);
          throw new Error("mic");
        }
        const reply = classifyYesNo(heard.text);
        if (reply === "yes") {
          ok = true;
          setConfirmed((c) => new Set(c).add(key));
          break;
        }
        if (reply === "no") {
          await speakAsync(`${t.formSayAgain} ${t.fields[key]}`, lang, signal);
          if (signal.aborted) break;
          f = (await listenField(key, signal)) ?? f;
        }
        // not understood: read it out and ask again
      }
      allGood &&= ok;
    }
    setChecking(null);
    if (allGood && !signal.aborted) await speakAsync(t.formAllGood, lang, signal);
  }

  async function readBack() {
    const signal = startRun();
    setGuided(true);
    try {
      await checkAll(signal);
    } catch { /* notice already set */ }
    setChecking(null);
    setGuided(false);
  }

  const startRun = () => {
    run.current?.abort();
    const ctrl = new AbortController();
    run.current = ctrl;
    setNotice(null);
    return ctrl.signal;
  };
  const stop = () => {
    run.current?.abort();
    setListeningFor(null);
    setChecking(null);
    setGuided(false);
  };

  async function fillOne(key: FieldKey) {
    const signal = startRun();
    try {
      await listenField(key, signal);
    } catch { /* notice already set */ }
  }

  /** Ask every empty field out loud, one after another. */
  async function fillAll() {
    const signal = startRun();
    setGuided(true);
    try {
      for (const key of FIELDS) {
        if (signal.aborted) break;
        if (fields[key]?.value) continue;
        await speakAsync(t.fields[key], lang, signal); // if no voice, the highlighted field shows what to say
        if (signal.aborted) break;
        await listenField(key, signal);
      }
      if (!signal.aborted && FIELDS.some((k) => fieldsRef.current[k]?.value)) await checkAll(signal); // cross-check before they go
    } catch { /* notice already set */ }
    setChecking(null);
    setGuided(false);
  }

  const filled = FIELDS.filter((k) => fields[k]?.value);
  const mobile = fields.mobile?.value;
  const shareText = schemes
    ? `${t.kitWant}: ${schemes.local.name}\n${t.kitDocs}:\n${schemes.local.required_documents.map((d) => `• ${d}`).join("\n")}\n\n${t.kitFooter}`
    : "";

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={t.kitTitle} className="print-root fixed inset-0 z-50 overflow-y-auto bg-sand">
      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-black/5 bg-white/75 px-4 py-3 backdrop-blur-xl print:hidden">
        <div className="flex min-w-0 items-center gap-2">
          <BackButton label={t.back} onClick={back} />
          <p className="hidden min-w-0 truncate font-semibold sm:block">{t.kitTitle}</p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => window.print()} disabled={!schemes} aria-label={t.print} className="flex h-10 items-center gap-1.5 rounded-full bg-brand-soft px-3 text-sm font-semibold text-brand disabled:opacity-40"><Printer className="size-4" aria-hidden /><span className="hidden sm:inline">{t.print}</span></button>
          <a href={`https://wa.me/?text=${encodeURIComponent(shareText)}`} target="_blank" rel="noopener noreferrer" aria-disabled={!schemes} className="flex h-10 items-center gap-1.5 rounded-full bg-[#1f9d55] px-3 text-sm font-semibold text-white"><Share2 className="size-4" aria-hidden /><span className="hidden sm:inline">{t.share}</span></a>
          <button onClick={back} className="grid size-10 place-items-center rounded-full hover:bg-black/5" aria-label={t.close}><X className="size-5" /></button>
        </div>
      </div>

      <div className="mx-auto max-w-2xl space-y-4 p-4 pb-16">
        {!schemes ? (
          <p className="flex items-center justify-center gap-2 py-20 text-muted" role="status">
            {loadError ? t.offlineHelp : <><Loader2 className="size-5 animate-spin" aria-hidden />{t.kitLoading}</>}
          </p>
        ) : (
          <>
            {/* The sheet: this is what the officer reads and what gets printed. */}
            <article className="printable rounded-3xl bg-white p-6 shadow-card ring-1 ring-black/5 print:rounded-none print:shadow-none print:ring-0">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">BhashaBuddy · {en.kitTitle}{lang !== "en" && ` · ${t.kitTitle}`}</p>
              <p className="mt-4 text-sm text-muted">{en.kitWant}{lang !== "en" && ` / ${t.kitWant}`}</p>
              <h2 className="font-display text-3xl font-bold leading-tight">{schemes.en.name}</h2>
              {lang !== "en" && <p className="mt-1 text-2xl font-semibold text-brand" lang={lang}>{schemes.local.name}</p>}

              <h3 className="mt-6 font-semibold">{en.kitDocs}{lang !== "en" && <span className="font-normal text-muted"> / {t.kitDocs}</span>}</h3>
              <p className="text-sm text-muted print:hidden">{t.kitTick}</p>
              <ul className="mt-3 space-y-2">
                {schemes.en.required_documents.map((doc, i) => (
                  <li key={doc}>
                    <label className="flex cursor-pointer items-start gap-3 rounded-2xl p-2 hover:bg-sand print:p-0">
                      <input type="checkbox" checked={have.has(i)} onChange={() => setHave((h) => { const n = new Set(h); n.has(i) ? n.delete(i) : n.add(i); return n; })} className="peer sr-only" />
                      <span aria-hidden className={`mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg border-2 peer-focus-visible:ring-2 peer-focus-visible:ring-saffron ${have.has(i) ? "border-brand bg-brand text-white" : "border-black/25"}`}>{have.has(i) && <Check className="size-5" />}</span>
                      <span>
                        <span className="block text-lg">{doc}</span>
                        {lang !== "en" && <span className="block text-muted" lang={lang}>{schemes.local.required_documents[i]}</span>}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              {/* Readiness: what is still missing before the trip. Screen only. */}
              {(() => {
                const all = schemes.en.required_documents.length;
                const missing = schemes.local.required_documents.filter((_, i) => !have.has(i));
                return (
                  <div role="status" className={`mt-3 rounded-2xl p-3 text-sm font-medium print:hidden ${missing.length ? "bg-saffron-soft text-[#7a4510]" : "bg-emerald-50 text-emerald-800"}`}>
                    {missing.length ? <>{t.kitMissing.replace("{n}", String(missing.length))} {missing.join(", ")}</> : t.kitReady.replace("{n}", String(all))}
                  </div>
                );
              })()}
              {/* Office locator: a generic Maps search, nothing about the user goes in it. */}
              <a href="https://www.google.com/maps/search/?api=1&query=MeeSeva+Common+Service+Centre+near+me" target="_blank" rel="noopener noreferrer"
                className="mt-3 inline-flex items-center gap-2 rounded-full bg-brand-soft px-4 py-2.5 text-sm font-semibold text-brand hover:bg-brand/15 print:hidden">
                <MapPin className="size-4" aria-hidden />{t.kitOffice}
              </a>
              {/* Deadline reminder: an all-day calendar event 7 days out, to check the status. Service name only. */}
              <a href={reminderLink(schemes.en.name)} target="_blank" rel="noopener noreferrer"
                className="ml-2 mt-3 inline-flex items-center gap-2 rounded-full bg-brand-soft px-4 py-2.5 text-sm font-semibold text-brand hover:bg-brand/15 print:hidden">
                <BellRing className="size-4" aria-hidden />{t.kitRemind}
              </a>

              {filled.length > 0 && (
                <section className="mt-6 border-t border-black/10 pt-5">
                  <h3 className="text-lg font-bold">{en.draftTitle}: {schemes.en.name}</h3>
                  <p className="text-sm font-semibold text-[#7a4510]">{en.draftNotOfficial}</p>
                  <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
                    {FIELDS.map((k) => (
                      <div key={k} className="contents">
                        <dt className="text-muted">{en.fields[k]}</dt>
                        <dd className="min-h-6 border-b border-dotted border-black/30 font-semibold">{fields[k]?.value ?? ""}</dd>
                      </div>
                    ))}
                    <dt className="text-muted">Aadhaar</dt>
                    <dd className="border-b border-dotted border-black/30 text-sm text-muted">{en.draftAadhaar}</dd>
                  </dl>
                  <div className="mt-8 grid grid-cols-2 gap-6 text-sm text-muted">
                    <p className="border-t border-black/40 pt-1">{en.draftSignature}</p>
                    <p className="border-t border-black/40 pt-1">{en.draftDate}</p>
                  </div>
                </section>
              )}

              <p className="mt-6 text-lg font-semibold">{en.kitHelp}</p>
              {lang !== "en" && <p className="text-lg text-brand" lang={lang}>{t.kitHelp}</p>}
              <p className="mt-4 text-xs text-muted">{en.kitFooter}</p>
            </article>

            {onForm ? (
              <button onClick={onForm} className="flex h-14 w-full items-center justify-center gap-2 rounded-full bg-brand text-lg font-semibold text-white shadow-card hover:bg-brand-dark print:hidden">
                <Mic className="size-5" aria-hidden />{t.fillForm}
              </button>
            ) : (
            /* Form helper: inputs are not printed; the draft above is. */
            <section ref={formRef} className="rounded-3xl bg-white p-5 shadow-card ring-1 ring-black/5 print:hidden" aria-labelledby="form-title">
              <h3 id="form-title" className="text-lg font-bold">{t.formTitle}</h3>
              <p className="mt-1 text-sm text-muted">{t.formIntro}</p>
              <p className="mt-2 rounded-2xl bg-saffron-soft px-3 py-2 text-sm text-[#7a4510]">{t.formPrivacy}</p>

              {voiceMode !== "none" && (
                <button onClick={guided ? stop : fillAll} className={`mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-full font-semibold text-white ${guided ? "bg-red-600" : "bg-brand hover:bg-brand-dark"}`}>
                  {guided ? <><Square className="size-4 fill-current" aria-hidden />{t.formStop}</> : <><Mic className="size-5" aria-hidden />{t.formStart}</>}
                </button>
              )}
              {voiceMode !== "none" && !guided && filled.length > 0 && (
                <button onClick={readBack} className="mt-2 flex h-12 w-full items-center justify-center gap-2 rounded-full bg-brand-soft font-semibold text-brand hover:bg-brand/15">
                  <Volume2 className="size-5" aria-hidden />{t.formReadBack}
                </button>
              )}
              {notice && <p role="alert" className="mt-3 text-sm text-red-800">{notice}</p>}

              <div className="mt-4 space-y-3">
                {FIELDS.map((k) => {
                  const active = listeningFor === k;
                  const ok = confirmed.has(k);
                  return (
                    <div key={k} className={`rounded-2xl p-3 ring-1 ${active ? "bg-red-50 ring-red-300" : checking === k ? "bg-brand-soft ring-brand" : ok ? "ring-emerald-300" : "ring-black/10"}`}>
                      <label htmlFor={`f-${k}`} className="flex items-baseline justify-between gap-2">
                        <span className="flex items-center gap-1.5 font-semibold">{t.fields[k]}
                          {ok && <span className="flex items-center gap-1 text-sm font-medium text-emerald-700"><CheckCircle2 className="size-4" aria-hidden />{t.formChecked}</span>}
                        </span>
                        {lang !== "en" && <span className="text-xs text-muted">{en.fields[k]}</span>}
                      </label>
                      <div className="mt-2 flex gap-2">
                        <input id={`f-${k}`} value={fields[k]?.value ?? ""} inputMode={NUMERIC.includes(k) ? "numeric" : "text"} autoComplete="off"
                          onChange={(e) => { setFields((f) => ({ ...f, [k]: { value: NUMERIC.includes(k) ? digitsOnly(e.target.value) : e.target.value } })); unconfirm(k); }}
                          className="h-11 min-w-0 flex-1 rounded-xl border border-black/10 bg-cream px-3 focus:border-brand focus:outline-none" />
                        {voiceMode !== "none" && (
                          <button onClick={() => (active ? stop() : fillOne(k))} className={`grid size-11 shrink-0 place-items-center rounded-full text-white ${active ? "bg-red-600" : "bg-brand"}`} aria-label={`${t.tapToSpeak}: ${t.fields[k]}`}>
                            {active ? <Square className="size-4 fill-current" /> : <Mic className="size-5" />}
                          </button>
                        )}
                      </div>
                      {active && <p className="mt-1 text-sm text-red-700" role="status">{t.formAsking} {t.fields[k]}</p>}
                      {fields[k]?.spoken && <p className="mt-1 text-sm text-muted" lang={lang}>{fields[k]!.spoken} → {t.checkSpelling}</p>}
                      {k === "mobile" && mobile && mobile.length !== 10 && <p className="mt-1 text-sm text-red-700">{t.mobileInvalid}</p>}
                    </div>
                  );
                })}
              </div>
            </section>
            )}
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** Google Calendar link for an all-day reminder `days` from today. */
function reminderLink(service: string, days = 7): string {
  const d = new Date(Date.now() + days * 864e5);
  const ymd = (x: Date) => `${x.getFullYear()}${String(x.getMonth() + 1).padStart(2, "0")}${String(x.getDate()).padStart(2, "0")}`;
  const q = new URLSearchParams({ action: "TEMPLATE", text: `${service}: check the status`, dates: `${ymd(d)}/${ymd(new Date(d.getTime() + 864e5))}`, details: "Check your application status with the acknowledgement number. Prepared with BhashaBuddy." });
  return `https://calendar.google.com/calendar/render?${q}`;
}
