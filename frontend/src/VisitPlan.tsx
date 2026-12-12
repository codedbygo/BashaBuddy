import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, Check, Loader2, MapPin, Printer, Share2, Square, Volume2 } from "lucide-react";
import { BackButton, useBackToClose } from "./back";
import { api, type PlanRequest, type VisitPlanData } from "./api";
import type { Lang, Strings } from "./i18n";
import { speakAsync, stopSpeaking } from "./voice";

/**
 * One trip for every scheme the family may get: certificates to get first, then where to apply,
 * and one combined list of papers to carry. Printable, and shareable on WhatsApp (no personal details).
 */
export function VisitPlan({ lang, t, request, onClose }: { lang: Lang; t: Strings; request: PlanRequest; onClose: () => void }) {
  const [plan, setPlan] = useState<VisitPlanData | null>(null);
  const [failed, setFailed] = useState(false);
  const [have, setHave] = useState<Set<number>>(new Set());
  const [speaking, setSpeaking] = useState(false);
  const run = useRef<AbortController | null>(null);
  const back = useBackToClose(() => { run.current?.abort(); stopSpeaking(); onClose(); });

  const key = JSON.stringify(request); // a new object arrives on every parent render; refetch only when it changes
  useEffect(() => {
    let live = true;
    api.plan(JSON.parse(key) as PlanRequest, lang).then((p) => live && setPlan(p)).catch(() => live && setFailed(true));
    return () => {
      live = false;
      run.current?.abort();
    };
  }, [key, lang]);

  const first = plan?.steps.filter((s) => s.kind === "first") ?? [];
  const apply = plan?.steps.filter((s) => s.kind === "apply") ?? [];

  const spoken = plan
    ? [
        t.planTitle + ".",
        ...first.map((s, i) => `${i + 1}. ${t.planFirst}: ${s.name}. ${s.where}.`),
        ...apply.map((s, i) => `${first.length + i + 1}. ${t.planApply}: ${s.who ? `${s.who}, ` : ""}${s.name}. ${s.where}.`),
        `${t.planCarry}: ${plan.documents.map((d) => d.text).join(", ")}.`,
      ].join("\n")
    : "";

  const listen = async () => {
    if (speaking) {
      run.current?.abort();
      stopSpeaking();
      return setSpeaking(false);
    }
    const ctrl = new AbortController();
    run.current = ctrl;
    setSpeaking(true);
    await speakAsync(spoken, lang, ctrl.signal);
    if (!ctrl.signal.aborted) setSpeaking(false);
  };

  const shareText = plan
    ? [
        `${t.planTitle} (BhashaBuddy)`,
        ...first.map((s, i) => `${i + 1}. ${t.planFirst}: ${s.name}`),
        ...apply.map((s, i) => `${first.length + i + 1}. ${t.planApply}: ${s.who ? `${s.who}: ` : ""}${s.name}`),
        "",
        `${t.planCarry}:`,
        ...plan.documents.map((d) => `• ${d.text}`),
        "",
        t.kitFooter,
      ].join("\n")
    : "";

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={t.planTitle} lang={lang} className="print-root fixed inset-0 z-50 overflow-y-auto bg-sand">
      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-black/5 bg-white/75 px-4 py-3 backdrop-blur-xl print:hidden">
        <div className="flex min-w-0 items-center gap-2">
          <BackButton label={t.back} onClick={back} />
          <p className="hidden min-w-0 truncate font-semibold sm:block">{t.planTitle}</p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={listen} disabled={!plan} className="flex h-10 items-center gap-1.5 rounded-full bg-brand-soft px-3 text-sm font-semibold text-brand disabled:opacity-40">
            {speaking ? <Square className="size-3.5 fill-current" aria-hidden /> : <Volume2 className="size-4" aria-hidden />}<span className="hidden sm:inline">{speaking ? t.stopListening : t.listen}</span>
          </button>
          <button onClick={() => window.print()} disabled={!plan} className="flex h-10 items-center gap-1.5 rounded-full bg-brand-soft px-3 text-sm font-semibold text-brand disabled:opacity-40"><Printer className="size-4" aria-hidden /><span className="hidden sm:inline">{t.print}</span></button>
          <a href={`https://wa.me/?text=${encodeURIComponent(shareText)}`} target="_blank" rel="noopener noreferrer" aria-disabled={!plan} className="flex h-10 items-center gap-1.5 rounded-full bg-[#1f9d55] px-3 text-sm font-semibold text-white"><Share2 className="size-4" aria-hidden /><span className="hidden sm:inline">{t.share}</span></a>
        </div>
      </div>

      <div className="mx-auto max-w-2xl p-4 pb-16">
        {!plan ? (
          <p className="flex items-center justify-center gap-2 py-20 text-muted" role="status">
            {failed ? t.offlineHelp : <><Loader2 className="size-5 animate-spin" aria-hidden />{t.thinking}</>}
          </p>
        ) : (
          <article className="printable rounded-3xl bg-white p-6 shadow-card ring-1 ring-black/5 print:rounded-none print:shadow-none print:ring-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">BhashaBuddy</p>
            <h2 className="mt-1 font-display text-3xl font-bold leading-tight">{t.planTitle}</h2>
            <p className="mt-1 text-muted">{t.planHint}</p>

            <ol className="mt-6 space-y-3">
              {[...first, ...apply].map((s, i) => (
                <li key={`${s.who ?? ""}-${s.scheme_id}`} className={`flex gap-4 rounded-2xl p-4 ${s.kind === "first" ? "bg-saffron-soft" : "bg-brand-soft/60"}`}>
                  <span className={`grid size-9 shrink-0 place-items-center rounded-full font-bold text-white ${s.kind === "first" ? "bg-saffron-deep" : "bg-brand"}`}>{i + 1}</span>
                  <div className="min-w-0">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted">{s.kind === "first" ? t.planFirst : t.planApply}</p>
                    <p className="text-lg font-bold leading-snug">
                      {s.who && <span className="mr-2 inline-block rounded-full bg-white px-2.5 py-0.5 align-middle text-sm font-semibold text-brand ring-1 ring-brand/20">{s.who}</span>}
                      {s.name}
                    </p>
                    {s.needed_for.length > 0 && <p className="mt-0.5 text-sm text-[#7a4510]">{t.planNeededFor}: {s.needed_for.join(", ")}</p>}
                    <p className="mt-1.5 flex items-start gap-1.5 text-sm text-muted"><MapPin className="mt-0.5 size-4 shrink-0" aria-hidden />{s.where}</p>
                  </div>
                </li>
              ))}
            </ol>

            <h3 className="mt-8 text-lg font-bold">{t.planCarry}</h3>
            <p className="text-sm text-muted print:hidden">{t.kitTick}</p>
            <ul className="mt-3 space-y-2">
              {plan.documents.map((d, i) => (
                <li key={d.text}>
                  <label className="flex cursor-pointer items-start gap-3 rounded-2xl p-2 hover:bg-sand print:p-0">
                    <input type="checkbox" checked={have.has(i)} onChange={() => setHave((h) => { const n = new Set(h); n.has(i) ? n.delete(i) : n.add(i); return n; })} className="peer sr-only" />
                    <span aria-hidden className={`mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg border-2 peer-focus-visible:ring-2 peer-focus-visible:ring-saffron ${have.has(i) ? "border-brand bg-brand text-white" : "border-black/25"}`}>{have.has(i) && <Check className="size-5" />}</span>
                    <span>
                      <span className="block text-lg leading-snug">{d.text}</span>
                      {request.members ? (
                        <span className="mt-0.5 block text-sm font-medium text-brand">{[...new Set(d.for.map((f) => f.split(":")[0]))].join(", ")}</span>
                      ) : d.for.length > 1 && <span className="mt-0.5 block text-sm font-medium text-brand">{t.planSharedBy.replace("{n}", String(d.for.length))}</span>}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <p className="mt-6 border-t border-black/10 pt-4 text-xs text-muted">{t.kitFooter}</p>
          </article>
        )}
      </div>
    </div>,
    document.body,
  );
}
