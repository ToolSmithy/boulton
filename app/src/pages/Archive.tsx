// The Archive. Nothing in Boulton is ever destroyed: boards, groups, items,
// columns and rules are archived, and brought back from here.
//  - ArchivePage: a team's archived boards.
//  - BoardArchive: what one board has archived (a tab in its settings).

import { useCallback, useEffect, useRef, useState } from "react";
import { Archive, ArchiveRestore, ChevronDown, Columns3, LayoutGrid, Rows3, Search, StickyNote, Zap } from "lucide-react";
import { describeAutomation, type ArchiveEntry, type ArchivedItemView, type BoardArchive as Contents, type BoardDetail, type Folder, type Workspace } from "@shared";
import { api } from "../api.ts";
import type { WsDetail } from "../App.tsx";
import { Ago, BoardIcon, Button, cx, inputCls, Sheet, Spinner, TeamIcon, useAction } from "../ui.tsx";

const NONE = "";
const KINDS: { key: "" | ArchiveEntry["kind"]; label: string }[] = [
  { key: "", label: "Everything" }, { key: "item", label: "Items" }, { key: "group", label: "Groups" },
  { key: "board", label: "Boards" }, { key: "column", label: "Columns" }, { key: "rule", label: "Rules" },
];
const KIND_NAME: Record<ArchiveEntry["kind"], string> = { board: "Board", group: "Group", item: "Item", column: "Column", rule: "Rule" };
const KIND_ICON = { board: LayoutGrid, group: Rows3, item: StickyNote, column: Columns3, rule: Zap };
const keyOf = (e: ArchiveEntry) => `${e.kind}:${e.id}`;
type Page = { entries: ArchiveEntry[]; more: string | null; teams: Workspace[] };

