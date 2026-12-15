// Permissions, board loading, item changes and the automation runner.
// Everything that touches the database but is not an HTTP route lives here.

import { randomUUID } from "node:crypto";
import type { Db } from "./db.ts";
import {
  addDays, hourIn, matching, todayIn,
  type Access, type Action, type Automation, type BoardDetail, type BoardEvent, type BoardMember,
  type BoardRole, type BoardSummary, type Column, type Group, type Item, type Privacy, type Role,
} from "./shared.ts";

export const uid = () => randomUUID();

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export function fail(status: number, message: string): never {
  throw new HttpError(status, message);
}

export interface Actor { userId: string; tz: string }

export interface BoardRow { icon?: string | null; archivedAt?: string | null; id: string; workspaceId: string; name: string; privacy: Privacy; ord: number; archived: boolean; createdBy: string; folder?: string | null; folderId?: string | null; folderName?: string | null; source?: string | null; nameWidth?: number | null }

const j = (v: unknown) => JSON.stringify(v);

/** SQL: is board `b` inside a private folder that person $2 was not chosen for? */
export const FOLDER_SHUT = `exists (select 1 from folders fo where fo.id = b.folder_id and fo.privacy = 'private'
  and not exists (select 1 from folder_members fm where fm.folder_id = fo.id and fm.user_id = $2))`;

// ---------- permissions ----------

export async function wsRole(db: Db, userId: string, workspaceId: string): Promise<Role | null> {
  const r = await db.query<{ role: Role }>(
    "select role from memberships where workspace_id = $1 and user_id = $2", [workspaceId, userId]);
  return r[0]?.role ?? null;
}

export function accessFor(role: Role | null, privacy: Privacy, boardRole: BoardRole | null): Access {
  if (!role) return "none";
  const viaBoard: Access = boardRole === "manager" ? "manage" : boardRole === "editor" ? "edit" : boardRole === "viewer" ? "view" : "none";
  // A private board is visible ONLY to the people added to it — not even
  // workspace owners get in uninvited. Guests see nothing they weren't added to.
  // The team's owner and admins are always admins of the boards they are on.
  if ((role === "owner" || role === "admin") && boardRole) return "manage";
  if (privacy === "private" || role === "guest") return viaBoard;
  if (role === "owner" || role === "admin") return "manage";
  return viaBoard === "manage" ? "manage" : "edit";
}

export async function boardAccess(db: Db, userId: string, boardId: string, archived = false): Promise<{ board: BoardRow; access: Access }> {
  const rows = await db.query<BoardRow & { role: Role | null; boardRole: BoardRole | null; folderShut: boolean }>(
    `select b.*, m.role, bm.role as board_role, (${FOLDER_SHUT}) as folder_shut
       from boards b
       left join memberships m on m.workspace_id = b.workspace_id and m.user_id = $2
       left join board_members bm on bm.board_id = b.id and bm.user_id = $2
      where b.id = $1 and b.archived = $3`, [boardId, userId, archived]);
  const row = rows[0];
  // a private folder hides everything in it from the people not chosen for it
  const access = row && !row.folderShut ? accessFor(row.role, row.privacy, row.boardRole) : "none";
  // Same answer for "doesn't exist" and "not yours" so private boards can't be probed.
  if (!row || access === "none") fail(404, "That board doesn't exist, or you haven't been given access to it.");
  return { board: row, access };
}

const RANK: Record<Access, number> = { none: 0, view: 1, edit: 2, manage: 3 };
export async function requireBoard(db: Db, userId: string, boardId: string, need: Access, archived = false) {
  const res = await boardAccess(db, userId, boardId, archived);
  if (RANK[res.access] < RANK[need]) {
    fail(403, need === "manage" ? "Only people who manage this board can change that." : "You can view this board but not change it.");
  }
  return res;
}

