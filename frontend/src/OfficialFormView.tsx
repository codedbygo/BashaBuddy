import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ExternalLink, FileUp, Loader2, Lock, Mic, Printer, Share2, ShieldCheck, Square, X } from "lucide-react";
import { BackButton, useBackToClose } from "./back";
import { api, ApiError } from "./api";
import { DEFAULT_STATE, FORM_STATUS, FORM_TEXT, LAYOUTS, STATES, STD_LABEL_X, UPLOAD_TEXT, parseFieldValue, standardForm, type FormField, type OfficialForm } from "./forms";
import type { Lang, Strings } from "./i18n";
import { isSkip } from "./text";
import { listenOnce, speakAsync, stopSpeaking, type VoiceMode } from "./voice";

type Load = { state: "loading"; step: "finding" | "reading" } | { state: "ready"; form: OfficialForm; found: string } | { state: "pick" };

/**
 * Fill a scheme's real application form. The server finds the official PDF on a government website and reads
 * its fields (the same tools its MCP server exposes); answers are drawn on the official pages and printed.
 * Answers stay in this component only: they are never sent to the server.
 */
export function OfficialFormView({ lang, t, schemeId, voiceMode, onClose, title }: {
  lang: Lang; t: Strings; schemeId: string; voiceMode: VoiceMode; onClose: () => void;
  /** No scheme (an AI answer): go straight to the standard form with this title. */
  title?: string;
}) {
  // The state picked last time stays picked: every form after it is for the same state.
  const [state, setStateRaw] = useState(() => { try { return localStorage.getItem("bb-state") || DEFAULT_STATE[lang]; } catch { return DEFAULT_STATE[lang]; } });
  const setState = (s: string) => { setStateRaw(s); try { localStorage.setItem("bb-state", s); } catch { /* private window: per form only */ } };
  const [load, setLoad] = useState<Load>({ state: "loading", step: "finding" });
  const [ready, setReady] = useState<string[]>([]); // states whose official form is saved and readable
  useEffect(() => {
    if (schemeId) api.formStates(schemeId).then(setReady).catch(() => setReady([]));
  }, [schemeId]);
  useEffect(() => {
    let live = true;
    setLoad({ state: "loading", step: "finding" });
    (async () => {
      if (!schemeId) throw new Error("no scheme");
      const found = await api.findForm(schemeId, state);
      const host = new URL(found.url).hostname;
      const known = LAYOUTS[found.url];
      if (known) return live && setLoad({ state: "ready", form: known, found: host });
      if (live) setLoad({ state: "loading", step: "reading" });
      const read = await api.readForm(found.url, lang);
      if (read.fields.length < 3) throw new Error("too few fields"); // standard form instead of an almost empty page
      const form: OfficialForm = { title: found.title || read.title, source: found.url, older: found.older, fields: read.fields,
        pages: read.pages.map((p, i) => ({ ...p, image: api.formPage(found.url, i) })) };
      if (live) setLoad({ state: "ready", form, found: host });
    })().catch(async (e) => {
      if (e instanceof ApiError && e.message === "needs_state") return live && setLoad({ state: "pick" });
      // No official PDF (online-only service, scanned form, or offline): BhashaBuddy's standard form with the usual details.
      const name = title ?? (await api.scheme(schemeId, "en").then((s) => s.name).catch(() => schemeId));
      if (live) setLoad({ state: "ready", form: standardForm(name), found: "" });
    });
    return () => { live = false; };
  }, [schemeId, state, lang, title]);
  const back = useBackToClose(onClose);

  const header = (
    <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-black/5 bg-white/75 px-4 py-3 backdrop-blur-xl print:hidden">
      <div className="flex min-w-0 items-center gap-2">
        <BackButton label={t.back} onClick={back} />
        <p className="hidden min-w-0 truncate font-semibold sm:block">
          {load.state === "ready" ? (load.form.source ? (load.form.older ? FORM_STATUS.olderOfficial : FORM_STATUS.official)[lang] : FORM_STATUS.standardTitle[lang]) : FORM_TEXT.original[lang]}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <label className="flex items-center gap-2 text-sm">
          <span className="hidden sm:inline">{FORM_STATUS.state[lang]}</span>
          <select value={state} onChange={(e) => setState(e.target.value)} className="h-10 rounded-full border border-black/15 bg-white px-3" aria-label={FORM_STATUS.state[lang]}>
            <option value="">{FORM_STATUS.anyState[lang]}</option>
            {STATES.map((s) => <option key={s} value={s}>{ready.includes(s.toLowerCase()) ? `✓ ${s}` : s}</option>)}
          </select>
        </label>
        {load.state === "ready" && <button onClick={() => window.print()} aria-label={t.print} className="flex h-10 items-center gap-1.5 rounded-full bg-brand-soft px-3 text-sm font-semibold text-brand"><Printer className="size-4" aria-hidden /><span className="hidden sm:inline">{t.print}</span></button>}
        {/* Form name and official link only: answers (Aadhaar, address) never go into a share link. */}
        {load.state === "ready" && <a href={`https://wa.me/?text=${encodeURIComponent(`${load.form.title}${load.form.source ? `\n${load.form.source}` : ""}\n\n${t.kitFooter}`)}`} target="_blank" rel="noopener noreferrer" aria-label={t.share} className="flex h-10 items-center gap-1.5 rounded-full bg-[#1f9d55] px-3 text-sm font-semibold text-white"><Share2 className="size-4" aria-hidden /><span className="hidden lg:inline">{t.share}</span></a>}
        <button onClick={back} className="grid size-10 place-items-center rounded-full hover:bg-black/5" aria-label={t.close}><X className="size-5" /></button>
      </div>
    </div>
  );

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={FORM_TEXT.original[lang]} className="print-root fixed inset-0 z-50 overflow-y-auto bg-sand">
      {header}
      {load.state === "ready" ? (
        <FormFiller key={load.form.source} lang={lang} t={t} form={load.form} found={load.found} voiceMode={voiceMode} />
      ) : load.state === "pick" ? (
        <div className="mx-auto mt-10 max-w-md rounded-3xl bg-white p-6 text-center shadow-card ring-1 ring-black/5" lang={lang}>
          <p className="font-semibold">{FORM_STATUS.pickState[lang]}</p>
          {ready.length > 0 && (
            <>
              <p className="mt-4 text-sm text-muted">{FORM_STATUS.readyFor[lang]}</p>
              <div className="mt-2 flex flex-wrap justify-center gap-2">
                {STATES.filter((s) => ready.includes(s.toLowerCase())).map((s) => (
                  <button key={s} onClick={() => setState(s)} className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-3.5 py-2 text-sm font-semibold text-emerald-800 ring-1 ring-emerald-200 hover:bg-emerald-100">
                    <ShieldCheck className="size-4" aria-hidden />{s}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      ) : (
        <p className="flex items-center justify-center gap-2 py-16 text-muted" role="status" lang={lang}><Loader2 className="size-5 animate-spin" aria-hidden />{FORM_STATUS[load.step][lang]}</p>
      )}
    </div>,
    document.body,
  );
}

/** The official pages with every answer written in its boxes. */
function FormFiller({ lang, t, form, found, voiceMode }: { lang: Lang; t: Strings; form: OfficialForm; found: string; voiceMode: VoiceMode }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [spoken, setSpoken] = useState<Record<string, string>>({});
  const [listening, setListening] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const run = useRef<AbortController | null>(null);
  const valuesRef = useRef(values);
  valuesRef.current = values;
  const stop = () => { run.current?.abort(); stopSpeaking(); setListening(null); setRunning(false); };
  useEffect(() => () => { run.current?.abort(); stopSpeaking(); }, []); // closing the form stops the voice
  const [uploading, setUploading] = useState(false);
  const [uploaded, setUploaded] = useState<number | null>(null);

  /** Read an uploaded document and fill every empty box it answers; voice then asks only for what is left. */
  async function upload(file: File) {
    setUploading(true);
    setNotice(null);
    setUploaded(null);
    try {
      const fields = form.fields.map((f) => ({ key: f.key, label: f.label.en, kind: f.kind, // read on this computer: Aadhaar too
        choices: f.choices?.map((c) => ({ value: c.value, label: c.label.en })) }));
      const { values: got } = await api.extract(file, fields);
      let n = 0;
      for (const f of form.fields) {
        const v = got[f.key] && !valuesRef.current[f.key] ? parseFieldValue(f, got[f.key]) : "";
        if (v) { set(f.key, v); n++; }
      }
      setUploaded(n);
    } catch {
      setNotice(UPLOAD_TEXT.failed[lang]);
    }
    setUploading(false);
  }

  const set = (key: string, value: string) => {
    valuesRef.current = { ...valuesRef.current, [key]: value };
    setValues(valuesRef.current);
  };

  /** Ask one field out loud and write the answer. Returns false when nothing usable was heard. */
  async function ask(f: FormField, signal: AbortSignal): Promise<boolean> {
    for (let attempt = 0; attempt < 2 && !signal.aborted; attempt++) {
      await speakAsync(attempt ? FORM_TEXT.notUnderstood[lang] : f.label[lang], lang, signal);
      if (signal.aborted) return false;
      setListening(f.key);
      const r = await listenOnce(lang, voiceMode, signal);
      setListening(null);
      if (r.error && !signal.aborted) {
        setNotice(r.error === "denied" ? t.errMicDenied : r.error === "unsupported" ? t.errMicUnsupported : t.errGeneric);
        throw new Error("mic");
      }
      if (f.optional && isSkip(r.text)) return true;
      const value = parseFieldValue(f, r.text);
      if (value) {
        set(f.key, value);
        if (/[^\x00-\x7F]/.test(r.text) && f.kind === "text") setSpoken((s) => ({ ...s, [f.key]: r.text }));
        return true;
      }
    }
    return false;
  }

  const start = () => {
    run.current?.abort();
    const ctrl = new AbortController();
    run.current = ctrl;
    setNotice(null);
    return ctrl.signal;
  };

  async function fillOne(f: FormField) {
    const signal = start();
    try { await ask(f, signal); } catch { /* notice set */ }
  }

  async function fillAll() {
    const signal = start();
    setRunning(true);
    try {
      for (const f of form.fields) {
        if (signal.aborted) break;
        if (f.private || valuesRef.current[f.key]) continue;
        document.getElementById(`of-${f.key}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
        await ask(f, signal);
      }
      if (!signal.aborted) await speakAsync(FORM_TEXT.done[lang], lang, signal);
    } catch { /* notice set */ }
    setRunning(false);
  }

  return (
    <div className="mx-auto grid max-w-6xl gap-4 p-4 pb-16 lg:grid-cols-[minmax(0,26rem)_1fr]">
      <section className="space-y-3 print:hidden" aria-label={t.formTitle}>
        <div className="rounded-3xl bg-white p-5 shadow-card ring-1 ring-black/5">
          <h2 className="text-lg font-bold">{form.title}</h2>
          {form.version && <p className="text-sm text-muted">{form.version}</p>}
          {form.source ? (
            <div className={`mt-3 rounded-2xl p-3 ring-1 ${form.older ? "bg-amber-50 ring-amber-200" : "bg-emerald-50 ring-emerald-200"}`} lang={lang}>
              <p className={`flex items-center gap-1.5 font-semibold ${form.older ? "text-amber-900" : "text-emerald-800"}`}><ShieldCheck className="size-5" aria-hidden />{(form.older ? FORM_STATUS.olderOfficial : FORM_STATUS.official)[lang]}</p>
              {form.older && <p className="mt-1 text-sm text-amber-900">{FORM_STATUS.olderNote[lang]}</p>}
              <a href={form.source} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 break-all text-sm font-medium text-emerald-800 underline underline-offset-2">
                {FORM_STATUS.openOriginal[lang]} {found || new URL(form.source).hostname} <ExternalLink className="size-3.5 shrink-0" aria-hidden />
              </a>
              <p className="mt-2 text-sm leading-relaxed text-ink">{FORM_TEXT.intro[lang]}</p>
            </div>
          ) : (
            <p className="mt-2 rounded-xl bg-saffron-soft p-3 text-sm text-[#7a4510]" lang={lang}>{UPLOAD_TEXT.standard[lang]}</p>
          )}
          <label className={`mt-4 flex min-h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-brand-soft px-3 font-semibold text-brand hover:bg-brand/15 focus-within:ring-2 focus-within:ring-saffron ${uploading ? "pointer-events-none opacity-60" : ""}`}>
            {uploading ? <Loader2 className="size-5 animate-spin" aria-hidden /> : <FileUp className="size-5" aria-hidden />}
            {uploading ? UPLOAD_TEXT.reading[lang] : UPLOAD_TEXT.button[lang]}
            <input type="file" accept="image/*,application/pdf" className="sr-only" disabled={uploading} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) upload(f); }} />
          </label>
          <p className="mt-1 text-xs text-muted" lang={lang}>{UPLOAD_TEXT.hint[lang]}</p>
          {uploaded !== null && <p className="mt-2 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900 ring-1 ring-emerald-200" role="status" lang={lang}>{UPLOAD_TEXT.filled[lang].replace("{n}", String(uploaded))}</p>}
          <button onClick={running ? stop : fillAll} className={`mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl px-3 font-semibold text-white ${running ? "bg-red-600" : "bg-brand hover:bg-brand-dark"}`}>
            {running ? <><Square className="size-4 fill-current" aria-hidden />{t.formStop}</> : <><Mic className="size-5" aria-hidden />{t.formStart}</>}
          </button>
          {notice && <p className="mt-2 text-sm text-red-700" role="alert">{notice}</p>}
        </div>
          <ol className="space-y-2">
            {form.fields.map((f) => {
              const active = listening === f.key;
              return (
                <li key={f.key} id={`of-${f.key}`} className={`rounded-2xl bg-white p-3 ring-1 ${active ? "ring-2 ring-red-500" : "ring-black/5"}`}>
                  <label htmlFor={`ofi-${f.key}`} className="flex items-center gap-1.5 text-sm font-semibold" lang={lang}>
                    {f.private && <Lock className="size-3.5 text-muted" aria-hidden />}{f.label[lang]}
                  </label>
                  {lang !== "en" && <p className="text-xs text-muted">{f.label.en}</p>}
                  <div className="mt-1.5 flex gap-2">
                    {f.choices ? (
                      <select id={`ofi-${f.key}`} value={values[f.key] ?? ""} onChange={(e) => set(f.key, e.target.value)} className="h-11 min-w-0 flex-1 rounded-xl border border-black/15 bg-white px-2">
                        <option value="">-</option>
                        {f.choices.map((c) => <option key={c.value} value={c.value}>{c.label[lang]}</option>)}
                      </select>
                    ) : (
                      <input id={`ofi-${f.key}`} value={values[f.key] ?? ""} autoComplete="off" inputMode={f.kind === "digits" || f.kind === "date" ? "numeric" : "text"}
                        placeholder={f.kind === "date" ? "DDMMYYYY" : undefined}
                        onChange={(e) => set(f.key, f.kind === "text" ? e.target.value.toUpperCase().slice(0, f.max ?? 60) : e.target.value.replace(/\D/g, "").slice(0, f.max ?? 8))}
                        className="h-11 min-w-0 flex-1 rounded-xl border border-black/15 px-3 font-mono uppercase tracking-wide" />
                    )}
                    {!f.private && (
                      <button onClick={() => (active ? stop() : fillOne(f))} aria-label={`${t.tapToSpeak}: ${f.label[lang]}`}
                        className={`grid size-11 shrink-0 place-items-center rounded-full text-white ${active ? "bg-red-600" : "bg-brand"}`}>
                        {active ? <Square className="size-4 fill-current" aria-hidden /> : <Mic className="size-5" aria-hidden />}
                      </button>
                    )}
                  </div>
                  {f.private && <p className="mt-1 text-xs text-muted" lang={lang}>{FORM_TEXT.private[lang]}</p>}
                  {active && <p className="mt-1 text-sm text-red-700" role="status">{t.formAsking} {f.label[lang]}</p>}
                  {spoken[f.key] && <p className="mt-1 text-sm text-muted" lang={lang}>{spoken[f.key]} → {t.checkSpelling}</p>}
                </li>
              );
            })}
          </ol>
      </section>

      {/* The official pages: answers drawn into their boxes. This is what prints. */}
      <div className="space-y-4 lg:sticky lg:top-20 lg:self-start">
        {form.pages.map((pg, n) => (
          <div key={pg.image} className="relative overflow-hidden rounded-xl bg-white shadow-card ring-1 ring-black/10 print:break-after-page print:rounded-none print:shadow-none print:ring-0" style={{ containerType: "inline-size", aspectRatio: `${pg.width} / ${pg.height}` }}>
            {pg.image ? <img src={pg.image} alt={`${form.title}, ${n + 1}`} className="absolute inset-0 size-full" /> : <PlainPage form={form} w={pg.width} h={pg.height} />}
            {n === 0 && form.fixed?.map((b) => <Boxes key={b.y} text={b.text} cells={b.cells} y={b.y} w={pg.width} h={pg.height} />)}
            {form.fields.filter((f) => (f.page ?? 0) === n).map((f) => {
              const v = values[f.key];
              if (!v) return null;
              if (f.choices) {
                const c = f.choices.find((c) => c.value === v);
                return c ? <Mark key={f.key} x={c.x} y={f.y} w={pg.width} h={pg.height} /> : null;
              }
              if (f.cells) return <Boxes key={f.key} text={v} cells={f.cells} y={f.y} skip={f.skip} w={pg.width} h={pg.height} />;
              const [x0, x1] = f.x!;
              const shown = f.kind === "date" && v.length === 8 ? `${v.slice(0, 2)}/${v.slice(2, 4)}/${v.slice(4)}` : v; // 15/08/1990 on a dotted line
              return (
                <span key={f.key} className="absolute -translate-y-1/2 truncate font-mono font-bold text-[#0b2a6f]" style={{ left: pct(x0, pg.width), width: pct(x1 - x0, pg.width), top: pct(f.y, pg.height), fontSize: `${(9 / pg.width) * 100}cqw` }}>{shown}</span>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

const pct = (v: number, of: number) => `${(v / of) * 100}%`;

/** The standard form's printed page: title, a label and a dotted line per field, signature and date. */
function PlainPage({ form, w, h }: { form: OfficialForm; w: number; h: number }) {
  const size = (pt: number) => `${(pt / w) * 100}cqw`;
  const last = Math.max(...form.fields.map((f) => f.y));
  return (
    <div aria-hidden className="absolute inset-0 font-sans text-black">
      <p className="absolute w-full text-center font-bold" style={{ top: pct(60, h), fontSize: size(16) }}>{form.title}</p>
      <p className="absolute w-full text-center text-black/60" style={{ top: pct(84, h), fontSize: size(9) }}>{form.version} · fill in block letters</p>
      {form.fields.map((f) => (
        <div key={f.key}>
          <span className="absolute -translate-y-1/2" style={{ left: pct(STD_LABEL_X, w), top: pct(f.y, h), fontSize: size(10) }}>{f.label.en}</span>
          {f.choices ? f.choices.map((c) => (
            <span key={c.value} className="absolute -translate-y-1/2" style={{ left: pct(c.x - 6, w), top: pct(f.y, h), fontSize: size(10) }}>☐ <span className="pl-[1.2em]">{c.label.en}</span></span>
          )) : <span className="absolute border-b border-dotted border-black/60" style={{ left: pct(f.x![0], w), width: pct(f.x![1] - f.x![0], w), top: pct(f.y + 5, h) }} />}
        </div>
      ))}
      <span className="absolute" style={{ left: pct(STD_LABEL_X, w), top: pct(last + 70, h), fontSize: size(10) }}>Date: ____________</span>
      <span className="absolute" style={{ left: pct(380, w), top: pct(last + 70, h), fontSize: size(10) }}>Signature: ____________</span>
    </div>
  );
}

/** One letter per printed box, skipping the boxes the form crosses out. */
function Boxes({ text, cells, y, w, h, skip = [] }: { text: string; cells: number[]; y: number; w: number; h: number; skip?: number[] }) {
  const open = cells.slice(0, -1).map((_, i) => i).filter((i) => !skip.includes(i));
  return (
    <>
      {[...text].slice(0, open.length).map((ch, n) => {
        const i = open[n];
        return (
          <span key={i} aria-hidden className="absolute -translate-x-1/2 -translate-y-1/2 font-mono font-bold text-[#0b2a6f]"
            style={{ left: pct((cells[i] + cells[i + 1]) / 2, w), top: pct(y, h), fontSize: `${(8.6 / w) * 100}cqw` }}>{ch}</span>
        );
      })}
    </>
  );
}

function Mark({ x, y, w, h }: { x: number; y: number; w: number; h: number }) {
  return <span aria-hidden className="absolute -translate-x-1/2 -translate-y-1/2 font-bold text-[#0b2a6f]" style={{ left: pct(x, w), top: pct(y, h), fontSize: `${(12 / w) * 100}cqw` }}>✓</span>;
}