/** Everything archived, from every team, newest first: find it, read it, put it back. */
export function ArchivePage({ ws, reloadWs }: { ws: WsDetail | null; reloadWs: () => Promise<void> }) {
  const [list, setList] = useState<ArchiveEntry[] | null>(null);
  const [more, setMore] = useState<string | null>(null);
  const [teams, setTeams] = useState<Workspace[]>([]);
  const [kind, setKind] = useState<"" | ArchiveEntry["kind"]>("");
  /** the one team to show, or all of them */
  const [team, setTeam] = useState("");
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  /** the item whose contents are open */
  const [open, setOpen] = useState<string | null>(null);
  const [board, setBoard] = useState<ArchiveEntry | null>(null);
  const [placing, setPlacing] = useState<ArchiveEntry | null>(null);
  const { run, busy } = useAction();
  const asked = useRef(0);
  useEffect(() => { const t = setTimeout(() => setQ(typed.trim()), 250); return () => clearTimeout(t); }, [typed]);

  const fetchPage = useCallback((before?: string) => {
    const p = new URLSearchParams();
    if (kind) p.set("kind", kind);
    if (team) p.set("teams", team);
    if (q) p.set("q", q);
    if (before) p.set("before", before);
    return api<Page>("GET", `/api/archive${p.size ? `?${p}` : ""}`);
  }, [kind, team, q]);
  const load = useCallback(async () => {
    const n = ++asked.current;
    await run(async () => {
      const r = await fetchPage();
      if (n !== asked.current) return;
      setList(r.entries); setMore(r.more);
      if (!team) setTeams(r.teams);
    });
  }, [fetchPage, run, team]);
  useEffect(() => { void load(); }, [load]);

  const gone = (e: ArchiveEntry) => { setList((l) => l && l.filter((x) => keyOf(x) !== keyOf(e))); void reloadWs(); };
  const restore = (e: ArchiveEntry) => {
    if (e.kind === "board") return setBoard(e);
    if (e.kind === "item" && e.groupArchived) return setPlacing(e);
    const path = e.kind === "item" ? `/api/items/${e.id}/restore` : e.kind === "group" ? `/api/groups/${e.id}/restore`
      : e.kind === "column" ? `/api/columns/${e.id}/restore` : `/api/automations/${e.id}/restore`;
    void run(async () => { await api("POST", path); gone(e); });
  };

  if (!ws) return <Spinner label="Opening the archive…" className="py-16" />;
  const chip = (on: boolean) => cx("flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm", on ? "border-accent bg-accent-soft font-semibold text-accent" : "border-line text-ink-muted hover:bg-line/40");
  return (
    <div className="mx-auto max-w-3xl p-3 md:p-6">
      <h1 className="mb-1 flex items-center gap-2 text-lg font-bold"><Archive size={18} /> Archive</h1>
      <p className="mb-3 text-sm text-ink-muted">Nothing is ever thrown away. Everything archived is listed here, the most recent first, and can be put back.</p>
      <label className="relative mb-2 block">
        <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-muted" />
        <input className={cx(inputCls, "!pl-9")} placeholder="Search the archive by name" value={typed} onChange={(e) => setTyped(e.target.value)} />
      </label>
      <div className="mb-2 flex gap-1.5 overflow-x-auto pb-1">
        {KINDS.map((k) => <button key={k.key} aria-pressed={kind === k.key} onClick={() => setKind(k.key)} className={chip(kind === k.key)}>{k.label}</button>)}
      </div>
      {teams.length > 1 && (
        <div className="mb-3 flex gap-1.5 overflow-x-auto pb-1">
          <button aria-pressed={!team} onClick={() => setTeam("")} className={chip(!team)}>All teams</button>
          {teams.map((t) => <button key={t.id} aria-pressed={team === t.id} onClick={() => setTeam(t.id)} className={chip(team === t.id)}><TeamIcon team={t} size={18} />{t.name}</button>)}
        </div>
      )}
      {!list ? <Spinner label="Opening the archive…" className="py-16" /> : list.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line p-8 text-center text-sm text-ink-muted">{q || kind || team ? "Nothing in the archive matches that." : "Nothing has been archived yet."}</p>
      ) : (
        <div className={cx("overflow-hidden rounded-xl border border-line bg-card", busy && "opacity-70")}>
          {list.map((e) => {
            const Icon = KIND_ICON[e.kind];
            const isOpen = open === keyOf(e);
            const main = (
              <>
                <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg bg-line/50 text-ink-muted" title={KIND_NAME[e.kind]}>
                  {e.kind === "group" && e.color ? <span className="size-3 rounded-full" style={{ backgroundColor: e.color }} /> : e.kind === "board" ? <BoardIcon icon={e.boardIcon} size={16} /> : <Icon size={15} />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2">
                    <span className="min-w-0 truncate text-sm font-semibold">{e.name}</span>
                    <span className="shrink-0 text-[11px] font-medium uppercase tracking-wide text-ink-muted">{KIND_NAME[e.kind]}</span>
                  </span>
                  <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-ink-muted">
                    <TeamIcon team={{ name: e.workspaceName, icon: e.workspaceIcon }} size={14} />
                    <span className="truncate">{e.workspaceName}{e.kind !== "board" && <> › {e.boardIcon ? `${e.boardIcon} ` : ""}{e.boardName}</>}</span>
                  </span>
                  <span className="block truncate text-xs text-ink-muted">
                    {e.archivedAt ? <>archived <Ago at={e.archivedAt} /></> : "archived a while ago"}{e.note ? ` · ${e.note}` : ""}
                  </span>
                </span>
              </>
            );
            return (
              <div key={keyOf(e)} className="border-b border-line last:border-0">
                <div className="flex items-start gap-2 px-3 py-2.5">
                  {e.kind === "item"
                    ? <button className="flex min-w-0 flex-1 items-start gap-3 text-left" aria-expanded={isOpen} title="See what it holds" onClick={() => setOpen(isOpen ? null : keyOf(e))}>
                        {main}<ChevronDown size={16} className={cx("mt-1.5 shrink-0 text-ink-muted transition-transform", isOpen && "rotate-180")} />
                      </button>
                    : <div className="flex min-w-0 flex-1 items-start gap-3">{main}</div>}
                  {e.can
                    ? <Button onClick={() => restore(e)}><ArchiveRestore size={16} /> Restore</Button>
                    : <span className="mt-1.5 shrink-0 text-xs text-ink-muted" title="Only the people who manage this board can restore it">Ask a board admin</span>}
                </div>
                {isOpen && <ItemView id={e.id} />}
              </div>
            );
          })}
        </div>
      )}
      {list && more && (
        <div className="mt-3 text-center">
          <Button busy={busy} onClick={() => void run(async () => { const r = await fetchPage(more); setList((l) => [...(l ?? []), ...r.entries.filter((x) => !(l ?? []).some((y) => keyOf(y) === keyOf(x)))]); setMore(r.more); })}>Show older</Button>
        </div>
      )}
      {board && (
        <RestoreBoard board={board} folders={board.workspaceId === ws.workspace.id ? ws.folders : null} onClose={() => setBoard(null)}
          onDone={() => { gone(board); setBoard(null); }} />
      )}
      {placing && <PlaceItem entry={placing} onClose={() => setPlacing(null)} onDone={() => { gone(placing); setPlacing(null); }} />}
    </div>
  );
}

