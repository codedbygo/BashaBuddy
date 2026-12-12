import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

// Categorical slots, validated in this order (light surface): any two of the first three plus OTHER stay
// distinguishable, also for colour-blind readers. Every chart also labels its values, so colour is never the only cue.
export const SLOT = ["#257de0", "#f47230", "#00b894"] as const;
export const OTHER = "#6f7a7c"; // neutral, for "Other" only
const BRAND = "#0f5c5a";
const GRID = "#e7e7e7";
const AXIS = "#c2c2c2";
const INK_MUTED = "#5b6766";

/** The element's real width, so charts draw at true pixel size and their text never shrinks on a phone. */
function useWidth<T extends HTMLElement>(fallback = 640) {
  const ref = useRef<T>(null);
  const [w, setW] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** 0, 1, 2, 5, 10, 20, 50... at least 4, so small counts still get a readable axis. */
function niceMax(v: number): number {
  if (v <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 5, 10].find((m) => m * p >= v) ?? 10) * p;
}

export function Card({ title, sub, children, className = "" }: { title: string; sub?: string; children: ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={`min-w-0 rounded-3xl bg-white p-5 shadow-card ring-1 ring-black/5 ${className}`}>
      <h3 className="font-semibold">{title}</h3>
      {sub && <p className="text-sm text-muted">{sub}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Legend({ items }: { items: { label: string; color: string; value?: string }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1.5">
          <span className="size-3 shrink-0 rounded-sm" style={{ background: i.color }} aria-hidden />
          <span>{i.label}</span>
          {i.value && <span className="tabular-nums text-muted">{i.value}</span>}
        </li>
      ))}
    </ul>
  );
}

/** Lines over days, one axis (all series are counts). Hover or touch shows the day's values. */
export function LineChart({ labels, titles, series }: { labels: string[]; titles: string[]; series: { name: string; color: string; values: number[] }[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const [box, W] = useWidth<HTMLDivElement>();
  const H = 240, L = 34, R = 14, T = 14, B = 30;
  const n = labels.length;
  const max = niceMax(Math.max(0, ...series.flatMap((s) => s.values)));
  const x = (i: number) => L + (i * (W - L - R)) / Math.max(1, n - 1);
  const y = (v: number) => T + (1 - v / max) * (H - T - B);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(f * max));
  const every = Math.ceil(n / Math.max(2, Math.floor((W - L - R) / 64))); // one date label per ~64px
  const pick = (clientX: number, el: SVGSVGElement) => {
    const r = el.getBoundingClientRect();
    const sx = ((clientX - r.left) / r.width) * W;
    setHover(Math.min(n - 1, Math.max(0, Math.round(((sx - L) / (W - L - R)) * (n - 1)))));
  };
  return (
    <div>
      <Legend items={series.map((s) => ({ label: s.name, color: s.color }))} />
      <div ref={box} className="relative mt-2 w-full overflow-hidden">
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="block touch-none" role="img"
          aria-label={series.map((s) => `${s.name}: ${s.values.reduce((a, b) => a + b, 0)} in total`).join(", ")}
          onPointerMove={(e) => pick(e.clientX, e.currentTarget)} onPointerDown={(e) => pick(e.clientX, e.currentTarget)} onPointerLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke={t === 0 ? AXIS : GRID} />
              <text x={L - 8} y={y(t) + 4} textAnchor="end" fontSize="11" fill={INK_MUTED}>{t}</text>
            </g>
          ))}
          {labels.map((l, i) => ((i % every === 0 && x(n - 1) - x(i) > 56) || i === n - 1) && (
            <text key={i} x={x(i)} y={H - 10} textAnchor={i === n - 1 ? "end" : i === 0 ? "start" : "middle"} fontSize="11" fill={INK_MUTED} fontWeight={i === n - 1 ? 700 : 400}>{l}</text>
          ))}
          {series.map((s) => (
            <g key={s.name}>
              <path d={`M${x(0)},${y(0)} ` + s.values.map((v, i) => `L${x(i)},${y(v)}`).join(" ") + ` L${x(n - 1)},${y(0)} Z`} fill={s.color} opacity={0.08} />
              <polyline points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(" ")} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" />
              <circle cx={x(n - 1)} cy={y(s.values[n - 1] ?? 0)} r={4} fill={s.color} stroke="#fff" strokeWidth={2} />
            </g>
          ))}
          {hover !== null && (
            <g>
              <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} stroke={AXIS} />
              {series.map((s) => <circle key={s.name} cx={x(hover)} cy={y(s.values[hover])} r={4} fill={s.color} stroke="#fff" strokeWidth={2} />)}
            </g>
          )}
        </svg>
        {hover !== null && (
          <div role="status" className="pointer-events-none absolute top-0 rounded-xl bg-ink px-3 py-2 text-xs text-white shadow-lg"
            style={{ left: `${(x(hover) / W) * 100}%`, transform: `translateX(${hover > n / 2 ? "-105%" : "5%"})` }}>
            <p className="font-semibold">{titles[hover]}</p>
            {series.map((s) => <p key={s.name} className="tabular-nums">{s.name}: {s.values[hover]}</p>)}
          </div>
        )}
      </div>
    </div>
  );
}

