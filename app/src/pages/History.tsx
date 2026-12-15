// History: everything a person has done, in every team, in the order it was
// done. The timer on the right is "now": pull it down past actions to take
// them all back (newest first, so nothing is left hanging), push it up again
// to redo them. One action can also be taken back on its own when nothing
// later builds on it; the server checks, and each row says what holds it.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Clock, History as HistoryIcon, Lock, Redo2, Rows2, Rows3, Undo2 } from "lucide-react";
import type { HistoryDetail, HistoryEntry, HistoryLine, HistoryLink, Workspace } from "@shared";
import { api, navigate } from "../api.ts";
import { Ago, BoardIcon, Button, cx, fullDate, Sheet, Spinner, TeamIcon, useAction, useToast } from "../ui.tsx";

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const HIDDEN = "boulton:historyHidden";
type Page = { entries: HistoryEntry[]; more: boolean };
type Ran = { done: number; stopped: string | null };

/** "Status: Filming → Done" */
function lineText(l: HistoryLine) {
  if (l.from === null) return `${l.what}: ${l.to ?? "empty"}`;
  return `${l.what}: ${l.from} → ${l.to ?? "empty"}`;
}
const isColour = (v: string | null) => !!v && /^#[0-9a-f]{3,8}$/i.test(v);
function Value({ v }: { v: string | null }) {
  if (v === null) return <span className="italic text-ink-muted">empty</span>;
  if (isColour(v)) return <span className="inline-flex items-center gap-1.5"><span className="size-3.5 rounded-full border border-line" style={{ background: v }} />{v}</span>;
  return <span className="break-words">{v}</span>;
}