export async function listBoards(db: Db, userId: string, workspaceId: string, archived = false): Promise<(BoardSummary & { archivedAt: string | null })[]> {
  const role = await wsRole(db, userId, workspaceId);
  const rows = await db.query<BoardRow & { boardRole: BoardRole | null; itemCount: number; favOrd: number | null; folderShut: boolean }>(
    `select b.*, bm.role as board_role, (${FOLDER_SHUT}) as folder_shut,
            (select fo.name from folders fo where fo.id = b.folder_id) as folder_name,
            (select f.ord from favourites f where f.board_id = b.id and f.user_id = $2) as fav_ord,
            (select count(*)::int from items i where i.board_id = b.id and not i.archived) as item_count
       from boards b
       left join board_members bm on bm.board_id = b.id and bm.user_id = $2
      where b.workspace_id = $1 and b.archived = $3
      order by b.ord, b.created_at`, [workspaceId, userId, archived]);
  return rows
    .map((b) => ({ icon: b.icon ?? null, archivedAt: b.archivedAt ?? null, id: b.id, workspaceId: b.workspaceId, name: b.name, privacy: b.privacy, ord: b.ord, access: b.folderShut ? "none" as Access : accessFor(role, b.privacy, b.boardRole), itemCount: b.itemCount, folderId: b.folderId ?? null, folder: b.folderName ?? null, source: b.source ?? null, favourite: b.favOrd !== null && b.favOrd !== undefined, favOrd: b.favOrd ?? null }))
    .filter((b) => b.access !== "none");
}

// ---------- loading ----------

export async function loadBoard(db: Db, board: BoardRow, access: Access): Promise<BoardDetail> {
  const [groups, columns, items, automations, members] = await Promise.all([
    db.query<Group>("select id, board_id, name, color, ord from groups where board_id = $1 and not archived order by ord", [board.id]),
    db.query<Column>("select * from columns where board_id = $1 and not archived order by ord", [board.id]),
    db.query<Item>(
      `select i.*, coalesce(u.n, 0) as update_count,
              (select min(r.due_on) from reminders r where r.item_id = i.id and r.state = 'waiting') as back_on,
              exists (select 1 from reminders r where r.item_id = i.id and r.state = 'waiting' and r.action->>'archive' = 'true') as back_archive from items i
         left join (select item_id, count(*)::int as n from updates
                     where not archived and item_id in (select id from items where board_id = $1) group by item_id) u on u.item_id = i.id
        where i.board_id = $1 and not i.archived order by i.ord, i.created_at`, [board.id]),
    db.query<Automation>("select id, board_id, enabled, trigger, actions from automations where board_id = $1 and not archived order by created_at", [board.id]),
    db.query<BoardMember>(
      `select u.id, u.email, u.name, u.picture, bm.role from board_members bm
         join users u on u.id = bm.user_id where bm.board_id = $1 order by u.name`, [board.id]),
  ]);
  return {
    board: { icon: board.icon ?? null, id: board.id, workspaceId: board.workspaceId, name: board.name, privacy: board.privacy, ord: board.ord, access, folderId: board.folderId ?? null, nameWidth: board.nameWidth ?? null },
    groups, columns, items, automations, members,
  };
}

async function getItem(db: Db, itemId: string): Promise<Item & { archived: boolean }> {
  const r = await db.query<Item & { archived: boolean }>("select * from items where id = $1", [itemId]);
  return r[0] ?? fail(404, "That item no longer exists.");
}

export async function endOrd(db: Db, groupId: string, top = false): Promise<number> {
  const r = await db.query<{ hi: number | null; lo: number | null }>("select max(ord) as hi, min(ord) as lo from items where group_id = $1 and not archived", [groupId]);
  return top ? (r[0]?.lo ?? 1) - 1 : (r[0]?.hi ?? 0) + 1;
}

export async function notify(db: Db, userId: string, body: string, itemId: string | null, boardId: string | null) {
  await db.query("insert into notifications (id, user_id, item_id, board_id, body) values ($1,$2,$3,$4,$5)",
    [uid(), userId, itemId, boardId, body]);
}

// ---------- item changes ----------

export interface ItemPatch { name?: string; groupId?: string; ord?: number; values?: Record<string, unknown> }

/** Boards (and people) a change touched, so the caller knows who to tell. */
export interface Touched { boards: Set<string>; users: Set<string> }
export const newTouched = (): Touched => ({ boards: new Set(), users: new Set() });

export async function createItem(db: Db, actor: Actor, boardId: string, groupId: string, name: string,
  values: Record<string, unknown>, touched: Touched, fire = true, top = false): Promise<Item> {
  const id = uid();
  await db.query(
    `insert into items (id, board_id, group_id, name, ord, "values", created_by) values ($1,$2,$3,$4,$5,$6::jsonb,$7)`,
    [id, boardId, groupId, name, await endOrd(db, groupId, top), j(values), actor.userId]);
  touched.boards.add(boardId);
  if (fire) await fireEvent(db, actor, { type: "item_created", itemId: id }, touched, 0);
  return getItem(db, id);
}

