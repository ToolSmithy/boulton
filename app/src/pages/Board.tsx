import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Pencil, Archive, ArrowLeft, ArrowRightLeft, ChevronDown, ChevronRight, ExternalLink, Lock, MessageCircle, MoreHorizontal, Plus, Rows2, Rows3, Settings2, Star, Zap, Clock } from "lucide-react";
import { SWATCHES, type ColumnType, type StatusLabel, type BoardDetail, type Column, type Group, type Item, type Member, type User, type Workspace } from "@shared";
import { api, ApiError, boardCache, navigate, onBoardChanged } from "../api.ts";
import type { WsDetail } from "../App.tsx";
import { Ago, Avatar, BoardIcon, Button, cx, Field, inkOn, inputCls, isWide, parseStamp, Popover, Sheet, Spinner, useAction, useMedia, useToast } from "../ui.tsx";
import { keep, useHistory, UndoBar } from "../undo.tsx";
import { ColourPicker } from "../ColourPicker.tsx";
import { ItemSheet } from "./ItemSheet.tsx";
import { BoardSettings, type SettingsTab } from "./BoardSettings.tsx";
import { ArchiveGroup } from "./DeleteDialogs.tsx";
import { Grip, reorder, startDrag, type Drop } from "../drag.tsx";

export function fmtDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
}

/** How one value looks, on a card or in the table. */
/** Rows drawn per group before "show more" — keeps very long boards quick. */
const PAGE = 100;

/** Table widths in px when nobody has dragged a column yet. */
const NAME_W = 320;
const DEFAULT_W: Record<Column["type"], number> = { status: 130, text: 180, date: 110, person: 120, number: 100, link: 90 };
const MIN_W = 60;

/** A text column called "Last updated…" is a clock, not something to type into. */
export const isStamp = (c: Column) => c.type === "text" && /^(last updated|created by$|created$)/i.test(c.name.trim());
/** A text column called "Created by" shows who made the item, and when. */
const isMade = (c: Column) => isStamp(c) && /^created/i.test(c.name.trim());
/** Who and when, for a "Last updated" or "Created by" cell. */
export function stampOf(c: Column, it: Item, members: Member[]): { at: Date; who: Member | null } | null {
  if (!isStamp(c)) return null;
  if (isMade(c)) return { at: new Date(it.createdAt), who: members.find((m) => m.id === it.createdBy) ?? null };
  const at = parseStamp(cellValue(c, it));
  if (!at) return null;
  // only a change made here has a known author; a time brought in from elsewhere has none
  const live = cellValue(c, it) === it.updatedAt;
  return { at, who: live ? members.find((m) => m.id === it.updatedBy) ?? null : null };
}
/** The picture of who did it (name on hover), then how long ago. */
export function StampView({ stamp, full }: { stamp: { at: Date; who: Member | null }; full?: boolean }) {
  return (
    <span className="flex w-full min-w-0 items-center gap-1.5 text-left">
      {stamp.who
        ? <span title={stamp.who.name} className="shrink-0"><Avatar name={stamp.who.name} picture={stamp.who.picture} size={20} /></span>
        : <span className="size-5 shrink-0" />}
      <Ago at={stamp.at} full={full} className={cx("min-w-0", !full && "truncate")} />
    </span>
  );
}
/** What a cell shows. A "Last updated" column keeps the time it was brought in
 *  with until the item changes here; from then on it is the time of the last change. */
export function cellValue(c: Column, it: Item): unknown {
  const v = it.values[c.id];
  if (!isStamp(c)) return v;
  if (isMade(c)) return it.createdAt;
  return Date.parse(it.updatedAt) - Date.parse(it.createdAt) > 120_000 || !parseStamp(v) ? it.updatedAt : v;
}
/** A value as a few plain words, for an item's one-line summary. */
function plain(c: Column, v: unknown, members: Member[]): string {
  if (c.type === "date") return `${c.name} ${fmtDate(String(v))}`;
  if (parseStamp(v)) return "";
  if (c.type === "person") return members.find((m) => m.id === v)?.name.split(" ")[0] ?? "";
  if (c.type === "number") return `${c.name} ${Number(v).toLocaleString()}`;
  return String(v);
}

export function CellView({ col, value, members, block, full }: {
  col: Column; value: unknown; members: Member[]; block?: boolean;
  /** the detail view: a time is written out in full beside "… ago" */
  full?: boolean;
}) {
  if (value === undefined || value === null || value === "") {
    return col.type === "status"
      ? <span className={cx("inline-block rounded-md border border-dashed border-line px-2 py-1 text-center text-xs text-ink-muted", block && "w-full")}>{block ? "—" : col.name}</span>
      : <span className="text-ink-muted">—</span>;
  }
  switch (col.type) {
    case "status": {
      const l = col.settings.labels?.find((x) => x.id === value);
      if (!l) return <span className="text-ink-muted">—</span>;
      return <span className={cx("inline-block truncate rounded-md px-2 py-1 text-center text-xs font-semibold", block && "w-full")} style={{ backgroundColor: l.color, color: inkOn(l.color) }}>{l.text}</span>;
    }
    case "date": return <span className="whitespace-nowrap">{fmtDate(String(value))}</span>;
    case "person": {
      const m = members.find((x) => x.id === value);
      return m ? <span className="inline-flex min-w-0 items-center gap-1.5"><Avatar name={m.name} picture={m.picture} size={20} /><span className="truncate">{m.name.split(" ")[0]}</span></span> : <span className="text-ink-muted">Someone who left</span>;
    }
    case "number": return <span className="tabular-nums">{Number(value).toLocaleString()}</span>;
    case "link": return (
      <a href={String(value)} target="_blank" rel="noreferrer noopener" onClick={(e) => e.stopPropagation()} className="inline-flex items-center gap-1 text-accent underline">
        Open <ExternalLink size={12} />
      </a>
    );
    default: {
      // a date and time kept as text (an imported "last updated" column): say how long ago
      const at = parseStamp(value);
      return at ? <Ago at={at} full={full} className={cx("min-w-0", !full && "truncate")} /> : <span className="min-w-0 truncate">{String(value)}</span>;
    }
  }
}

/** The editor for one value — a sheet with the right control for the column type. */
const TYPE_NAMES: Record<ColumnType, string> = { status: "Status", text: "Text", date: "Date", person: "Person", number: "Number", link: "Link" };

/** The "+" at the end of the table's headings: a new column, named and typed. */
function AddColumn({ boardId, anchor, statusFull, onClose, onAdded }: { boardId: string; anchor: DOMRect; /** the board already has its three status columns */ statusFull: boolean; onClose: () => void; onAdded: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [type, setType] = useState<ColumnType>("text");
  const { run, busy } = useAction();
  const types = (Object.keys(TYPE_NAMES) as ColumnType[]).filter((t) => !(t === "status" && statusFull));
  return (
    <Popover anchor={anchor} onClose={onClose} width={260}>
      <form className="space-y-2 p-1" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api("POST", `/api/boards/${boardId}/columns`, { name, type }); await onAdded(); onClose(); }); }}>
        <p className="text-sm font-semibold">New column</p>
        <input autoFocus className={inputCls} placeholder="Column name" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        <div className="grid grid-cols-3 gap-1">
          {types.map((t) => (
            <button key={t} type="button" onClick={() => setType(t)} aria-pressed={type === t}
              className={cx("h-8 rounded-md border text-[13px]", type === t ? "border-accent bg-accent-soft font-semibold text-accent-dark" : "border-line text-ink-muted hover:bg-line/50")}>{TYPE_NAMES[t]}</button>
          ))}
        </div>
        <p className="text-xs text-ink-muted">Name a text column "Created by" or "Last updated" and it fills itself in.</p>
        <Button type="submit" kind="primary" className="w-full" busy={busy} disabled={!name.trim()}><Plus size={15} /> Add column</Button>
      </form>
    </Popover>
  );
}