export function HistoryPage({ teams, reloadWs }: { teams: Workspace[]; reloadWs: () => Promise<void> }) {
  const toast = useToast();
  const [list, setList] = useState<HistoryEntry[] | null>(null);
  const [more, setMore] = useState(false);
  const [hidden, setHidden] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(HIDDEN) ?? "[]") as string[]; } catch { return []; } });
  const [open, setOpen] = useState<string | null>(null);
  /** one line per action: icons and title only */
  const [short, setShort] = useState(() => localStorage.getItem("boulton:historyShort") === "1");
  const { run, busy } = useAction();
  const shown = teams.filter((t) => !hidden.includes(t.id));
  const query = teams.some((t) => hidden.includes(t.id)) ? `teams=${shown.map((t) => t.id).join(",")}` : "";
  const size = useRef(60);

  const load = useCallback(async (older = false) => {
    if (older) size.current += 60;
    const get = (before?: number) => api<Page>("GET", `/api/history?${[query, before ? `before=${before}` : ""].filter(Boolean).join("&")}`);
    let r = await get().catch(() => null);
    if (!r) return;
    let entries = r.entries;
    while (r.more && entries.length < size.current) {
      r = await get(entries[entries.length - 1].seq).catch(() => null);
      if (!r) break;
      entries = [...entries, ...r.entries];
    }
    setList(entries); setMore(!!r?.more);
  }, [query]);
  useEffect(() => { setList(null); size.current = 60; void load(); }, [load]);
  const flipTeam = (id: string) => setHidden((h) => {
    const next = h.includes(id) ? h.filter((x) => x !== id) : [...h, id];
    localStorage.setItem(HIDDEN, JSON.stringify(next));
    return next;
  });

  const after = async () => { await Promise.all([load(), reloadWs()]); };
  /** take back or redo a run of actions, in the order given */
  const go = (ids: string[], way: "undo" | "redo") => void run(async () => {
    try {
      const r = await api<Ran>("POST", "/api/history/run", { ids, way });
      const did = `${way === "undo" ? "Undid" : "Redid"} ${r.done} ${r.done === 1 ? "action" : "actions"}.`;
      if (r.stopped) toast(`${r.done ? did + " " : ""}${r.stopped}`);
      else toast(did, "ok");
    } finally { await after(); }
  });
  /** why an action can't go on its own right now */
  const held = (e: HistoryEntry) => {
    if (!e.blockedBy) return null;
    const b = e.blockedBy;
    return `“${cap(b.label)}”${b.mine ? "" : ` (by ${b.byName})`} came after it and builds on it${hidden.includes(b.workspaceId) ? ", in a team that is switched off above" : ""}.`;
  };

  // ----- the timer -----
  const rows = useRef<(HTMLLIElement | null)[]>([]);
  const box = useRef<HTMLOListElement>(null);
  /** where the line between row i-1 and row i is, for i = 0..n */
  const [ys, setYs] = useState<number[]>([]);
  /** while the timer is held: the line it is on */
  const [drag, setDrag] = useState<number | null>(null);
  const n = list?.length ?? 0;
  const firstLive = list ? list.findIndex((e) => !e.undone) : 0;
  /** "now": under the run of undone actions at the top */
  const now = firstLive === -1 ? n : firstLive;
  const measure = useCallback(() => {
    const els = rows.current.slice(0, n);
    if (!els.length || els.some((el) => !el)) { setYs((was) => (was.length ? [] : was)); return; }
    const next = els.map((el) => el!.offsetTop - 3);
    const last = els[els.length - 1]!;
    next.push(last.offsetTop + last.offsetHeight + 3);
    setYs((was) => (was.length === next.length && was.every((v, i) => v === next[i]) ? was : next));
  }, [n]);
  useLayoutEffect(() => { measure(); });
  useEffect(() => { window.addEventListener("resize", measure); return () => window.removeEventListener("resize", measure); }, [measure]);

  const hold = useRef<{ y: number; timer: number } | null>(null);
  const lineAt = (clientY: number) => {
    const top = box.current?.getBoundingClientRect().top ?? 0;
    const y = clientY - top;
    let best = 0;
    ys.forEach((v, i) => { if (Math.abs(v - y) < Math.abs(ys[best] - y)) best = i; });
    return best;
  };
  const grab = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (busy || !list) return;
    e.preventDefault();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* fine without */ }
    let scroller: HTMLElement | null = box.current;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    // near the top or bottom edge, the page scrolls on under the finger
    const timer = window.setInterval(() => {
      const h = hold.current;
      if (!h || !scroller) return;
      const r = scroller.getBoundingClientRect();
      const step = h.y > r.bottom - 90 ? 12 : h.y < r.top + 70 ? -12 : 0;
      if (step) { scroller.scrollTop += step; setDrag(lineAt(h.y)); }
    }, 30);
    hold.current = { y: e.clientY, timer };
    setDrag(now);
  };
  const move = (e: React.PointerEvent) => {
    if (!hold.current) return;
    hold.current.y = e.clientY;
    setDrag(lineAt(e.clientY));
  };
  const drop = (cancel = false) => {
    const h = hold.current;
    if (!h) return;
    clearInterval(h.timer);
    hold.current = null;
    const to = drag;
    setDrag(null);
    if (cancel || to === null || !list || to === now) return;
    // down: everything above the line that still stands, newest first. up: the undone ones the line passed, oldest first
    if (to > now) go(list.slice(0, to).filter((x) => !x.undone).map((x) => x.id), "undo");
    else go(list.slice(to, now).filter((x) => x.undone).map((x) => x.id).reverse(), "redo");
  };
  useEffect(() => () => { if (hold.current) clearInterval(hold.current.timer); }, []);
  const at = Math.min(drag ?? now, n);
  const moving = drag !== null && list ? (drag > now ? list.slice(0, drag).filter((x) => !x.undone).length : -list.slice(drag, now).length) : 0;

  return (
    <div className="mx-auto max-w-3xl p-3 md:p-6">
      <h1 className="mb-1 flex items-center gap-2 text-lg font-bold"><HistoryIcon size={18} /> History</h1>
      <p className="mb-3 text-sm text-ink-muted">
        Everything you have done, in every team, newest first. Pull the timer on the right down to take back everything up to that point, or push it up to redo.
        Tap an action for its details.
      </p>
      <div className="mb-3 flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap gap-1.5" role="group" aria-label="Teams to show">
          {teams.length > 1 && teams.map((t) => {
            const on = !hidden.includes(t.id);
            return (
              <button key={t.id} aria-pressed={on} onClick={() => flipTeam(t.id)} title={on ? `Hide ${t.name}` : `Show ${t.name}`}
                className={cx("flex h-8 max-w-full items-center gap-1.5 rounded-full border pl-1 pr-2.5 text-[13px] font-medium", on ? "border-accent bg-accent-soft" : "border-line text-ink-muted opacity-60")}>
                <TeamIcon team={t} size={22} /><span className="truncate">{t.name}</span>
              </button>
            );
          })}
        </div>
        <button aria-pressed={short} aria-label={short ? "Show the details of each action" : "Show one line for each action"} title={short ? "Show the details of each action" : "Show one line for each action"}
          onClick={() => { localStorage.setItem("boulton:historyShort", short ? "0" : "1"); setShort(!short); }}
          className={cx("grid size-9 shrink-0 place-items-center rounded-full hover:bg-line/50", short ? "text-accent" : "text-ink-muted")}>
          {short ? <Rows2 size={19} /> : <Rows3 size={19} />}
        </button>
      </div>
      {!list ? <Spinner label="Opening your history…" className="py-16" /> : list.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line p-8 text-center text-sm text-ink-muted">
          {shown.length === 0 ? "Every team is switched off. Switch one on above." : "Nothing yet. Adding, changing, moving and archiving things will show up here from now on."}
        </p>
      ) : (
        <div className="relative pr-11">
          <ol ref={box} className={cx("relative", short ? "space-y-1" : "space-y-1.5")}>
            {list.map((e, i) => {
              const gone = drag === null ? e.undone : i < drag ? true : i < now ? false : e.undone;
              const why = held(e);
              const team = teams.find((t) => t.id === e.workspaceId);
              return (
                <li key={e.id} ref={(el) => { rows.current[i] = el; }}
                  className={cx("flex items-stretch rounded-xl border border-line bg-card transition-opacity", gone && "opacity-50")}>
                  <button onClick={() => setOpen(e.id)} className="min-w-0 flex-1 px-2.5 py-1.5 text-left">
                    {/* row 1: whose it is, team then board. One-line view: the title sits here too */}
                    <span className="flex items-center gap-1.5">
                      {team ? <TeamIcon team={team} size={18} /> : <HistoryIcon size={14} className="shrink-0 text-ink-muted" />}
                      {e.boardId && <BoardIcon icon={e.boardIcon} size={13} />}
                      {short
                        ? <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{cap(e.label)}</span>
                        : <>
                          <span className="min-w-0 flex-1 truncate text-[11px] text-ink-muted">{[e.workspaceName, e.boardName].filter(Boolean).join(" › ")}</span>
                          <span className="shrink-0 text-[11px] text-ink-muted"><Ago at={e.createdAt} /></span>
                        </>}
                    </span>
                    {!short && <span className="mt-0.5 block truncate text-[13px] font-medium">{cap(e.label)}</span>}
                    {!short && (e.lines.length > 0 || e.undone || why) && (
                      <span className="block truncate text-[11px] text-ink-muted">
                        {[e.undone ? "Undone" : null, ...e.lines.map(lineText), why ? "Held by a later action" : null].filter(Boolean).join(" · ")}
                      </span>
                    )}
                  </button>
                  {e.blockedBy ? (
                    <button aria-label="Why this can't go on its own" title={why ?? ""} onClick={() => setOpen(e.id)} className="grid w-10 shrink-0 place-items-center text-ink-muted"><Lock size={15} /></button>
                  ) : e.undone ? (
                    <button disabled={busy} aria-label={`Redo: ${e.label}`} title="Do just this again" onClick={() => go([e.id], "redo")}
                      className={cx("grid w-10 shrink-0 place-items-center rounded-r-xl hover:bg-line/50", i < now ? "text-warn" : "text-danger")}><Redo2 size={17} /></button>
                  ) : (
                    <button disabled={busy} aria-label={`Undo: ${e.label}`} title="Take just this back" onClick={() => go([e.id], "undo")}
                      className="grid w-10 shrink-0 place-items-center rounded-r-xl text-ink-muted hover:bg-line/50 hover:text-ink"><Undo2 size={16} /></button>
                  )}
                </li>
              );
            })}
          </ol>
          {ys.length === n + 1 && (
            <div className="absolute bottom-0 right-0 top-0 w-9">
              <span className="absolute left-1/2 w-0.5 -translate-x-1/2 rounded bg-line" style={{ top: ys[0], height: ys[n] - ys[0] }} />
              <span className="absolute left-1/2 w-1 -translate-x-1/2 rounded bg-warn" style={{ top: ys[0], height: ys[at] - ys[0] }} />
              <button data-grip aria-label="The timer. Drag down to undo everything up to a point, up to redo" title="Drag down to undo up to a point, up to redo"
                onPointerDown={grab} onPointerMove={move} onPointerUp={() => drop()} onPointerCancel={() => drop(true)}
                className={cx("absolute left-1/2 grid size-9 -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none place-items-center rounded-full border-2 bg-card shadow-md active:cursor-grabbing",
                  drag !== null ? "border-warn text-warn" : "border-accent text-accent")}
                style={{ top: ys[at] }}>
                <Clock size={17} />
                {at > 0 && <ArrowUp size={11} className="absolute -top-3.5 text-ink-muted" />}
                {at < n && <ArrowDown size={11} className="absolute -bottom-3.5 text-ink-muted" />}
              </button>
              {drag !== null && moving !== 0 && (
                <span className="pointer-events-none absolute right-10 z-10 -translate-y-1/2 whitespace-nowrap rounded-full bg-ink px-2.5 py-1 text-xs font-semibold text-card shadow" style={{ top: ys[at] }}>
                  {moving > 0 ? `Undo ${moving}` : `Redo ${-moving}`}
                </span>
              )}
            </div>
          )}
        </div>
      )}
      {list && more && <div className="mt-3 text-center"><Button busy={busy} onClick={() => void run(() => load(true))}>Show older</Button></div>}
      {open && (
        <Details id={open} hidden={hidden} busy={busy} onClose={() => setOpen(null)} onOpen={setOpen}
          onGo={(ids, way) => { setOpen(null); go(ids, way); }} />
      )}
    </div>
  );
}