export async function patchItem(db: Db, actor: Actor, itemId: string, patch: ItemPatch, touched: Touched, depth = 0): Promise<void> {
  const item = await getItem(db, itemId);
  const columns = await db.query<Column>("select * from columns where board_id = $1", [item.boardId]);
  const values = { ...item.values };
  const events: BoardEvent[] = [];

  for (const [colId, v] of Object.entries(patch.values ?? {})) {
    const col = columns.find((c) => c.id === colId);
    if (!col) continue; // a column deleted while the client was offline — ignore, don't fail the save
    const before = values[colId] ?? null;
    if (v === null || v === "") delete values[colId];
    else values[colId] = v;
    const after = values[colId] ?? null;
    if (before === after) continue;
    if (col.type === "status" && typeof after === "string") {
      events.push({ type: "status_changed", itemId, columnId: colId, labelId: after });
    }
    if (col.type === "person" && typeof after === "string" && after !== actor.userId) {
      await notify(db, after, `You were assigned to "${patch.name ?? item.name}"`, itemId, item.boardId);
      touched.users.add(after);
    }
  }

  let groupId = item.groupId;
  let ord = patch.ord ?? item.ord;
  if (patch.groupId && patch.groupId !== item.groupId) {
    const g = await db.query("select id from groups where id = $1 and board_id = $2 and not archived", [patch.groupId, item.boardId]);
    if (!g.length) fail(400, "That group isn't on this board.");
    groupId = patch.groupId;
    if (patch.ord === undefined) ord = await endOrd(db, groupId);
  }

  await db.query(
    `update items set name = $2, group_id = $3, ord = $4, "values" = $5::jsonb, updated_at = now(), updated_by = $6 where id = $1`,
    [itemId, (patch.name ?? item.name).trim() || item.name, groupId, ord, j(values), actor.userId]);
  touched.boards.add(item.boardId);

  for (const ev of events) await fireEvent(db, actor, ev, touched, depth);
}

// ---------- moving between boards ----------

/** Carry an item's values to another board: same-named columns of the same
 *  type line up, status labels line up by their text, and anything with no
 *  home is kept as plain text under "_carried" so nothing is silently lost. */
/** `choices` = the mover's own decisions, by source column id: a target column's id,
 *  "keep" (carried with the item as a note) or "drop" (left behind). Columns with no
 *  choice line up by name and type, as a rule's move does. `say` puts a value into words. */
export function mapValues(values: Record<string, unknown>, from: Column[], to: Column[],
  choices: Record<string, string> = {}, say?: (src: Column, v: unknown) => string | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const carried: Record<string, string> = { ...((values._carried as Record<string, string>) ?? {}) };
  for (const src of from) {
    const v = values[src.id];
    if (v === undefined || v === null) continue;
    const label = src.type === "status" ? src.settings.labels?.find((l) => l.id === v) : undefined;
    const text = say?.(src, v) ?? (label ? label.text : String(v));
    const choice = choices[src.id];
    if (choice === "drop") continue;
    if (choice === "keep") { carried[src.name] = text; continue; }
    const dst = choice
      ? to.find((c) => c.id === choice && (c.type === src.type || c.type === "text"))
      : to.find((c) => c.type === src.type && c.name.trim().toLowerCase() === src.name.trim().toLowerCase());
    if (dst && dst.type === "text" && src.type !== "text") { out[dst.id] = text; continue; }
    if (dst && src.type === "status") {
      const match = dst.settings.labels?.find((l) => l.text.trim().toLowerCase() === label?.text.trim().toLowerCase());
      if (match) { out[dst.id] = match.id; continue; }
    } else if (dst) { out[dst.id] = v; continue; }
    carried[src.name] = text;
  }
  // values that were already carried and now find a text column come home
  for (const dst of to) {
    if (dst.type === "text" && out[dst.id] === undefined && carried[dst.name] !== undefined) {
      out[dst.id] = carried[dst.name];
      delete carried[dst.name];
    }
  }
  if (Object.keys(carried).length) out._carried = carried;
  return out;
}

async function targetGroup(db: Db, boardId: string, groupId: string | null): Promise<string | null> {
  const groups = await db.query<Group>("select * from groups where board_id = $1 and not archived order by ord", [boardId]);
  return (groups.find((g) => g.id === groupId) ?? groups[0])?.id ?? null;
}

