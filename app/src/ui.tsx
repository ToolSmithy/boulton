// Small shared building blocks: sheets, buttons, toasts, avatars.

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ImgHTMLAttributes, type ReactNode } from "react";
import { LayoutGrid, X } from "lucide-react";
import { Cog } from "./toolsmithy/Spinner.tsx";
import { ago } from "@shared";
import { useApiSrc } from "./api.ts";

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");

/** A wait: the family cog (TSMR 3c). `big` = a whole page waiting, cog over the words. */
export function Spinner({ label, className, big }: { label?: string; className?: string; big?: boolean }) {
  return (
    <div className={cx("flex items-center justify-center text-ink-muted", big ? "flex-col gap-3" : "gap-2", className)} role="status">
      <Cog size={big ? 72 : 22} />
      {label && <span className="text-sm">{label}</span>}
    </div>
  );
}

// ---------- toasts ----------

type Toast = { id: number; text: string; kind: "error" | "ok" };
const ToastCtx = createContext<(text: string, kind?: Toast["kind"]) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastHost({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, kind: Toast["kind"] = "error") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 6000 : 2500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-20 z-[70] flex flex-col items-center gap-2 px-4 md:bottom-6">
        {toasts.map((t) => (
          <div key={t.id}
            className={cx("sheet-in pointer-events-auto flex max-w-md items-start gap-3 rounded-xl px-4 py-3 text-sm text-white shadow-lg",
              t.kind === "error" ? "bg-danger" : "bg-ink")}>
            <span>{t.text}</span>
            <button aria-label="Dismiss" onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))}><X size={16} /></button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/** Runs a server call, shows its plain-words error as a toast, and reports whether it is still running. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    try {
      return await fn();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Something went wrong.");
      return undefined;
    } finally {
      setBusy(false);
    }
  }, [toast]);
  return { run, busy };
}

// ---------- buttons ----------

export function Button({ children, onClick, kind = "plain", busy, disabled, className, type = "button", title }: {
  children: ReactNode; onClick?: () => void; kind?: "primary" | "plain" | "danger" | "ghost";
  busy?: boolean; disabled?: boolean; className?: string; type?: "button" | "submit"; title?: string;
}) {
  const styles = {
    primary: "bg-accent text-white hover:bg-accent-dark",
    plain: "bg-card border border-line hover:bg-shell",
    danger: "bg-danger text-white hover:opacity-90",
    ghost: "hover:bg-line/50 text-ink-muted",
  }[kind];
  return (
    <button type={type} title={title} onClick={onClick} disabled={disabled || busy}
      className={cx("inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-3.5 text-sm font-medium transition-colors disabled:opacity-50", styles, className)}>
      {busy && <Cog size={18} />}
      {children}
    </button>
  );
}

/** Destructive actions take two clicks: the first arms the button, the second does it. */
export function ConfirmButton({ children, confirm, onConfirm, busy, className }: {
  children: ReactNode; confirm: string; onConfirm: () => void; busy?: boolean; className?: string;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  return armed
    ? <Button kind="danger" busy={busy} className={className} onClick={() => { setArmed(false); onConfirm(); }}>{confirm}</Button>
    : <Button kind="plain" busy={busy} className={cx("text-danger", className)} onClick={() => setArmed(true)}>{children}</Button>;
}

// ---------- sheets ----------

/** A panel over the page: slides up from the bottom on a phone, sits centred
 *  on a bigger screen. "side" = full-screen on a phone, a right-hand panel on desktop. */
export function Sheet({ title, onClose, children, side, wide }: {
  title?: ReactNode; onClose: () => void; children: ReactNode; side?: boolean; wide?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [onClose]);
  return (
    <div className={cx("fixed inset-0 z-50 flex bg-black/50", side ? "justify-end" : "items-end justify-center md:items-center")}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} role="dialog" aria-modal="true"
        className={cx("flex flex-col bg-card shadow-2xl",
          side ? "side-in h-full w-full md:w-[520px] md:border-l md:border-line"
               : cx("sheet-in max-h-[90dvh] w-full rounded-t-2xl md:rounded-2xl", wide ? "md:max-w-2xl" : "md:max-w-md"))}>
        <div className={cx("flex shrink-0 items-center gap-2 border-b border-line px-4 py-3", side && "safe-t")}>
          <div className="min-w-0 flex-1 truncate text-base font-semibold">{title}</div>
          <button aria-label="Close" onClick={onClose} className="grid size-9 place-items-center rounded-full hover:bg-line/50"><X size={18} /></button>
        </div>
        <div className="safe-b min-h-0 flex-1 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}

/** A small panel pinned beside something on screen — the desktop version of a picker. */
export function Popover({ anchor, onClose, children, width = 230, align = "centre" }: { anchor: DOMRect; onClose: () => void; children: ReactNode; width?: number;
  /** "left" lines its left edge up with the anchor's, like a dropdown */
  align?: "centre" | "left" }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: -9999, top: 0 });
  useLayoutEffect(() => {
    const h = ref.current?.offsetHeight ?? 0;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, align === "left" ? anchor.left : anchor.left + anchor.width / 2 - width / 2));
    const below = anchor.bottom + 4;
    setPos({ left, top: below + h > window.innerHeight - 8 ? Math.max(8, anchor.top - h - 4) : below });
  }, [anchor, width, align]);
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} role="dialog" className="absolute max-h-[70vh] overflow-y-auto rounded-xl border border-line bg-card p-2 shadow-2xl"
        style={{ left: pos.left, top: pos.top, width }}>{children}</div>
    </div>
  );
}

