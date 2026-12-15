/* ToolSmithy update dock — KIT FILE, identical in every app.
   Source of truth: `ToolSmithy Master Reference\kit\Updates.tsx`.
   Never edit the copy inside an app; change it in the master kit and
   run `python sync-kit.py` there (TSMR §3b).

   Bottom right of every app: the ToolSmithy anvil on a small tab.
     up to date   grey gear with a green tick; the tab peeks and rises
                  on hover
     new version  orange gear with a white "!"; the tab stays up
     ignored      grey gear with a quiet arrow; the tab peeks again
   Clicking always opens the versions panel: the ToolSmithy logo, the
   new version (when there is one) with what changed and a one-button
   update or Ignore, this app's version history, and a link to more
   ToolSmithy apps.                                                    */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import wordmarkForDark from "./toolsmithy-wordmark-dark.png";
import wordmarkForLight from "./toolsmithy-wordmark-light.png";

/** Where "More apps and info" goes. Becomes https://toolsmithy.app
 *  once that site exists. */
export const WEBSITE_URL = "https://github.com/ToolSmithy";

/** A newer version the app has found. `install` downloads, installs
 *  and restarts; it reports progress as 0..1 when it can. */
export type UpdateOffer = {
  version: string;
  /** what changed, in changelog style; when missing, the matching
   *  entry of `changelog` is used if there is one */
  notes?: string;
  install: (onProgress?: (frac: number) => void) => Promise<void>;
};

export type ChangelogEntry = { version: string; when: string; body: string };

/** Split a CHANGELOG.md into its `## ` entries, newest first as
 *  written. "## V1.5 — 2026-12-13" → version "V1.5", when "2026-12-13". */
export function parseChangelog(md: string): ChangelogEntry[] {
  const out: ChangelogEntry[] = [];
  const parts = md.replace(/\r\n/g, "\n").split(/^## +/m).slice(1);
  for (const part of parts) {
    const nl = part.indexOf("\n");
    const head = (nl < 0 ? part : part.slice(0, nl)).trim();
    const body = nl < 0 ? "" : part.slice(nl + 1).trim();
    const m = /^(\S+)\s*(?:[—–-]\s*|\()?(.*?)\)?$/.exec(head);
    out.push({
      version: m ? m[1] : head,
      when: m ? m[2].trim() : "",
      body,
    });
  }
  return out;
}

/* ---------- tiny changelog renderer ---------- */

function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((bit, i) => {
    if (bit.startsWith("**")) {
      return <strong key={i} className="font-semibold text-ink">
        {bit.slice(2, -2)}</strong>;
    }
    if (bit.startsWith("`")) return <code key={i}>{bit.slice(1, -1)}</code>;
    return bit;
  });
}