// ---------- automations ----------

const MAX_DEPTH = 5; // a rule that sets a status can set off another rule; this stops loops

async function describeEvent(db: Db, ev: BoardEvent, item: Item): Promise<string> {
  if (ev.type === "item_created") return `"${item.name}" was created`;
  const col = (await db.query<Column>("select * from columns where id = $1", [ev.columnId]))[0];
  const label = col?.settings.labels?.find((l) => l.id === ev.labelId)?.text ?? "a new status";
  return `"${item.name}": ${col?.name ?? "Status"} changed to ${label}`;
}

export async function fireEvent(db: Db, actor: Actor, ev: BoardEvent, touched: Touched, depth: number): Promise<void> {
  if (depth >= MAX_DEPTH) return;
  const start = await getItem(db, ev.itemId);
  const rules = await db.query<Automation>(
    "select id, board_id, enabled, trigger, actions from automations where board_id = $1 and enabled and not archived order by created_at", [start.boardId]);
  const what = await describeEvent(db, ev, start);

  for (const rule of matching(rules, ev)) {
    // moves and archiving go last so the other actions still see this board's columns
    const late = (a: Action) => (a.type === "move_to_board" || a.type === "archive" ? 1 : 0);
    const actions = [...rule.actions].sort((a, b) => late(a) - late(b));
    for (const act of actions) {
      const item = await getItem(db, ev.itemId);
      if (item.archived || item.boardId !== start.boardId) break; // it has left this board
      switch (act.type) {
        case "move_to_group":
          await patchItem(db, actor, item.id, { groupId: act.groupId }, touched, depth + 1).catch(() => {});
          break;
        case "set_date_today":
          await patchItem(db, actor, item.id, { values: { [act.columnId]: todayIn(actor.tz) } }, touched, depth + 1);
          break;
        case "set_status":
          await patchItem(db, actor, item.id, { values: { [act.columnId]: act.labelId } }, touched, depth + 1);
          break;
        case "notify":
          await notify(db, act.userId, what, item.id, item.boardId);
          touched.users.add(act.userId);
          break;
        case "post_update":
          await db.query("insert into updates (id, item_id, user_id, body, auto) values ($1,$2,$3,$4,true)",
            [uid(), item.id, actor.userId, act.body]);
          touched.boards.add(item.boardId);
          break;
        case "archive":
          await db.query("update items set archived = true, archived_at = now(), archived_with = null, updated_at = now() where id = $1", [item.id]);
          touched.boards.add(item.boardId);
          break;
        case "come_back": {
          // one wait per item: setting it off again starts the count afresh
          await db.query("update reminders set state = 'cancelled', done_at = now() where item_id = $1 and state = 'waiting'", [item.id]);
          await patchItem(db, actor, item.id, { groupId: act.awayGroupId }, touched, depth + 1).catch(() => {});
          await db.query(
            "insert into reminders (id, item_id, automation_id, board_id, user_id, tz, due_on, from_group_id, action) values ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)",
            [uid(), item.id, rule.id, item.boardId, actor.userId, actor.tz, addDays(todayIn(actor.tz), act.days),
              item.groupId === act.awayGroupId ? null : item.groupId, j(act)]);
          touched.boards.add(item.boardId);
          break;
        }
        case "move_to_board":
        case "create_item": {
          const groupId = await targetGroup(db, act.boardId, act.groupId);
          if (!groupId) break; // the target board was deleted or has no groups
          const [from, to] = await Promise.all([
            db.query<Column>("select * from columns where board_id = $1", [item.boardId]),
            db.query<Column>("select * from columns where board_id = $1 and not archived", [act.boardId]),
          ]);
          const values = mapValues(item.values, from, to);
          if (act.type === "create_item") {
            await createItem(db, actor, act.boardId, groupId, item.name, values, touched, false);
          } else {
            await db.query(
              `update items set board_id = $2, group_id = $3, ord = $4, "values" = $5::jsonb, updated_at = now() where id = $1`,
              [item.id, act.boardId, groupId, await endOrd(db, groupId), j(values)]);
            touched.boards.add(item.boardId).add(act.boardId);
          }
          break;
        }
      }
    }
  }
}

// ---------- items that come back ----------

/** The hour of the morning (in the timezone of whoever set the rule off) at which waiting items return. */
export const BACK_HOUR = 9;

