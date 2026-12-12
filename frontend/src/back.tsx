import { useCallback, useEffect, useRef } from "react";
import { ArrowLeft } from "lucide-react";

type BackState = { bbDepth?: number } | null;
const depthNow = () => (history.state as BackState)?.bbDepth ?? 0;

/**
 * A full-screen page that Back closes: the on-screen Back button, the browser's Back button or a phone's back gesture.
 * Opening adds one history entry; going back past it calls `onClose`. Returns the function for the on-screen button.
 * Pages stack (the finder under the counter kit): each closes only when history goes below its own depth.
 */
export function useBackToClose(onClose: () => void): () => void {
  const close = useRef(onClose);
  close.current = onClose;
  const depth = useRef<number | null>(null); // kept across React's dev double-run, so each page pushes exactly once
  useEffect(() => {
    if (depth.current === null) {
      depth.current = depthNow() + 1;
      history.pushState({ ...(history.state ?? {}), bbDepth: depth.current }, "");
    }
    const mine = depth.current;
    const onPop = () => {
      if (depthNow() < mine) close.current();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  return useCallback(() => history.back(), []);
}

export function BackButton({ label, onClick, dark = false }: { label: string; onClick: () => void; dark?: boolean }) {
  return (
    <button onClick={onClick}
      className={`flex h-10 shrink-0 items-center gap-1.5 rounded-full pl-2 pr-3 font-semibold ${dark ? "bg-white/10 text-white hover:bg-white/20" : "text-brand hover:bg-black/5"}`}>
      <ArrowLeft className="size-5" aria-hidden />{label}
    </button>
  );
}