/** Moving an item to a board whose columns differ: one decision per value that has no obvious home. */
function MoveItem({ item, detail, to, members, onClose, onMoved }: { item: Item; detail: BoardDetail; to: { id: string; name: string }; members: Member[]; onClose: () => void; onMoved: () => Promise<void> }) {
  const [target, setTarget] = useState<BoardDetail | null>(null);
  const [map, setMap] = useState<Record<string, string>>({});
  const { run, busy } = useAction();
  const toast = useToast();
  const has = (c: Column) => !isStamp(c) && item.values[c.id] !== undefined && item.values[c.id] !== null && item.values[c.id] !== "";
  const rows = detail.columns.filter(has);
  const say = (c: Column) => {
    const v = item.values[c.id];
    if (c.type === "status") return c.settings.labels?.find((l) => l.id === v)?.text ?? "";
    if (c.type === "person") return members.find((m) => m.id === v)?.name ?? "Someone";
    if (c.type === "date") return fmtDate(String(v));
    return String(v);
  };
  const go = useCallback((choices: Record<string, string>) => run(async () => { await api("POST", `/api/items/${item.id}/move`, { boardId: to.id, map: choices }); await onMoved(); }), [run, item.id, to.id, onMoved]);
  useEffect(() => {
    let off = false;
    void (async () => {
      const t = await api<BoardDetail>("GET", `/api/boards/${to.id}`).catch((e) => { toast(e instanceof Error ? e.message : "Couldn't open that board."); onClose(); return null; });
      if (!t || off) return;
      const first: Record<string, string> = {};
      let clean = true;
      for (const c of rows) {
        const twin = t.columns.find((x) => !isStamp(x) && x.type === c.type && x.name.trim().toLowerCase() === c.name.trim().toLowerCase());
        const fits = twin && (c.type !== "status" || twin.settings.labels?.some((l) => l.text.trim().toLowerCase() === say(c).trim().toLowerCase()));
        first[c.id] = fits ? twin.id : "keep";
        if (!fits) clean = false;
      }
      // every value has a column of the same name and kind: nothing to decide
      if (clean) { await go(first); return; }
      setMap(first); setTarget(t);
    })();
    return () => { off = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [to.id]);
  if (!target) return <Sheet title={`Moving to ${to.name}`} onClose={onClose}><Spinner label="Looking at that board's columns…" className="py-10" /></Sheet>;
  const homes = (c: Column) => target.columns.filter((x) => !isStamp(x) && (x.type === c.type || x.type === "text"));
  return (
    <Sheet title={`Move "${item.name}" to ${to.name}`} onClose={onClose}>
      <div className="space-y-3 p-4">
        <p className="text-sm text-ink-muted">The two boards don't have the same columns. Choose where each of this item's values goes.</p>
        <div className="space-y-2">
          {rows.map((c) => {
            const dst = target.columns.find((x) => x.id === map[c.id]);
            const lost = dst?.type === "status" && c.type === "status" && !dst.settings.labels?.some((l) => l.text.trim().toLowerCase() === say(c).trim().toLowerCase());
            return (
              <div key={c.id} className="rounded-xl border border-line p-3">
                <p className="mb-1.5 flex min-w-0 items-baseline gap-2 text-sm"><b className="shrink-0">{c.name}</b><span className="min-w-0 truncate text-ink-muted">{say(c)}</span></p>
                <select className={inputCls} aria-label={`Where ${c.name} goes`} value={map[c.id]} onChange={(e) => setMap((m) => ({ ...m, [c.id]: e.target.value }))}>
                  {homes(c).map((x) => <option key={x.id} value={x.id}>Put it in "{x.name}"{x.type !== c.type ? " (as words)" : ""}</option>)}
                  <option value="keep">Keep it with the item as a note</option>
                  <option value="drop">Leave it behind</option>
                </select>
                {lost && <p className="mt-1 text-xs text-warn">"{dst.name}" has no label called "{say(c)}", so it will be kept as a note instead.</p>}
                {map[c.id] === "drop" && <p className="mt-1 text-xs text-danger">This value will not go with the item.</p>}
              </div>
            );
          })}
        </div>
        <p className="text-xs text-ink-muted">It lands in the first group of {to.name}. Notes kept with an item find their way into a text column of the same name if one is added later.</p>
        <div className="flex gap-2">
          <Button kind="primary" className="flex-1" busy={busy} onClick={() => void go(map)}><ArrowRightLeft size={16} /> Move it</Button>
          <Button onClick={onClose}>Cancel</Button>
        </div>
      </div>
    </Sheet>
  );
}

/** Edit mode of the status picker: names, colours, order, and new labels. */
function LabelEditor({ col, onLabels, onDone }: { col: Column; onLabels: (labels: StatusLabel[]) => Promise<unknown>; onDone: () => void }) {
  const [labels, setLabels] = useState<StatusLabel[]>(col.settings.labels ?? []);
  const [picking, setPicking] = useState<string | null>(null);
  const { run, busy } = useAction();
  const set = (id: string, patch: Partial<StatusLabel>) => setLabels((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  const drop = (d: Drop) => setLabels((ls) => { const m = ls.find((l) => l.id === d.id); return m ? reorder(ls, m, d) : ls; });
  const ok = labels.length > 0 && labels.every((l) => l.text.trim());
  return (
    <div>
      <div>
        {labels.map((l) => (
          <div key={l.id} data-drop="label" data-drop-id={l.id} className="py-0.5">
            <div className="flex items-center gap-1">
              <Grip label={l.text} className="h-8 w-5" onPointerDown={(e) => startDrag(e, { kind: "label", id: l.id, label: l.text, onDrop: drop })} />
              <button type="button" aria-label={`Colour of ${l.text}`} title="Change colour" onClick={() => setPicking(picking === l.id ? null : l.id)}
                className="size-8 shrink-0 rounded-md text-[11px] font-bold" style={{ backgroundColor: l.color, color: inkOn(l.color) }}>Aa</button>
              <input aria-label="Label name" maxLength={40} className={`${inputCls} !h-8 min-w-0 flex-1 !px-2 text-sm`} value={l.text} onChange={(e) => set(l.id, { text: e.target.value })} />
            </div>
            {picking === l.id && <div className="my-1 rounded-lg border border-line p-2"><ColourPicker value={l.color} onPick={(c) => { set(l.id, { color: c }); setPicking(null); }} /></div>}
          </div>
        ))}
      </div>
      <button type="button" className="mt-1 flex h-8 w-full items-center justify-center gap-1 rounded-md border border-dashed border-line text-sm text-ink-muted hover:bg-line/40 hover:text-ink"
        onClick={() => setLabels((ls) => [...ls, { id: crypto.randomUUID().slice(0, 8), text: "New label", color: SWATCHES[ls.length % SWATCHES.length] }])}><Plus size={14} /> Add label</button>
      <div className="mt-2 flex gap-2">
        <Button kind="primary" className="flex-1" busy={busy} disabled={!ok} onClick={async () => { if (await run(() => onLabels(labels.map((l) => ({ ...l, text: l.text.trim() }))))) onDone(); }}><Check size={15} /> Save</Button>
        <Button onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
}

export function CellEditor({ col, value, members, onSave, onClose, anchor, onLabels }: {
  col: Column; value: unknown; members: Member[]; onSave: (v: unknown) => void; onClose: () => void;
  /** given to the board's admins: lets the status picker switch to editing its labels */
  onLabels?: (labels: StatusLabel[]) => Promise<unknown>;
  /** where the cell sits on screen: on a wide screen the picker drops down from it instead of opening a sheet */
  anchor?: DOMRect | null;
}) {
  const pop = !!anchor && isWide();
  const [editLabels, setEditLabels] = useState(false);
  const nLabels = col.settings.labels?.length ?? 0;
  // long lists of labels sit side by side so they fit without scrolling
  const cols = pop ? (nLabels > 20 ? 3 : nLabels > 9 ? 2 : 1) : (nLabels > 6 ? 2 : 1);
  const [draft, setDraft] = useState(value === undefined || value === null ? "" : String(value));
  const save = (v: unknown) => { onSave(v); onClose(); };
  const footer = (
    <div className="flex gap-2 pt-3">
      <Button kind="primary" className="flex-1" onClick={() => save(col.type === "number" ? (draft.trim() === "" ? null : Number(draft)) : draft.trim() || null)}>Save</Button>
      <Button onClick={() => save(null)}>Clear</Button>
    </div>
  );
  const body = (
      <div className={pop ? "p-1" : "p-4"}>
        {col.type === "status" && editLabels && onLabels && <LabelEditor col={col} onLabels={onLabels} onDone={() => setEditLabels(false)} />}
        {col.type === "status" && !editLabels && (
          <div>
            <div className={cx("grid", pop ? "gap-1" : "gap-2")} style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
              {col.settings.labels?.map((l) => (
                <button key={l.id} onClick={() => save(l.id)} title={l.text}
                  className={cx("block w-full truncate px-2 text-center font-semibold", pop ? "h-7 rounded-md text-[13px]" : cols > 1 ? "h-10 rounded-lg text-sm" : "h-11 rounded-lg", value === l.id && "ring-2 ring-ink ring-offset-1 ring-offset-card")}
                  style={{ backgroundColor: l.color, color: inkOn(l.color) }}>{l.text}</button>
              ))}
            </div>
            <div className={cx("flex gap-1", pop ? "mt-1.5" : "mt-3")}>
              <button onClick={() => save(null)} className={cx("flex-1 rounded-md border border-line text-ink-muted hover:bg-line/50 hover:text-ink", pop ? "h-7 text-[13px]" : "h-10 text-sm")}>Clear</button>
              {onLabels && <button onClick={() => setEditLabels(true)} className={cx("flex flex-1 items-center justify-center gap-1 rounded-md border border-line text-ink-muted hover:bg-line/50 hover:text-ink", pop ? "h-7 text-[13px]" : "h-10 text-sm")}><Pencil size={13} /> Edit labels</button>}
            </div>
          </div>
        )}
        {col.type === "person" && (
          <div className="space-y-1">
            {members.map((m) => (
              <button key={m.id} onClick={() => save(m.id)} className={cx("flex w-full items-center gap-3 rounded-lg px-3 text-left", pop ? "py-1.5 text-sm" : "py-2.5", value === m.id ? "bg-accent-soft" : "hover:bg-line/50")}>
                <Avatar name={m.name} picture={m.picture} size={32} /><span className="font-medium">{m.name}</span>
              </button>
            ))}
            <Button className="mt-2 w-full" onClick={() => save(null)}>Clear</Button>
          </div>
        )}
        {col.type === "date" && (
          <>
            <input autoFocus type="date" className={inputCls} value={draft} onChange={(e) => setDraft(e.target.value)} />
            {footer}
          </>
        )}
        {col.type === "number" && (
          <form onSubmit={(e) => { e.preventDefault(); save(draft.trim() === "" ? null : Number(draft)); }}>
            <input autoFocus type="number" step="any" inputMode="decimal" className={inputCls} value={draft} onChange={(e) => setDraft(e.target.value)} />
            {footer}
          </form>
        )}
        {col.type === "link" && (
          <form onSubmit={(e) => { e.preventDefault(); save(draft.trim() || null); }}>
            <input autoFocus type="url" inputMode="url" placeholder="https://…" className={inputCls} value={draft} onChange={(e) => setDraft(e.target.value)} />
            {footer}
          </form>
        )}
        {col.type === "text" && (
          <>
            <textarea autoFocus rows={4} className={inputCls} value={draft} onChange={(e) => setDraft(e.target.value)} />
            {footer}
          </>
        )}
      </div>
  );
  return pop
    ? <Popover anchor={anchor!} onClose={onClose} width={col.type === "text" ? 320 : col.type === "status" ? (editLabels ? 300 : cols === 3 ? 480 : cols === 2 ? 340 : 200) : 230}>{body}</Popover>
    : <Sheet title={col.name} onClose={onClose}>{body}</Sheet>;
}

/** phone: the height of the search row under the top bar, of the board's own bar, and how far that bar folds */
const SEARCH_H = 53, BAR_H = 57, BAR_FOLD = 24;

export function BoardPage({ boardId, itemId, itemView, ws, me, teams, onTeam, reloadWs, q, newItemTop }: {
  boardId: string; itemId: string | null;
  /** which half of the open item a phone shows */
  itemView: "details" | "updates"; ws: WsDetail | null; me: User; reloadWs: () => Promise<void>;
  /** the person's choice: "Add item" sits above each group and new items land on top */
  newItemTop: boolean;
  /** every team the person is on */
  teams: Workspace[];
  /** the board turned out to belong to this team (a favourite from another team, or it just moved) */
  onTeam: (workspaceId: string) => void;
  /** what is typed in the shell's search box (top bar on a wide screen, the row under it on a phone) */
  q: string;
}) {
  const toast = useToast();
  // a board opened before is shown at once, then re-read quietly
  const [detail, setDetail] = useState<BoardDetail | null>(() => boardCache.get<BoardDetail>(boardId) ?? null);
  const [gone, setGone] = useState<string | null>(null);
  const [itemMenu, setItemMenu] = useState<Item | null>(null);
  const [moving, setMoving] = useState<{ item: Item; to: { id: string; name: string } } | null>(null);
  const [addCol, setAddCol] = useState<DOMRect | null>(null);
  const [editing, setEditing] = useState<{ itemId: string; columnId: string; anchor?: DOMRect | null } | null>(null);
  const [settings, setSettings] = useState<SettingsTab | null>(null);
  /** widths being dragged or just dropped, by column id ("name" = the item column) */
  const [localW, setLocalW] = useState<Record<string, number>>({});
  const [groupMenu, setGroupMenu] = useState<Group | null>(null);
  const [more, setMore] = useState<Record<string, number>>({});
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(JSON.parse(localStorage.getItem("boulton:collapsed") ?? "[]") as string[]));

  const load = useCallback(async () => {
    try {
      const fresh = await api<BoardDetail>("GET", `/api/boards/${boardId}`);
      boardCache.set(boardId, fresh);
      setDetail(fresh);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 403)) { boardCache.drop(boardId); setGone(e.message); }
      else toast(e instanceof Error ? e.message : "Couldn't load the board.");
    }
  }, [boardId, toast]);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    void load();
    return onBoardChanged(boardId, () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void load(), 150);
    });
  }, [boardId, load]);

  // ----- phone: the bars above fold away with the scroll, at the finger's own pace -----
  // `fold` = how many pixels are folded: first the search row (in the shell), then
  // the board's bar down to its short form. The list gets the same amount of
  // padding, so the rows themselves never jump.
  const phone = !useMedia("(min-width: 768px)");
  const [small, setSmall] = useState(false);
  const [short, setShort] = useState(() => localStorage.getItem("boulton:shortItems") === "1");
  const root = useRef<HTMLDivElement>(null);
  const roll = useRef({ y: 0, fold: 0, back: 0 });
  const setFold = useCallback((fold: number) => {
    const search = document.getElementById("fold-search");
    const top = search ? SEARCH_H : 0;
    roll.current.fold = fold;
    search?.style.setProperty("--fold", `${Math.min(fold, top)}px`);
    const bar = Math.max(0, fold - top);
    root.current?.style.setProperty("--fold", `${bar}px`);
    root.current?.style.setProperty("--fold-n", String(bar / BAR_FOLD));
    root.current?.style.setProperty("--fold-all", `${fold}px`);
    setSmall(bar > BAR_FOLD * 0.6);
  }, []);
  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget, r = roll.current;
    const d = el.scrollTop - r.y;
    r.y = el.scrollTop;
    if (!phone) return;
    const most = (document.getElementById("fold-search") ? SEARCH_H : 0) + BAR_FOLD;
    let fold = r.fold;
    if (d > 0) { fold += d; r.back = 0; }
    else if (d < 0) { r.back -= d; if (r.back > 36) fold += d; } // a little way back up first, then they return
    // a list too short to need the room keeps its bars; at the very top they are always whole
    if (el.scrollHeight - el.clientHeight < 200) fold = 0;
    setFold(Math.max(0, Math.min(most, fold, el.scrollTop)));
  };
  useEffect(() => { if (!phone) setFold(0); }, [phone, setFold]);
  useEffect(() => () => { document.getElementById("fold-search")?.style.removeProperty("--fold"); }, []);
  /** things in the bar that fade out as it folds */
  const fade: React.CSSProperties | undefined = phone ? { opacity: "calc(1 - var(--fold-n, 0))", pointerEvents: small ? "none" : undefined } : undefined;

  const toggle = (id: string) => setCollapsed((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id); else n.add(id);
    localStorage.setItem("boulton:collapsed", JSON.stringify([...n]));
    return n;
  });

  // ----- undo / redo: the server keeps the history; this is the short list for the two buttons -----
  const history = useHistory(load);
  const record = history.record;

  /** Change the screen first, then tell the server; if it refuses, show why and re-read.
   *  With a label, what the server wrote in the history goes on the Undo button. */
  const change = useCallback(async (apply: (d: BoardDetail) => BoardDetail, call: () => Promise<unknown>, label?: string) => {
    setDetail((d) => (d ? apply(d) : d));
    try {
      const r = await call();
      if (label) keep(record, label, r);
    } catch (e) {
      toast(e instanceof Error ? e.message : "That didn't save.");
    }
    await load();
  }, [load, toast, record]);

  /** Change an item (its name, group, place or values). */
  const patchItem = useCallback((item: Item, body: { name?: string; groupId?: string; ord?: number; values?: Record<string, unknown> }, label: string) =>
    change(
      (d) => ({ ...d, items: d.items.map((i) => (i.id === item.id ? { ...i, ...body, values: { ...i.values, ...(body.values ?? {}) } } : i)).sort((a, b) => a.ord - b.ord) }),
      () => api("PATCH", `/api/items/${item.id}`, body), label,
    ), [change]);

  const archiveItem = useCallback((item: Item) =>
    change((d) => ({ ...d, items: d.items.filter((i) => i.id !== item.id) }), () => api("DELETE", `/api/items/${item.id}`), `archived "${item.name}"`), [change]);

  const setValue = useCallback((item: Item, columnId: string, value: unknown) => {
    const col = detail?.columns.find((c) => c.id === columnId);
    return patchItem(item, { values: { [columnId]: value } }, `${col?.name ?? "a value"} on "${item.name}"`);
  }, [detail, patchItem]);

  const members = useMemo(() => ws?.members ?? [], [ws]);
  const boardTeam = detail?.board.workspaceId;
  useEffect(() => { if (boardTeam) onTeam(boardTeam); }, [boardTeam, onTeam]);

  if (gone) {
    return (
      <div className="grid h-full place-items-center p-6 text-center">
        <div><p className="mb-4 text-ink-muted">{gone}</p><Button kind="primary" onClick={() => navigate("/")}>Back to boards</Button></div>
      </div>
    );
  }
  if (!detail) return <Spinner label="Loading the board…" className="h-full" />;

  const { board, groups, columns, items } = detail;
  const canEdit = board.access === "edit" || board.access === "manage";
  const openItem = items.find((i) => i.id === itemId) ?? null;
  const editingItem = editing ? items.find((i) => i.id === editing.itemId) : undefined;
  const editingCol = editing ? columns.find((c) => c.id === editing.columnId) : undefined;
  const widthOf = (c: Column) => localW[c.id] ?? c.width ?? DEFAULT_W[c.type];
  const nameW = localW.name ?? board.nameWidth ?? NAME_W;
  const grid = { gridTemplateColumns: `${nameW}px ${columns.map((c) => `${widthOf(c)}px`).join(" ")}${board.access === "manage" ? " 40px" : ""}` };
  const fav = ws?.boards.find((b) => b.id === boardId)?.favourite ?? false;
  const needle = q.trim().toLowerCase();
  const matches = (it: Item) => !needle || it.name.toLowerCase().includes(needle)
    || Object.values(it.values).some((v) => typeof v === "string" && v.toLowerCase().includes(needle));

  /** Drag a column edge: follow the pointer, then save the width for everyone. */
  const startResize = (key: string, from: number) => (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault(); e.stopPropagation();
    const el = e.currentTarget; const x0 = e.clientX; let w = from;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => { w = Math.max(MIN_W, Math.round(from + ev.clientX - x0)); setLocalW((m) => ({ ...m, [key]: w })); };
    const up = () => {
      el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", up);
      if (canEdit && w !== from) void api("PUT", `/api/boards/${boardId}/widths`, key === "name" ? { name: w } : { columns: { [key]: w } }).catch(() => {});
    };
    el.addEventListener("pointermove", move); el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
  };
  const grip = (key: string, from: number) => (
    <div onPointerDown={startResize(key, from)} title="Drag to resize"
      className="absolute inset-y-0 -right-1 z-[2] w-2 cursor-col-resize touch-none hover:bg-accent/60 active:bg-accent" />
  );
  const numberCols = columns.filter((c) => c.type === "number");

  /** dragging by the handle: only for people who can edit, and not while a search hides rows */
  const canDrag = canEdit && !needle;
  // a phone card has room for three statuses
  const statusCols = columns.filter((c) => c.type === "status").slice(0, 3);
  const dropItem = (d: Drop) => {
    const moved = items.find((i) => i.id === d.id);
    if (!moved) return;
    const groupId = d.zoneId ?? moved.groupId;
    const list = items.filter((i) => i.groupId === groupId && i.id !== moved.id);
    const found = d.targetId ? list.findIndex((i) => i.id === d.targetId) : -1;
    const at = found < 0 ? list.length : found + (d.after ? 1 : 0);
    const prev = list[at - 1]?.ord, next = list[at]?.ord;
    const ord = prev === undefined ? (next === undefined ? 1 : next - 1) : next === undefined ? prev + 1 : (prev + next) / 2;
    if (groupId === moved.groupId && ord === moved.ord) return;
    void patchItem(moved, { groupId, ord }, `moved "${moved.name}"`);
  };
  const dropGroup = (d: Drop) => {
    const moved = groups.find((g) => g.id === d.id);
    if (!moved) return;
    const next = reorder(groups, moved, d);
    void change((dd) => ({ ...dd, groups: next }), () => api("PUT", `/api/boards/${boardId}/groups/order`, { ids: next.map((g) => g.id) }), `moved the group ${moved.name}`);
  };
  /** a new item: undo archives it, redo brings it back */
  const added = async (name: string, r: unknown) => {
    keep(record, `added "${name}"`, r);
    await load();
  };
  const archiveGroup = async (g: Group) => {
    keep(record, `archived the group ${g.name}`, await api("DELETE", `/api/groups/${g.id}`));
    await load();
  };
  const editGroup = async (g: Group, body: { name: string; color: string }) => {
    keep(record, `changed the group ${g.name}`, await api("PATCH", `/api/groups/${g.id}`, body));
    await load();
  };

  return (
    <div ref={root} className="relative flex h-full flex-col">
      <header className={cx("flex shrink-0 items-center gap-1 border-b border-line bg-card px-2 md:px-4", phone ? "overflow-hidden" : "py-2")}
        style={phone ? { height: `calc(${BAR_H}px - var(--fold, 0px))` } : undefined}>
        <button aria-label="Back to boards" onClick={() => navigate("/")} className="grid size-10 shrink-0 place-items-center rounded-full hover:bg-line/50 md:hidden"><ArrowLeft size={20} /></button>
        <h1 style={fade} className="flex min-w-0 flex-1 items-center gap-2 px-1 text-base font-bold md:text-lg">
          {board.access === "manage"
            ? <button aria-label="Change the board's icon" title="Change icon" onClick={() => setSettings("Board")} className="grid size-8 shrink-0 place-items-center rounded-lg hover:bg-line/50"><BoardIcon icon={board.icon} size={19} /></button>
            : <BoardIcon icon={board.icon} size={19} />}
          {board.access === "manage"
            ? <button title="Rename, or change the board" onClick={() => setSettings("Board")} className="min-w-0 truncate rounded-md text-left hover:text-accent">{board.name}</button>
            : <span className="truncate">{board.name}</span>}
          {board.privacy === "private" && <Lock size={15} className="shrink-0 text-ink-muted" />}
          {!canEdit && <span className="shrink-0 rounded-full bg-line px-2 py-0.5 text-[11px] font-semibold text-ink-muted">View only</span>}
        </h1>
        <button aria-label={fav ? "Remove from favourites" : "Add to favourites"} title={fav ? "Remove from favourites" : "Add to favourites"}
          onClick={() => void api("PUT", `/api/boards/${boardId}/favourite`, { on: !fav }).then(reloadWs).catch(() => toast("That didn't save."))}
          style={fade} className="grid size-10 shrink-0 place-items-center rounded-full hover:bg-line/50">
          <Star size={19} className={fav ? "fill-warn text-warn" : "text-ink-muted"} />
        </button>
        {/* what fades as the bar folds sits together, so what stays (short items, settings) stays side by side */}
        {board.access === "manage" && (
          <span style={fade} className="shrink-0">
            <Button kind="ghost" onClick={() => setSettings("Rules")} title="Rules that run by themselves when something changes">
              <Zap size={18} /><span className="hidden md:inline">Automate</span>{detail.automations.length > 0 && <span className="text-ink-muted">/ {detail.automations.filter((a) => a.enabled).length}</span>}
            </Button>
          </span>
        )}
        <button aria-label={short ? "Show items in full" : "Show items as one line each"} title={short ? "Show items in full" : "Show items as one line each"} aria-pressed={short}
          onClick={() => { localStorage.setItem("boulton:shortItems", short ? "0" : "1"); setShort(!short); }}
          className={cx("grid size-10 shrink-0 place-items-center rounded-full hover:bg-line/50 md:hidden", short ? "text-accent" : "text-ink-muted")}>
          {short ? <Rows2 size={19} /> : <Rows3 size={19} />}
        </button>
        {board.access === "manage" && <Button kind="ghost" onClick={() => setSettings("Columns")} title="Columns, rules and sharing"><Settings2 size={18} /><span className="hidden lg:inline">Settings</span></Button>}
      </header>

      {/* the bottom gap lets the last row scroll clear of the undo bar */}
      <div onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden p-2 pb-16 md:p-4 md:pb-16"
        style={phone ? { paddingTop: "calc(0.5rem + var(--fold-all, 0px))", overflowAnchor: "none" } : undefined}>
        {groups.map((g) => {
          const allRows = items.filter((i) => i.groupId === g.id && matches(i));
          const rows = allRows;
          if (needle && allRows.length === 0) return null;
          const cap = more[g.id] ?? PAGE;
          const seen = allRows.length > cap ? allRows.slice(0, cap) : allRows;
          const shut = !needle && collapsed.has(g.id);
          const sums = numberCols.map((c) => ({ c, sum: rows.reduce((t, i) => t + (Number(i.values[c.id]) || 0), 0) }));
          return (
            <section key={g.id} className="mb-4" data-drop="group" data-drop-id={g.id}>
              <div className="mb-1.5 flex items-center gap-1">
                {canDrag && groups.length > 1 && <Grip label={g.name} className="h-9 w-5" onPointerDown={(e) => startDrag(e, { kind: "group", id: g.id, label: g.name, onDrop: dropGroup })} />}
                <button onClick={() => toggle(g.id)} className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg py-1.5 pr-2 text-left" style={{ color: g.color }}>
                  {shut ? <ChevronRight size={18} /> : <ChevronDown size={18} />}
                  <span className="truncate font-bold">{g.name}</span>
                  <span className="shrink-0 text-xs font-medium text-ink-muted">{rows.length}</span>
                  {rows.length > 0 && sums.length > 0 && (
                    <span className="ml-2 truncate text-xs font-medium text-ink-muted md:hidden">{sums.map((s) => `${s.c.name} ${s.sum.toLocaleString()}`).join(" · ")}</span>
                  )}
                </button>
                {canEdit && <button aria-label={`Options for ${g.name}`} onClick={() => setGroupMenu(g)} className="grid size-9 place-items-center rounded-full text-ink-muted hover:bg-line/50"><MoreHorizontal size={18} /></button>}
              </div>

              {/* a folded group still takes an item dropped on it */}
              {shut && <div data-zone="item" data-zone-id={g.id} />}
              {!shut && (
                <div data-drag-hide="group">
                  {canEdit && newItemTop && <div className="mb-1.5"><AddItem boardId={boardId} groupId={g.id} color={g.color} top onAdded={added} /></div>}
                  {/* phone: one card per item. Only a few places answer a touch: the handle,
                      the name, each status, the summary line and the "…" menu. */}
                  <div className="space-y-1 md:hidden" data-zone="item" data-zone-id={g.id}>
                    {seen.map((it) => {
                      const open = () => navigate(`/b/${boardId}/i/${it.id}`);
                      const talk = () => navigate(`/b/${boardId}/i/${it.id}/updates`);
                      const back = backTag(it.backOn, it.backArchive);
                      const bubble = (
                        <button onClick={talk} aria-label={`Updates on ${it.name}`}
                          className={cx("inline-flex h-9 shrink-0 items-center gap-0.5 pl-2 pr-1 text-xs", it.updateCount ? "text-accent" : "text-ink-muted/60")}>
                          <MessageCircle size={15} />{!!it.updateCount && it.updateCount}
                        </button>
                      );
                      const dots = (
                        <button onClick={() => setItemMenu(it)} aria-label={`Options for ${it.name}`} className="grid w-9 shrink-0 place-items-center self-stretch text-ink-muted active:bg-shell">
                          <MoreHorizontal size={18} />
                        </button>
                      );
                      // the short card: handle, name, updates and "…" on one line
                      if (short) {
                        return (
                          <div key={it.id} data-drop="item" data-drop-id={it.id}
                            className="flex h-10 min-w-0 items-center overflow-hidden rounded-lg border border-line bg-card" style={{ borderLeft: `4px solid ${g.color}` }}>
                            {canDrag && <Grip label={it.name} className="w-7 self-stretch" onPointerDown={(e) => startDrag(e, { kind: "item", id: it.id, label: it.name, onDrop: dropItem })} />}
                            <button onClick={open} title={it.name} className={cx("h-full min-w-0 flex-1 truncate text-left text-[15px] font-medium", !canDrag && "pl-3")}>{it.name}</button>
                            {back}{bubble}{dots}
                          </div>
                        );
                      }
                      const stamp = columns.find((c) => isStamp(c) && !isMade(c));
                      const more = columns.filter((c) => c.type !== "status" && c.type !== "link" && !isStamp(c) && it.values[c.id] !== undefined && it.values[c.id] !== null && it.values[c.id] !== "")
                        .map((c) => plain(c, it.values[c.id], members)).filter(Boolean).slice(0, 3);
                      return (
                        <div key={it.id} data-drop="item" data-drop-id={it.id}
                          className="flex min-w-0 overflow-hidden rounded-lg border border-line bg-card" style={{ borderLeft: `4px solid ${g.color}` }}>
                          {canDrag && <Grip label={it.name} className="w-7 self-stretch" onPointerDown={(e) => startDrag(e, { kind: "item", id: it.id, label: it.name, onDrop: dropItem })} />}
                          <div className={cx("min-w-0 flex-1", !canDrag && "pl-3")}>
                            {/* top: the name, and the updates */}
                            <div className="flex items-start">
                              <button onClick={open} title={it.name} className="min-w-0 flex-1 truncate pb-1 pt-2 text-left text-[15px] font-medium leading-snug">{it.name}</button>
                              {back}{bubble}
                            </div>
                            {/* middle: up to three statuses sharing the whole row, each under its column's name */}
                            {statusCols.length > 0 && (
                              <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${statusCols.length}, minmax(0, 1fr))` }}>
                                {statusCols.map((c) => {
                                  const l = c.settings.labels?.find((x) => x.id === it.values[c.id]);
                                  return (
                                    <button key={c.id} disabled={!canEdit} onClick={() => setEditing({ itemId: it.id, columnId: c.id })}
                                      aria-label={`${c.name}: ${l?.text ?? "not set"}`} className="min-w-0 text-left">
                                      <span className="block truncate text-[10px] font-medium uppercase leading-4 tracking-wide text-ink-muted">{c.name}</span>
                                      <span className={cx("block h-8 truncate rounded-md px-2 text-center text-[13px] font-semibold leading-8", !l && "border border-dashed border-line font-normal text-ink-muted")}
                                        style={l ? { backgroundColor: l.color, color: inkOn(l.color) } : undefined}>{l ? l.text : "—"}</span>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                            {/* bottom: a thin summary; everything else is seen and changed in the details */}
                            <button onClick={open} aria-label={`Details of ${it.name}`} className="mt-1.5 flex w-full items-center gap-1 border-t border-line/70 py-1 text-left text-[11px] text-ink-muted">
                              <span className="min-w-0 flex-1 truncate">
                                Updated <Ago at={parseStamp(stamp ? cellValue(stamp, it) : it.updatedAt) ?? it.updatedAt} />{more.length > 0 && ` · ${more.join(" · ")}`}
                              </span>
                              <span className="shrink-0 font-medium">Details</span><ChevronRight size={12} className="shrink-0" />
                            </button>
                          </div>
                          {dots}
                        </div>
                      );
                    })}
                  </div>

                  {/* bigger screens: a table */}
                  <div className="hidden overflow-x-auto rounded-xl border border-line bg-card md:block" style={{ borderLeft: `4px solid ${g.color}` }}>
                    <div className="grid min-w-max border-b border-line text-xs font-semibold text-ink-muted" style={grid}>
                      <div className={cx("relative sticky left-0 z-[3] bg-card py-1.5 pr-3", canDrag ? "pl-[22px]" : "pl-3")}>Item{grip("name", nameW)}</div>
                      {columns.map((c) => <div key={c.id} className="relative border-l border-line px-2 py-1.5 text-center">{board.access === "manage"
                        ? <button className="block w-full truncate hover:text-ink" title="Rename, reorder or archive columns" onClick={() => setSettings("Columns")}>{c.name}</button>
                        : <span className="block truncate">{c.name}</span>}{grip(c.id, widthOf(c))}</div>)}
                      {board.access === "manage" && <button aria-label="Add a column" title="Add a column" onClick={(e) => setAddCol(e.currentTarget.getBoundingClientRect())}
                        className="grid place-items-center border-l border-line text-ink-muted hover:bg-line/50 hover:text-ink"><Plus size={15} /></button>}
                    </div>
                    <div data-zone="item" data-zone-id={g.id}>
                    {seen.map((it) => (
                      <div key={it.id} data-drop="item" data-drop-id={it.id} className="group/row grid min-w-max border-b border-line bg-card text-[13px] last:border-0" style={grid}>
                        <div className="sticky left-0 z-[1] flex min-w-0 items-center bg-card group-hover/row:bg-shell">
                          {canDrag && <Grip label={it.name} className="h-8 w-5 opacity-40 group-hover/row:opacity-100" onPointerDown={(e) => startDrag(e, { kind: "item", id: it.id, label: it.name, onDrop: dropItem })} />}
                          <button onClick={() => navigate(`/b/${boardId}/i/${it.id}`)} className={cx("h-8 min-w-0 flex-1 truncate pr-3 text-left font-medium hover:text-accent", canDrag ? "pl-0.5" : "pl-3")}>{it.name}</button>
                          {backTag(it.backOn, it.backArchive)}
                          <button onClick={() => navigate(`/b/${boardId}/i/${it.id}`)} aria-label={`Updates on ${it.name}`} title="Open the updates"
                            className={cx("mr-1.5 inline-flex shrink-0 items-center gap-0.5 rounded px-1 text-xs", it.updateCount ? "text-accent" : "text-ink-muted opacity-0 group-hover/row:opacity-100")}>
                            <MessageCircle size={14} />{!!it.updateCount && it.updateCount}
                          </button>
                          <button onClick={() => setItemMenu(it)} aria-label={`Options for ${it.name}`} title="Move to a group or another board, or archive"
                            className="mr-1 grid size-6 shrink-0 place-items-center rounded text-ink-muted opacity-0 hover:bg-line hover:text-ink focus-visible:opacity-100 group-hover/row:opacity-100"><MoreHorizontal size={15} /></button>
                        </div>
                        {columns.map((c) => {
                          const v = cellValue(c, it);
                          const label = c.type === "status" ? c.settings.labels?.find((x) => x.id === v) : undefined;
                          const stamped = stampOf(c, it, members);
                          return (
                            <button key={c.id} disabled={!canEdit || isStamp(c)} onClick={(e) => setEditing({ itemId: it.id, columnId: c.id, anchor: e.currentTarget.getBoundingClientRect() })}
                              className={cx("flex h-8 min-w-0 items-center justify-center overflow-hidden border-l border-line group-hover/row:bg-shell", !label && "px-2", canEdit && !isStamp(c) && "hover:!bg-line/60")}
                              style={label ? { backgroundColor: label.color, color: inkOn(label.color) } : undefined}>
                              {label ? <span className="truncate px-2 text-xs font-semibold">{label.text}</span>
                                : c.type === "status" ? null
                                : stamped ? <StampView stamp={stamped} />
                                : <CellView col={c} value={v} members={members} block />}
                            </button>
                          );
                        })}
                      </div>
                    ))}
                    </div>
                    {rows.length > 0 && sums.length > 0 && (
                      <div className="grid min-w-max border-t border-line bg-shell/60 text-sm font-semibold" style={grid}>
                        <div className="sticky left-0 bg-card px-3 py-1.5 text-xs text-ink-muted">Total</div>
                        {columns.map((c) => <div key={c.id} className="border-l border-line px-2 py-1.5 text-center tabular-nums">{c.type === "number" ? sums.find((s) => s.c.id === c.id)!.sum.toLocaleString() : ""}</div>)}
                      </div>
                    )}
                  </div>

                  {allRows.length > seen.length && (
                    <button onClick={() => setMore((m) => ({ ...m, [g.id]: cap + PAGE * 5 }))}
                      className="mt-1.5 w-full rounded-lg border border-dashed border-line py-2 text-sm font-medium text-ink-muted hover:border-accent hover:text-accent">
                      Showing {seen.length.toLocaleString()} of {allRows.length.toLocaleString()} — show more
                    </button>
                  )}
                  {canEdit && !newItemTop && <div className="mt-1.5"><AddItem boardId={boardId} groupId={g.id} color={g.color} onAdded={added} /></div>}
                </div>
              )}
            </section>
          );
        })}
        {canEdit && <AddGroup boardId={boardId} onAdded={async (name, r) => { keep(record, `added the group ${name}`, r); await load(); }} />}
      </div>

      {editing && editingItem && editingCol && (
        <CellEditor col={editingCol} value={editingItem.values[editingCol.id]} members={members} anchor={editing.anchor}
          onLabels={board.access === "manage" && editingCol.type === "status" ? async (labels) => { await api("PATCH", `/api/columns/${editingCol.id}`, { labels }); await load(); } : undefined}
          onSave={(v) => void setValue(editingItem, editingCol.id, v)} onClose={() => setEditing(null)} />
      )}
      {openItem && !editing && (
        <ItemSheet key={openItem.id} item={openItem} detail={detail} members={members} me={me} canEdit={canEdit}
          view={itemView} onView={(v) => navigate(`/b/${boardId}/i/${openItem.id}${v === "updates" ? "/updates" : ""}`, true)}
          onEditCell={(columnId) => setEditing({ itemId: openItem.id, columnId })}
          onPatch={(body, label) => void patchItem(openItem, body, label)} onArchive={() => void archiveItem(openItem)}
          onClose={() => navigate(`/b/${boardId}`, true)} />
      )}
      {itemId && !openItem && (
        <Sheet title="Item not found" onClose={() => navigate(`/b/${boardId}`, true)}>
          <p className="p-4 text-sm text-ink-muted">That item isn't on this board any more. It may have been archived, or a rule may have moved it to another board.</p>
        </Sheet>
      )}
      {itemMenu && (
        <ItemMenu item={itemMenu} groups={detail.groups} canEdit={canEdit} onClose={() => setItemMenu(null)}
          boards={(ws?.boards ?? []).filter((b) => b.id !== boardId && b.access !== "view" && b.workspaceId === board.workspaceId)}
          onOpen={() => { setItemMenu(null); navigate(`/b/${boardId}/i/${itemMenu.id}`); }}
          onGroup={(groupId) => { setItemMenu(null); void patchItem(itemMenu, { groupId }, `moved "${itemMenu.name}"`); }}
          onBoard={async (to) => { setMoving({ item: itemMenu, to: { id: to, name: ws?.boards.find((b) => b.id === to)?.name ?? "that board" } }); setItemMenu(null); }}
          onArchive={() => { setItemMenu(null); void archiveItem(itemMenu); }} />
      )}
      {moving && <MoveItem item={moving.item} detail={detail} to={moving.to} members={members} onClose={() => setMoving(null)} onMoved={async () => { setMoving(null); await load(); }} />}
      {addCol && <AddColumn boardId={boardId} anchor={addCol} statusFull={detail.columns.filter((c) => c.type === "status").length >= 3} onClose={() => setAddCol(null)} onAdded={load} />}
      {settings && <BoardSettings detail={detail} ws={ws} meId={me.id} teams={teams} reload={load} initialTab={settings} onClose={() => setSettings(null)} />}
      {groupMenu && (
        <GroupSheet group={groupMenu} onClose={() => setGroupMenu(null)} onSave={(body) => editGroup(groupMenu, body)} onArchive={() => archiveGroup(groupMenu)}
          itemCount={detail.items.filter((i) => i.groupId === groupMenu.id).length}
          canDelete={board.access === "manage"} onlyGroup={detail.groups.length <= 1} />
      )}
      {/* undo / redo, anchored to the bottom of the board */}
      {/* phones only: a desktop has Ctrl+Z and the History page */}
      {canEdit && phone && <UndoBar history={history} className="safe-b" />}
    </div>
  );
}

/** The "…" on an item: the quick things, without opening it. */
function ItemMenu({ item, groups, boards, canEdit, onClose, onOpen, onGroup, onBoard, onArchive }: {
  item: Item; groups: Group[]; boards: { id: string; name: string; icon?: string | null }[]; canEdit: boolean;
  onClose: () => void; onOpen: () => void; onGroup: (groupId: string) => void; onBoard: (boardId: string) => Promise<void>; onArchive: () => void;
}) {
  const [to, setTo] = useState("");
  const { run, busy } = useAction();
  const row = "flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-sm font-medium hover:bg-shell active:bg-shell";
  const others = groups.filter((g) => g.id !== item.groupId);
  return (
    <Sheet title={item.name} onClose={onClose}>
      <div className="space-y-3 p-3">
        <button className={row} onClick={onOpen}><ChevronRight size={16} className="text-ink-muted" /> Open the details</button>
        {canEdit && others.length > 0 && (
          <div>
            <span className="mb-1 block px-3 text-xs font-semibold uppercase tracking-wide text-ink-muted">Move to group</span>
            {others.map((g) => (
              <button key={g.id} className={row} onClick={() => onGroup(g.id)}>
                <span className="size-3 shrink-0 rounded-full" style={{ backgroundColor: g.color }} /><span className="min-w-0 truncate">{g.name}</span>
              </button>
            ))}
          </div>
        )}
        {canEdit && boards.length > 0 && (
          <div>
            <span className="mb-1 block px-3 text-xs font-semibold uppercase tracking-wide text-ink-muted">Move to another board</span>
            <div className="flex gap-2 px-3">
              <select className={inputCls} value={to} aria-label="Board to move it to" onChange={(e) => setTo(e.target.value)}>
                <option value="">Choose a board…</option>
                {boards.map((b) => <option key={b.id} value={b.id}>{b.icon ? `${b.icon} ` : ""}{b.name}</option>)}
              </select>
              <Button busy={busy} disabled={!to} onClick={() => void run(() => onBoard(to))}><ArrowRightLeft size={16} /> Move</Button>
            </div>
            <p className="mt-1 px-3 text-xs text-ink-muted">It lands in that board's first group. If the columns differ, you choose where each value goes.</p>
          </div>
        )}
        {canEdit && <button className={cx(row, "border-t border-line pt-3")} onClick={onArchive}><Archive size={16} className="text-ink-muted" /> Archive (Undo brings it back)</button>}
      </div>
    </Sheet>
  );
}

function AddItem({ boardId, groupId, color, onAdded, top }: { boardId: string; groupId: string; /** the group's colour, for the trim */ color: string; onAdded: (name: string, answer: unknown) => Promise<void>; /** the new item goes above the others */ top?: boolean }) {
  const [name, setName] = useState("");
  const { run, busy } = useAction();
  return (
    <form className="ml-5 flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const n = name.trim();
        if (!n) return;
        void run(async () => { const r = await api<{ id: string }>("POST", `/api/boards/${boardId}/items`, { groupId, name: n, top: !!top }); setName(""); await onAdded(n, r); });
      }}>
      {/* a card like the items, with the group's trim, set in from them so it reads as the place to type */}
      <div className="relative min-w-0 flex-1 overflow-hidden rounded-lg border border-line bg-card focus-within:border-accent" style={{ borderLeft: `4px solid ${color}` }}>
        <Plus size={16} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-muted" />
        <input className="h-10 w-full bg-transparent pl-8 pr-3 text-sm outline-none placeholder:text-ink-muted" placeholder="Add item: type a name" aria-label="Add item" value={name} onChange={(e) => setName(e.target.value)} enterKeyHint="done" />
      </div>
      {name.trim() && <Button type="submit" kind="primary" busy={busy}>Add</Button>}
    </form>
  );
}

function AddGroup({ boardId, onAdded }: { boardId: string; onAdded: (name: string, answer: unknown) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const { run, busy } = useAction();
  if (!open) return <Button onClick={() => setOpen(true)}><Plus size={16} /> Add group</Button>;
  return (
    <form className="flex max-w-md gap-2"
      onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await api("POST", `/api/boards/${boardId}/groups`, { name }); setName(""); setOpen(false); await onAdded(name, r); }); }}>
      <input autoFocus className={inputCls} placeholder="Group name" value={name} onChange={(e) => setName(e.target.value)} />
      <Button type="submit" kind="primary" busy={busy} disabled={!name.trim()}>Add</Button>
      <Button kind="ghost" onClick={() => setOpen(false)}>Cancel</Button>
    </form>
  );
}

function GroupSheet({ group, onClose, onSave, onArchive, itemCount, canDelete, onlyGroup }: {
  group: Group; onClose: () => void;
  onSave: (body: { name: string; color: string }) => Promise<void>; onArchive: () => Promise<void>;
  itemCount: number;
  /** only the people who manage the board may archive a group */
  canDelete: boolean; onlyGroup: boolean;
}) {
  const [archiving, setArchiving] = useState(false);
  const [name, setName] = useState(group.name);
  const [color, setColor] = useState(group.color);
  const { run, busy } = useAction();
  return (
    <Sheet title="Group" onClose={onClose}>
      <div className="space-y-4 p-4">
        <Field label="Name"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Colour"><ColourPicker value={color} onPick={setColor} /></Field>
        <div className="flex gap-2">
          <Button kind="primary" className="flex-1" busy={busy} disabled={!name.trim()}
            onClick={() => void run(async () => { await onSave({ name: name.trim(), color }); onClose(); })}>Save</Button>
          {canDelete && !onlyGroup && <Button onClick={() => setArchiving(true)}>Archive…</Button>}
        </div>
        <p className="text-xs text-ink-muted">
          {!canDelete ? "Only the board's admins can archive a group."
            : onlyGroup ? "A board needs at least one group, so this one can't be archived."
            : "Archiving a group archives the items in it too. Both can be restored."}
        </p>
      </div>
      {archiving && (
        <ArchiveGroup group={group} itemCount={itemCount} onClose={() => setArchiving(false)}
          onConfirm={async () => { await onArchive(); onClose(); }} />
      )}
    </Sheet>
  );
}

/** "back 21 Dec": shown on an item a rule has sent away, until it returns. */
function backTag(day: string | null | undefined, archive?: boolean) {
  if (!day) return null;
  const d = new Date(`${day}T12:00:00`);
  const short = d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return (
    <span title={`A rule ${archive ? "archives this" : "brings this back"} on ${d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}`}
      className="mr-1 inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap text-[11px] text-ink-muted"><Clock size={12} /> {archive ? "archive" : "back"} {short}</span>
  );
}
