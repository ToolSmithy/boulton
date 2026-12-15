import { useState } from "react";
import { Archive, ArrowRightLeft, Crown, Lock, Pencil, Plus, Trash2, Users, X, Zap } from "lucide-react";
import {
  describeAutomation, SWATCHES,
  type Action, type Automation, type BoardDetail, type BoardRole, type Column, type ColumnType, type StatusLabel, type Trigger, type Workspace,
} from "@shared";
import { api, navigate } from "../api.ts";
import type { WsDetail } from "../App.tsx";
import { ArchiveBoard, MoveBoard } from "./DeleteDialogs.tsx";
import { BoardArchive } from "./Archive.tsx";
import { EmojiGrid } from "../EmojiGrid.tsx";
import { Avatar, BoardIcon, Button, ConfirmButton, cx, Field, inkOn, inputCls, Sheet, useAction } from "../ui.tsx";
import { Grip, reorder, startDrag, type Drop } from "../drag.tsx";
import { ColourPicker } from "../ColourPicker.tsx";

const TYPE_NAMES: Record<ColumnType, string> = { status: "Status", text: "Text", date: "Date", person: "Person", number: "Number", link: "Link" };
const TABS = ["Columns", "Rules", "Sharing", "Board", "Archive"] as const;

export type SettingsTab = (typeof TABS)[number];

export function BoardSettings({ detail, ws, meId, teams, reload, onClose, initialTab = "Columns" }: {
  detail: BoardDetail; ws: WsDetail | null; meId: string;
  /** every team the person is on (a board can move to another of them) */
  teams: Workspace[];
  reload: () => Promise<void>; onClose: () => void; initialTab?: SettingsTab;
}) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  return (
    <Sheet wide title={`${detail.board.name} — settings`} onClose={onClose}>
      <div className="sticky top-0 z-10 flex gap-0.5 overflow-x-auto border-b border-line bg-card px-2 pt-2">
        {TABS.map((t) => (
          <button key={t} onClick={() => setTab(t)}
            className={cx("shrink-0 rounded-t-lg px-2.5 py-2 text-sm font-medium", tab === t ? "border-b-2 border-accent text-accent" : "text-ink-muted")}>{t}</button>
        ))}
      </div>
      <div className="p-4">
        {tab === "Columns" && <Columns detail={detail} reload={reload} />}
        {tab === "Rules" && <Rules detail={detail} ws={ws} reload={reload} />}
        {tab === "Sharing" && <Sharing detail={detail} ws={ws} reload={reload} />}
        {tab === "Board" && <BoardTab detail={detail} meId={meId} teams={teams} reload={reload} onClose={onClose} />}
        {tab === "Archive" && <BoardArchive detail={detail} ws={ws} reload={reload} />}
      </div>
    </Sheet>
  );
}

// ---------- columns ----------

