import { useEffect, useState } from "react";
import { BarChart3, Loader2, RefreshCw, RotateCcw, X } from "lucide-react";
import { api, type Analytics as Data } from "./api";
import { Card, ColumnChart, Donut, LineChart, OTHER, SLOT } from "./Charts";
import { LANGS } from "./i18n";
import { BackButton, useBackToClose } from "./back";

const INTENT_NAMES: Record<string, string> = {
  documents: "Documents needed", certificate_info: "About a certificate", eligibility: "Who is eligible", application_steps: "How to apply",
  scheme_info: "What is it", find_schemes: "Which schemes can I get", did_you_mean: "Did you mean (spelling or loose words)",
  unknown: "Service not covered yet", clarify: "Asked to clarify", general_guidance: "General guidance", greeting: "Greeting",
  emergency: "Emergency", sensitive_info: "Tried to share OTP or PIN", unsafe_request: "Unsafe request",
  status_or_submit: "Submit or track (we can't)", follow_up: "Follow-up",
};
// The three most common question types get their own slice; the rest are "Other".
const MAIN_TYPES = [["documents", "Documents needed"], ["eligibility", "Who is eligible"], ["application_steps", "How to apply"]] as const;
const REFRESH_MS = 10_000; // live during a demo: numbers move as people ask

/**
 * App-wide analytics for the team and the jury, last 14 days. English only, like "Under the hood".
 * Counts only: the server never keeps what anyone said or typed. People are counted by a random id per visit.
 */