/** One action in full: when, exactly what changed, and the chain it belongs to. */
function Details({ id, hidden, busy, onClose, onOpen, onGo }: {
  id: string; hidden: string[]; busy: boolean; onClose: () => void; onOpen: (id: string) => void; onGo: (ids: string[], way: "undo" | "redo") => void;
}) {
  const [d, setD] = useState<HistoryDetail | null>(null);
  const toast = useToast();
  useEffect(() => {
    setD(null);
    api<HistoryDetail>("GET", `/api/history/${id}`).then(setD).catch((e) => { toast(e instanceof Error ? e.message : "That didn't open."); onClose(); });
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!d) return <Sheet title="Action" onClose={onClose}><Spinner label="Opening…" className="py-10" /></Sheet>;
  const e = d.entry;
  /** later actions that build on this one and still stand, oldest first */
  const standing = d.after.filter((x) => !x.undone);
  const others = standing.filter((x) => !x.mine), off = standing.filter((x) => hidden.includes(x.workspaceId));
  const one = standing.length === 1;
  const link = (x: HistoryLink) => (
    <li key={x.id} className="relative pl-5">
      <span className={cx("absolute left-[3px] top-1.5 size-2 rounded-full", x.undone ? "bg-line" : "bg-ink-muted")} />
      <button disabled={!x.mine} onClick={() => onOpen(x.id)} className={cx("block w-full text-left text-sm", x.mine && "hover:text-accent", x.undone && "text-ink-muted line-through")}>{cap(x.label)}</button>
      <span className="block text-xs text-ink-muted">{x.mine ? "You" : x.byName} · <Ago at={x.createdAt} />{x.undone && " · undone"}</span>
    </li>
  );
  return (
    <Sheet title="Action" onClose={onClose}>
      <div className="space-y-3 p-4 text-sm">
        <div>
          <p className="break-words text-base font-semibold">{cap(e.label)}</p>
          <p className="text-ink-muted">{fullDate(e.createdAt)}</p>
          <p className="text-ink-muted">
            {e.boardName ? <>On <button className="font-medium text-ink hover:text-accent hover:underline" onClick={() => { onClose(); navigate(`/b/${e.boardId}`); }}>{e.boardName}</button>, in </> : "In "}
            {e.workspaceName} · {e.undone ? "undone" : "in effect"}
          </p>
        </div>
        {e.lines.length > 0 && (
          <div className="rounded-xl border border-line">
            {e.lines.map((l, i) => (
              <div key={i} className="flex flex-wrap items-baseline gap-x-2 border-b border-line px-3 py-2 last:border-b-0">
                <span className="w-24 shrink-0 text-xs font-semibold uppercase tracking-wide text-ink-muted">{l.what}</span>
                <span className="min-w-0 flex-1">{l.from !== null && <><Value v={l.from} /> <span className="text-ink-muted">→</span> </>}<Value v={l.to} /></span>
              </div>
            ))}
          </div>
        )}
        {(d.before.length > 0 || d.after.length > 0) && (
          <div>
            <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink-muted">Its chain, oldest first</p>
            <ol className="relative space-y-2 before:absolute before:bottom-2 before:left-[6px] before:top-2 before:w-px before:bg-line">
              {d.before.map(link)}
              <li className="relative pl-5">
                <span className="absolute left-0 top-1 size-3.5 rounded-full border-2 border-card bg-accent" />
                <span className="block font-semibold">{cap(e.label)}</span>
                <span className="block text-xs text-ink-muted">This action</span>
              </li>
              {d.after.map(link)}
            </ol>
            <p className="mt-2 text-xs text-ink-muted">
              {d.before.length > 0 && "It builds on what is above it. "}
              {standing.length > 0
                ? `${one ? "The action" : `${standing.length} actions`} below it ${one ? "builds" : "build"} on it and still ${one ? "stands" : "stand"}, so ${one ? "that has" : "those have"} to go first.`
                : d.after.length > 0 ? "Nothing that builds on it still stands." : ""}
            </p>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          {e.undone
            ? <Button kind="primary" busy={busy} disabled={standing.length > 0} onClick={() => onGo([e.id], "redo")}><Redo2 size={15} /> Redo this</Button>
            : <Button kind="primary" busy={busy} disabled={standing.length > 0} onClick={() => onGo([e.id], "undo")}><Undo2 size={15} /> Undo this</Button>}
          {!e.undone && standing.length > 0 && others.length === 0 && off.length === 0 && (
            <Button busy={busy} onClick={() => onGo([...standing.map((x) => x.id).reverse(), e.id], "undo")}><Undo2 size={15} /> Undo it with the {standing.length} after it</Button>
          )}
        </div>
        {others.length > 0 && <p className="text-xs text-ink-muted">Someone else's action builds on this one. Only they can take theirs back.</p>}
        {others.length === 0 && off.length > 0 && <p className="text-xs text-ink-muted">Part of its chain is in a team that is switched off at the top of History. Switch that team on to undo it.</p>}
      </div>
    </Sheet>
  );
}