function Columns({ detail, reload }: { detail: BoardDetail; reload: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [type, setType] = useState<ColumnType>("status");
  const [open, setOpen] = useState<string | null>(null);
  const { run, busy } = useAction();
  const act = (fn: () => Promise<unknown>) => run(async () => { await fn(); await reload(); });
  const drop = (d: Drop) => {
    const moved = detail.columns.find((c) => c.id === d.id);
    if (!moved) return;
    const ids = reorder(detail.columns, moved, d).map((c) => c.id);
    if (ids.join() !== detail.columns.map((c) => c.id).join()) void act(() => api("PUT", `/api/boards/${detail.board.id}/columns/order`, { ids }));
  };
  // how many items have something in each column, for the warning before archiving one
  const filled = (c: Column) => detail.items.filter((it) => it.values[c.id] !== undefined && it.values[c.id] !== null && it.values[c.id] !== "").length;
  return (
    <div className="space-y-3">
      <p className="text-sm text-ink-muted">Drag a column by its handle to change the order. Open one to rename it, change its labels or archive it.</p>
      <div className="space-y-2">
      {detail.columns.map((c) => (
        <div key={c.id} data-drop="col" data-drop-id={c.id} className="rounded-xl border border-line bg-card">
          <div className="flex items-center">
            {detail.columns.length > 1 && <Grip label={c.name} className="h-10 w-7" onPointerDown={(e) => { setOpen(null); startDrag(e, { kind: "col", id: c.id, label: c.name, onDrop: drop }); }} />}
            <button className={cx("flex min-w-0 flex-1 items-center gap-3 py-2.5 pr-3 text-left", detail.columns.length > 1 ? "pl-1" : "pl-3")} onClick={() => setOpen(open === c.id ? null : c.id)}>
              <span className="min-w-0 flex-1 truncate font-medium">{c.name}</span>
              <span className="rounded-full bg-line px-2 py-0.5 text-xs text-ink-muted">{TYPE_NAMES[c.type]}</span>
            </button>
          </div>
          {open === c.id && <ColumnEditor key={c.id} col={c} busy={busy} act={act} filled={filled(c)} />}
        </div>
      ))}
      </div>
      <form className="rounded-xl border border-dashed border-line p-3"
        onSubmit={(e) => { e.preventDefault(); void act(async () => { await api("POST", `/api/boards/${detail.board.id}/columns`, { name, type }); setName(""); }); }}>
        <p className="mb-2 text-sm font-semibold">Add a column</p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input className={inputCls} placeholder="Column name" value={name} onChange={(e) => setName(e.target.value)} />
          <select className={`${inputCls} sm:w-32`} value={type} onChange={(e) => setType(e.target.value as ColumnType)}>
            {(Object.keys(TYPE_NAMES) as ColumnType[]).map((t) => <option key={t} value={t}>{TYPE_NAMES[t]}</option>)}
          </select>
          <Button type="submit" kind="primary" busy={busy} disabled={!name.trim()}><Plus size={16} /> Add</Button>
        </div>
      </form>
    </div>
  );
}

function ColumnEditor({ col, busy, act, filled }: { col: Column; busy: boolean; act: (fn: () => Promise<unknown>) => Promise<unknown>; /** items with something in this column */ filled: number }) {
  const [name, setName] = useState(col.name);
  const [labels, setLabels] = useState<StatusLabel[]>(col.settings.labels ?? []);
  const [picking, setPicking] = useState<string | null>(null);
  const dirty = name.trim() !== col.name || JSON.stringify(labels) !== JSON.stringify(col.settings.labels ?? []);
  const setLabel = (id: string, patch: Partial<StatusLabel>) => setLabels((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  return (
    <div className="space-y-3 border-t border-line p-3">
      <Field label="Name"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} /></Field>
      {col.type === "status" && (
        <Field label="Labels" hint="Removing a label that items still use leaves those items blank in this column.">
          <div className="space-y-2">
            {labels.map((l) => (
              <div key={l.id}>
                <div className="flex items-center gap-2">
                  <button type="button" aria-label="Change colour" onClick={() => setPicking(picking === l.id ? null : l.id)}
                    className="size-9 shrink-0 rounded-lg text-xs font-bold" style={{ backgroundColor: l.color, color: inkOn(l.color) }}>Aa</button>
                  <input className={inputCls} value={l.text} onChange={(e) => setLabel(l.id, { text: e.target.value })} />
                  <button type="button" aria-label={`Remove ${l.text}`} onClick={() => setLabels((ls) => ls.filter((x) => x.id !== l.id))}
                    className="grid size-9 shrink-0 place-items-center rounded-full text-ink-muted hover:bg-line/50"><Trash2 size={16} /></button>
                </div>
                {picking === l.id && <div className="mt-2 rounded-xl border border-line p-2.5"><ColourPicker value={l.color} onPick={(c) => { setLabel(l.id, { color: c }); setPicking(null); }} /></div>}
              </div>
            ))}
            <Button onClick={() => setLabels((ls) => [...ls, { id: crypto.randomUUID().slice(0, 8), text: "New label", color: SWATCHES[ls.length % SWATCHES.length] }])}>
              <Plus size={16} /> Add label
            </Button>
          </div>
        </Field>
      )}
      {filled > 0 && <p className="rounded-lg bg-warn/10 px-3 py-2 text-xs text-ink">{filled} {filled === 1 ? "item has" : "items have"} something in this column. Archiving hides the column from everyone; what is in it is kept, and comes back if the column is restored from the Archive tab.</p>}
      <div className="flex gap-2">
        <Button kind="primary" className="flex-1" busy={busy} disabled={!dirty || !name.trim()}
          onClick={() => act(() => api("PATCH", `/api/columns/${col.id}`, { name, ...(col.type === "status" ? { labels } : {}) }))}>Save changes</Button>
        <ConfirmButton busy={busy} confirm={filled > 0 ? `Yes, hide it from ${filled} ${filled === 1 ? "item" : "items"}` : "Yes, archive it"} onConfirm={() => act(() => api("DELETE", `/api/columns/${col.id}`))}>Archive column</ConfirmButton>
      </div>
    </div>
  );
}

// ---------- rules (automations) ----------

const ACTION_NAMES: Record<Action["type"], string> = {
  move_to_group: "Move the item to a group",
  move_to_board: "Move the item to another board",
  create_item: "Create a copy in another board",
  set_date_today: "Set a date to today",
  set_status: "Set a status",
  notify: "Notify someone",
  post_update: "Post an update on the item",
  archive: "Archive the item",
  come_back: "Send it away, bring it back or archive it later",
};

function Rules({ detail, ws, reload }: { detail: BoardDetail; ws: WsDetail | null; reload: () => Promise<void> }) {
  const [adding, setAdding] = useState(false);
  const [changing, setChanging] = useState<string | null>(null);
  const { run, busy } = useAction();
  const act = (fn: () => Promise<unknown>) => run(async () => { await fn(); await reload(); });
  const ctx = { columns: detail.columns, groups: detail.groups, boards: ws?.boards ?? [], people: ws?.members ?? [] };
  return (
    <div className="space-y-3">
      <p className="text-sm text-ink-muted">Rules do the filing for you: when something happens to an item, Boulton carries out the steps you list — every time, for everyone.</p>
      {detail.automations.length === 0 && !adding && <p className="rounded-xl border border-dashed border-line p-6 text-center text-sm text-ink-muted">No rules on this board yet.</p>}
      {detail.automations.map((a: Automation) => changing === a.id
        ? <RuleBuilder key={a.id} detail={detail} ws={ws} rule={a} onDone={async (saved) => { setChanging(null); if (saved) await reload(); }} />
        : (
        <div key={a.id} className={cx("flex items-start gap-3 rounded-xl border border-line p-3", !a.enabled && "opacity-60")}>
          <Zap size={18} className="mt-0.5 shrink-0 text-accent" />
          <p className="min-w-0 flex-1 text-sm">{describeAutomation(a, ctx)}.</p>
          <label className="flex shrink-0 items-center gap-1.5 text-xs text-ink-muted">
            <input type="checkbox" className="size-4 accent-[var(--color-accent)]" checked={a.enabled} disabled={busy}
              onChange={(e) => act(() => api("PATCH", `/api/automations/${a.id}`, { enabled: e.target.checked }))} /> On
          </label>
          <button aria-label="Change this rule" title="Change this rule" onClick={() => { setAdding(false); setChanging(a.id); }}
            className="grid size-9 shrink-0 place-items-center rounded-lg border border-line text-ink-muted hover:bg-line/50 hover:text-ink"><Pencil size={15} /></button>
          <ConfirmButton busy={busy} confirm="Archive" onConfirm={() => act(() => api("DELETE", `/api/automations/${a.id}`))}><Archive size={16} /></ConfirmButton>
        </div>
      ))}
      {adding
        ? <RuleBuilder detail={detail} ws={ws} onDone={async (saved) => { setAdding(false); if (saved) await reload(); }} />
        : <Button kind="primary" onClick={() => { setChanging(null); setAdding(true); }}><Plus size={16} /> New rule</Button>}
    </div>
  );
}

function RuleBuilder({ detail, ws, onDone, rule }: { detail: BoardDetail; ws: WsDetail | null; onDone: (saved: boolean) => void;
  /** an existing rule to change, instead of making a new one */
  rule?: Automation }) {
  const statusCols = detail.columns.filter((c) => c.type === "status");
  const dateCols = detail.columns.filter((c) => c.type === "date");
  const otherBoards = (ws?.boards ?? []).filter((b) => b.id !== detail.board.id && b.access !== "view");
  const people = ws?.members ?? [];
  const firstStatus = statusCols[0];
  const [trigger, setTrigger] = useState<Trigger>(rule ? rule.trigger :
    firstStatus ? { type: "status_changed", columnId: firstStatus.id, labelId: firstStatus.settings.labels?.[0]?.id ?? "" } : { type: "item_created" });
  const [actions, setActions] = useState<Action[]>(rule ? rule.actions.map((a) => ({ ...a })) : []);
  const { run, busy } = useAction();

  const blank = (type: Action["type"]): Action | null => {
    switch (type) {
      case "move_to_group": return { type, groupId: detail.groups[0].id };
      case "move_to_board": case "create_item": return otherBoards[0] ? { type, boardId: otherBoards[0].id, groupId: null } : null;
      case "set_date_today": return dateCols[0] ? { type, columnId: dateCols[0].id } : null;
      case "set_status": return firstStatus?.settings.labels?.[0] ? { type, columnId: firstStatus.id, labelId: firstStatus.settings.labels[0].id } : null;
      case "notify": return people[0] ? { type, userId: people[0].id } : null;
      case "post_update": return { type, body: "" };
      case "archive": return { type };
      case "come_back": {
        const col = trigger.type === "status_changed" ? statusCols.find((c) => c.id === trigger.columnId) ?? firstStatus : firstStatus;
        const label = col?.settings.labels?.find((l) => !(trigger.type === "status_changed" && l.id === trigger.labelId));
        const away = detail.groups.find((g) => /follow|remind|wait|later/i.test(g.name)) ?? detail.groups[detail.groups.length - 1];
        return col && label && detail.groups.length > 1 ? { type, days: 7, awayGroupId: away.id, columnId: col.id, labelId: label.id, backGroupId: null } : null;
      }
    }
  };
  const available = (Object.keys(ACTION_NAMES) as Action["type"][]).filter((t) => blank(t) !== null || actions.some((a) => a.type === t));
  const setAction = (i: number, a: Action) => setActions((list) => list.map((x, n) => (n === i ? a : x)));
  const labelsOf = (columnId: string) => detail.columns.find((c) => c.id === columnId)?.settings.labels ?? [];
  const sel = `${inputCls} min-w-0`;
  const ctx = { columns: detail.columns, groups: detail.groups, boards: ws?.boards ?? [], people };

  return (
    <div className="space-y-4 rounded-xl border-2 border-accent/50 p-3">
      <Field label="When">
        <div className="flex flex-col gap-2">
          <select className={sel} value={trigger.type}
            onChange={(e) => setTrigger(e.target.value === "item_created" || !firstStatus ? { type: "item_created" }
              : { type: "status_changed", columnId: firstStatus.id, labelId: firstStatus.settings.labels?.[0]?.id ?? "" })}>
            {firstStatus && <option value="status_changed">A status changes to…</option>}
            <option value="item_created">An item is created</option>
          </select>
          {trigger.type === "status_changed" && (
            <div className="flex gap-2">
              <select className={sel} value={trigger.columnId} aria-label="Which status column"
                onChange={(e) => setTrigger({ type: "status_changed", columnId: e.target.value, labelId: labelsOf(e.target.value)[0]?.id ?? "" })}>
                {statusCols.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              <select className={sel} value={trigger.labelId} aria-label="Which status" onChange={(e) => setTrigger({ ...trigger, labelId: e.target.value })}>
                {labelsOf(trigger.columnId).map((l) => <option key={l.id} value={l.id}>{l.text}</option>)}
              </select>
            </div>
          )}
        </div>
      </Field>

      <Field label="Then">
        <div className="space-y-2">
          {actions.map((a, i) => (
            <div key={i} className="flex items-start gap-2 rounded-lg bg-shell p-2">
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <select className={sel} value={a.type} aria-label="What to do" onChange={(e) => { const b = blank(e.target.value as Action["type"]); if (b) setAction(i, b); }}>
                  {available.map((t) => <option key={t} value={t}>{ACTION_NAMES[t]}</option>)}
                </select>
                {a.type === "move_to_group" && (
                  <select className={sel} value={a.groupId} onChange={(e) => setAction(i, { ...a, groupId: e.target.value })}>
                    {detail.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                  </select>
                )}
                {(a.type === "move_to_board" || a.type === "create_item") && (
                  <>
                    <select className={sel} value={a.boardId} onChange={(e) => setAction(i, { ...a, boardId: e.target.value })}>
                      {otherBoards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </select>
                    <p className="text-xs text-ink-muted">It lands in that board's first group. Columns with the same name and type carry their values across.</p>
                  </>
                )}
                {a.type === "set_date_today" && (
                  <select className={sel} value={a.columnId} onChange={(e) => setAction(i, { ...a, columnId: e.target.value })}>
                    {dateCols.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                )}
                {a.type === "set_status" && (
                  <div className="flex gap-2">
                    <select className={sel} value={a.columnId} onChange={(e) => setAction(i, { ...a, columnId: e.target.value, labelId: labelsOf(e.target.value)[0]?.id ?? "" })}>
                      {statusCols.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                    <select className={sel} value={a.labelId} onChange={(e) => setAction(i, { ...a, labelId: e.target.value })}>
                      {labelsOf(a.columnId).map((l) => <option key={l.id} value={l.id}>{l.text}</option>)}
                    </select>
                  </div>
                )}
                {a.type === "notify" && (
                  <select className={sel} value={a.userId} onChange={(e) => setAction(i, { ...a, userId: e.target.value })}>
                    {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                )}
                {a.type === "come_back" && (
                  <div className="flex flex-col gap-2 text-sm">
                    <label className="flex flex-col gap-1"><span className="text-xs text-ink-muted">It waits in</span>
                      <select className={sel} value={a.awayGroupId} onChange={(e) => setAction(i, { ...a, awayGroupId: e.target.value, backGroupId: a.backGroupId === e.target.value ? null : a.backGroupId })}>
                        {detail.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                      </select>
                    </label>
                    <label className="flex items-center gap-2"><span className="text-xs text-ink-muted">for</span>
                      <span className="w-20"><input type="number" min={1} max={365} className={inputCls} value={a.days} aria-label="How many days"
                        onChange={(e) => setAction(i, { ...a, days: Math.max(1, Math.min(365, Math.round(Number(e.target.value) || 1))) })} /></span>
                      <span className="text-xs text-ink-muted">{a.days === 1 ? "day" : "days"}, until 9 in the morning</span>
                    </label>
                    <label className="flex flex-col gap-1"><span className="text-xs text-ink-muted">When the days are up</span>
                      <select className={sel} value={a.archive ? "archive" : "back"} aria-label="What happens when the days are up"
                        onChange={(e) => setAction(i, e.target.value === "archive" ? { ...a, archive: true, columnId: null, labelId: null, backGroupId: null } : { ...a, archive: false })}>
                        <option value="back">Bring it back</option>
                        <option value="archive">Archive it</option>
                      </select>
                    </label>
                    {!a.archive && (
                      <>
                        <label className="flex flex-col gap-1"><span className="text-xs text-ink-muted">It comes back to</span>
                          <select className={sel} value={a.backGroupId ?? ""} onChange={(e) => setAction(i, { ...a, backGroupId: e.target.value || null })}>
                            <option value="">The group it came from</option>
                            {detail.groups.filter((g) => g.id !== a.awayGroupId).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                          </select>
                        </label>
                        <div className="flex flex-col gap-1"><span className="text-xs text-ink-muted">with this status</span>
                          <div className="flex gap-2">
                            <select className={sel} value={a.columnId ?? ""} aria-label="Status column it comes back with"
                              onChange={(e) => setAction(i, e.target.value ? { ...a, columnId: e.target.value, labelId: labelsOf(e.target.value)[0]?.id ?? "" } : { ...a, columnId: null, labelId: null })}>
                              <option value="">Leave the status as it is</option>
                              {statusCols.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                            </select>
                            {a.columnId && (
                              <select className={sel} value={a.labelId ?? ""} aria-label="Status it comes back with" onChange={(e) => setAction(i, { ...a, labelId: e.target.value })}>
                                {labelsOf(a.columnId).map((l) => <option key={l.id} value={l.id}>{l.text}</option>)}
                              </select>
                            )}
                          </div>
                        </div>
                      </>
                    )}
                    <p className="text-xs text-ink-muted">Items already waiting in that group with the status that sets this rule off are picked up too. If someone changes an item's status while it waits, it is left where it is.</p>
                  </div>
                )}
                {a.type === "post_update" && <input className={inputCls} placeholder="What should the update say?" value={a.body} onChange={(e) => setAction(i, { ...a, body: e.target.value })} />}
              </div>
              <button aria-label="Remove this step" onClick={() => setActions((list) => list.filter((_, n) => n !== i))}
                className="grid size-9 shrink-0 place-items-center rounded-full text-ink-muted hover:bg-line/50"><Trash2 size={16} /></button>
            </div>
          ))}
          <Button onClick={() => { const b = blank(available[0]); if (b) setActions((l) => [...l, b]); }}><Plus size={16} /> Add a step</Button>
        </div>
      </Field>

      {actions.length > 0 && <p className="rounded-lg bg-accent-soft p-3 text-sm text-accent-dark">{describeAutomation({ trigger, actions }, ctx)}.</p>}
      <div className="flex gap-2">
        <Button kind="primary" className="flex-1" busy={busy} disabled={!actions.length}
          onClick={async () => { if (await run(() => rule ? api("PATCH", `/api/automations/${rule.id}`, { trigger, actions }) : api("POST", `/api/boards/${detail.board.id}/automations`, { trigger, actions }))) onDone(true); }}>{rule ? "Save changes" : "Save rule"}</Button>
        <Button kind="ghost" onClick={() => onDone(false)}>Cancel</Button>
      </div>
    </div>
  );
}

// ---------- sharing ----------

const BOARD_ROLE_HELP: Record<BoardRole, string> = { manager: "Admin: changes columns, rules and sharing", editor: "Editor: adds and changes items", viewer: "Viewer: can look, can't change" };

/** Who can open the board, and who its admins are (the crown). The team's
 *  owner and admins are always admins of the boards they can open; more
 *  admins can be chosen board by board. */
function Sharing({ detail, ws, reload }: { detail: BoardDetail; ws: WsDetail | null; reload: () => Promise<void> }) {
  const { run, busy } = useAction();
  const act = (fn: () => Promise<unknown>) => run(async () => { await fn(); await reload(); });
  const b = detail.board;
  const team = ws?.workspace.name ?? "the team";
  const teamAdmin = (id: string) => { const r = ws?.members.find((m) => m.id === id)?.role; return r === "owner" || r === "admin"; };
  // on a board open to the whole team, its owner and admins are in without being added
  const auto = b.privacy === "open" ? (ws?.members ?? []).filter((m) => teamAdmin(m.id) && !detail.members.some((x) => x.id === m.id)) : [];
  const people = [
    ...auto.map((m) => ({ ...m, role: "manager" as BoardRole, added: false })),
    ...detail.members.map((m) => ({ ...m, role: teamAdmin(m.id) ? "manager" as BoardRole : m.role, added: true })),
  ].sort((x, y) => Number(y.role === "manager") - Number(x.role === "manager") || x.name.localeCompare(y.name));
  const notYet = (ws?.members ?? []).filter((m) => !people.some((x) => x.id === m.id));
  const [add, setAdd] = useState("");
  const setRole = (id: string, role: BoardRole) => act(() => api("PUT", `/api/boards/${b.id}/members/${id}`, { role }));
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2">
        {(["open", "private"] as const).map((p) => (
          <button key={p} disabled={busy} onClick={() => p !== b.privacy && act(() => api("PATCH", `/api/boards/${b.id}`, { privacy: p }))}
            className={cx("rounded-lg border p-3 text-left text-sm", b.privacy === p ? "border-accent bg-accent-soft" : "border-line")}>
            <span className="flex items-center gap-1.5 font-semibold">{p === "private" ? <Lock size={14} /> : <Users size={14} />}{p === "open" ? "Whole team" : "Private"}</span>
            <span className="mt-1 block text-xs text-ink-muted">{p === "open" ? "Everyone on the team can see and edit it. Guests only if added below." : "Only the people listed below can see it, not even team owners."}</span>
          </button>
        ))}
      </div>
      <div className="rounded-xl border border-line">
        <p className="flex items-center gap-2 border-b border-line px-3 py-2.5 text-sm">
          {b.privacy === "open" ? <Users size={16} className="shrink-0 text-ink-muted" /> : <Lock size={16} className="shrink-0 text-ink-muted" />}
          {b.privacy === "open" ? <span>Anyone at <b>{team}</b> can open this board</span> : <span>Only these people can open this board</span>}
        </p>
        {people.map((m) => {
          const locked = teamAdmin(m.id);
          const admin = m.role === "manager";
          return (
            <div key={m.id} className="flex items-center gap-2 border-b border-line px-3 py-2 last:border-0">
              <Avatar name={m.name} picture={m.picture} size={30} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{m.name}</span>
                {locked && <span className="block truncate text-xs text-ink-muted">Team admin</span>}
              </span>
              {!admin && (
                <span className="w-24 shrink-0">
                  <select className={`${inputCls} text-sm`} value={m.role} aria-label={`Access for ${m.name}`} disabled={busy} onChange={(e) => setRole(m.id, e.target.value as BoardRole)}>
                    <option value="editor">Editor</option><option value="viewer">Viewer</option>
                  </select>
                </span>
              )}
              <button type="button" disabled={busy || locked} aria-pressed={admin} onClick={() => setRole(m.id, admin ? "editor" : "manager")}
                aria-label={locked ? `${m.name} is a team admin, so always an admin of this board` : admin ? `Stop ${m.name} being an admin of this board` : `Make ${m.name} an admin of this board`}
                title={locked ? "Team admin: always an admin of this team's boards" : admin ? "Admin of this board (click to remove)" : "Make an admin of this board"}
                className={cx("grid size-9 shrink-0 place-items-center rounded-full", admin ? "text-accent" : "text-ink-muted", !locked && "hover:bg-line/50", locked && "cursor-default")}>
                <Crown size={18} className={admin ? "fill-current" : undefined} />
              </button>
              {m.added && !(locked && b.privacy === "open")
                ? <ConfirmButton busy={busy} confirm="Remove" onConfirm={() => act(() => api("DELETE", `/api/boards/${b.id}/members/${m.id}`))}><X size={16} /></ConfirmButton>
                : <span className="w-[46px] shrink-0" />}
            </div>
          );
        })}
      </div>
      <p className="text-xs text-ink-muted">
        <Crown size={12} className="mr-1 inline fill-current text-accent" />Admins change the board's columns, rules and sharing, and can archive it.
        The team's owner and admins are always admins of its boards; choose more for this board with the crown.
      </p>
      {notYet.length > 0 && (
        <form className="space-y-2 rounded-xl border border-dashed border-line p-3"
          onSubmit={(e) => { e.preventDefault(); const id = add || notYet[0].id; void act(async () => { await api("PUT", `/api/boards/${b.id}/members/${id}`, { role: "editor" }); setAdd(""); }); }}>
          <p className="text-sm font-semibold">Add someone from the team</p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <select className={inputCls} value={add || notYet[0].id} onChange={(e) => setAdd(e.target.value)}>
              {notYet.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.role})</option>)}
            </select>
            <Button type="submit" kind="primary" busy={busy}>Add</Button>
          </div>
          <p className="text-xs text-ink-muted">They join as an editor ({BOARD_ROLE_HELP.editor.split(": ")[1]}). Use the crown to make them an admin.</p>
        </form>
      )}
    </div>
  );
}

// ---------- the board itself ----------

function BoardTab({ detail, meId, teams, reload, onClose }: { detail: BoardDetail; meId: string; teams: Workspace[]; reload: () => Promise<void>; onClose: () => void }) {
  const [moving, setMoving] = useState(false);
  const others = teams.filter((t) => t.id !== detail.board.workspaceId && t.role !== "guest");
  const [name, setName] = useState(detail.board.name);
  const [deleting, setDeleting] = useState(false);
  const [icon, setIcon] = useState(detail.board.icon ?? "");
  const { run, busy } = useAction();
  const saveIcon = (v: string | null) => { setIcon(v ?? ""); void run(async () => { await api("PATCH", `/api/boards/${detail.board.id}`, { icon: v }); await reload(); }); };
  return (
    <div className="space-y-6">
      <Field label="Board name">
        <div className="flex gap-2">
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} />
          <Button busy={busy} disabled={!name.trim() || name === detail.board.name}
            onClick={() => run(async () => { await api("PATCH", `/api/boards/${detail.board.id}`, { name }); await reload(); })}>Rename</Button>
        </div>
      </Field>
      <div>
        <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-ink-muted">Icon</span>
        <div className="mb-2 flex items-center gap-2">
          <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-line"><BoardIcon icon={detail.board.icon} size={20} /></span>
          <input className={inputCls} value={icon} onChange={(e) => setIcon(e.target.value)} placeholder="Type or paste any emoji" aria-label="Board icon" />
          <Button busy={busy} disabled={!icon.trim() || icon.trim() === (detail.board.icon ?? "")} onClick={() => saveIcon(icon.trim())}>Use</Button>
          {detail.board.icon && <Button kind="ghost" busy={busy} onClick={() => saveIcon(null)}>No icon</Button>}
        </div>
        <EmojiGrid value={detail.board.icon} disabled={busy} onPick={saveIcon} />
        <p className="mt-1 text-xs text-ink-muted">The icon shows beside the board's name everywhere. With none chosen, the plain board symbol shows.</p>
      </div>
      {others.length > 0 && (
        <div className="rounded-xl border border-line p-3">
          <p className="mb-2 text-sm text-ink-muted">Move this board, with everything on it, to another of your teams.</p>
          <Button onClick={() => setMoving(true)}><ArrowRightLeft size={16} /> Move to another team…</Button>
        </div>
      )}
      {moving && (
        <MoveBoard board={detail.board} teams={others} onClose={() => setMoving(false)}
          onMoved={async () => { setMoving(false); onClose(); await reload(); }} />
      )}
      <div className="rounded-xl border border-line p-3">
        <p className="mb-2 text-sm text-ink-muted">Archiving takes the board off everyone's list. It is kept whole and can be restored from the Archive.</p>
        <Button onClick={() => setDeleting(true)}><Archive size={16} /> Archive board…</Button>
      </div>
      {deleting && (
        <ArchiveBoard board={detail.board} meId={meId} onClose={() => setDeleting(false)}
          onArchived={() => { setDeleting(false); onClose(); navigate("/"); }} />
      )}
    </div>
  );
}