/** True on screens wide enough for the table view. */
export const isWide = () => window.matchMedia("(min-width: 768px)").matches;

/** Follows a CSS media query live, e.g. useMedia("(min-width: 768px)"). */
export function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const sync = () => setOn(m.matches);
    sync();
    m.addEventListener("change", sync);
    return () => m.removeEventListener("change", sync);
  }, [query]);
  return on;
}

// ---------- people ----------

const AVATAR_COLORS = ["#579bfc", "#a25ddc", "#00c875", "#fdab3d", "#e2445c", "#037f4c", "#ff642e", "#7f5347"];

export function Avatar({ name, picture, size = 28 }: { name: string; picture?: string | null; size?: number }) {
  const initials = name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase() || "?";
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  if (picture) {
    return <img src={picture} alt={name} title={name} referrerPolicy="no-referrer" className="shrink-0 rounded-full object-cover" style={{ width: size, height: size }} />;
  }
  return (
    <span title={name} className="grid shrink-0 place-items-center rounded-full font-semibold text-white"
      style={{ width: size, height: size, fontSize: size * 0.4, backgroundColor: AVATAR_COLORS[h % AVATAR_COLORS.length] }}>
      {initials}
    </span>
  );
}

/** A team's icon: its picture, or its emoji on a colour, or (neither chosen) its initials. */
/** A picture the engine keeps (an update's file, a team's icon). */
export function ApiImg({ src, ...rest }: ImgHTMLAttributes<HTMLImageElement> & { src: string }) {
  return <img {...rest} src={useApiSrc(src)} />;
}

export function TeamIcon({ team, size = 28 }: { team: { name: string; icon?: { emoji: string | null; color: string | null; image: string | null } | null }; size?: number }) {
  const radius = Math.round(size * 0.28);
  if (team.icon?.image) {
    return <ApiImg src={team.icon.image} alt="" title={team.name} draggable={false} className="shrink-0 object-cover" style={{ width: size, height: size, borderRadius: radius }} />;
  }
  if (team.icon?.emoji) {
    return (
      <span title={team.name} className="grid shrink-0 select-none place-items-center overflow-hidden leading-none"
        style={{ width: size, height: size, borderRadius: radius, fontSize: size * 0.56, backgroundColor: team.icon.color ?? "#579bfc" }}>
        {team.icon.emoji}
      </span>
    );
  }
  return <Avatar name={team.name} size={size} />;
}

/** A board's icon: the emoji chosen for it, or the plain board symbol. */
export function BoardIcon({ icon, size = 16, className }: { icon?: string | null; size?: number; className?: string }) {
  return icon
    ? <span aria-hidden className={cx("inline-grid shrink-0 select-none place-items-center leading-none", className)} style={{ width: size * 1.25, height: size * 1.25, fontSize: size }}>{icon}</span>
    : <span aria-hidden className={cx("inline-grid shrink-0 place-items-center text-ink-muted", className)} style={{ width: size * 1.25, height: size * 1.25 }}><LayoutGrid size={size} /></span>;
}

// ---------- times ----------

/** The whole date, time and time zone, in the reader's own format. */
export function fullDate(d: Date | string): string {
  return new Date(d).toLocaleString(undefined, { dateStyle: "full", timeStyle: "long" });
}

/** A date-and-time written out as text ("2026-03-01 14:05:09 UTC"), as imported
 *  "last updated" columns hold them. Null for anything else. */
export function parseStamp(v: unknown): Date | null {
  if (typeof v !== "string") return null;
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s?(UTC|GMT|Z|[+-]\d{2}:?\d{2})?$/.exec(v.trim());
  if (!m) return null;
  // no zone written = UTC, which is how imported columns keep their times
  const zone = !m[3] || /^(UTC|GMT|Z)$/.test(m[3]) ? "Z" : m[3];
  const d = new Date(`${m[1]}T${m[2]}${zone}`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "3 days, 4 hours ago". Hover (desktop) shows the whole date, time and time
 *  zone; `full` writes it out beside it, for the detail view. */
export function Ago({ at, full, className }: { at: Date | string; full?: boolean; className?: string }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 60000); return () => clearInterval(t); }, []);
  const d = new Date(at);
  return (
    <time dateTime={d.toISOString()} title={fullDate(d)} className={className}>
      {ago(d)}{full && <span className="block text-xs text-ink-muted">{fullDate(d)}</span>}
    </time>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-ink-muted">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-ink-muted">{hint}</span>}
    </label>
  );
}

export const inputCls = "w-full rounded-lg border border-line bg-card px-3 py-2 outline-none focus:border-accent";

/** White or dark text, whichever reads better on the given colour. */
export function inkOn(hex: string): string {
  const n = parseInt(hex.replace("#", ""), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.45 ? "#23262f" : "#ffffff";
}

export function Swatches({ value, onPick, colors }: { value: string; onPick: (c: string) => void; colors: string[] }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {colors.map((c) => (
        <button key={c} aria-label={`Colour ${c}`} onClick={() => onPick(c)}
          className={cx("size-7 rounded-md", value === c && "ring-2 ring-ink ring-offset-2 ring-offset-card")} style={{ backgroundColor: c }} />
      ))}
    </div>
  );
}
