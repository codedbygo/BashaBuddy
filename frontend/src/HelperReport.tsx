import { useEffect, useState } from "react";
import { BarChart3, Share2, X } from "lucide-react";
import { BackButton, useBackToClose } from "./back";
import { api } from "./api";
import { LANGS, type Lang, type Strings } from "./i18n";
import { lastWeek, type HelperLog } from "./text";

/** Helper mode's daily report: counts only, drawn as plain bars so it works offline and on any phone. */
export function HelperReport({ t, lang, log, day, onClose }: { t: Strings; lang: Lang; log: HelperLog; day: string; onClose: () => void }) {
  const [names, setNames] = useState<Record<string, string>>({});
  const back = useBackToClose(onClose);
  useEffect(() => {
    api.schemeNames(lang).then(setNames).catch(() => setNames({})); // ids are shown if the server is unreachable
  }, [lang]);

  const today = log[day];
  const week = lastWeek(log, day);
  const weekMax = Math.max(1, ...week.map((d) => d.n));
  const services = Object.entries(today?.services ?? {}).sort((a, b) => b[1] - a[1]);
  const langs = Object.entries(today?.langs ?? {}).sort((a, b) => b[1] - a[1]);
  const label = (code: string) => LANGS.find((l) => l.code === code)?.label ?? code;
  const weekday = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString(`${lang}-IN`, { weekday: "short" });

  const shareText = [
    `BhashaBuddy · ${t.report} · ${day}`,
    t.helpedToday.replace("{n}", String(today?.n ?? 0)),
    ...services.map(([id, n]) => `${names[id] ?? id}: ${n}`),
    today?.notCovered ? t.reportNotCovered.replace("{n}", String(today.notCovered)) : "",
  ].filter(Boolean).join("\n");

  return (
    <div role="dialog" aria-modal="true" aria-label={t.report} className="fixed inset-0 z-50 overflow-y-auto bg-cream">
      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-black/5 bg-white/75 px-4 py-3 backdrop-blur-xl">
        <div className="flex min-w-0 items-center gap-2">
          <BackButton label={t.back} onClick={back} />
          <p className="flex min-w-0 items-center gap-2 truncate font-semibold"><BarChart3 className="size-5 shrink-0 text-brand" aria-hidden />{t.report}</p>
        </div>
        <button onClick={back} className="grid size-10 place-items-center rounded-full hover:bg-black/5" aria-label={t.close}><X className="size-5" /></button>
      </div>

      <div className="mx-auto max-w-2xl space-y-4 p-4 pb-16">
        <section className="rounded-3xl bg-brand p-5 text-white shadow-card">
          <p className="font-display text-5xl font-bold tabular-nums">{today?.n ?? 0}</p>
          <p className="mt-1 text-white/85">{t.helpedToday.replace("{n}", String(today?.n ?? 0))}</p>
          {!!today?.notCovered && <p className="mt-3 rounded-2xl bg-white/15 px-3 py-2 text-sm">{t.reportNotCovered.replace("{n}", String(today.notCovered))}</p>}
        </section>

        <DayBars title={t.reportWeek} rows={week.map((d) => ({ label: weekday(d.day), n: d.n, title: d.day, now: d.day === day }))} />

        {services.length === 0 && langs.length === 0 ? (
          <p className="rounded-3xl bg-white p-5 text-muted shadow-card ring-1 ring-black/5">{t.reportEmpty}</p>
        ) : (
          <>
            <Bars title={t.reportServices} rows={services.map(([id, n]) => [names[id] ?? id, n])} />
            <Bars title={t.reportLangs} rows={langs.map(([code, n]) => [label(code), n])} />
          </>
        )}

        <a href={`https://wa.me/?text=${encodeURIComponent(shareText)}`} target="_blank" rel="noopener noreferrer"
          className="flex h-12 items-center justify-center gap-2 rounded-full bg-[#1f9d55] font-semibold text-white">
          <Share2 className="size-5" aria-hidden />{t.share}
        </a>
        <p className="text-center text-sm text-muted">{t.reportPrivacy}</p>
      </div>
    </div>
  );
}

export function Bars({ title, rows }: { title: string; rows: [string, number][] }) {
  if (!rows.length) return null;
  const max = Math.max(...rows.map(([, n]) => n));
  return (
    <section aria-label={title} className="rounded-3xl bg-white p-5 shadow-card ring-1 ring-black/5">
      <h3 className="font-semibold">{title}</h3>
      <ul className="mt-3 space-y-3">
        {rows.map(([name, n]) => (
          <li key={name}>
            <div className="flex justify-between gap-3 text-sm"><span className="min-w-0">{name}</span><span className="tabular-nums text-muted">{n}</span></div>
            <div className="mt-1 h-2 rounded-full bg-sand"><div className="h-2 rounded-full bg-brand" style={{ width: `${(n / max) * 100}%` }} /></div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Vertical bars, one per day, oldest first; `now` marks today. Values are written above each bar. */
export function DayBars({ title, rows }: { title: string; rows: { label: string; n: number; title: string; now: boolean }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  return (
    <section aria-label={title} className="rounded-3xl bg-white p-5 shadow-card ring-1 ring-black/5">
      <h3 className="font-semibold">{title}</h3>
      <ol className="mt-4 flex h-40 items-end gap-1.5">
        {rows.map((r) => (
          <li key={r.title} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1" title={`${r.title}: ${r.n}`}>
            <span className="text-xs tabular-nums text-muted">{r.n}</span>
            <div className={`w-full max-w-10 rounded-t ${r.now ? "bg-brand" : "bg-brand/40"}`} style={{ height: `${(r.n / max) * 100}%`, minHeight: r.n ? 4 : 0 }} />
            <span className={`truncate text-xs ${r.now ? "font-semibold text-ink" : "text-muted"}`}>{r.label}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