export function Analytics({ onClose }: { onClose: () => void }) {
  const [a, setA] = useState<Data | null>(null);
  const back = useBackToClose(onClose);
  const [failed, setFailed] = useState(false);
  const [names, setNames] = useState<Record<string, string>>({});
  const reset = async () => {
    if (!window.confirm("Clear all analytics counts on this computer? This cannot be undone.")) return;
    try {
      setA(await api.resetAnalytics());
    } catch {
      window.alert("Could not reset. Is the server running?");
    }
  };

  useEffect(() => {
    let live = true;
    const load = () => api.analytics().then((x) => { if (live) { setA(x); setFailed(false); } }).catch(() => live && setFailed(true));
    load();
    api.schemeNames("en").then((x) => live && setNames(x)).catch(() => {});
    const timer = setInterval(load, REFRESH_MS);
    return () => { live = false; clearInterval(timer); };
  }, []);

  const sorted = (o: Record<string, number>) => Object.entries(o).sort((x, y) => y[1] - x[1]);
  const pct = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : "–");
  const service = (id: string) => names[id] ?? id;
  const date = (iso: string) => new Date(`${iso}T12:00:00`);
  const short = (iso: string) => date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  const long = (iso: string) => date(iso).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
  const fb = a ? a.feedback.helpful + a.feedback.not_helpful : 0;

  return (
    <div role="dialog" aria-modal="true" aria-label="Analytics" className="fixed inset-0 z-50 overflow-y-auto bg-cream" lang="en">
      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-black/5 bg-white/75 px-4 py-3 backdrop-blur-xl">
        <div className="flex items-center gap-2">
          <BackButton label="Back" onClick={back} />
          <span className="h-6 w-px bg-black/10" aria-hidden />
          <p className="flex items-center gap-2 font-semibold"><BarChart3 className="size-5 text-brand" aria-hidden />Analytics</p>
        </div>
        <div className="flex items-center gap-1">
          {a?.storage === "file" && ( // laptop runs only: clear test traffic before a demo
            <button onClick={reset} className="flex h-9 items-center gap-1.5 rounded-full px-3 text-sm font-semibold text-red-700 hover:bg-red-50">
              <RotateCcw className="size-4" aria-hidden />Reset
            </button>
          )}
          <span className="flex items-center gap-1 text-xs text-muted" title="Refreshes every 10 seconds"><RefreshCw className="size-3.5" aria-hidden />Live</span>
          <button onClick={back} className="grid size-10 place-items-center rounded-full hover:bg-black/5" aria-label="Close"><X className="size-5" /></button>
        </div>
      </div>

      <div className="mx-auto max-w-6xl space-y-4 p-4 pb-16">
        <section>
          <h2 className="font-display text-3xl font-bold leading-tight">Who used BhashaBuddy, and what they asked</h2>
          <p className="mt-2 text-muted">Last 14 days, everyone on this server. Only counts are kept, never what anyone said or typed.</p>
        </section>

        {!a ? (
          <p className="flex items-center gap-2 text-muted" role="status">
            {failed ? "Could not reach the server." : <><Loader2 className="size-4 animate-spin" aria-hidden />Loading…</>}
          </p>
        ) : (
          <>
            <section aria-label="Totals" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
              <Tile value={String(a.people)} label="people" />
              <Tile value={String(a.chats)} label="questions answered" />
              <Tile value={pct(a.voice, a.chats)} label="asked by voice" />
              <Tile value={String(a.finder)} label="eligibility checks" />
              <Tile value={pct(a.feedback.helpful, fb)} label={`found it helpful (${fb} ratings)`} />
              <Tile value={String(a.not_covered)} label="asked for a service we don't cover yet" />
            </section>

            {a.chats === 0 && (
              <p className="rounded-2xl bg-saffron-soft px-4 py-3 text-sm">No questions yet. Ask one on the home screen; this page updates within 10 seconds.</p>
            )}

            <div className="grid gap-4 lg:grid-cols-3">
              <Card title="People and questions per day" className="lg:col-span-2">
                <LineChart labels={a.days.map((d) => short(d.day))} titles={a.days.map((d) => long(d.day))}
                  series={[{ name: "People", color: SLOT[0], values: a.days.map((d) => d.people) },
                           { name: "Questions", color: SLOT[1], values: a.days.map((d) => d.chats) }]} />
              </Card>
              <Card title="How people asked">
                <Donut unit="questions" slices={[{ label: "By voice", value: a.voice, color: SLOT[0] }, { label: "Typed", value: a.chats - a.voice, color: SLOT[1] }]} />
              </Card>

              <Card title="Languages" sub="Questions answered in each language" className="lg:col-span-2">
                <ColumnChart rows={LANGS.map((l) => [l.label, a.languages[l.code] ?? 0])} />
              </Card>
              <Card title="What people asked about">
                <Donut unit="questions" slices={[
                  ...MAIN_TYPES.map(([k, label], i) => ({ label, value: a.intents[k] ?? 0, color: SLOT[i] })),
                  { label: "Other", value: Object.entries(a.intents).filter(([k]) => !MAIN_TYPES.some(([m]) => m === k)).reduce((t, [, n]) => t + n, 0), color: OTHER },
                ]} />
              </Card>

              <Card title="Most asked questions" sub="Service and what about it" className="lg:col-span-2">
                {a.top_questions.length ? <Bars rows={a.top_questions.map((q) => [`${service(q.service)} · ${INTENT_NAMES[q.intent] ?? q.intent}`, q.n])} /> : <Empty />}
              </Card>
              <Card title="Was the answer helpful?">
                <Donut unit="ratings" slices={[{ label: "Helpful", value: a.feedback.helpful, color: SLOT[0] }, { label: "Not helpful", value: a.feedback.not_helpful, color: SLOT[1] }]} />
              </Card>

              <Card title="Services asked about" className="lg:col-span-2">
                {Object.keys(a.services).length ? <Bars rows={sorted(a.services).map(([id, n]) => [service(id), n])} /> : <Empty />}
              </Card>
              <Card title="What to add next">
                <p className="font-display text-5xl font-bold tabular-nums text-saffron-deep">{a.not_covered}</p>
                <p className="mt-1 text-sm text-muted">{a.not_covered === 1 ? "question was" : "questions were"} about a service BhashaBuddy does not cover yet. The next service to add comes from here, not from guesses.</p>
              </Card>
            </div>

            <p className="text-xs text-muted">
              People are counted by a random id made in the browser for each visit; it is not linked to a name, phone or device.
              {a.storage === "temporary" && " On this hosting the counts reset when the server restarts."}
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function Bars({ rows }: { rows: [string, number][] }) {
  const max = Math.max(1, ...rows.map(([, n]) => n));
  return (
    <ul className="space-y-3">
      {rows.map(([name, n]) => (
        <li key={name} title={`${name}: ${n}`}>
          <div className="flex justify-between gap-3 text-sm"><span className="min-w-0">{name}</span><span className="tabular-nums text-muted">{n}</span></div>
          <div className="mt-1 h-2.5 rounded-full bg-sand"><div className="h-2.5 rounded-full bg-brand" style={{ width: `${(n / max) * 100}%` }} /></div>
        </li>
      ))}
    </ul>
  );
}

const Empty = () => <p className="text-sm text-muted">No data yet.</p>;

function Tile({ value, label }: { value: string; label: string }) {
  return (
    <div className="rounded-3xl bg-white p-4 shadow-card ring-1 ring-black/5">
      <p className="font-display text-3xl font-bold tabular-nums text-brand">{value}</p>
      <p className="mt-1 text-sm leading-snug text-muted">{label}</p>
    </div>
  );
}
