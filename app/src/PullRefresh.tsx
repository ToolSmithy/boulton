// Pull down to refresh, for phones. Wraps the page's scrolling area: drag
// down from the top and a round marker follows the finger, turns as it
// goes, and spins while the page re-reads its data.

import { Cog } from "./toolsmithy/Spinner.tsx";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { cx } from "./ui.tsx";

const TRIGGER = 64;   // how far the marker must come down before letting go refreshes
const MAX = 96;

export function PullRefresh({ onRefresh, children, className }: {
  onRefresh: () => Promise<unknown>; children: ReactNode;
  /** classes for the scrolling <main> */
  className?: string;
}) {
  const main = useRef<HTMLElement>(null);
  const [pull, setPull] = useState(0);
  const [busy, setBusy] = useState(false);
  const [moving, setMoving] = useState(false);
  const fn = useRef(onRefresh);
  fn.current = onRefresh;
  const busyRef = useRef(false);

  useEffect(() => {
    const el = main.current;
    if (!el) return;
    const s = { armed: false, on: false, x0: 0, y0: 0, dist: 0 };
    /** only when nothing between the finger and the page is scrolled down, and no sheet is open */
    const atTop = (t: EventTarget | null) => {
      if (!(t instanceof Element) || t.closest("[role=dialog], .fixed, [data-grip]")) return false;
      for (let n: Element | null = t; n && n !== el.parentElement; n = n.parentElement) if (n.scrollTop > 0) return false;
      return true;
    };
    const start = (e: TouchEvent) => {
      s.on = false;
      s.armed = !busyRef.current && e.touches.length === 1 && atTop(e.target);
      s.x0 = e.touches[0].clientX; s.y0 = e.touches[0].clientY;
    };
    const move = (e: TouchEvent) => {
      if (!s.armed) return;
      const dx = e.touches[0].clientX - s.x0, dy = e.touches[0].clientY - s.y0;
      if (!s.on) {
        if (dy < -4 || Math.abs(dx) > 12 && Math.abs(dx) > dy) { s.armed = false; return; }
        if (dy < 10) return;
        if (!atTop(e.target)) { s.armed = false; return; }
        s.on = true; setMoving(true);
      }
      if (e.cancelable) e.preventDefault(); // the page stays put while the marker comes down
      s.dist = Math.max(0, Math.min(MAX, (dy - 10) * 0.55));
      setPull(s.dist);
    };
    const end = () => {
      if (!s.on) { s.armed = false; return; }
      s.on = false; s.armed = false; setMoving(false);
      if (s.dist < TRIGGER) return setPull(0);
      busyRef.current = true; setBusy(true); setPull(TRIGGER);
      // long enough to see it worked, even when the answer is instant
      void Promise.allSettled([fn.current(), new Promise((r) => setTimeout(r, 650))]).then(() => {
        busyRef.current = false; setBusy(false); setPull(0);
      });
    };
    el.addEventListener("touchstart", start, { passive: true });
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", end);
    return () => {
      el.removeEventListener("touchstart", start); el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", end); el.removeEventListener("touchcancel", end);
    };
  }, []);

  const ready = pull >= TRIGGER;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <div aria-hidden={!busy} role="status"
        className={cx("pointer-events-none absolute left-1/2 top-0 z-30 -ml-5 grid size-10 place-items-center rounded-full border border-line bg-card shadow-lg",
          !moving && "transition-[transform,opacity] duration-200")}
        style={{ transform: `translateY(${pull - 48}px)`, opacity: Math.min(1, pull / 24) }}>
{busy ? <Cog size={22} /> : <RefreshCw size={18} className={cx(busy && "spin", ready || busy ? "text-accent" : "text-ink-muted")}
          style={busy ? undefined : { transform: `rotate(${pull * 4}deg)` }} />}
        {busy && <span className="sr-only">Refreshing…</span>}
      </div>
      <main ref={main} className={className}>{children}</main>
    </div>
  );
}