/** Share of a whole, at most 4 slices. Hover a slice (or its legend row) to read it in the centre. */
export function Donut({ slices, unit }: { slices: { label: string; value: number; color: string }[]; unit: string }) {
  const [active, setActive] = useState<number | null>(null);
  const total = slices.reduce((a, s) => a + s.value, 0);
  const r = 70, C = 2 * Math.PI * r, GAP = 2;
  const pct = (v: number) => (total ? `${Math.round((v / total) * 100)}%` : "0%");
  let offset = 0;
  const shown = active !== null ? slices[active] : null;
  return (
    <div className="flex flex-col items-center gap-4">
      <svg viewBox="0 0 200 200" className="w-44" role="img" aria-label={slices.map((s) => `${s.label} ${s.value} (${pct(s.value)})`).join(", ")}>
        <circle cx="100" cy="100" r={r} fill="none" stroke={GRID} strokeWidth="26" />
        {total > 0 && slices.map((s, i) => {
          const len = (s.value / total) * C;
          const el = s.value > 0 && (
            <circle key={s.label} cx="100" cy="100" r={r} fill="none" stroke={s.color} strokeWidth={active === i ? 30 : 26}
              strokeDasharray={`${Math.max(0, len - (slices.filter((x) => x.value).length > 1 ? GAP : 0))} ${C}`} strokeDashoffset={-offset}
              transform="rotate(-90 100 100)" onPointerEnter={() => setActive(i)} onPointerLeave={() => setActive(null)} className="cursor-pointer transition-[stroke-width]">
              <title>{`${s.label}: ${s.value} (${pct(s.value)})`}</title>
            </circle>
          );
          offset += len;
          return el;
        })}
        <text x="100" y="98" textAnchor="middle" fontSize="30" fontWeight="700" fill="#1d2a2a">{shown ? pct(shown.value) : total}</text>
        <text x="100" y="120" textAnchor="middle" fontSize="12" fill={INK_MUTED}>{shown ? shown.label : total ? unit : "no data yet"}</text>
      </svg>
      <ul className="w-full space-y-1.5 text-sm">
        {slices.map((s, i) => (
          <li key={s.label} className="flex items-center gap-2" onPointerEnter={() => setActive(i)} onPointerLeave={() => setActive(null)}>
            <span className="size-3 shrink-0 rounded-sm" style={{ background: s.color }} aria-hidden />
            <span className="flex-1">{s.label}</span>
            <span className="tabular-nums text-muted">{s.value} · {pct(s.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Vertical bars for a few categories, one colour, value on top. */
export function ColumnChart({ rows }: { rows: [string, number][] }) {
  const [box, W] = useWidth<HTMLDivElement>();
  const band = (W - 42) / Math.max(1, rows.length);
  const stagger = band < 60; // narrow screen: labels on two alternating rows so long names never collide
  const H = 240, L = 34, R = 8, T = 18, B = stagger ? 44 : 34;
  const max = niceMax(Math.max(0, ...rows.map(([, n]) => n)));
  const bw = Math.min(56, band * 0.6);
  const y = (v: number) => T + (1 - v / max) * (H - T - B);
  return (
    <div ref={box} className="w-full overflow-hidden">
    <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="block" role="img" aria-label={rows.map(([l, n]) => `${l} ${n}`).join(", ")}>
      {[0, 0.5, 1].map((f) => (
        <g key={f}>
          <line x1={L} x2={W - R} y1={y(f * max)} y2={y(f * max)} stroke={f === 0 ? AXIS : GRID} />
          <text x={L - 8} y={y(f * max) + 4} textAnchor="end" fontSize="11" fill={INK_MUTED}>{Math.round(f * max)}</text>
        </g>
      ))}
      {rows.map(([label, n], i) => {
        const cx = L + band * i + band / 2, top = y(n), base = y(0), rr = Math.min(4, (base - top) / 2);
        return (
          <g key={label}>
            <title>{`${label}: ${n}`}</title>
            {n > 0 && <path d={`M${cx - bw / 2},${base} V${top + rr} Q${cx - bw / 2},${top} ${cx - bw / 2 + rr},${top} H${cx + bw / 2 - rr} Q${cx + bw / 2},${top} ${cx + bw / 2},${top + rr} V${base} Z`} fill={BRAND} />}
            <text x={cx} y={top - 6} textAnchor="middle" fontSize="12" fill="#1d2a2a" className="tabular-nums">{n}</text>
            <text x={cx} y={stagger && i % 2 ? H - 4 : H - (stagger ? 22 : 12)} textAnchor="middle" fontSize={stagger ? 12 : 13} fill={INK_MUTED}>{label}</text>
          </g>
        );
      })}
    </svg>
    </div>
  );
}