interface Reminder { id: string; itemId: string; automationId: string; boardId: string; userId: string; tz: string; dueOn: string;
  fromGroupId: string | null; action: Extract<Action, { type: "come_back" }> }

/** Bring back every waiting item whose day has come. An item is left where it is
 *  (and its wait dropped) when it was archived, moved to another board, its rule
 *  was switched off, or someone has since changed the status that sent it away. */
export async function runReminders(db: Db, now = new Date()): Promise<Touched> {
  const touched = newTouched();
  const latest = new Date(now.getTime() + 14 * 3600e3).toISOString().slice(0, 10); // the furthest-ahead "today" anywhere
  const due = await db.query<Reminder>("select * from reminders where state = 'waiting' and due_on <= $1 order by due_on, created_at", [latest]);
  for (const r of due) {
    const today = todayIn(r.tz, now);
    if (today < r.dueOn || (today === r.dueOn && hourIn(r.tz, now) < BACK_HOUR)) continue;
    try {
      const item = (await db.query<Item & { archived: boolean }>("select * from items where id = $1", [r.itemId]))[0];
      const rule = (await db.query<Automation & { archived: boolean }>(
        "select id, board_id, enabled, trigger, actions, archived from automations where id = $1", [r.automationId]))[0];
      const moved = rule?.trigger.type === "status_changed" && item?.values[rule.trigger.columnId] !== rule.trigger.labelId;
      const drop = !item || item.archived || item.boardId !== r.boardId || !rule || rule.archived || !rule.enabled || moved;
      // settled first, so nothing it sets off can run it twice
      await db.query("update reminders set state = $2, done_at = now() where id = $1", [r.id, drop ? "cancelled" : "done"]);
      touched.boards.add(r.boardId);
      if (drop) continue;
      const actor: Actor = { userId: r.userId, tz: r.tz };
      const act = r.action;
      const status = act.columnId && act.labelId ? { values: { [act.columnId]: act.labelId } } : null;
      if (act.archive) {
        await db.query("update items set archived = true, archived_at = now(), archived_with = null, updated_at = now() where id = $1", [item.id]);
      } else if (act.backGroupId) {
        // a chosen group wins over wherever the status's own rules would file it
        if (status) await patchItem(db, actor, item.id, status, touched, 1);
        const now2 = (await db.query<Item & { archived: boolean }>("select * from items where id = $1", [r.itemId]))[0];
        if (now2 && !now2.archived && now2.boardId === r.boardId) await patchItem(db, actor, item.id, { groupId: act.backGroupId }, touched, 1).catch(() => {});
      } else {
        if (r.fromGroupId) await patchItem(db, actor, item.id, { groupId: r.fromGroupId }, touched, 1).catch(() => {});
        if (status) await patchItem(db, actor, item.id, status, touched, 1);
      }
    } catch (e) {
      console.error("reminder", r.id, e);
    }
  }
  return touched;
}

/** A new come-back rule takes on the items already sitting in its waiting group
 *  with the status that sends things there: each returns its days after the date
 *  the rule stamps (when it stamps one and the item has it), otherwise after today. */
export async function adoptWaiting(db: Db, actor: Actor, rule: Pick<Automation, "id" | "boardId" | "trigger" | "actions">): Promise<number> {
  const act = rule.actions.find((a) => a.type === "come_back");
  if (!act || act.type !== "come_back" || rule.trigger.type !== "status_changed") return 0;
  const trigger = rule.trigger;
  const stamp = rule.actions.find((a) => a.type === "set_date_today");
  const items = await db.query<Item>(
    `select * from items i where board_id = $1 and group_id = $2 and not archived
        and not exists (select 1 from reminders r where r.item_id = i.id and r.state = 'waiting')`, [rule.boardId, act.awayGroupId]);
  let n = 0;
  for (const item of items) {
    if (item.values[trigger.columnId] !== trigger.labelId) continue;
    const since = stamp?.type === "set_date_today" ? item.values[stamp.columnId] : null;
    const from = typeof since === "string" && /^\d{4}-\d\d-\d\d$/.test(since) ? since : todayIn(actor.tz);
    await db.query(
      "insert into reminders (id, item_id, automation_id, board_id, user_id, tz, due_on, from_group_id, action) values ($1,$2,$3,$4,$5,$6,$7,null,$8::jsonb)",
      [uid(), item.id, rule.id, rule.boardId, actor.userId, actor.tz, addDays(from, act.days), j(act)]);
    n++;
  }
  return n;
}