/** Changelog text → headings and bullet lists (bold and code only). */
export function Notes({ text }: { text: string }) {
  const blocks = useMemo(() => {
    const out: { kind: "h" | "li" | "p"; text: string }[] = [];
    for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
      const line = raw.trimEnd();
      const last = out[out.length - 1];
      if (!line.trim()) { out.push({ kind: "p", text: "" }); continue; }
      const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
      if (bullet) out.push({ kind: "li", text: bullet[1] });
      else if (/^\*\*[^*]+\*\*:?$/.test(line.trim())) {
        out.push({ kind: "h", text: line.trim().replace(/\*\*|:$/g, "") });
      } else if (/^#+\s/.test(line)) {
        out.push({ kind: "h", text: line.replace(/^#+\s*/, "") });
      } else if (last && last.text && last.kind !== "h") {
        last.text += " " + line.trim();
      } else out.push({ kind: "p", text: line.trim() });
    }
    return out.filter((b) => b.text);
  }, [text]);
  return (
    <div className="space-y-1 text-[13px] leading-snug text-ink-muted">
      {blocks.map((b, i) => b.kind === "h" ? (
        <div key={i} className="pt-1.5 text-[11px] font-bold uppercase
          tracking-wider text-ink">{b.text}</div>
      ) : b.kind === "li" ? (
        <div key={i} className="flex gap-2">
          <span className="mt-[7px] size-1 flex-none rounded-full
            bg-current opacity-60" />
          <span className="min-w-0">{inline(b.text)}</span>
        </div>
      ) : <p key={i}>{inline(b.text)}</p>)}
    </div>
  );
}

/* ---------- the mark ---------- */

const GEAR = (() => {
  const cx = 338, cy = 165, ro = 132, rr = 100, teeth = 8;
  const pt = (r: number, a: number) =>
    `${(cx + r * Math.cos(a)).toFixed(1)} ${(cy + r * Math.sin(a)).toFixed(1)}`;
  let d = "";
  for (let i = 0; i < teeth; i++) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / teeth;
    d += `${i ? "L" : "M"}${pt(rr, a - 0.3)} L${pt(ro, a - 0.17)} ` +
      `L${pt(ro, a + 0.17)} L${pt(rr, a + 0.3)} `;
  }
  return d + "Z";
})();

const ANVIL = "M190 318H597Q612 318 612 333V422Q612 437 597 437H548" +
  "Q490 437 482 492V540Q482 548 492 549L538 552Q550 553 553 565" +
  "L570 622Q573 640 556 640H132Q115 640 118 622L135 565Q138 553 150 552" +
  "L198 549Q208 548 208 540V492Q204 452 150 440Q80 425 30 372" +
  "Q18 356 40 352Q130 346 190 318Z";

export type DockState = "current" | "update" | "ignored";

/** The ToolSmithy anvil and gear, drawn for one of the three states. */
export function DockMark({ state, size = 44 }: {
  state: DockState; size?: number;
}) {
  const hot = state === "update";
  const id = `tsd-${state}`;
  return (
    <svg viewBox="0 0 680 680" width={size} height={size} aria-hidden>
      <defs>
        <linearGradient id={`${id}-g`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#a8263a" />
          <stop offset="0.5" stopColor="#ff6a2a" />
          <stop offset="1" stopColor="#ff9d2a" />
        </linearGradient>
        <linearGradient id={`${id}-a`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={hot ? "#72768a" : "#8f929b"} />
          <stop offset="1" stopColor={hot ? "#3a3c4a" : "#55585f"} />
        </linearGradient>
      </defs>
      <path d={ANVIL} fill={`url(#${id}-a)`} />
      <path d={GEAR} fill={hot ? `url(#${id}-g)` : "#8b8f9a"}
        stroke={hot ? `url(#${id}-g)` : "#8b8f9a"} strokeWidth="16"
        strokeLinejoin="round" />
      {state === "current" && (
        <path d="M262 168 L318 222 L428 106" fill="none" stroke="#3fd24c"
          strokeWidth="46" strokeLinecap="round" strokeLinejoin="round" />
      )}
      {state === "update" && (
        <>
          <path d="M338 92 V182" stroke="#fff" strokeWidth="40"
            strokeLinecap="round" />
          <circle cx="338" cy="236" r="22" fill="#fff" />
        </>
      )}
      {state === "ignored" && (
        <path d="M338 232 V104 M282 158 L338 102 L394 158" fill="none"
          stroke="#e9ebf0" strokeOpacity="0.85" strokeWidth="30"
          strokeLinecap="round" strokeLinejoin="round" />
      )}
    </svg>
  );
}

/* ---------- the dock ---------- */

const OPEN_EVENT = "toolsmithy:openUpdateDock";

/** Open the versions panel from anywhere in the app (for example
 *  from a "new version" notice under the bell). */
export function openUpdateDock() {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

const ignoreKey = (app: string) => `toolsmithy:ignoredUpdate:${app}`;

function readIgnored(app: string): string {
  try { return localStorage.getItem(ignoreKey(app)) ?? ""; }
  catch { return ""; }
}

/** For looking at the states without a real release: in the browser
 *  console run  localStorage.setItem("toolsmithy:demoUpdate", "1")
 *  and reload (removeItem to stop). */
function demoOffer(): UpdateOffer | null {
  try {
    if (localStorage.getItem("toolsmithy:demoUpdate") !== "1") return null;
  } catch { return null; }
  return {
    version: "V99.0",
    notes: "**New**\n- **A sample feature**: this is a demonstration " +
      "entry, shown so the update panel can be looked at.\n\n" +
      "**Fixes**\n- A sample fix, described in one plain line.",
    install: (onProgress) => new Promise((_, reject) => {
      let f = 0;
      const t = setInterval(() => {
        f += 0.08;
        onProgress?.(Math.min(f, 1));
        if (f >= 1) {
          clearInterval(t);
          reject(new Error("demonstration only"));
        }
      }, 120);
    }),
  };
}

/** True inside an installed (downloaded) app; false in a browser tab. */
function installed(): boolean {
  try {
    return "__TAURI_INTERNALS__" in window || "__TAURI__" in window;
  } catch { return false; }
}

type DockProps = Parameters<typeof Dock>[0];

/** The dock belongs to the downloaded apps only. In a browser (an
 *  online version, or a dev preview) it draws nothing: a web page
 *  updates by reloading. The demo switch below still shows it, so the
 *  states can be looked at in a preview. */
export function UpdateDock(props: DockProps) {
  const [show] = useState(() => installed() || demoOffer() !== null);
  return show ? <Dock {...props} /> : null;
}

function Dock({ app, version, changelog, update, onOpenUrl }: {
  /** the app's name as shown to people, e.g. "Priestley" */
  app: string;
  /** the running version, e.g. "V1.5" */
  version: string;
  /** the app's CHANGELOG.md text (import it with `?raw`) */
  changelog?: string;
  /** a newer version, when the app has found one */
  update?: UpdateOffer | null;
  /** open a web link in the system browser */
  onOpenUrl: (url: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [ignored, setIgnored] = useState(() => readIgnored(app));
  const [busy, setBusy] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [demo] = useState(demoOffer);
  const wrap = useRef<HTMLDivElement>(null);

  const offer = update ?? demo;
  // Work-in-progress ("-dev") entries are only shown to someone
  // running a work-in-progress build.
  const entries = useMemo(() => {
    const all = changelog ? parseChangelog(changelog) : [];
    return /-dev\b/i.test(version) ? all
      : all.filter((e) => !/-dev\b/i.test(e.version));
  }, [changelog, version]);

  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(OPEN_EVENT, show);
    return () => window.removeEventListener(OPEN_EVENT, show);
  }, []);
  const state: DockState = !offer ? "current"
    : ignored === offer.version && busy === null ? "ignored" : "update";

  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", down);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("keydown", key);
    };
  }, [open]);

  const ignore = () => {
    if (!offer) return;
    try { localStorage.setItem(ignoreKey(app), offer.version); }
    catch { /* private mode: ignored for this session only */ }
    setIgnored(offer.version);
    setOpen(false);
  };

  const install = async () => {
    if (!offer || busy !== null) return;
    setFailed(false);
    setBusy(0);
    try {
      await offer.install((f) => setBusy(f));
    } catch {
      setFailed(true);
    }
    setBusy(null);
  };

  const offerNotes = offer
    ? offer.notes
      ?? entries.find((e) => e.version === offer.version)?.body ?? ""
    : "";
  const label = state === "update"
    ? `${app} ${offer?.version} is available`
    : state === "ignored"
      ? `${app} ${version} (a newer version is available)`
      : `${app} ${version} is up to date`;
  const raised = open || state === "update";

  return (
    <div ref={wrap} className="font-sans">
      {open && (
        <div role="dialog" aria-label={`${app} versions`}
          className="fixed bottom-[70px] right-3 z-50 flex
            max-h-[min(640px,calc(100vh-140px))]
            w-[380px] max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden
            rounded-2xl border border-line bg-card text-ink shadow-2xl">
          <div className="flex items-center justify-between gap-3
            border-b border-line px-4 py-3">
            <img src={wordmarkForLight} alt="ToolSmithy"
              className="h-7 w-auto dark:hidden" />
            <img src={wordmarkForDark} alt="ToolSmithy"
              className="hidden h-7 w-auto dark:block" />
            <button onClick={() => setOpen(false)} title="Close"
              className="flex size-8 flex-none items-center justify-center
                rounded-full text-ink-muted hover:bg-line/50
                hover:text-ink">
              <X size={16} />
            </button>
          </div>

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
            {offer && (
              <div className="rounded-xl border border-[#ff6a2a]/50
                bg-[#ff6a2a]/10 p-3">
                <div className="flex items-baseline justify-between gap-2">
                  <div className="text-sm font-bold">
                    {app} {offer.version}
                  </div>
                  <div className="text-[11px] font-semibold uppercase
                    tracking-wider text-[#e2591c] dark:text-[#ff8b4d]">
                    New version
                  </div>
                </div>
                {offerNotes && (
                  <div className="mt-2 max-h-52 overflow-y-auto pr-1">
                    <Notes text={offerNotes} />
                  </div>
                )}
                {busy !== null ? (
                  <div className="mt-3">
                    <div className="h-1.5 overflow-hidden rounded-full
                      bg-line">
                      <div className="h-full rounded-full bg-[#ff6a2a]
                        transition-[width]"
                        style={{ width: `${Math.round(busy * 100)}%` }} />
                    </div>
                    <div className="mt-1.5 text-xs text-ink-muted">
                      {busy >= 1
                        ? "Installing. The app will restart."
                        : `Downloading… ${Math.round(busy * 100)}%`}
                    </div>
                  </div>
                ) : (
                  <div className="mt-3 flex items-center gap-2">
                    <button onClick={() => void install()}
                      className="rounded-lg bg-[#f3601c] px-3.5 py-2
                        text-sm font-semibold text-white
                        hover:bg-[#d94f10]">
                      Update now
                    </button>
                    {state === "ignored" ? (
                      <span className="text-xs text-ink-muted">
                        Ignored for now
                      </span>
                    ) : (
                      <button onClick={ignore}
                        className="rounded-lg px-3 py-2 text-sm
                          font-medium text-ink-muted hover:bg-line/50
                          hover:text-ink">
                        Ignore
                      </button>
                    )}
                  </div>
                )}
                {failed && (
                  <div className="mt-2 text-xs text-danger">
                    The update didn't finish. Nothing was changed; try
                    again.
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center gap-2.5">
              <DockMark state={offer ? "ignored" : "current"} size={30} />
              <div className="min-w-0">
                <div className="text-sm font-semibold">
                  {app} {version}
                </div>
                <div className="text-xs text-ink-muted">
                  {offer ? "The version you're using"
                    : "You're up to date"}
                </div>
              </div>
            </div>

            {entries.length > 0 && (
              <div>
                <div className="mb-1 text-[11px] font-bold uppercase
                  tracking-wider text-ink-muted">Version history</div>
                <div className="divide-y divide-line rounded-xl border
                  border-line">
                  {entries.map((e, i) => (
                    <details key={i} open={i === 0 && !offer}
                      className="group px-3 py-2">
                      <summary className="flex cursor-pointer list-none
                        items-baseline justify-between gap-2 text-sm
                        [&::-webkit-details-marker]:hidden">
                        <span className="font-semibold">{e.version}</span>
                        <span className="truncate text-xs text-ink-muted">
                          {e.when}
                        </span>
                      </summary>
                      <div className="pb-1 pt-1.5"><Notes text={e.body} /></div>
                    </details>
                  ))}
                </div>
              </div>
            )}
          </div>

          <button onClick={() => onOpenUrl(WEBSITE_URL)}
            className="flex items-center justify-between gap-2 border-t
              border-line px-4 py-3 text-left text-sm hover:bg-line/30">
            <span>
              <span className="font-semibold">More ToolSmithy apps</span>
              <span className="block text-xs text-ink-muted">
                Free, useful tools. See the rest and what's new.
              </span>
            </span>
            <span aria-hidden className="text-ink-muted">→</span>
          </button>
        </div>
      )}

      <button onClick={() => setOpen((o) => !o)} title={label}
        aria-label={label} aria-expanded={open}
        className={`fixed bottom-0 right-3 z-50 flex h-[62px] w-[58px]
          justify-center rounded-t-2xl border border-b-0 border-line
          bg-card pt-1.5 shadow-lg transition-[translate] duration-200
          ease-out ${raised ? "translate-y-0"
            : "translate-y-[32px] hover:translate-y-0 "
              + "focus-visible:translate-y-0"}`}>
        <DockMark state={state} />
      </button>
    </div>
  );
}