/** What an archived item holds, read in place. */
function ItemView({ id }: { id: string }) {
  const [v, setV] = useState<ArchivedItemView | null>(null);
  const { run } = useAction();
  useEffect(() => { void run(async () => setV(await api<ArchivedItemView>("GET", `/api/archive/items/${id}`))); }, [id, run]);
  if (!v) return <Spinner label="Reading it…" className="py-4" />;
  return (
    <div className="border-t border-line bg-shell px-4 py-3 text-sm">
      {v.fields.length === 0 ? <p className="text-ink-muted">Its columns are all empty.</p> : (
        <dl className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-x-3 gap-y-1">
          {v.fields.map((f, i) => (<div key={i} className="contents"><dt className="truncate text-ink-muted">{f.name}</dt><dd className="break-words">{f.text}</dd></div>))}
        </dl>
      )}
      <p className="mt-2 text-xs text-ink-muted">
        Made <Ago at={v.created} />{v.by ? ` by ${v.by}` : ""} · {v.updates === 0 ? "no updates" : `${v.updates} ${v.updates === 1 ? "update" : "updates"}, back with it when restored`}
      </p>
    </div>
  );
}

/** Restoring an item whose group is archived as well: choose the group it goes to. */
function PlaceItem({ entry, onClose, onDone }: { entry: ArchiveEntry; onClose: () => void; onDone: () => void }) {
  const [detail, setDetail] = useState<BoardDetail | null>(null);
  const [to, setTo] = useState("");
  const { run, busy } = useAction();
  useEffect(() => { void run(async () => { const d = await api<BoardDetail>("GET", `/api/boards/${entry.boardId}`); setDetail(d); setTo(d.groups[0]?.id ?? ""); }); }, [entry.boardId, run]);
  return (
    <Sheet title="Restore item" onClose={onClose}>
      {!detail ? <Spinner label="Reading the board…" className="py-8" /> : (
        <div className="space-y-4 p-4">
          <p className="text-sm"><b className="break-words">{entry.name}</b> was in a group that is archived too, so it needs somewhere to go on {entry.boardName}.</p>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-ink-muted">Restore it to</span>
            <select className={inputCls} value={to} onChange={(e) => setTo(e.target.value)}>{detail.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>
          </label>
          <div className="flex gap-2">
            <Button className="flex-1" onClick={onClose}>Cancel</Button>
            <Button kind="primary" className="flex-1" busy={busy} disabled={!to} onClick={() => void run(async () => { await api("POST", `/api/items/${entry.id}/restore`, { groupId: to }); onDone(); })}><ArchiveRestore size={16} /> Restore item</Button>
          </div>
        </div>
      )}
    </Sheet>
  );
}

/** Restoring a board: choose the folder it comes back to. */
function RestoreBoard({ board, folders: given, onClose, onDone }: { board: ArchiveEntry; folders: Folder[] | null; onClose: () => void; onDone: () => void }) {
  const [folders, setFolders] = useState<Folder[] | null>(given);
  const [folderId, setFolderId] = useState(given?.some((f) => f.id === board.folderId) ? board.folderId! : NONE);
  const { run, busy } = useAction();
  // a board of another team: read that team's folders
  useEffect(() => {
    if (given) return;
    void run(async () => {
      const d = await api<{ folders: Folder[] }>("GET", `/api/workspaces/${board.workspaceId}`);
      setFolders(d.folders); if (d.folders.some((f) => f.id === board.folderId)) setFolderId(board.folderId!);
    });
  }, [given, board.workspaceId, board.folderId, run]);
  return (
    <Sheet title="Restore board" onClose={onClose}>
      {!folders ? <Spinner label="Reading the folders…" className="py-8" /> : (
        <div className="space-y-4 p-4">
          <p className="text-sm">Bring <b className="break-words">{board.name}</b> back to {board.workspaceName}, with everything on it and the people it was shared with.</p>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-ink-muted">Restore it to</span>
            <select className={inputCls} value={folderId} onChange={(e) => setFolderId(e.target.value)}>
              <option value={NONE}>Not in a folder</option>
              {folders.map((f) => <option key={f.id} value={f.id}>{f.name}{f.id === board.folderId ? " (where it was)" : ""}</option>)}
            </select>
          </label>
          <div className="flex gap-2">
            <Button className="flex-1" onClick={onClose}>Cancel</Button>
            <Button kind="primary" className="flex-1" busy={busy}
              onClick={() => void run(async () => { await api("POST", `/api/boards/${board.id}/restore`, { folderId: folderId || null }); onDone(); })}>
              <ArchiveRestore size={16} /> Restore board
            </Button>
          </div>
        </div>
      )}
    </Sheet>
  );
}

/** One board's archive: groups (with their items), single items, columns and rules. */
export function BoardArchive({ detail, ws, reload }: { detail: BoardDetail; ws: WsDetail | null; reload: () => Promise<void> }) {
  const [arc, setArc] = useState<Contents | null>(null);
  /** where each single item is to go back to, when not its own group */
  const [dest, setDest] = useState<Record<string, string>>({});
  const { run, busy } = useAction();
  const boardId = detail.board.id;
  const load = useCallback(async () => {
    await run(async () => setArc(await api<Contents>("GET", `/api/boards/${boardId}/archive`)));
  }, [boardId, run]);
  useEffect(() => { void load(); }, [load]);
  const act = (fn: () => Promise<unknown>) => run(async () => { await fn(); await Promise.all([load(), reload()]); });

  if (!arc) return <Spinner label="Opening the archive…" className="py-8" />;
  const canManage = detail.board.access === "manage";
  const empty = !arc.groups.length && !arc.items.length && !arc.columns.length && !arc.rules.length;
  const ctx = { columns: detail.columns, groups: detail.groups, boards: ws?.boards ?? [], people: ws?.members ?? [] };
  const row = "flex flex-wrap items-center gap-2 border-b border-line px-3 py-2 last:border-0";
  const heading = "border-b border-line px-3 py-2 text-xs font-semibold uppercase tracking-wide text-ink-muted";
  const whenLine = (at: string | null) => at && <span className="block text-xs text-ink-muted">archived <Ago at={at} /></span>;
  const restore = (onClick: () => void, label = "Restore") => <Button busy={busy} onClick={onClick}><ArchiveRestore size={16} /> {label}</Button>;

  return (
    <div className="space-y-4">
      <p className="text-sm text-ink-muted">Everything archived from this board is kept here and can be put back.</p>
      {empty && <p className="rounded-xl border border-dashed border-line p-6 text-center text-sm text-ink-muted">Nothing has been archived from this board.</p>}

      {arc.groups.length > 0 && (
        <div className="rounded-xl border border-line">
          <p className={heading}>Groups</p>
          {arc.groups.map((g) => (
            <div key={g.id} className={row}>
              <span className="size-3 shrink-0 rounded-full" style={{ backgroundColor: g.color }} />
              <span className="min-w-0 flex-1 text-sm"><span className="block truncate font-medium">{g.name}</span>
                <span className="block text-xs text-ink-muted">comes back with {g.itemCount.toLocaleString()} {g.itemCount === 1 ? "item" : "items"}</span>{whenLine(g.archivedAt)}</span>
              {canManage && restore(() => void act(() => api("POST", `/api/groups/${g.id}/restore`)))}
            </div>
          ))}
        </div>
      )}

      {arc.items.length > 0 && (
        <div className="rounded-xl border border-line">
          <p className={heading}>Items</p>
          {arc.items.map((it) => {
            const home = !it.groupArchived && detail.groups.some((g) => g.id === it.groupId);
            const to = dest[it.id] ?? (home ? it.groupId : detail.groups[0]?.id ?? "");
            return (
              <div key={it.id} className={row}>
                <span className="min-w-0 flex-1 basis-40 text-sm"><span className="block truncate font-medium">{it.name}</span>
                  <span className="block truncate text-xs text-ink-muted">was in {it.groupName}{it.groupArchived ? " (archived)" : ""}</span>{whenLine(it.archivedAt)}</span>
                <span className="w-36 shrink-0">
                  <select className={inputCls} value={to} aria-label={`Restore ${it.name} to`} onChange={(e) => setDest((d) => ({ ...d, [it.id]: e.target.value }))}>
                    {detail.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                  </select>
                </span>
                {restore(() => void act(() => api("POST", `/api/items/${it.id}/restore`, to === it.groupId && home ? {} : { groupId: to })))}
              </div>
            );
          })}
          {arc.items.length >= 500 && <p className="px-3 py-2 text-xs text-ink-muted">Showing the 500 most recently archived.</p>}
        </div>
      )}

      {arc.columns.length > 0 && (
        <div className="rounded-xl border border-line">
          <p className={heading}>Columns</p>
          {arc.columns.map((c) => (
            <div key={c.id} className={row}>
              <span className="min-w-0 flex-1 text-sm"><span className="block truncate font-medium">{c.name}</span>
                <span className="block text-xs text-ink-muted">comes back with every item's value</span>{whenLine(c.archivedAt)}</span>
              {canManage && restore(() => void act(() => api("POST", `/api/columns/${c.id}/restore`)))}
            </div>
          ))}
        </div>
      )}

      {arc.rules.length > 0 && (
        <div className="rounded-xl border border-line">
          <p className={heading}>Rules</p>
          {arc.rules.map((a) => (
            <div key={a.id} className={row}>
              <Zap size={16} className="shrink-0 text-ink-muted" />
              <span className="min-w-0 flex-1 basis-40 text-sm">{describeAutomation(a, ctx)}.{whenLine(a.archivedAt)}</span>
              {canManage && restore(() => void act(() => api("POST", `/api/automations/${a.id}/restore`)))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
