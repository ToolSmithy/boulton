// HTTP API. Every route answers JSON; errors are { error: "plain words" }.

import { randomBytes } from "node:crypto";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { streamSSE } from "hono/streaming";
import type { Db } from "./db.ts";
import {
  HttpError, accessFor, fail, uid, wsRole, listBoards, requireBoard, loadBoard, createItem, patchItem, endOrd, mapValues,
  newTouched, adoptWaiting, runReminders, type Actor, type Touched, type BoardRow,
} from "./core.ts";
import { MondayError, importMonday, mondayClient, scanMonday, type ImportProgress } from "./monday.ts";
import { seedSample } from "./seed.ts";
import {
  DEFAULT_LABELS, SWATCHES, MAX_FILE, isPicture,
  type Action, type ArchivedBoard, type ArchiveEntry, type ArchivedItemView, type ArchiveInside, describeAutomation, type Group, type FileRef, type HistoryEntry, type HistoryDetail, type HistoryLine, type HistoryLink, type Automation, type BoardArchive, type FolderMoveBoard, type BoardRole, type BoardSummary, type Column, type ColumnType, type Folder, type Invite, type Leaver, type Member, type Notification, type Privacy,
  type Role, type Trigger, type Update, type User, type Workspace,
} from "./shared.ts";

export interface GoogleProfile { sub: string; email: string; name: string; picture?: string }

export interface AppOptions {
  /** Lets anyone sign in by typing a name + email. Development only. */
  devLogin: boolean;
  googleClientId: string | null;
  /** Checks a Google sign-in token and returns who it belongs to. */
  verifyGoogle?: (credential: string) => Promise<GoogleProfile>;
  secureCookies: boolean;
  /** When set, only these email addresses may sign in (lower-case). */
  allowedEmails?: string[] | null;
  /** Stand-in for the network when talking to monday.com (tests). */
  mondayFetch?: typeof fetch;
  /** Sends one email. Left out = the server sends no mail. */
  sendMail?: (m: { to: string; subject: string; text: string; html: string }) => Promise<void>;
  /** Where people open the app, for links in emails (no trailing slash). */
  publicUrl?: string | null;
  /** Drive build (the engine runs in the person's own browser, no sessions):
   *  says whose request this is, by user id. Left out = the session cookie decides. */
  whoIs?: (req: Request) => string | null;
}

type Env = { Variables: { user: User; newItemTop: boolean } };
type C = Context<Env>;

const COOKIE = "boulton_session";
const SESSION_DAYS = 60;
const ROLES: Role[] = ["owner", "admin", "member", "guest"];
const BOARD_ROLES: BoardRole[] = ["manager", "editor", "viewer"];
const COLUMN_TYPES: ColumnType[] = ["status", "text", "date", "person", "number", "link"];

// ---------- live updates ----------
// Each open app holds one stream per workspace. A change publishes a small
// "this board changed" note and the apps looking at it re-read it.
type Listener = (e: Record<string, unknown>) => void;
const listeners = new Map<string, Set<Listener>>();
export function publish(workspaceId: string, e: Record<string, unknown>) {
  for (const fn of listeners.get(workspaceId) ?? []) fn(e);
}
/** Hear a team's "this changed" notes directly (the browser build has no stream to open). */
export function listen(workspaceId: string, fn: Listener): () => void {
  if (!listeners.has(workspaceId)) listeners.set(workspaceId, new Set());
  listeners.get(workspaceId)!.add(fn);
  return () => { listeners.get(workspaceId)?.delete(fn); };
}

// bytes <-> base64 without Node's Buffer, so this file also runs in a browser
function fromB64(s: string): Uint8Array {
  const bin = atob(s.replace(/\s/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function toB64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const RELEASE = typeof process !== "undefined" ? process.env.BOULTON_RELEASE_VERSION ?? null : null;

export function createApp(db: Db, opts: AppOptions) {
  const app = new Hono<Env>();

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message }, err.status as 400);
    console.error(err);
    return c.json({ error: "Something went wrong on the server. Nothing was changed." }, 500);
  });

  const str = (v: unknown, what: string, max = 200): string => {
    if (typeof v !== "string" || !v.trim()) fail(400, `${what} can't be empty.`);
    return (v as string).trim().slice(0, max);
  };
  const body = async (c: C): Promise<Record<string, unknown>> => {
    const b = await c.req.json().catch(() => null);
    if (!b || typeof b !== "object") fail(400, "The request was empty.");
    return b as Record<string, unknown>;
  };
  const actor = (c: C): Actor => ({ userId: c.get("user").id, tz: c.req.header("x-timezone") || "UTC" });

  async function announce(t: Touched) {
    if (t.boards.size) {
      const rows = await db.query<{ id: string; workspaceId: string }>(
        "select id, workspace_id from boards where id = any($1::text[])", [[...t.boards]]);
      for (const r of rows) publish(r.workspaceId, { type: "board", boardId: r.id });
    }
    for (const u of t.users) {
      const ws = await db.query<{ workspaceId: string }>("select workspace_id from memberships where user_id = $1", [u]);
      for (const w of ws) publish(w.workspaceId, { type: "inbox", userId: u });
    }
  }
  /** Tell someone (if they already have an account) that an invite is waiting, wherever they are signed in. */
  const tellInvited = async (email: string, inv?: { by: string; team: string; role: string }) => {
    if (inv && opts.sendMail) {
      const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);
      const as = inv.role === "admin" ? "an admin" : inv.role === "owner" ? "an owner" : `a ${inv.role}`;
      const url = opts.publicUrl || "";
      const line = `${inv.by} invited you to join the team ${inv.team} on Boulton as ${as}.`;
      const how = `Sign in with the Google account for ${email} to accept or reject the invite. It waits at the top of your notifications.`;
      // never let a mail failure stop the invite itself
      void opts.sendMail({
        to: email,
        subject: `${inv.by} invited you to ${inv.team} on Boulton`,
        text: `${line}\n\n${how}${url ? `\n\n${url}/inbox` : ""}\n\nIf you were not expecting this, you can ignore this email.`,
        html: `<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;font-size:15px;line-height:1.5;color:#1f222a;max-width:520px">
<p><b>${esc(inv.by)}</b> invited you to join the team <b>${esc(inv.team)}</b> on Boulton as ${as}.</p>
<p>${esc(how)}</p>
${url ? `<p><a href="${esc(url)}/inbox" style="display:inline-block;background:#c75b12;color:#ffffff;text-decoration:none;font-weight:600;padding:10px 18px;border-radius:8px">Open the invite</a></p>` : ""}
<p style="color:#6b7280;font-size:13px">If you were not expecting this, you can ignore this email.</p></div>`,
      }).catch((e) => console.error("invite email", e));
    }
    const u = (await db.query<{ id: string }>("select id from users where email = $1", [email]))[0];
    if (!u) return;
    const t = newTouched();
    t.users.add(u.id);
    await announce(t);
  };
  const touchBoard = async (boardId: string) => {
    const t = newTouched();
    t.boards.add(boardId);
    await announce(t);
  };

  // ---------- sign-in ----------

  async function startSession(c: C, userId: string) {
    const token = randomBytes(32).toString("base64url");
    await db.query("insert into sessions (token, user_id, expires_at) values ($1, $2, now() + ($3 || ' days')::interval)",
      [token, userId, String(SESSION_DAYS)]);
    setCookie(c, COOKIE, token, {
      httpOnly: true, sameSite: "Lax", secure: opts.secureCookies, path: "/", maxAge: SESSION_DAYS * 86400,
    });
  }

  async function upsertUser(p: { sub: string | null; email: string; name: string; picture: string | null }): Promise<string> {
    const email = p.email.trim().toLowerCase();
    const found = await db.query<{ id: string }>("select id from users where email = $1", [email]);
    if (found[0]) {
      await db.query("update users set name = $2, picture = coalesce($3, picture), google_sub = coalesce($4, google_sub) where id = $1",
        [found[0].id, p.name, p.picture, p.sub]);
      return found[0].id;
    }
    const id = uid();
    await db.query("insert into users (id, google_sub, email, name, picture) values ($1,$2,$3,$4,$5)", [id, p.sub, email, p.name, p.picture]);
    return id;
  }

  function checkAllowed(email: string) {
    const list = opts.allowedEmails;
    if (!list?.length) return;
    const e = email.trim().toLowerCase();
    // an entry is either a whole address, or "@domain" for everyone at that domain
    const ok = list.some((entry) => (entry.startsWith("@") ? e.endsWith(entry) : e === entry));
    if (!ok) fail(403, "This Boulton isn't open to that account yet.");
  }

  app.get("/api/config", (c) => c.json({ devLogin: opts.devLogin, googleClientId: opts.googleClientId, release: RELEASE }));

  app.post("/api/auth/google", async (c) => {
    if (!opts.verifyGoogle) fail(400, "Google sign-in hasn't been set up on this server yet.");
    const b = await body(c);
    const profile = await opts.verifyGoogle!(str(b.credential, "The sign-in token", 5000))
      .catch(() => fail(401, "Google didn't confirm that sign-in. Please try again."));
    checkAllowed(profile.email);
    const id = await upsertUser({ sub: profile.sub, email: profile.email, name: profile.name || profile.email, picture: profile.picture ?? null });
    await startSession(c, id);
    return c.json({ ok: true });
  });

  app.post("/api/auth/dev", async (c) => {
    if (!opts.devLogin) fail(404, "Not found.");
    const b = await body(c);
    const email = str(b.email, "Email");
    if (!/^\S+@\S+\.\S+$/.test(email)) fail(400, "That doesn't look like an email address.");
    checkAllowed(email);
    const id = await upsertUser({ sub: null, email, name: str(b.name, "Name", 80), picture: null });
    await startSession(c, id);
    return c.json({ ok: true });
  });

  app.post("/api/auth/logout", async (c) => {
    const token = getCookie(c, COOKIE);
    if (token) await db.query("delete from sessions where token = $1", [token]);
    deleteCookie(c, COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  // everything below needs a signed-in person
  app.use("/api/*", async (c, next) => {
    const token = getCookie(c, COOKIE);
    const actor = opts.whoIs?.(c.req.raw) ?? null;
    const rows = actor
      ? await db.query<User & { newItemTop: boolean }>(
          "select id, email, name, picture, new_item_top from users where id = $1", [actor])
      : token
      ? await db.query<User & { newItemTop: boolean }>(
          `select u.id, u.email, u.name, u.picture, u.new_item_top from sessions s join users u on u.id = s.user_id
            where s.token = $1 and s.expires_at > now()`, [token])
      : [];
    if (!rows[0]) return c.json({ error: "Please sign in." }, 401);
    const { newItemTop, ...who } = rows[0];
    c.set("user", who);
    c.set("newItemTop", newItemTop);
    await next();
  });

  // a team as the app sees it: its icon is a picture's address, or an emoji on a colour
  const WS_COLS = "w.id, w.name, w.icon_emoji, w.icon_color, (w.icon_image is not null) as icon_has_image, w.icon_v";
  interface WsRow { id: string; name: string; role?: Role; iconEmoji: string | null; iconColor: string | null; iconHasImage: boolean; iconV: number }
  const wsOut = (r: WsRow): Workspace => ({
    id: r.id, name: r.name, role: r.role!,
    icon: r.iconHasImage ? { emoji: null, color: null, image: `/api/workspaces/${r.id}/icon?v=${r.iconV}` }
      : r.iconEmoji ? { emoji: r.iconEmoji, color: r.iconColor, image: null } : null,
  });

  app.get("/api/me", async (c) => {
    const user = c.get("user");
    const [workspaces, invites, unread] = await Promise.all([
      db.query<WsRow>(
        `select ${WS_COLS}, m.role from memberships m join workspaces w on w.id = m.workspace_id
          where m.user_id = $1 order by m.ord, w.created_at`, [user.id]),
      db.query<Invite>(
        `select i.id, i.workspace_id, w.name as workspace_name, i.email, i.role, u.name as invited_by_name, i.created_at
           from invites i join workspaces w on w.id = i.workspace_id join users u on u.id = i.invited_by
          where i.email = $1 order by i.created_at`, [user.email]),
      db.query<{ n: number }>("select count(*)::int as n from notifications where user_id = $1 and not read", [user.id]),
    ]);
    return c.json({ user, workspaces: workspaces.map(wsOut), invites, unread: unread[0]?.n ?? 0, prefs: { newItemTop: c.get("newItemTop") } });
  });

  // a person's own settings, the same on every device they sign in on
  app.patch("/api/me", async (c) => {
    const b = await body(c);
    if (typeof b.newItemTop === "boolean") await db.query("update users set new_item_top = $2 where id = $1", [c.get("user").id, b.newItemTop]);
    return c.json({ ok: true });
  });

  // a person's own order of their teams
  app.put("/api/me/teams", async (c) => {
    const ids = (await body(c)).ids;
    if (!Array.isArray(ids)) fail(400, "Send the teams in order.");
    let n = 0;
    for (const id of ids as unknown[]) if (typeof id === "string") await db.query("update memberships set ord = $3 where user_id = $1 and workspace_id = $2", [c.get("user").id, id, ++n]);
    return c.json({ ok: true });
  });

  // ---------- history: what was done, and taking it back safely ----------
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  interface Hist { seq: number; id: string; workspaceId: string; boardId: string | null; userId: string; kind: string; label: string; data: any; keys: string[]; uses: string[]; undone: boolean; createdAt: string }
  const HIST = "h.seq::int as seq, h.id, h.workspace_id, h.board_id, h.user_id, h.kind, h.label, h.data, h.keys, h.uses, h.undone, h.created_at";
  const wsOfBoard = async (boardId: string) => (await db.query<{ workspaceId: string }>("select workspace_id from boards where id = $1", [boardId]))[0].workspaceId;
  /** Write down what was just done. Answers with the entry's id (the client's Undo button keeps it). */
  const log = async (c: C, e: { workspaceId?: string; boardId?: string | null; kind: string; label: string; data: unknown; keys: string[]; uses?: string[] }): Promise<string> => {
    const id = uid();
    await db.query("insert into history (id, workspace_id, board_id, user_id, kind, label, data, keys, uses) values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb)",
      [id, e.workspaceId ?? await wsOfBoard(e.boardId!), e.boardId ?? null, c.get("user").id, e.kind, e.label.slice(0, 300), JSON.stringify(e.data), JSON.stringify(e.keys), JSON.stringify(e.uses ?? [])]);
    return id;
  };
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  /** Does the later entry `f` build on what `e` changed? Then `e` can't be taken back before `f`. */
  const buildsOn = (e: Hist, f: Hist) =>
    e.keys.some((k) => f.keys.some((x) => x === k || x.startsWith(k + ":") || k.startsWith(x + ":")) || f.uses.some((u) => k === u || k === u + ":life"));

  // the pieces the routes and the history share
  const archiveGroupNow = async (g: { id: string; boardId: string }) => {
    const [count] = await db.query<{ groups: number }>("select count(*)::int as groups from groups where board_id = $1 and not archived", [g.boardId]);
    if (count.groups <= 1) fail(409, "A board needs at least one group.");
    await db.query("update items set archived = true, archived_at = now(), archived_with = $1 where group_id = $1 and not archived", [g.id]);
    await db.query("update groups set archived = true, archived_at = now() where id = $1", [g.id]);
  };
  const restoreGroupNow = async (g: { id: string; boardId: string }) => {
    const m = (await db.query<{ m: number | null }>("select max(ord) as m from groups where board_id = $1 and not archived", [g.boardId]))[0].m ?? 0;
    await db.query("update groups set archived = false, archived_at = null, ord = $2 where id = $1", [g.id, m + 1]);
    await db.query("update items set archived = false, archived_at = null, archived_with = null where archived_with = $1", [g.id]);
  };
  const restoreBoardNow = async (board: BoardRow, want: unknown, me: string) => {
    const folderId = await folderOk(want, board.workspaceId, me);
    const ord = (await db.query<{ m: number | null }>("select max(ord) as m from boards where workspace_id = $1 and not archived", [board.workspaceId]))[0].m ?? 0;
    await db.query("update boards set archived = false, archived_at = null, folder_id = $2, ord = $3 where id = $1", [board.id, folderId, ord + 1]);
  };
  const liveGroups = async (boardId: string) => (await db.query<{ id: string }>("select id from groups where board_id = $1 and not archived order by ord", [boardId])).map((g) => g.id);
  const setGroupOrder = async (boardId: string, ids: string[]) => {
    const rest = (await liveGroups(boardId)).filter((id) => !ids.includes(id));
    let n = 0;
    for (const id of [...ids, ...rest]) await db.query("update groups set ord = $3 where id = $1 and board_id = $2", [id, boardId, ++n]);
  };
  type Place = { id: string; folderId: string | null };
  const setBoardPlaces = async (w: string, list: Place[], folders: Set<string>) => {
    let n = 0;
    for (const x of list) await db.query("update boards set folder_id = $3, ord = $4 where id = $1 and workspace_id = $2", [x.id, w, x.folderId && folders.has(x.folderId) ? x.folderId : null, ++n]);
  };
  const favIds = async (me: string) => (await db.query<{ boardId: string }>("select board_id from favourites where user_id = $1 order by ord", [me])).map((f) => f.boardId);

  /** Take one entry back (or do it again), after checking nothing has changed underneath it. */
  async function flip(c: C, e: Hist, undo: boolean): Promise<void> {
    const me = c.get("user").id;
    const d = e.data;
    const word = undo ? "undone" : "redone";
    const changed = (what: string): never => fail(409, `${what} changed again after this, so it can't be ${word} on its own.`);
    const board = async (need: "edit" | "manage", archived = false) =>
      (await requireBoard(db, me, e.boardId!, need, archived).catch(() => fail(409, "You can no longer change that board."))).board;
    const adminOf = async () => {
      const role = await wsRole(db, me, e.workspaceId);
      if (role !== "owner" && role !== "admin") fail(409, "Only the team's owner or admins can change that now.");
    };
    /** which way a thing that is either live or archived should end up */
    const toArchived = e.kind.endsWith(".add") ? undo : (d.to === "archived") !== undo;

    switch (e.kind) {
      case "item.edit": {
        await board("edit");
        const from = undo ? d.after : d.before, to = undo ? d.before : d.after;
        const it = (await db.query<{ id: string; boardId: string; groupId: string; name: string; archived: boolean; values: Record<string, unknown> }>(
          'select id, board_id, group_id, name, archived, "values" from items where id = $1', [d.itemId]))[0];
        if (!it || it.boardId !== e.boardId) fail(409, "That item has moved to another board since.");
        if (it.archived) fail(409, `"${it.name}" is archived now. Restore it first.`);
        if (from.name !== undefined && it.name !== from.name) changed("The item's name");
        if (from.groupId !== undefined && it.groupId !== from.groupId) changed(`Where "${it.name}" sits`);
        const cols = Object.keys(from.values ?? {});
        if (cols.some((k) => !same(it.values[k], from.values[k]))) {
          const names = await db.query<{ id: string; name: string }>("select id, name from columns where id = any($1::text[])", [cols]);
          changed(`${names.find((n) => !same(it.values[n.id], from.values[n.id]))?.name ?? "A value"} on "${it.name}"`);
        }
        if (to.groupId && !(await db.query("select 1 from groups where id = $1 and board_id = $2 and not archived", [to.groupId, it.boardId])).length) {
          fail(409, "The group it was in has been archived. Restore the group first.");
        }
        const t = newTouched();
        await patchItem(db, actor(c), it.id, to, t);
        await announce(t);
        return;
      }
      case "item.add": case "item.life": {
        await board("edit");
        const it = (await db.query<{ id: string; boardId: string; groupId: string; name: string; archived: boolean }>(
          "select id, board_id, group_id, name, archived from items where id = $1", [d.itemId]))[0];
        if (!it || it.boardId !== e.boardId) fail(409, "That item has moved to another board since.");
        if (it.archived === toArchived) fail(409, toArchived ? `"${it.name}" is already archived.` : `"${it.name}" has already been restored.`);
        if (toArchived) await db.query("update items set archived = true, archived_at = now(), archived_with = null, updated_at = now() where id = $1", [it.id]);
        else {
          if (!(await db.query("select 1 from groups where id = $1 and not archived", [it.groupId])).length) fail(409, "The group it was in is archived. Restore the group first.");
          await db.query("update items set archived = false, archived_at = null, archived_with = null, updated_at = now() where id = $1", [it.id]);
        }
        await touchBoard(it.boardId);
        return;
      }
      case "group.edit": {
        await board("edit");
        const from = undo ? d.after : d.before, to = undo ? d.before : d.after;
        const g = (await db.query<{ id: string; name: string; color: string; archived: boolean }>("select id, name, color, archived from groups where id = $1", [d.groupId]))[0];
        if (!g) fail(409, "That group no longer exists.");
        if (g.archived) fail(409, `The group "${g.name}" is archived now. Restore it first.`);
        if ((from.name !== undefined && g.name !== from.name) || (from.color !== undefined && g.color !== from.color)) changed(`The group "${g.name}"`);
        await db.query("update groups set name = $2, color = $3 where id = $1", [g.id, to.name ?? g.name, to.color ?? g.color]);
        await touchBoard(e.boardId!);
        return;
      }
      case "group.add": case "group.life": {
        await board(e.kind === "group.add" && !undo ? "edit" : "manage");
        const g = (await db.query<{ id: string; boardId: string; name: string; archived: boolean }>("select id, board_id, name, archived from groups where id = $1", [d.groupId]))[0];
        if (!g) fail(409, "That group no longer exists.");
        if (g.archived === toArchived) fail(409, toArchived ? `The group "${g.name}" is already archived.` : `The group "${g.name}" has already been restored.`);
        if (toArchived) {
          if (e.kind === "group.add" && (await db.query("select 1 from items where group_id = $1 and not archived limit 1", [g.id])).length) {
            fail(409, `There are items in "${g.name}" now. Move or archive them first.`);
          }
          await archiveGroupNow(g);
        } else await restoreGroupNow(g);
        await touchBoard(g.boardId);
        return;
      }
      case "group.order": {
        await board("edit");
        const from: string[] = undo ? d.after : d.before, to: string[] = undo ? d.before : d.after;
        const now = await liveGroups(e.boardId!);
        if (!same(now.filter((id) => from.includes(id)), from.filter((id) => now.includes(id)))) changed("The order of the groups");
        await setGroupOrder(e.boardId!, to.filter((id) => now.includes(id)));
        await touchBoard(e.boardId!);
        return;
      }
      case "board.life": {
        const b = await board("manage", !toArchived);
        if (b.archived === toArchived) fail(409, toArchived ? `"${b.name}" is already archived.` : `"${b.name}" has already been restored.`);
        if (toArchived) await db.query("update boards set archived = true, archived_at = now() where id = $1", [b.id]);
        else await restoreBoardNow(b, d.folderId ?? b.folderId ?? null, me);
        publish(b.workspaceId, { type: "boards" });
        publish(b.workspaceId, { type: "board", boardId: b.id });
        return;
      }
      case "board.file": {
        const b = await board("manage");
        const from = undo ? d.after : d.before, to = undo ? d.before : d.after;
        if ((b.folderId ?? null) !== (from ?? null)) changed(`The folder of "${b.name}"`);
        const folderId = await folderOk(to, b.workspaceId, me);
        if (to && !folderId) fail(409, "The folder it was in no longer exists.");
        await db.query("update boards set folder_id = $2 where id = $1", [b.id, folderId]);
        publish(b.workspaceId, { type: "boards" });
        return;
      }
      case "boards.order": {
        await adminOf();
        const from: Place[] = undo ? d.after : d.before, to: Place[] = undo ? d.before : d.after;
        const rows = await db.query<{ id: string; folderId: string | null; archived: boolean }>("select id, folder_id, archived from boards where id = any($1::text[])", [from.map((x) => x.id)]);
        if (from.some((x) => { const r = rows.find((y) => y.id === x.id); return !r || r.archived || (r.folderId ?? null) !== (x.folderId ?? null); })) changed("Where those boards are filed");
        const folders = new Set((await db.query<{ id: string }>("select id from folders where workspace_id = $1", [e.workspaceId])).map((f) => f.id));
        await setBoardPlaces(e.workspaceId, to, folders);
        publish(e.workspaceId, { type: "boards" });
        return;
      }
      case "folders.order": {
        await adminOf();
        const from: string[] = undo ? d.after : d.before, to: string[] = undo ? d.before : d.after;
        const now = (await db.query<{ id: string }>("select id from folders where workspace_id = $1 order by ord", [e.workspaceId])).map((f) => f.id);
        if (!same(now.filter((id) => from.includes(id)), from.filter((id) => now.includes(id)))) changed("The order of the folders");
        let n = 0;
        for (const id of [...to.filter((x) => now.includes(x)), ...now.filter((x) => !to.includes(x))]) await db.query("update folders set ord = $2 where id = $1", [id, ++n]);
        publish(e.workspaceId, { type: "boards" });
        return;
      }
      case "fav.set": {
        const on = undo ? !d.on : d.on;
        const has = (await favIds(me)).includes(d.boardId);
        if (has === on) fail(409, on ? "That board is already a favourite." : "That board is no longer a favourite.");
        if (on) await db.query("insert into favourites (user_id, board_id, ord) values ($1, $2, (select coalesce(max(ord), 0) + 1 from favourites where user_id = $1)) on conflict do nothing", [me, d.boardId]);
        else await db.query("delete from favourites where user_id = $1 and board_id = $2", [me, d.boardId]);
        return;
      }
      case "favs.order": {
        const from: string[] = undo ? d.after : d.before, to: string[] = undo ? d.before : d.after;
        const now = await favIds(me);
        if (!same(now.filter((id) => from.includes(id)), from.filter((id) => now.includes(id)))) changed("The order of your favourites");
        let n = 0;
        for (const id of to) await db.query("update favourites set ord = $3 where user_id = $1 and board_id = $2", [me, id, ++n]);
        return;
      }
      default: fail(409, `That can't be ${word}.`);
    }
  }

  const histOf = async (c: C) => {
    const e = (await db.query<Hist>(`select ${HIST} from history h where h.id = $1 and h.user_id = $2`, [c.req.param("h"), c.get("user").id]))[0];
    if (!e) fail(404, "That is no longer in your history.");
    return e!;
  };
  /** the first later action, by anyone, that builds on this one and still stands */
  const blockerOf = async (e: Hist): Promise<Hist | undefined> =>
    (await db.query<Hist>(`select ${HIST} from history h where (h.workspace_id = $1 or h.user_id = $3) and h.seq > $2 and not h.undone order by h.seq`, [e.workspaceId, e.seq, e.userId])).find((f) => buildsOn(e, f));

  /** The particulars of each action, in words: which value, from what, to what. */
  const describe = async (list: Hist[]): Promise<Map<string, HistoryLine[]>> => {
    const colIds = new Set<string>(), groupIds = new Set<string>(), folderIds = new Set<string>();
    const sides = (e: Hist) => [e.data?.before, e.data?.after].filter((x) => x && typeof x === "object" && !Array.isArray(x));
    const groupUsed = (e: Hist) => e.uses.find((u) => u.startsWith("group:"))?.slice(6);
    for (const e of list) {
      for (const side of sides(e)) { Object.keys(side.values ?? {}).forEach((k) => colIds.add(k)); if (side.groupId) groupIds.add(side.groupId); }
      const g = groupUsed(e); if (g) groupIds.add(g);
      if (e.kind === "board.file") for (const f of [e.data.before, e.data.after]) if (typeof f === "string") folderIds.add(f);
    }
    const cols = colIds.size ? await db.query<{ id: string; name: string; type: string; settings: { labels?: { id: string; text: string }[] } }>("select id, name, type, settings from columns where id = any($1::text[])", [[...colIds]]) : [];
    const groups = groupIds.size ? await db.query<{ id: string; name: string }>("select id, name from groups where id = any($1::text[])", [[...groupIds]]) : [];
    const folders = folderIds.size ? await db.query<{ id: string; name: string }>("select id, name from folders where id = any($1::text[])", [[...folderIds]]) : [];
    const people = new Set<string>();
    for (const e of list) for (const side of sides(e)) for (const [k, v] of Object.entries(side.values ?? {})) if (typeof v === "string" && cols.find((x) => x.id === k)?.type === "person") people.add(v);
    const users = people.size ? await db.query<{ id: string; name: string }>("select id, name from users where id = any($1::text[])", [[...people]]) : [];
    const gname = (id: unknown) => groups.find((g) => g.id === id)?.name ?? "a group";
    const fname = (id: unknown) => (id ? folders.find((f) => f.id === id)?.name ?? "a folder that is gone" : "No folder");
    const say = (col: (typeof cols)[number] | undefined, v: unknown): string | null => {
      if (v === null || v === undefined || v === "") return null;
      if (col?.type === "status") return col.settings.labels?.find((l) => l.id === v)?.text ?? "a removed label";
      if (col?.type === "person") return users.find((u) => u.id === v)?.name ?? "someone";
      if (typeof v === "object") { const o = v as { text?: unknown; url?: unknown }; return String(o.text || o.url || JSON.stringify(v)).slice(0, 200); }
      return String(v).slice(0, 200);
    };
    const out = new Map<string, HistoryLine[]>();
    for (const e of list) {
      const d = e.data ?? {}, lines: HistoryLine[] = [];
      const life = (to: string) => lines.push(to === "archived" ? { what: "State", from: "In use", to: "Archived" } : { what: "State", from: "Archived", to: "In use" });
      switch (e.kind) {
        case "item.edit": {
          const b = d.before ?? {}, a = d.after ?? {};
          if (a.name !== undefined) lines.push({ what: "Name", from: b.name ?? null, to: a.name });
          if (a.groupId !== undefined && a.groupId !== b.groupId) lines.push({ what: "Group", from: gname(b.groupId), to: gname(a.groupId) });
          else if (a.ord !== undefined) lines.push({ what: "Place", from: null, to: "moved up or down in its group" });
          for (const k of Object.keys(a.values ?? {})) {
            const col = cols.find((x) => x.id === k);
            lines.push({ what: col?.name ?? "A column that is gone", from: say(col, b.values?.[k]), to: say(col, a.values[k]) });
          }
          break;
        }
        case "item.add": { const g = groupUsed(e); if (g) lines.push({ what: "Group", from: null, to: gname(g) }); break; }
        case "item.life": case "group.life": case "board.life": life(d.to); break;
        case "group.edit": {
          const b = d.before ?? {}, a = d.after ?? {};
          if (a.name !== undefined) lines.push({ what: "Name", from: b.name ?? null, to: a.name });
          if (a.color !== undefined) lines.push({ what: "Colour", from: b.color ?? null, to: a.color });
          break;
        }
        case "board.file": lines.push({ what: "Folder", from: fname(d.before), to: fname(d.after) }); break;
        case "fav.set": lines.push({ what: "Favourite", from: d.on ? "No" : "Yes", to: d.on ? "Yes" : "No" }); break;
      }
      out.set(e.id, lines);
    }
    return out;
  };

  type HistRow = Hist & { boardName: string | null; boardIcon: string | null; workspaceName: string };
  const HIST_FROM = `from history h join memberships m on m.workspace_id = h.workspace_id and m.user_id = h.user_id
        join workspaces w on w.id = h.workspace_id left join boards b on b.id = h.board_id`;
  /** A person's own actions, newest first, from every team they are on (or only the teams asked for). */
  const listHistory = async (me: string, teams: string[] | null, before: number, only?: string) => {
    const rows = await db.query<HistRow>(
      `select ${HIST}, b.name as board_name, b.icon as board_icon, w.name as workspace_name ${HIST_FROM}
        where h.user_id = $1 and h.seq < $2 and ($3::text[] is null or h.workspace_id = any($3::text[])) and ($4::text is null or h.id = $4)
        order by h.seq desc limit 61`, [me, before, teams, only ?? null]);
    const page = rows.slice(0, 60);
    const later = page.length ? await db.query<Hist & { byName: string }>(
      `select ${HIST}, u.name as by_name from history h join users u on u.id = h.user_id
        where (h.workspace_id = any($1::text[]) or h.user_id = $3) and h.seq > $2 and not h.undone order by h.seq`,
      [[...new Set(page.map((e) => e.workspaceId))], page[page.length - 1].seq, me]) : [];
    const lines = await describe(page);
    const entries: HistoryEntry[] = page.map((e, i) => {
      const f = later.find((x) => x.seq > e.seq && buildsOn(e, x));
      const p = page.slice(i + 1).find((x) => buildsOn(x, e));
      return { seq: e.seq, id: e.id, kind: e.kind, label: e.label, createdAt: e.createdAt, undone: e.undone,
        workspaceId: e.workspaceId, workspaceName: e.workspaceName, boardId: e.boardId, boardName: e.boardName, boardIcon: e.boardIcon,
        lines: lines.get(e.id) ?? [],
        blockedBy: f ? { id: f.id, label: f.label, byName: f.byName, mine: f.userId === me, workspaceId: f.workspaceId } : null,
        follows: p ? { id: p.id, label: p.label } : null };
    });
    return { entries, more: rows.length > 60 };
  };
  const teamsAsked = (c: C) => { const t = c.req.query("teams"); return t === undefined ? null : t.split(",").filter(Boolean); };

  // a person's own actions, newest first: in every team, or in one
  app.get("/api/history", async (c) => c.json(await listHistory(c.get("user").id, teamsAsked(c), Number(c.req.query("before")) || 2147483647)));
  app.get("/api/workspaces/:w/history", async (c) => {
    await requireWs(c);
    return c.json(await listHistory(c.get("user").id, [c.req.param("w")], Number(c.req.query("before")) || 2147483647));
  });

  // one action in full, with the chain it belongs to: what it builds on, and what builds on it
  app.get("/api/history/:h", async (c) => {
    const e = await histOf(c);
    const me = c.get("user").id;
    const entry = (await listHistory(me, null, e.seq + 1, e.id)).entries[0];
    if (!entry) fail(404, "That is no longer in your history.");
    type Row = Hist & { byName: string };
    const near = (cmp: string, dir: string) => db.query<Row>(
      `select ${HIST}, u.name as by_name from history h join users u on u.id = h.user_id
        where (h.workspace_id = $1 or h.user_id = $3) and h.seq ${cmp} $2 order by h.seq ${dir} limit 3000`, [e.workspaceId, e.seq, me]);
    const link = (x: Row): HistoryLink => ({ id: x.id, label: x.label, byName: x.byName, mine: x.userId === me, undone: x.undone, createdAt: x.createdAt, workspaceId: x.workspaceId });
    const after: Row[] = [], before: Row[] = [];
    for (const f of await near(">", "asc")) if ([e, ...after].some((x) => buildsOn(x, f))) after.push(f);
    for (const p of await near("<", "desc")) if ([e, ...before].some((x) => buildsOn(p, x))) before.push(p);
    const detail: HistoryDetail = { entry, before: before.reverse().map(link), after: after.map(link) };
    return c.json(detail);
  });

  // the timer: take back (or do again) a run of your own actions, in the order given, stopping at the first that can't
  app.post("/api/history/run", async (c) => {
    const b = await body(c);
    const undo = b.way === "undo";
    if (!undo && b.way !== "redo") fail(400, "Say which way to go.");
    const ids = (Array.isArray(b.ids) ? b.ids : []).filter((x: unknown): x is string => typeof x === "string").slice(0, 500);
    const rows = ids.length ? await db.query<Hist>(`select ${HIST} from history h where h.user_id = $1 and h.id = any($2::text[])`, [c.get("user").id, ids]) : [];
    let done = 0, stopped: string | null = null;
    for (const id of ids) {
      const x = rows.find((r) => r.id === id);
      if (!x || x.undone === undo) continue;
      try {
        const f = await blockerOf(x);
        if (f) fail(409, `"${f.label}" came after it and builds on it.`);
        await flip(c, x, undo);
        await db.query("update history set undone = $2 where id = $1", [x.id, undo]);
        done++;
      } catch (err) {
        stopped = `Stopped at "${x.label}": ${err instanceof Error ? err.message : `it couldn't be ${undo ? "undone" : "redone"}.`}`;
        break;
      }
    }
    return c.json({ done, stopped });
  });

  // take back everything of yours from now back to (and including) one action, newest first
  app.post("/api/history/:h/undo-to", async (c) => {
    const e = await histOf(c);
    const mine = await db.query<Hist>(`select ${HIST} from history h where h.workspace_id = $1 and h.user_id = $2 and h.seq >= $3 and not h.undone order by h.seq desc`, [e.workspaceId, e.userId, e.seq]);
    let done = 0, stopped: string | null = null;
    for (const x of mine) {
      try {
        const f = await blockerOf(x);
        if (f) fail(409, `"${f.label}" came after it and builds on it.`);
        await flip(c, x, true);
        await db.query("update history set undone = true where id = $1", [x.id]);
        done++;
      } catch (err) {
        stopped = `Stopped at "${x.label}": ${err instanceof Error ? err.message : "it couldn't be undone."}`;
        break;
      }
    }
    return c.json({ done, stopped });
  });

  app.post("/api/history/:h/:way", async (c) => {
    const way = c.req.param("way");
    if (way !== "undo" && way !== "redo") fail(404, "Not found.");
    const e = await histOf(c);
    const undo = way === "undo";
    if (e.undone === undo) fail(409, undo ? "That has already been undone." : "That hasn't been undone.");
    const f = await blockerOf(e);
    if (f) fail(409, `"${f.label}" came after this and builds on it. Undo that first.`);
    await flip(c, e, undo);
    await db.query("update history set undone = $2 where id = $1", [e.id, undo]);
    return c.json({ ok: true });
  });

  // ---------- workspaces, people, invites ----------

  app.post("/api/workspaces", async (c) => {
    const b = await body(c);
    const id = uid();
    await db.query("insert into workspaces (id, name, created_by) values ($1,$2,$3)", [id, str(b.name, "The team name", 80), c.get("user").id]);
    await db.query("insert into memberships (workspace_id, user_id, role) values ($1,$2,'owner')", [id, c.get("user").id]);
    return c.json({ id });
  });

  const requireWs = async (c: C, admin = false): Promise<Role> => {
    const role = await wsRole(db, c.get("user").id, c.req.param("w")!);
    if (!role) fail(404, "That team doesn't exist, or you're not part of it.");
    if (admin && role !== "owner" && role !== "admin") fail(403, "Only the team's owner or admins can do that.");
    return role!;
  };

  /** SQL: can person $2 see folder `f`? */
  const FOLDER_SEEN = "(f.privacy <> 'private' or exists (select 1 from folder_members fm where fm.folder_id = f.id and fm.user_id = $2))";
  /** the folder asked for, if it is in that team and this person can see it; else none */
  const folderOk = async (id: unknown, w: string, me: string): Promise<string | null> =>
    typeof id === "string" && (await db.query(`select 1 from folders f where f.id = $1 and ${FOLDER_SEEN} and f.workspace_id = $3`, [id, me, w])).length ? id : null;

  app.get("/api/workspaces/:w", async (c) => {
    const role = await requireWs(c);
    const w = c.req.param("w");
    const canAdmin = role === "owner" || role === "admin";
    const me = c.get("user").id;
    const [ws, members, invites, boards, teams, folders] = await Promise.all([
      db.query<WsRow>(`select ${WS_COLS} from workspaces w where w.id = $1`, [w]),
      db.query<Member>(
        `select u.id, u.email, u.name, u.picture, m.role, (u.google_sub is null) as pending
           from memberships m join users u on u.id = m.user_id
          where m.workspace_id = $1 order by u.name`, [w]),
      canAdmin
        ? db.query<Invite>("select id, workspace_id, email, role, created_at from invites where workspace_id = $1 order by created_at", [w])
        : Promise.resolve([]),
      listBoards(db, me, w),
      db.query<{ id: string; name: string }>(
        "select w.id, w.name from memberships m join workspaces w on w.id = m.workspace_id where m.user_id = $1 and w.id <> $2", [me, w]),
      db.query<Folder>(`select f.id, f.name, f.ord, f.privacy, (f.created_by = $2 or $3) as can_manage from folders f
                         where f.workspace_id = $1 and ${FOLDER_SEEN} order by f.ord, f.name`, [w, me, canAdmin]),
    ]);
    // favourites follow the person, not the team: starred boards from every team they are on
    const favourites: BoardSummary[] = boards.filter((b) => b.favourite).map((b) => ({ ...b, workspaceName: ws[0].name }));
    for (const t of teams) {
      for (const b of await listBoards(db, me, t.id)) if (b.favourite) favourites.push({ ...b, workspaceName: t.name });
    }
    favourites.sort((a, b) => (a.favOrd ?? 0) - (b.favOrd ?? 0));
    return c.json({ workspace: wsOut({ ...ws[0], role }), members, invites, boards, folders, favourites });
  });

  app.patch("/api/workspaces/:w", async (c) => {
    await requireWs(c, true);
    await db.query("update workspaces set name = $2 where id = $1", [c.req.param("w"), str((await body(c)).name, "The team name", 80)]);
    publish(c.req.param("w"), { type: "team" });
    return c.json({ ok: true });
  });

  // ----- folders: named shelves that hold boards. Anyone on the team (not guests)
  // can make one; whoever made it, and the team's owner and admins, look after it.
  // A PRIVATE folder is seen only by the people chosen for it, and so are its boards.

  app.post("/api/workspaces/:w/folders", async (c) => {
    const role = await requireWs(c);
    if (role === "guest") fail(403, "Guests can't create folders.");
    const w = c.req.param("w");
    const me = c.get("user").id;
    const b = await body(c);
    const id = uid();
    const privacy: Privacy = b.privacy === "private" ? "private" : "open";
    await db.query("insert into folders (id, workspace_id, name, ord, privacy, created_by) values ($1,$2,$3,(select coalesce(max(ord), 0) + 1 from folders where workspace_id = $2),$4,$5)",
      [id, w, str(b.name, "The folder name", 80), privacy, me]);
    await db.query("insert into folder_members (folder_id, user_id) values ($1,$2)", [id, me]);
    publish(w, { type: "boards" });
    return c.json({ id });
  });

  const folderOf = async (c: C) => {
    const me = c.get("user").id;
    const f = (await db.query<{ id: string; workspaceId: string; privacy: Privacy; createdBy: string | null }>(
      `select f.id, f.workspace_id, f.privacy, f.created_by from folders f where f.id = $1 and ${FOLDER_SEEN}`, [c.req.param("f"), me]))[0];
    const role = f ? await wsRole(db, me, f.workspaceId) : null;
    // the same answer for "gone" and "not yours", so a private folder can't be probed
    if (!f || !role) fail(404, "That folder no longer exists.");
    if (role !== "owner" && role !== "admin" && f!.createdBy !== me) fail(403, "Only whoever made this folder, or the team's owner or admins, can change it.");
    return f!;
  };

  // who a folder is shared with
  app.get("/api/folders/:f/members", async (c) => {
    const f = await folderOf(c);
    const rows = await db.query<{ userId: string }>("select user_id from folder_members where folder_id = $1", [f.id]);
    return c.json({ privacy: f.privacy, members: rows.map((r) => r.userId) });
  });

  // name, privacy and (for a private folder) the people who can see it
  app.patch("/api/folders/:f", async (c) => {
    const f = await folderOf(c);
    const me = c.get("user").id;
    const b = await body(c);
    if (b.name !== undefined) await db.query("update folders set name = $2 where id = $1", [f.id, str(b.name, "The folder name", 80)]);
    const privacy: Privacy = b.privacy === "private" ? "private" : b.privacy === "open" ? "open" : f.privacy;
    if (privacy !== f.privacy) await db.query("update folders set privacy = $2 where id = $1", [f.id, privacy]);
    if (Array.isArray(b.members)) {
      const team = new Set((await db.query<{ userId: string }>("select user_id from memberships where workspace_id = $1", [f.workspaceId])).map((r) => r.userId));
      const keep = new Set((b.members as unknown[]).filter((u): u is string => typeof u === "string" && team.has(u)));
      keep.add(me);   // whoever shuts a folder must still be able to get into it
      await db.query("delete from folder_members where folder_id = $1", [f.id]);
      for (const u of keep) await db.query("insert into folder_members (folder_id, user_id) values ($1,$2)", [f.id, u]);
    } else if (privacy === "private") {
      await db.query("insert into folder_members (folder_id, user_id) values ($1,$2) on conflict do nothing", [f.id, me]);
    }
    publish(f.workspaceId, { type: "boards" });
    return c.json({ ok: true });
  });

  // removing a folder never removes boards: they simply stop being in a folder
  app.delete("/api/folders/:f", async (c) => {
    const f = await folderOf(c);
    await db.query("update boards set folder_id = null where folder_id = $1", [f.id]);
    await db.query("delete from folders where id = $1", [f.id]);
    publish(f.workspaceId, { type: "boards" });
    return c.json({ ok: true });
  });

  // Put folders, and the boards in them, in a new order (dragging in the sidebar).
  // folders: every folder id, in order. boards: the boards of the folders that
  // changed, in order, each with the folder it now sits in (null = none).
  app.put("/api/workspaces/:w/arrange", async (c) => {
    await requireWs(c, true);
    const w = c.req.param("w");
    const b = await body(c);
    const mine = new Set((await db.query<{ id: string }>(`select f.id from folders f where f.workspace_id = $1 and ${FOLDER_SEEN}`, [w, c.get("user").id])).map((f) => f.id));
    let historyId: string | undefined;
    if (Array.isArray(b.folders)) {
      const order = async () => (await db.query<{ id: string }>("select id from folders where workspace_id = $1 order by ord", [w])).map((f) => f.id);
      const before = await order();
      let n = 0;
      for (const id of b.folders as unknown[]) if (typeof id === "string" && mine.has(id)) await db.query("update folders set ord = $2 where id = $1", [id, ++n]);
      const after = await order();
      if (!same(before, after)) historyId = await log(c, { workspaceId: w, kind: "folders.order", label: "changed the order of the folders", data: { before, after }, keys: [`ws:${w}:folders`] });
    }
    if (Array.isArray(b.boards)) {
      const list: Place[] = (b.boards as { id?: unknown; folderId?: unknown }[]).filter((x) => x && typeof x.id === "string")
        .map((x) => ({ id: x.id as string, folderId: typeof x.folderId === "string" && mine.has(x.folderId) ? x.folderId : null }));
      // every board of every folder this touches, before and after, so taking it back puts each one where it was
      const rows = await db.query<{ id: string; folderId: string | null; name: string }>("select id, folder_id, name from boards where workspace_id = $1 and not archived order by ord", [w]);
      const moved = rows.filter((r) => list.some((x) => x.id === r.id));
      const touched = new Set([...moved.map((r) => r.folderId ?? ""), ...list.map((x) => x.folderId ?? "")]);
      const snap = async () => (await db.query<{ id: string; folderId: string | null }>("select id, folder_id from boards where workspace_id = $1 and not archived order by ord", [w]))
        .filter((r) => touched.has(r.folderId ?? "")).map((r) => ({ id: r.id, folderId: r.folderId ?? null }));
      const before = await snap();
      await setBoardPlaces(w, list, mine);
      const after = await snap();
      if (!same(before, after)) {
        const one = moved.filter((r) => (r.folderId ?? null) !== (list.find((x) => x.id === r.id)!.folderId ?? null));
        historyId = await log(c, { workspaceId: w, kind: "boards.order", label: one.length === 1 ? `moved "${one[0].name}" to another folder` : "changed the order of the boards", data: { before, after }, keys: [`ws:${w}:boards`] });
      }
    }
    publish(w, { type: "boards" });
    return c.json({ ok: true, historyId });
  });

  // The team's icon: a small picture, an emoji on a colour, or nothing (its initials).
  app.put("/api/workspaces/:w/icon", async (c) => {
    await requireWs(c, true);
    const b = await body(c);
    const w = c.req.param("w");
    let emoji: string | null = null, color: string | null = null, image: string | null = null;
    if (typeof b.image === "string") {
      if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(b.image)) fail(400, "That picture couldn't be read. Try a PNG or JPEG.");
      if (b.image.length > 600_000) fail(400, "That picture is too big. Crop it smaller and try again.");
      image = b.image;
    } else if (typeof b.emoji === "string" && b.emoji.trim()) {
      emoji = [...b.emoji.trim()].slice(0, 8).join("");
      color = typeof b.color === "string" && /^#[0-9a-fA-F]{6}$/.test(b.color) ? b.color : SWATCHES[3];
    }
    await db.query("update workspaces set icon_emoji = $2, icon_color = $3, icon_image = $4, icon_v = icon_v + 1 where id = $1", [w, emoji, color, image]);
    publish(w, { type: "team" });
    return c.json({ ok: true });
  });

  app.get("/api/workspaces/:w/icon", async (c) => {
    await requireWs(c);
    const row = (await db.query<{ iconImage: string | null }>("select icon_image from workspaces where id = $1", [c.req.param("w")]))[0];
    const m = row?.iconImage?.match(/^data:(image\/[a-z]+);base64,(.+)$/);
    if (!m) fail(404, "This team has no picture.");
    return new Response(fromB64(m![2]) as unknown as ArrayBuffer, {
      headers: { "content-type": m![1], "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" },
    });
  });

  app.post("/api/workspaces/:w/invites", async (c) => {
    const myRole = await requireWs(c, true);
    const b = await body(c);
    const w = c.req.param("w");
    const email = str(b.email, "Email").toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(email)) fail(400, "That doesn't look like an email address.");
    const role = (ROLES.includes(b.role as Role) ? b.role : "member") as Role;
    if (role === "owner" && myRole !== "owner") fail(403, "Only an owner can invite another owner.");
    const already = await db.query(
      "select 1 from memberships m join users u on u.id = m.user_id where m.workspace_id = $1 and u.email = $2", [w, email]);
    if (already.length) fail(409, "That person is already on the team.");
    await db.query(
      `insert into invites (id, workspace_id, email, role, invited_by) values ($1,$2,$3,$4,$5)
       on conflict (workspace_id, email) do update set role = excluded.role`,
      [uid(), w, email, role, c.get("user").id]);
    publish(w, { type: "team" });
    const team = (await db.query<{ name: string }>("select name from workspaces where id = $1", [w]))[0];
    await tellInvited(email, { by: c.get("user").name, team: team?.name ?? "a team", role });
    return c.json({ ok: true });
  });

  app.delete("/api/workspaces/:w/invites/:id", async (c) => {
    await requireWs(c, true);
    await db.query("delete from invites where id = $1 and workspace_id = $2", [c.req.param("id"), c.req.param("w")]);
    publish(c.req.param("w"), { type: "team" });
    return c.json({ ok: true });
  });

  // An invite only works for the Google account it was sent to.
  app.post("/api/invites/:id/:answer", async (c) => {
    const user = c.get("user");
    const inv = (await db.query<Invite>("select * from invites where id = $1 and email = $2", [c.req.param("id"), user.email]))[0];
    if (!inv) fail(404, "That invite is no longer open.");
    if (c.req.param("answer") === "accept") {
      await db.query(
        "insert into memberships (workspace_id, user_id, role) values ($1,$2,$3) on conflict do nothing",
        [inv.workspaceId, user.id, inv.role]);
    }
    await db.query("delete from invites where id = $1", [inv.id]);
    publish(inv.workspaceId, { type: "team" });
    return c.json({ ok: true, workspaceId: inv.workspaceId });
  });

  const ownerCount = async (w: string) =>
    (await db.query<{ n: number }>("select count(*)::int as n from memberships where workspace_id = $1 and role = 'owner'", [w]))[0].n;

  app.patch("/api/workspaces/:w/members/:u", async (c) => {
    const myRole = await requireWs(c, true);
    const { w, u } = c.req.param();
    const role = (await body(c)).role as Role;
    if (!ROLES.includes(role)) fail(400, "Pick one of the listed roles.");
    const theirs = await wsRole(db, u, w);
    if (!theirs) fail(404, "That person isn't on the team.");
    if ((theirs === "owner" || role === "owner") && myRole !== "owner") fail(403, "Only an owner can change who the owners are.");
    if (theirs === "owner" && role !== "owner" && (await ownerCount(w)) <= 1) fail(409, "A team needs at least one owner. Make someone else an owner first.");
    await db.query("update memberships set role = $3 where workspace_id = $1 and user_id = $2", [w, u, role]);
    publish(w, { type: "team" });
    return c.json({ ok: true });
  });

  // Point someone who has never signed in (a person carried over from another
  // tool) at the Google account they will really use. If that account already
  // exists here, everything they were given moves to it.
  app.post("/api/workspaces/:w/members/:u/account", async (c) => {
    await requireWs(c, true);
    const { w, u } = c.req.param();
    const email = str((await body(c)).email, "The email").toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(email)) fail(400, "That doesn't look like an email address.");
    const from = (await db.query<{ id: string; email: string; googleSub: string | null }>(
      `select u.id, u.email, u.google_sub from users u join memberships m on m.user_id = u.id
        where u.id = $1 and m.workspace_id = $2`, [u, w]))[0];
    if (!from) fail(404, "That person isn't on the team.");
    if (from.googleSub) fail(409, "They have already signed in, so their account is theirs to keep.");
    const elsewhere = await db.query("select 1 from memberships where user_id = $1 and workspace_id <> $2", [u, w]);
    if (elsewhere.length) fail(409, "They belong to another team as well, so this can't be changed from here.");
    if (from.email === email) return c.json({ ok: true });

    const to = (await db.query<{ id: string }>("select id from users where email = $1", [email]))[0];
    if (!to) {
      await db.query("update users set email = $2 where id = $1", [u, email]);
    } else {
      // move everything across, then drop the stand-in
      await db.query(`insert into memberships (workspace_id, user_id, role) select workspace_id, $2, role from memberships where user_id = $1 on conflict do nothing`, [u, to.id]);
      await db.query(`insert into board_members (board_id, user_id, role) select board_id, $2, role from board_members where user_id = $1 on conflict do nothing`, [u, to.id]);
      for (const [table, col] of [["items", "created_by"], ["updates", "user_id"], ["boards", "created_by"], ["automations", "created_by"], ["invites", "invited_by"], ["workspaces", "created_by"], ["notifications", "user_id"]] as const) {
        await db.query(`update ${table} set ${col} = $2 where ${col} = $1`, [u, to.id]);
      }
      await db.query(`update items set "values" = replace("values"::text, $1, $2)::jsonb where "values"::text like '%' || $1 || '%'`, [u, to.id]);
      await db.query(`update automations set actions = replace(actions::text, $1, $2)::jsonb where actions::text like '%' || $1 || '%'`, [u, to.id]);
      await db.query("delete from users where id = $1", [u]);
    }
    publish(w, { type: "team" });
    publish(w, { type: "boards" });
    return c.json({ ok: true });
  });

  app.delete("/api/workspaces/:w/members/:u", async (c) => {
    const { w, u } = c.req.param();
    const myRole = await requireWs(c, u !== c.get("user").id); // anyone may leave; removing others needs an admin
    const theirs = await wsRole(db, u, w);
    if (!theirs) fail(404, "That person isn't on the team.");
    if (theirs === "owner" && myRole !== "owner") fail(403, "Only an owner can remove an owner.");
    if (theirs === "owner" && (await ownerCount(w)) <= 1) fail(409, "A team needs at least one owner. Make someone else an owner first.");
    await db.query("delete from memberships where workspace_id = $1 and user_id = $2", [w, u]);
    await db.query("delete from board_members where user_id = $2 and board_id in (select id from boards where workspace_id = $1)", [w, u]);
    publish(w, { type: "team" });
    return c.json({ ok: true });
  });

  app.get("/api/workspaces/:w/events", async (c) => {
    await requireWs(c);
    const w = c.req.param("w");
    const me = c.get("user").id;
    return streamSSE(c, async (stream) => {
      const fn: Listener = (e) => {
        if (e.type === "inbox" && e.userId !== me) return;
        void stream.writeSSE({ data: JSON.stringify(e) });
      };
      if (!listeners.has(w)) listeners.set(w, new Set());
      listeners.get(w)!.add(fn);
      const ping = setInterval(() => void stream.writeSSE({ event: "ping", data: "" }), 25000);
      await new Promise<void>((resolve) => stream.onAbort(resolve));
      clearInterval(ping);
      listeners.get(w)?.delete(fn);
    });
  });

  // ---------- boards ----------

  app.post("/api/workspaces/:w/boards", async (c) => {
    const role = await requireWs(c);
    if (role === "guest") fail(403, "Guests can't create boards.");
    const b = await body(c);
    const w = c.req.param("w");
    const me = c.get("user").id;
    const id = uid();
    const privacy: Privacy = b.privacy === "private" ? "private" : "open";
    const ord = (await db.query<{ m: number | null }>("select max(ord) as m from boards where workspace_id = $1", [w]))[0].m ?? 0;
    const folderId = await folderOk(b.folderId, w, me);
    await db.query("insert into boards (id, workspace_id, name, privacy, ord, created_by, folder_id) values ($1,$2,$3,$4,$5,$6,$7)",
      [id, w, str(b.name, "The board name", 80), privacy, ord + 1, me, folderId]);
    await db.query("insert into board_members (board_id, user_id, role) values ($1,$2,'manager')", [id, me]);
    // a board is useful straight away: one group, a Status and a Date
    await db.query("insert into groups (id, board_id, name, color, ord) values ($1,$2,'To do',$3,1)", [uid(), id, SWATCHES[3]]);
    await db.query("insert into columns (id, board_id, name, type, settings, ord) values ($1,$2,'Status','status',$3::jsonb,1)",
      [uid(), id, JSON.stringify({ labels: DEFAULT_LABELS })]);
    await db.query("insert into columns (id, board_id, name, type, ord) values ($1,$2,'Date','date',2)", [uid(), id]);
    // shows who made each item and when; it fills itself in
    await db.query("insert into columns (id, board_id, name, type, ord) values ($1,$2,'Created by','text',3)", [uid(), id]);
    publish(w, { type: "boards" });
    return c.json({ id });
  });

  app.get("/api/boards/:b", async (c) => {
    const { board, access } = await requireBoard(db, c.get("user").id, c.req.param("b"), "view");
    return c.json(await loadBoard(db, board, access));
  });

  app.patch("/api/boards/:b", async (c) => {
    const { board } = await requireBoard(db, c.get("user").id, c.req.param("b"), "manage");
    const b = await body(c);
    const name = b.name === undefined ? board.name : str(b.name, "The board name", 80);
    const privacy: Privacy = b.privacy === "private" ? "private" : b.privacy === "open" ? "open" : board.privacy;
    await db.query("update boards set name = $2, privacy = $3 where id = $1", [board.id, name, privacy]);
    if (b.icon !== undefined) {
      const icon = typeof b.icon === "string" && b.icon.trim() ? [...b.icon.trim()].slice(0, 8).join("") : null;
      await db.query("update boards set icon = $2 where id = $1", [board.id, icon]);
    }
    let historyId: string | undefined;
    if (b.folderId !== undefined) {
      const to = await folderOk(b.folderId, board.workspaceId, c.get("user").id);
      await db.query("update boards set folder_id = $2 where id = $1", [board.id, to]);
      if ((board.folderId ?? null) !== to) {
        historyId = await log(c, { boardId: board.id, workspaceId: board.workspaceId, kind: "board.file", label: `moved "${board.name}" to another folder`,
          data: { before: board.folderId ?? null, after: to }, keys: [`ws:${board.workspaceId}:boards`] });
      }
    }
    if (privacy === "private") {
      // whoever locks a board must still be able to get into it
      await db.query("insert into board_members (board_id, user_id, role) values ($1,$2,'manager') on conflict (board_id, user_id) do update set role = 'manager'",
        [board.id, c.get("user").id]);
    }
    publish(board.workspaceId, { type: "boards" });
    publish(board.workspaceId, { type: "board", boardId: board.id });
    return c.json({ ok: true, historyId });
  });

  // star / un-star a board for yourself
  app.put("/api/boards/:b/favourite", async (c) => {
    const me = c.get("user").id;
    const { board } = await requireBoard(db, me, c.req.param("b"), "view");
    const on = (await body(c)).on !== false;
    const had = (await favIds(me)).includes(board.id);
    if (!on) {
      await db.query("delete from favourites where user_id = $1 and board_id = $2", [me, board.id]);
    } else {
      await db.query(
        `insert into favourites (user_id, board_id, ord)
         values ($1, $2, (select coalesce(max(ord), 0) + 1 from favourites where user_id = $1))
         on conflict do nothing`, [me, board.id]);
    }
    const historyId = had === on ? undefined : await log(c, { boardId: board.id, workspaceId: board.workspaceId, kind: "fav.set",
      label: on ? `added "${board.name}" to favourites` : `took "${board.name}" out of favourites`, data: { boardId: board.id, on }, keys: [`fav:${me}`] });
    return c.json({ ok: true, historyId });
  });

  // your favourites, in the order given
  app.put("/api/workspaces/:w/favourites", async (c) => {
    await requireWs(c);
    const me = c.get("user").id;
    const ids = (await body(c)).boardIds;
    if (!Array.isArray(ids)) fail(400, "Send the boards in order.");
    const before = await favIds(me);
    let n = 0;
    for (const id of ids as unknown[]) {
      if (typeof id !== "string") continue;
      await db.query("update favourites set ord = $3 where user_id = $1 and board_id = $2", [me, id, ++n]);
    }
    const after = await favIds(me);
    const historyId = same(before, after) ? undefined : await log(c, { workspaceId: c.req.param("w"), kind: "favs.order", label: "changed the order of your favourites", data: { before, after }, keys: [`fav:${me}`] });
    return c.json({ ok: true, historyId });
  });

  // column widths in the table view — shared, so anyone who can edit may set them
  app.put("/api/boards/:b/widths", async (c) => {
    const { board } = await requireBoard(db, c.get("user").id, c.req.param("b"), "edit");
    const b = await body(c);
    const px = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(60, Math.min(900, Math.round(v))) : null);
    if (b.name !== undefined) await db.query("update boards set name_width = $2 where id = $1", [board.id, px(b.name)]);
    if (b.columns && typeof b.columns === "object") {
      for (const [id, w] of Object.entries(b.columns as Record<string, unknown>)) {
        await db.query("update columns set width = $3 where id = $1 and board_id = $2", [id, board.id, px(w)]);
      }
    }
    publish(board.workspaceId, { type: "board", boardId: board.id });
    return c.json({ ok: true });
  });

  // Everyone who can open a board, for "these people will lose access".
  app.get("/api/boards/:b/people", async (c) => {
    const { board } = await requireBoard(db, c.get("user").id, c.req.param("b"), "view");
    const rows = await db.query<User & { role: Role; boardRole: BoardRole | null }>(
      `select u.id, u.email, u.name, u.picture, m.role, bm.role as board_role
         from memberships m
         join users u on u.id = m.user_id
         left join board_members bm on bm.board_id = $2 and bm.user_id = u.id
        where m.workspace_id = $1 order by u.name`, [board.workspaceId, board.id]);
    const people = rows
      .filter((r) => accessFor(r.role, board.privacy, r.boardRole) !== "none")
      .map((r) => ({ id: r.id, email: r.email, name: r.name, picture: r.picture }));
    const [n] = await db.query<{ items: number }>("select count(*)::int as items from items where board_id = $1 and not archived", [board.id]);
    return c.json({ people, itemCount: n.items });
  });

  app.delete("/api/boards/:b", async (c) => {
    const { board } = await requireBoard(db, c.get("user").id, c.req.param("b"), "manage");
    await db.query("update boards set archived = true, archived_at = now() where id = $1", [board.id]);
    const historyId = await log(c, { boardId: board.id, workspaceId: board.workspaceId, kind: "board.life", label: `archived the board "${board.name}"`,
      data: { to: "archived", folderId: board.folderId ?? null }, keys: [`board:${board.id}:life`] });
    publish(board.workspaceId, { type: "boards" });
    publish(board.workspaceId, { type: "board", boardId: board.id });
    return c.json({ ok: true, historyId });
  });

  // ----- moving a board to another team -----
  // The people who can open the board now but are not on the other team lose
  // it, unless they are invited across (each one is the mover's choice).

  /** Who would lose a board if it went to the team `to`. */
  const leaversOf = async (board: BoardRow, to: string) => {
    const rows = await db.query<User & { role: Role; boardRole: BoardRole | null; there: boolean; invited: boolean }>(
      `select u.id, u.email, u.name, u.picture, m.role, bm.role as board_role,
              exists (select 1 from memberships t where t.workspace_id = $3 and t.user_id = u.id) as there,
              exists (select 1 from invites i where i.workspace_id = $3 and i.email = u.email) as invited
         from memberships m
         join users u on u.id = m.user_id
         left join board_members bm on bm.board_id = $2 and bm.user_id = u.id
        where m.workspace_id = $1 order by u.name`, [board.workspaceId, board.id, to]);
    return rows.filter((r) => !r.there && accessFor(r.role, board.privacy, r.boardRole) !== "none");
  };
  const asLeaver = (r: User & { invited: boolean }): Leaver => ({ id: r.id, email: r.email, name: r.name, picture: r.picture, invited: r.invited });

  const moveCheck = async (c: C, to: unknown) => {
    const me = c.get("user").id;
    const { board } = await requireBoard(db, me, c.req.param("b")!, "manage");
    if (typeof to !== "string" || !to) fail(400, "Pick the team to move it to.");
    if (to === board.workspaceId) fail(400, "The board is already on that team.");
    const myRole = await wsRole(db, me, to as string);
    if (!myRole) fail(404, "That team doesn't exist, or you're not part of it.");
    if (myRole === "guest") fail(403, "Guests can't add boards to a team.");
    return { board, to: to as string, leaving: await leaversOf(board, to as string), canInvite: myRole === "owner" || myRole === "admin" };
  };

  /** Carry one board to another team. `asked` = the people to invite across. */
  const carryBoard = async (board: BoardRow, to: string, leaving: Awaited<ReturnType<typeof leaversOf>>, asked: Set<string>, me: string, folderId: string | null) => {
    const inviting = leaving.filter((r) => asked.has(r.id));
    for (const r of inviting) {
      // they come across as they were: a guest stays a guest, everyone else a member
      await db.query(
        `insert into invites (id, workspace_id, email, role, invited_by) values ($1,$2,$3,$4,$5)
         on conflict (workspace_id, email) do nothing`, [uid(), to, r.email, r.role === "guest" ? "guest" : "member", me]);
      await tellInvited(r.email);
    }
    // board roles only mean something to people on the team, or invited across with this board
    const keep = inviting.map((r) => r.id);
    await db.query(
      `delete from board_members bm where bm.board_id = $1 and not (bm.user_id = any($3::text[]))
          and not exists (select 1 from memberships m where m.workspace_id = $2 and m.user_id = bm.user_id)
          and not exists (select 1 from invites i join users u on u.email = i.email where i.workspace_id = $2 and u.id = bm.user_id and not (u.id = any($4::text[])))`,
      [board.id, to, keep, leaving.filter((r) => !r.invited).map((r) => r.id)]);
    await db.query("insert into board_members (board_id, user_id, role) values ($1,$2,'manager') on conflict (board_id, user_id) do update set role = 'manager'", [board.id, me]);
    const ord = (await db.query<{ m: number | null }>("select max(ord) as m from boards where workspace_id = $1", [to]))[0].m ?? 0;
    await db.query("update boards set workspace_id = $2, folder = null, folder_id = $4, ord = $3 where id = $1", [board.id, to, ord + 1, folderId]);
    return inviting.length;
  };

  app.get("/api/boards/:b/move", async (c) => {
    const { leaving, canInvite } = await moveCheck(c, c.req.query("to"));
    return c.json({ leaving: leaving.map(asLeaver), canInvite });
  });

  app.post("/api/boards/:b/move", async (c) => {
    const b = await body(c);
    const { board, to, leaving, canInvite } = await moveCheck(c, b.to);
    const asked = new Set(Array.isArray(b.invite) ? (b.invite as unknown[]).filter((x): x is string => typeof x === "string") : []);
    if (leaving.some((r) => asked.has(r.id)) && !canInvite) fail(403, "Only that team's owner or admins can invite people to it.");
    const invited = await carryBoard(board, to, leaving, asked, c.get("user").id, null);
    for (const w of [board.workspaceId, to]) { publish(w, { type: "boards" }); publish(w, { type: "board", boardId: board.id }); }
    if (invited) publish(to, { type: "team" });
    return c.json({ ok: true, invited });
  });

  // ----- moving a whole folder, with its boards, to another team -----
  // Needs an owner or admin of both teams (folders are theirs to keep). Boards
  // the mover can't manage (other people's private boards) stay behind.

  const folderMoveCheck = async (c: C, to: unknown) => {
    const f = await folderOf(c);
    const me = c.get("user").id;
    if (typeof to !== "string" || !to) fail(400, "Pick the team to move it to.");
    if (to === f.workspaceId) fail(400, "The folder is already on that team.");
    const myRole = await wsRole(db, me, to as string);
    if (!myRole) fail(404, "That team doesn't exist, or you're not part of it.");
    if (myRole !== "owner" && myRole !== "admin") fail(403, "Only that team's owner or admins can add folders to it.");
    const all = await db.query<{ id: string }>("select id from boards where folder_id = $1 and not archived order by ord", [f.id]);
    const boards: { board: BoardRow; leaving: Awaited<ReturnType<typeof leaversOf>> }[] = [];
    for (const row of all) {
      const res = await requireBoard(db, me, row.id, "manage").catch(() => null);
      if (res) boards.push({ board: res.board, leaving: await leaversOf(res.board, to as string) });
    }
    return { f, to: to as string, boards, staying: all.length - boards.length };
  };

  app.get("/api/folders/:f/move", async (c) => {
    const { boards, staying } = await folderMoveCheck(c, c.req.query("to"));
    const out: FolderMoveBoard[] = boards.map(({ board, leaving }) => ({ id: board.id, name: board.name, icon: board.icon ?? null, leaving: leaving.map(asLeaver) }));
    return c.json({ boards: out, staying });
  });

  // invite: { <board id>: [user ids to invite across with that board] }
  app.post("/api/folders/:f/move", async (c) => {
    const b = await body(c);
    const { f, to, boards, staying } = await folderMoveCheck(c, b.to);
    const me = c.get("user").id;
    const name = (await db.query<{ name: string }>("select name from folders where id = $1", [f.id]))[0].name;
    let target = (await db.query<{ id: string }>("select id from folders where workspace_id = $1 and name = $2 and privacy <> 'private'", [to, name]))[0]?.id;
    if (!target) {
      target = uid();
      await db.query("insert into folders (id, workspace_id, name, ord, created_by) values ($1,$2,$3,(select coalesce(max(ord), 0) + 1 from folders where workspace_id = $2),$4)", [target, to, name, c.get("user").id]);
    }
    const invite = (b.invite && typeof b.invite === "object" ? b.invite : {}) as Record<string, unknown>;
    let invited = 0;
    for (const { board, leaving } of boards) {
      const list = invite[board.id];
      const asked = new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : []);
      invited += await carryBoard(board, to, leaving, asked, me, target);
    }
    // the old folder goes once nothing is left in it (archived boards simply lose their folder)
    if (staying === 0) {
      await db.query("update boards set folder_id = null where folder_id = $1", [f.id]);
      await db.query("delete from folders where id = $1", [f.id]);
    }
    for (const w of [f.workspaceId, to]) publish(w, { type: "boards" });
    for (const { board } of boards) for (const w of [f.workspaceId, to]) publish(w, { type: "board", boardId: board.id });
    if (invited) publish(to, { type: "team" });
    return c.json({ ok: true, moved: boards.length, staying, invited });
  });

  app.put("/api/boards/:b/members/:u", async (c) => {
    const { board } = await requireBoard(db, c.get("user").id, c.req.param("b"), "manage");
    const role = (await body(c)).role as BoardRole;
    if (!BOARD_ROLES.includes(role)) fail(400, "Pick one of the listed roles.");
    const theirs = await wsRole(db, c.req.param("u"), board.workspaceId);
    if (!theirs) fail(400, "Invite that person to the team first.");
    // the team's owner and admins are always admins of the boards they are on
    await db.query(
      "insert into board_members (board_id, user_id, role) values ($1,$2,$3) on conflict (board_id, user_id) do update set role = excluded.role",
      [board.id, c.req.param("u"), theirs === "owner" || theirs === "admin" ? "manager" : role]);
    publish(board.workspaceId, { type: "boards" });
    publish(board.workspaceId, { type: "board", boardId: board.id });
    return c.json({ ok: true });
  });

  app.delete("/api/boards/:b/members/:u", async (c) => {
    const { board } = await requireBoard(db, c.get("user").id, c.req.param("b"), "manage");
    const managers = await db.query<{ userId: string }>("select user_id from board_members where board_id = $1 and role = 'manager'", [board.id]);
    if (managers.length === 1 && managers[0].userId === c.req.param("u")) fail(409, "A board needs at least one manager. Make someone else a manager first.");
    await db.query("delete from board_members where board_id = $1 and user_id = $2", [board.id, c.req.param("u")]);
    publish(board.workspaceId, { type: "boards" });
    publish(board.workspaceId, { type: "board", boardId: board.id });
    return c.json({ ok: true });
  });

  // ---------- groups ----------

  app.post("/api/boards/:b/groups", async (c) => {
    const { board } = await requireBoard(db, c.get("user").id, c.req.param("b"), "edit");
    const b = await body(c);
    const n = (await db.query<{ n: number; m: number | null }>("select count(*)::int as n, max(ord) as m from groups where board_id = $1 and not archived", [board.id]))[0];
    const id = uid();
    const name = str(b.name, "The group name", 80);
    await db.query("insert into groups (id, board_id, name, color, ord) values ($1,$2,$3,$4,$5)",
      [id, board.id, name, typeof b.color === "string" ? b.color : SWATCHES[n.n % SWATCHES.length], (n.m ?? 0) + 1]);
    const historyId = await log(c, { boardId: board.id, workspaceId: board.workspaceId, kind: "group.add", label: `added the group "${name}"`, data: { groupId: id }, keys: [`group:${id}`] });
    await touchBoard(board.id);
    return c.json({ id, historyId });
  });

  // the board's groups, in a new order (dragging a group by its handle)
  app.put("/api/boards/:b/groups/order", async (c) => {
    const { board } = await requireBoard(db, c.get("user").id, c.req.param("b"), "edit");
    const ids = (await body(c)).ids;
    if (!Array.isArray(ids)) fail(400, "Send the groups in order.");
    const before = await liveGroups(board.id);
    await setGroupOrder(board.id, (ids as unknown[]).filter((id): id is string => typeof id === "string" && before.includes(id)));
    const after = await liveGroups(board.id);
    const historyId = same(before, after) ? undefined : await log(c, { boardId: board.id, workspaceId: board.workspaceId, kind: "group.order", label: "changed the order of the groups",
      data: { before, after }, keys: [`board:${board.id}:groups`] });
    await touchBoard(board.id);
    return c.json({ ok: true, historyId });
  });

  const groupOf = async (c: C, need: "edit" | "manage" = "edit") => {
    const g = (await db.query<{ id: string; boardId: string; name: string; color: string }>("select id, board_id, name, color from groups where id = $1 and not archived", [c.req.param("g")]))[0];
    if (!g) fail(404, "That group no longer exists.");
    await requireBoard(db, c.get("user").id, g!.boardId, need);
    return g!;
  };

  app.patch("/api/groups/:g", async (c) => {
    const g = await groupOf(c);
    const b = await body(c);
    const before: Record<string, string> = {}, after: Record<string, string> = {}, keys: string[] = [];
    if (b.name !== undefined) {
      const name = str(b.name, "The group name", 80);
      await db.query("update groups set name = $2 where id = $1", [g.id, name]);
      if (name !== g.name) { before.name = g.name; after.name = name; keys.push(`group:${g.id}:name`); }
    }
    if (typeof b.color === "string") {
      await db.query("update groups set color = $2 where id = $1", [g.id, b.color]);
      if (b.color !== g.color) { before.color = g.color; after.color = b.color; keys.push(`group:${g.id}:color`); }
    }
    if (typeof b.ord === "number") await db.query("update groups set ord = $2 where id = $1", [g.id, b.ord]);
    const historyId = keys.length ? await log(c, { boardId: g.boardId, kind: "group.edit",
      label: after.name ? `renamed the group "${g.name}" to "${after.name}"` : `changed the colour of the group "${g.name}"`, data: { groupId: g.id, before, after }, keys }) : undefined;
    await touchBoard(g.boardId);
    return c.json({ ok: true, historyId });
  });

  // Archiving a group takes its items with it. Restoring it brings back
  // exactly those items (the ones marked as archived with it).
  app.delete("/api/groups/:g", async (c) => {
    const g = await groupOf(c, "manage");
    await archiveGroupNow(g);
    const historyId = await log(c, { boardId: g.boardId, kind: "group.life", label: `archived the group "${g.name}"`, data: { groupId: g.id, to: "archived" }, keys: [`group:${g.id}:life`] });
    await touchBoard(g.boardId);
    return c.json({ ok: true, historyId });
  });

  // ---------- columns ----------

  app.post("/api/boards/:b/columns", async (c) => {
    const { board } = await requireBoard(db, c.get("user").id, c.req.param("b"), "manage");
    const b = await body(c);
    const type = b.type as ColumnType;
    if (!COLUMN_TYPES.includes(type)) fail(400, "Pick one of the listed column types.");
    if (type === "status" && (await db.query("select 1 from columns where board_id = $1 and type = 'status' and not archived", [board.id])).length >= 3) {
      fail(400, "A board can have up to three status columns for now.");
    }
    const m = (await db.query<{ m: number | null }>("select max(ord) as m from columns where board_id = $1 and not archived", [board.id]))[0].m ?? 0;
    const id = uid();
    await db.query("insert into columns (id, board_id, name, type, settings, ord) values ($1,$2,$3,$4,$5::jsonb,$6)",
      [id, board.id, str(b.name, "The column name", 60), type, JSON.stringify(type === "status" ? { labels: DEFAULT_LABELS } : {}), m + 1]);
    await touchBoard(board.id);
    return c.json({ id });
  });

  const columnOf = async (c: C, archived = false) => {
    const col = (await db.query<{ id: string; boardId: string; type: ColumnType }>("select id, board_id, type from columns where id = $1 and archived = $2", [c.req.param("col"), archived]))[0];
    if (!col) fail(404, "That column no longer exists.");
    await requireBoard(db, c.get("user").id, col.boardId, "manage");
    return col;
  };

  app.patch("/api/columns/:col", async (c) => {
    const col = await columnOf(c);
    const b = await body(c);
    if (b.name !== undefined) await db.query("update columns set name = $2 where id = $1", [col.id, str(b.name, "The column name", 60)]);
    if (typeof b.ord === "number") await db.query("update columns set ord = $2 where id = $1", [col.id, b.ord]);
    if (col.type === "status" && Array.isArray(b.labels)) {
      const labels = (b.labels as Record<string, unknown>[])
        .filter((l) => typeof l.id === "string" && typeof l.text === "string" && (l.text as string).trim())
        .map((l) => ({ id: l.id as string, text: (l.text as string).trim().slice(0, 40), color: typeof l.color === "string" ? l.color : SWATCHES[10] }));
      await db.query("update columns set settings = $2::jsonb where id = $1", [col.id, JSON.stringify({ labels })]);
    }
    await touchBoard(col.boardId);
    return c.json({ ok: true });
  });

  app.put("/api/boards/:b/columns/order", async (c) => {
    const { board } = await requireBoard(db, c.get("user").id, c.req.param("b"), "manage");
    const ids = (await body(c)).ids;
    if (!Array.isArray(ids)) fail(400, "Send the columns in order.");
    const live = (await db.query<{ id: string }>("select id from columns where board_id = $1 and not archived order by ord", [board.id])).map((r) => r.id);
    const want = (ids as unknown[]).filter((id): id is string => typeof id === "string" && live.includes(id));
    const order = [...want, ...live.filter((id) => !want.includes(id))];
    for (let i = 0; i < order.length; i++) await db.query("update columns set ord = $2 where id = $1", [order[i], i + 1]);
    await touchBoard(board.id);
    return c.json({ ok: true });
  });

  app.delete("/api/columns/:col", async (c) => {
    const col = await columnOf(c);
    // the column is hidden and every item keeps its value, so it can come back whole
    await db.query("update columns set archived = true, archived_at = now() where id = $1", [col.id]);
    await touchBoard(col.boardId);
    return c.json({ ok: true });
  });

  app.post("/api/columns/:col/restore", async (c) => {
    const col = await columnOf(c, true);
    await db.query("update columns set archived = false, archived_at = null where id = $1", [col.id]);
    await touchBoard(col.boardId);
    return c.json({ ok: true });
  });

  // ---------- items ----------

  app.post("/api/boards/:b/items", async (c) => {
    const { board } = await requireBoard(db, c.get("user").id, c.req.param("b"), "edit");
    const b = await body(c);
    const groupId = str(b.groupId, "The group");
    if (!(await db.query("select 1 from groups where id = $1 and board_id = $2 and not archived", [groupId, board.id])).length) fail(400, "That group isn't on this board.");
    const t = newTouched();
    const item = await createItem(db, actor(c), board.id, groupId, str(b.name, "The item name", 300), {}, t, true, b.top === true);
    const historyId = await log(c, { boardId: board.id, workspaceId: board.workspaceId, kind: "item.add", label: `added "${item.name}"`, data: { itemId: item.id }, keys: [`item:${item.id}`], uses: [`group:${groupId}`] });
    await announce(t);
    return c.json({ id: item.id, historyId });
  });

  const itemOf = async (c: C, need: "view" | "edit") => {
    const it = (await db.query<{ id: string; boardId: string; name: string }>(
      "select id, board_id, name from items where id = $1 and not archived", [c.req.param("i")]))[0];
    if (!it) fail(404, "That item no longer exists.");
    await requireBoard(db, c.get("user").id, it.boardId, need);
    return it;
  };

  app.patch("/api/items/:i", async (c) => {
    const it = await itemOf(c, "edit");
    const b = await body(c);
    const t = newTouched();
    const patch = {
      name: typeof b.name === "string" ? b.name.slice(0, 300) : undefined,
      groupId: typeof b.groupId === "string" ? b.groupId : undefined,
      ord: typeof b.ord === "number" ? b.ord : undefined,
      values: b.values && typeof b.values === "object" ? (b.values as Record<string, unknown>) : undefined,
    };
    const [was] = await db.query<{ name: string; groupId: string; ord: number; values: Record<string, unknown> }>('select name, group_id, ord, "values" from items where id = $1', [it.id]);
    // what this changes, and what it was before: that is what Undo puts back
    const before: Record<string, unknown> = {}, after: Record<string, unknown> = {}, keys: string[] = [], uses: string[] = [], said: string[] = [];
    const newName = patch.name?.trim();
    if (newName && newName !== was.name) { before.name = was.name; after.name = newName; keys.push(`item:${it.id}:name`); said.push(`renamed "${was.name}" to "${newName}"`); }
    if ((patch.groupId && patch.groupId !== was.groupId) || (patch.ord !== undefined && patch.ord !== was.ord)) {
      before.groupId = was.groupId; before.ord = was.ord;
      after.groupId = patch.groupId ?? was.groupId; if (patch.ord !== undefined) after.ord = patch.ord;
      keys.push(`item:${it.id}:place`);
      if (after.groupId !== was.groupId) uses.push(`group:${after.groupId as string}`);
      said.push(`moved "${was.name}"`);
    }
    const norm = (v: unknown) => (v === "" || v === undefined ? null : v);
    const cols = Object.keys(patch.values ?? {}).filter((k) => !k.startsWith("_") && !same(was.values[k], norm(patch.values![k])));
    if (cols.length) {
      before.values = Object.fromEntries(cols.map((k) => [k, was.values[k] ?? null]));
      after.values = Object.fromEntries(cols.map((k) => [k, norm(patch.values![k])]));
      for (const k of cols) keys.push(`item:${it.id}:v:${k}`);
      const names = await db.query<{ name: string }>("select name from columns where id = any($1::text[]) order by ord", [cols]);
      said.push(`changed ${names.map((n) => n.name).join(", ") || "a value"} on "${was.name}"`);
    }
    await patchItem(db, actor(c), it.id, patch, t);
    const historyId = keys.length ? await log(c, { boardId: it.boardId, kind: "item.edit", label: said.join(", and "), data: { itemId: it.id, before, after }, keys, uses }) : undefined;
    await announce(t);
    return c.json({ ok: true, historyId });
  });

  // Move an item to another board (into its first group). Columns line up by
  // name and type; what has no home there is kept with the item.
  app.post("/api/items/:i/move", async (c) => {
    const it = await itemOf(c, "edit");
    const b = await body(c);
    const to = typeof b.boardId === "string" ? b.boardId : "";
    if (to === it.boardId) fail(400, "The item is already on that board.");
    await requireBoard(db, c.get("user").id, to, "edit");
    const g = (await db.query<{ id: string }>("select id from groups where board_id = $1 and not archived order by ord limit 1", [to]))[0];
    if (!g) fail(409, "That board has no groups to put it in.");
    const [from, cols, row] = await Promise.all([
      db.query<Column>("select * from columns where board_id = $1", [it.boardId]),
      db.query<Column>("select * from columns where board_id = $1 and not archived", [to]),
      db.query<{ values: Record<string, unknown> }>('select "values" from items where id = $1', [it.id]),
    ]);
    // the mover's own choices for columns that don't line up
    const choices: Record<string, string> = {};
    if (b.map && typeof b.map === "object") for (const [k, v] of Object.entries(b.map as Record<string, unknown>)) if (typeof v === "string") choices[k] = v;
    const personIds = from.filter((col) => col.type === "person").map((col) => row[0].values[col.id]).filter((v): v is string => typeof v === "string");
    const names = personIds.length ? await db.query<{ id: string; name: string }>("select id, name from users where id = any($1::text[])", [personIds]) : [];
    const say = (src: Column, v: unknown) => (src.type === "person" ? names.find((n) => n.id === v)?.name : undefined);
    await db.query(`update items set board_id = $2, group_id = $3, ord = $4, "values" = $5::jsonb, updated_at = now(), updated_by = $6 where id = $1`,
      [it.id, to, g!.id, await endOrd(db, g!.id), JSON.stringify(mapValues(row[0].values, from, cols, choices, say)), c.get("user").id]);
    await touchBoard(it.boardId);
    await touchBoard(to);
    return c.json({ ok: true });
  });

  app.delete("/api/items/:i", async (c) => {
    const it = await itemOf(c, "edit");
    await db.query("update items set archived = true, archived_at = now(), archived_with = null, updated_at = now() where id = $1", [it.id]);
    const historyId = await log(c, { boardId: it.boardId, kind: "item.life", label: `archived "${it.name}"`, data: { itemId: it.id, to: "archived" }, keys: [`item:${it.id}:life`] });
    await touchBoard(it.boardId);
    return c.json({ ok: true, historyId });
  });

  // ---------- the archive: nothing is destroyed, everything can come back ----------

  // a team's archived boards
  app.get("/api/workspaces/:w/archive", async (c) => {
    await requireWs(c);
    const rows = await listBoards(db, c.get("user").id, c.req.param("w"), true);
    const boards: ArchivedBoard[] = rows.map((b) => ({ id: b.id, name: b.name, icon: b.icon ?? null, access: b.access, itemCount: b.itemCount ?? 0, archivedAt: b.archivedAt, folderId: b.folderId ?? null, folder: b.folder ?? null }));
    boards.sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""));
    // live boards with archived items or groups of their own: those are restored from the board
    const live = await listBoards(db, c.get("user").id, c.req.param("w"));
    const counts = live.length ? await db.query<{ boardId: string; items: number; groups: number }>(
      `select b.id as board_id,
              (select count(*)::int from items i join groups g on g.id = i.group_id where i.board_id = b.id and i.archived and (i.archived_with is null or not g.archived)) as items,
              (select count(*)::int from groups g where g.board_id = b.id and g.archived) as groups
         from boards b where b.id = any($1::text[])`, [live.map((b) => b.id)]) : [];
    const inside: ArchiveInside[] = live.flatMap((b) => {
      const n = counts.find((x) => x.boardId === b.id);
      return n && (n.items || n.groups) ? [{ boardId: b.id, name: b.name, icon: b.icon ?? null, items: n.items, groups: n.groups }] : [];
    });
    return c.json({ boards, inside });
  });

  // everything archived that this person can see, in every team (or the ones asked for), newest first
  app.get("/api/archive", async (c) => {
    const me = c.get("user").id;
    const asked = teamsAsked(c);
    const kind = c.req.query("kind") ?? "";
    const q = (c.req.query("q") ?? "").trim();
    const like = q ? `%${q.replace(/[\\%_]/g, (m) => "\\" + m)}%` : "";
    const before = c.req.query("before") || null;
    const PAGE = 100;
    const teams = (await db.query<WsRow>(
      `select ${WS_COLS}, m.role from memberships m join workspaces w on w.id = m.workspace_id where m.user_id = $1 order by m.ord, w.created_at`, [me]))
      .filter((t) => !asked || asked.includes(t.id)).map(wsOut);
    const out: ArchiveEntry[] = [];
    const live = new Map<string, { b: BoardSummary; t: Workspace }>();
    const stamp = (v: unknown) => { const d = v ? new Date(v as string) : null; return d && d.getTime() > 0 ? d.toISOString() : null; };
    const want = (k: string) => !kind || kind === k;
    for (const t of teams) {
      const [gone, here] = await Promise.all([want("board") ? listBoards(db, me, t.id, true) : [], listBoards(db, me, t.id)]);
      for (const b of here) live.set(b.id, { b, t });
      for (const b of gone) {
        if (q && !b.name.toLowerCase().includes(q.toLowerCase())) continue;
        if (before && !(b.archivedAt && new Date(b.archivedAt) < new Date(before))) continue;
        const n = b.itemCount ?? 0;
        out.push({ kind: "board", id: b.id, name: b.name, archivedAt: stamp(b.archivedAt), workspaceId: t.id, workspaceName: t.name, workspaceIcon: t.icon ?? null,
          boardId: b.id, boardName: b.name, boardIcon: b.icon ?? null, can: b.access === "manage",
          note: `${n.toLocaleString("en")} ${n === 1 ? "item" : "items"}${b.folder ? `, was in ${b.folder}` : ""}`, folderId: b.folderId ?? null });
      }
    }
    const ids = [...live.keys()];
    const AT = (x: string) => `coalesce(${x}.archived_at, 'epoch'::timestamptz)`;
    const tail = (x: string) => `and ($2 = '' or ${x}.name ilike $2) and ($3::timestamptz is null or ${AT(x)} < $3::timestamptz) order by ${AT(x)} desc limit ${PAGE + 1}`;
    const base = (r: { id: string; name: string; boardId: string; at: unknown }, k: ArchiveEntry["kind"], need: "manage" | "edit") => {
      const { b, t } = live.get(r.boardId)!;
      return { kind: k, id: r.id, name: r.name, archivedAt: stamp(r.at), workspaceId: t.id, workspaceName: t.name, workspaceIcon: t.icon ?? null,
        boardId: b.id, boardName: b.name, boardIcon: b.icon ?? null, can: need === "manage" ? b.access === "manage" : b.access === "manage" || b.access === "edit" };
    };
    if (ids.length) {
      const [groups, items, columns, rules] = await Promise.all([
        want("group") ? db.query<{ id: string; name: string; boardId: string; at: unknown; color: string; n: number }>(
          `select g.id, g.name, g.board_id, ${AT("g")} as at, g.color, (select count(*)::int from items i where i.archived_with = g.id and i.archived) as n
             from groups g where g.board_id = any($1::text[]) and g.archived ${tail("g")}`, [ids, like, before]) : [],
        want("item") ? db.query<{ id: string; name: string; boardId: string; at: unknown; groupId: string; groupName: string; groupArchived: boolean }>(
          `select i.id, i.name, i.board_id, ${AT("i")} as at, i.group_id, g.name as group_name, g.archived as group_archived
             from items i join groups g on g.id = i.group_id
            where i.board_id = any($1::text[]) and i.archived and (i.archived_with is null or not g.archived) ${tail("i")}`, [ids, like, before]) : [],
        want("column") ? db.query<{ id: string; name: string; boardId: string; at: unknown }>(
          `select x.id, x.name, x.board_id, ${AT("x")} as at from columns x where x.board_id = any($1::text[]) and x.archived ${tail("x")}`, [ids, like, before]) : [],
        want("rule") ? db.query<Automation & { at: unknown }>(
          `select a.id, a.board_id, a.enabled, a.trigger, a.actions, ${AT("a")} as at from automations a
            where a.board_id = any($1::text[]) and a.archived and ($2::timestamptz is null or ${AT("a")} < $2::timestamptz) order by ${AT("a")} desc limit ${PAGE + 1}`, [ids, before]) : [],
      ]);
      for (const g of groups) out.push({ ...base(g, "group", "manage"), note: `comes back with ${g.n.toLocaleString("en")} ${g.n === 1 ? "item" : "items"}`, color: g.color });
      for (const i of items) out.push({ ...base(i, "item", "edit"), note: `was in ${i.groupName}${i.groupArchived ? " (archived too)" : ""}`, groupId: i.groupId, groupArchived: i.groupArchived });
      for (const x of columns) out.push({ ...base(x, "column", "manage"), note: "comes back with every item's value" });
      if (rules.length) {
        const bs = [...new Set(rules.map((r) => r.boardId))];
        const [cols, grps, people] = await Promise.all([
          db.query<Column>("select * from columns where board_id = any($1::text[])", [bs]),
          db.query<Group>("select id, board_id, name, color, ord from groups where board_id = any($1::text[])", [bs]),
          db.query<{ id: string; name: string }>("select distinct u.id, u.name from users u join memberships m on m.user_id = u.id where m.workspace_id = any($1::text[])", [teams.map((t) => t.id)]),
        ]);
        const boards = [...live.values()].map((x) => ({ id: x.b.id, name: x.b.name }));
        for (const r of rules) {
          const name = describeAutomation(r, { columns: cols.filter((x) => x.boardId === r.boardId), groups: grps.filter((x) => x.boardId === r.boardId), boards, people });
          if (q && !name.toLowerCase().includes(q.toLowerCase())) continue;
          out.push({ ...base({ id: r.id, name, boardId: r.boardId, at: r.at }, "rule", "manage"), note: null });
        }
      }
    }
    out.sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""));
    const entries = out.slice(0, PAGE);
    const last = entries[entries.length - 1];
    return c.json({ entries, more: out.length > PAGE && !!last?.archivedAt ? last!.archivedAt : null, teams });
  });

  // an archived item, read without restoring it
  app.get("/api/archive/items/:i", async (c) => {
    const it = (await db.query<{ id: string; boardId: string; values: Record<string, unknown>; createdAt: string; createdBy: string | null }>(
      `select id, board_id, "values", created_at, created_by from items where id = $1 and archived`, [c.req.param("i")]))[0];
    if (!it) fail(404, "That item isn't in the archive.");
    await requireBoard(db, c.get("user").id, it.boardId, "view");
    const cols = await db.query<Column>("select * from columns where board_id = $1 and not archived order by ord", [it.boardId]);
    const who = [...new Set([it.createdBy, ...cols.filter((x) => x.type === "person").map((x) => it.values?.[x.id])].filter((x): x is string => typeof x === "string" && !!x))];
    const users = who.length ? await db.query<{ id: string; name: string }>("select id, name from users where id = any($1::text[])", [who]) : [];
    const fields: ArchivedItemView["fields"] = [];
    for (const col of cols) {
      const v = it.values?.[col.id];
      if (v === null || v === undefined || v === "") continue;
      let text: string;
      if (col.type === "status") text = col.settings.labels?.find((l) => l.id === v)?.text ?? "a removed label";
      else if (col.type === "person") text = users.find((u) => u.id === v)?.name ?? "someone";
      else if (typeof v === "object") { const o = v as { text?: unknown; url?: unknown }; text = String(o.text || o.url || JSON.stringify(v)); }
      else text = String(v);
      fields.push({ name: col.name, text: text.slice(0, 400) });
    }
    for (const [k, v] of Object.entries((it.values?._carried as Record<string, unknown>) ?? {})) if (v !== null && v !== "") fields.push({ name: k, text: String(typeof v === "object" ? JSON.stringify(v) : v).slice(0, 400) });
    const n = await db.query<{ n: number }>("select count(*)::int as n from updates where item_id = $1 and not archived", [it.id]);
    const view: ArchivedItemView = { fields, updates: n[0]?.n ?? 0, created: new Date(it.createdAt).toISOString(), by: users.find((u) => u.id === it.createdBy)?.name ?? null };
    return c.json(view);
  });

  // bring a board back, into the folder asked for (or none)
  app.post("/api/boards/:b/restore", async (c) => {
    const { board } = await requireBoard(db, c.get("user").id, c.req.param("b"), "manage", true);
    const b = await body(c).catch(() => ({} as Record<string, unknown>));
    const want = b.folderId === undefined ? board.folderId ?? null : b.folderId;
    await restoreBoardNow(board, want, c.get("user").id);
    const historyId = await log(c, { boardId: board.id, workspaceId: board.workspaceId, kind: "board.life", label: `restored the board "${board.name}"`,
      data: { to: "live", folderId: typeof want === "string" ? want : null }, keys: [`board:${board.id}:life`] });
    publish(board.workspaceId, { type: "boards" });
    publish(board.workspaceId, { type: "board", boardId: board.id });
    return c.json({ ok: true, historyId });
  });

  // what one board has in its archive
  app.get("/api/boards/:b/archive", async (c) => {
    const { board } = await requireBoard(db, c.get("user").id, c.req.param("b"), "view");
    const [groups, items, columns, rules] = await Promise.all([
      db.query<BoardArchive["groups"][number]>(
        `select g.id, g.name, g.color, g.archived_at, (select count(*)::int from items i where i.archived_with = g.id and i.archived) as item_count
           from groups g where g.board_id = $1 and g.archived order by g.archived_at desc nulls last`, [board.id]),
      db.query<BoardArchive["items"][number]>(
        `select i.id, i.name, i.group_id, g.name as group_name, g.archived as group_archived, i.archived_at
           from items i join groups g on g.id = i.group_id
          where i.board_id = $1 and i.archived and (i.archived_with is null or not g.archived)
          order by i.archived_at desc nulls last limit 500`, [board.id]),
      db.query<BoardArchive["columns"][number]>("select id, name, type, archived_at from columns where board_id = $1 and archived order by archived_at desc nulls last", [board.id]),
      db.query<Automation & { archivedAt: string | null }>("select id, board_id, enabled, trigger, actions, archived_at from automations where board_id = $1 and archived order by archived_at desc nulls last", [board.id]),
    ]);
    const out: BoardArchive = { groups, items, columns, rules };
    return c.json(out);
  });

  app.post("/api/groups/:g/restore", async (c) => {
    const g = (await db.query<{ id: string; boardId: string; name: string }>("select id, board_id, name from groups where id = $1 and archived", [c.req.param("g")]))[0];
    if (!g) fail(404, "That group isn't in the archive.");
    await requireBoard(db, c.get("user").id, g!.boardId, "manage");
    await restoreGroupNow(g!);
    const historyId = await log(c, { boardId: g!.boardId, kind: "group.life", label: `restored the group "${g!.name}"`, data: { groupId: g!.id, to: "live" }, keys: [`group:${g!.id}:life`] });
    await touchBoard(g!.boardId);
    return c.json({ ok: true, historyId });
  });

  // bring an item back: to the group it was in, or to the group asked for
  app.post("/api/items/:i/restore", async (c) => {
    const it = (await db.query<{ id: string; boardId: string; groupId: string; name: string }>("select id, board_id, group_id, name from items where id = $1 and archived", [c.req.param("i")]))[0];
    if (!it) fail(404, "That item isn't in the archive.");
    await requireBoard(db, c.get("user").id, it.boardId, "edit");
    const b = await body(c).catch(() => ({} as Record<string, unknown>));
    const want = typeof b.groupId === "string" ? b.groupId : it.groupId;
    if (!(await db.query("select 1 from groups where id = $1 and board_id = $2 and not archived", [want, it.boardId])).length) {
      fail(409, "The group it was in is archived too. Pick a group to restore it to.");
    }
    const ord = want === it.groupId && b.groupId === undefined ? null : await endOrd(db, want);
    await db.query("update items set archived = false, archived_at = null, archived_with = null, group_id = $2, ord = coalesce($3, ord), updated_at = now() where id = $1", [it.id, want, ord]);
    const historyId = await log(c, { boardId: it.boardId, kind: "item.life", label: `restored "${it.name}"`, data: { itemId: it.id, to: "live" }, keys: [`item:${it.id}:life`], uses: [`group:${want}`] });
    await touchBoard(it.boardId);
    return c.json({ ok: true, historyId });
  });

  app.get("/api/items/:i/updates", async (c) => {
    const it = await itemOf(c, "view");
    const me = c.get("user").id;
    const { access } = await requireBoard(db, me, it.boardId, "view");
    const updates = await db.query<Update>(
      `select up.id, up.item_id, up.user_id, u.name as user_name, u.picture as user_picture, up.body, up.auto, up.created_at, up.edited_at
              , (up.archived and up.removed_by is not null and up.removed_by <> up.user_id) as removed
         from updates up join users u on u.id = up.user_id
        where up.item_id = $1 and (not up.archived or (up.removed_by is not null and up.removed_by <> up.user_id)) order by up.created_at`, [it.id]);
    for (const u of updates) {
      if (u.removed) { u.body = ""; u.editedAt = null; u.canChange = false; u.canEdit = false; continue; }
      u.canEdit = access !== "view" && u.userId === me && !u.auto;
      u.canChange = access === "manage" || u.canEdit;
    }
    const files = await db.query<FileRef & { updateId: string }>(
      "select id, update_id, name, mime, size from files where item_id = $1 and update_id is not null order by created_at", [it.id]);
    for (const u of updates) u.files = u.removed ? [] : files.filter((f) => f.updateId === u.id).map((f) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size }));
    return c.json({ updates });
  });

  // A file for an update: sent on its own first (the raw bytes), then named in
  // the update that carries it. Kept in the database, beside everything else.
  app.post("/api/items/:i/files", async (c) => {
    const it = await itemOf(c, "edit");
    const me = c.get("user");
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (!bytes.length) fail(400, "That file is empty.");
    if (bytes.length > MAX_FILE) fail(413, `Files can be up to ${MAX_FILE / 1024 / 1024} MB.`);
    let name = "file";
    try { name = decodeURIComponent(c.req.header("x-file-name") ?? "").replace(/[\\/\u0000-\u001f]/g, "").trim().slice(0, 200) || "file"; } catch { /* a name we can't read: call it "file" */ }
    const mime = (c.req.header("content-type") ?? "").split(";")[0].trim().toLowerCase().slice(0, 100) || "application/octet-stream";
    // files someone picked and then never posted don't stay for ever
    await db.query("delete from files where update_id is null and user_id = $1 and created_at < now() - interval '1 day'", [me.id]);
    const id = uid();
    await db.query("insert into files (id, item_id, user_id, name, mime, size, data) values ($1,$2,$3,$4,$5,$6,decode($7,'base64'))",
      [id, it.id, me.id, name, mime, bytes.length, toB64(bytes)]);
    return c.json({ id, name, mime, size: bytes.length });
  });

  app.get("/api/files/:f", async (c) => {
    const f = (await db.query<{ itemId: string; name: string; mime: string; data: string }>(
      "select item_id, name, mime, encode(data, 'base64') as data from files where id = $1", [c.req.param("f")]))[0];
    const it = f ? (await db.query<{ boardId: string }>("select board_id from items where id = $1", [f.itemId]))[0] : undefined;
    if (!f || !it) fail(404, "That file no longer exists.");
    await requireBoard(db, c.get("user").id, it!.boardId, "view").catch(() => fail(404, "That file no longer exists."));
    // only plain pictures open in the page; anything else is handed over as a download
    const shown = isPicture(f!.mime);
    return c.body(fromB64(f!.data) as unknown as ArrayBuffer, 200, {
      "content-type": shown ? f!.mime : "application/octet-stream",
      "content-disposition": `${shown ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(f!.name)}`,
      "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=31536000, immutable",
    });
  });

  app.post("/api/items/:i/updates", async (c) => {
    const it = await itemOf(c, "edit");
    const me = c.get("user");
    const b = await body(c);
    const fileIds = Array.isArray(b.fileIds) ? (b.fileIds as unknown[]).filter((x): x is string => typeof x === "string").slice(0, 10) : [];
    // an update is words, files, or both
    const text = fileIds.length && (typeof b.body !== "string" || !b.body.trim()) ? "" : str(b.body, "The update", 5000);
    const upId = uid();
    await db.query("insert into updates (id, item_id, user_id, body) values ($1,$2,$3,$4)", [upId, it.id, me.id, text]);
    for (const f of fileIds) await db.query("update files set update_id = $1 where id = $2 and item_id = $3 and user_id = $4 and update_id is null", [upId, f, it.id, me.id]);
    // people who wrote on this item earlier hear about the reply
    const others = await db.query<{ userId: string }>("select distinct user_id from updates where item_id = $1 and user_id <> $2", [it.id, me.id]);
    const t = newTouched();
    t.boards.add(it.boardId);
    for (const o of others) {
      await db.query("insert into notifications (id, user_id, item_id, board_id, body) values ($1,$2,$3,$4,$5)",
        [uid(), o.userId, it.id, it.boardId, `${me.name} wrote on "${it.name}"`]);
      t.users.add(o.userId);
    }
    await announce(t);
    return c.json({ ok: true });
  });

  /** An update the asker may reword (only their own) or take away (their own, or any on a board they are an admin of). */
  const updateOf = async (c: C, reword = false) => {
    const up = (await db.query<{ id: string; userId: string; auto: boolean; boardId: string }>(
      "select up.id, up.user_id, up.auto, i.board_id from updates up join items i on i.id = up.item_id where up.id = $1 and not up.archived and not i.archived", [c.req.param("u")]))[0];
    if (!up) fail(404, "That update is no longer there.");
    const me = c.get("user").id;
    const { access } = await requireBoard(db, me, up!.boardId, "view");
    const own = access !== "view" && up!.userId === me && !up!.auto;
    if (reword && !own) fail(403, up!.auto ? "A board rule wrote that. It can be removed, not reworded." : "Only the person who wrote an update can reword it.");
    if (!(access === "manage" || own)) fail(403, "Only the person who wrote an update, or the board's admins, can remove it.");
    return up!;
  };
  app.patch("/api/updates/:u", async (c) => {
    const up = await updateOf(c, true);
    const b = await body(c);
    const hasFiles = (await db.query("select 1 from files where update_id = $1 limit 1", [up.id])).length > 0;
    const text = hasFiles && (typeof b.body !== "string" || !b.body.trim()) ? "" : str(b.body, "The update", 5000);
    await db.query("update updates set body = $2, edited_at = now() where id = $1", [up.id, text]);
    await touchBoard(up.boardId);
    return c.json({ ok: true });
  });
  // taken off the item, but kept (nothing is ever destroyed)
  app.delete("/api/updates/:u", async (c) => {
    const up = await updateOf(c);
    await db.query("update updates set archived = true, removed_by = $2 where id = $1", [up.id, c.get("user").id]);
    await touchBoard(up.boardId);
    return c.json({ ok: true });
  });

  // ---------- automations ----------

  async function cleanRule(c: C, boardId: string, b: Record<string, unknown>): Promise<{ trigger: Trigger; actions: Action[] }> {
    const trigger = b.trigger as Trigger;
    if (!trigger || (trigger.type !== "status_changed" && trigger.type !== "item_created")) fail(400, "Choose what sets the rule off.");
    if (trigger.type === "status_changed" && (!trigger.columnId || !trigger.labelId)) fail(400, "Choose which status sets the rule off.");
    const actions = Array.isArray(b.actions) ? (b.actions as Action[]) : [];
    if (!actions.length) fail(400, "Add at least one thing for the rule to do.");
    for (const a of actions) {
      if (a.type === "move_to_board" || a.type === "create_item") {
        if (a.boardId === boardId && a.type === "move_to_board") fail(400, "To move within this board, use \"move to group\".");
        // you can only point a rule at a board you could edit yourself
        await requireBoard(db, c.get("user").id, a.boardId, "edit");
      }
      if (a.type === "post_update" && !a.body?.trim()) fail(400, "Write the update the rule should post.");
      if (a.type === "come_back") {
        if (!Number.isInteger(a.days) || a.days < 1 || a.days > 365) fail(400, "Choose how many days it stays away: 1 to 365.");
        const groups = await db.query<{ id: string }>("select id from groups where board_id = $1 and not archived", [boardId]);
        if (!groups.some((g) => g.id === a.awayGroupId)) fail(400, "Choose the group it waits in.");
        if (a.backGroupId && !groups.some((g) => g.id === a.backGroupId)) fail(400, "Choose the group it comes back to.");
        if (a.backGroupId === a.awayGroupId) fail(400, "It can't come back to the group it waits in.");
        if (a.archive) { a.columnId = null; a.labelId = null; a.backGroupId = null; }
        if (a.columnId) {
          const col = (await db.query<Column>("select * from columns where id = $1 and board_id = $2 and type = 'status' and not archived", [a.columnId, boardId]))[0];
          if (!col?.settings.labels?.some((l) => l.id === a.labelId)) fail(400, "Choose the status it comes back with.");
          if (trigger.type === "status_changed" && trigger.columnId === a.columnId && trigger.labelId === a.labelId) fail(400, "It should come back with a different status from the one that sends it away.");
        } else {
          a.columnId = null; a.labelId = null;
          // with no new status and nowhere named, a leftover in the waiting group would have nowhere to go
          if (!a.archive && !a.backGroupId && trigger.type !== "status_changed") fail(400, "Choose the group it comes back to.");
        }
      }
    }
    if (actions.filter((a) => a.type === "come_back").length > 1) fail(400, "A rule can bring an item back only once.");
    return { trigger, actions };
  }

  app.post("/api/boards/:b/automations", async (c) => {
    const { board } = await requireBoard(db, c.get("user").id, c.req.param("b"), "manage");
    const rule = await cleanRule(c, board.id, await body(c));
    const id = uid();
    await db.query("insert into automations (id, board_id, trigger, actions, created_by) values ($1,$2,$3::jsonb,$4::jsonb,$5)",
      [id, board.id, JSON.stringify(rule.trigger), JSON.stringify(rule.actions), c.get("user").id]);
    // items already sitting in the waiting group start their count too
    const adopted = await adoptWaiting(db, actor(c), { id, boardId: board.id, ...rule });
    await touchBoard(board.id);
    return c.json({ id, adopted });
  });

  const ruleOf = async (c: C, archived = false) => {
    const a = (await db.query<{ id: string; boardId: string }>("select id, board_id from automations where id = $1 and archived = $2", [c.req.param("a"), archived]))[0];
    if (!a) fail(404, "That rule no longer exists.");
    await requireBoard(db, c.get("user").id, a.boardId, "manage");
    return a;
  };

  app.patch("/api/automations/:a", async (c) => {
    const a = await ruleOf(c);
    const b = await body(c);
    if (typeof b.enabled === "boolean") await db.query("update automations set enabled = $2 where id = $1", [a.id, b.enabled]);
    if (b.trigger || b.actions) {
      const rule = await cleanRule(c, a.boardId, b);
      await db.query("update automations set trigger = $2::jsonb, actions = $3::jsonb where id = $1",
        [a.id, JSON.stringify(rule.trigger), JSON.stringify(rule.actions)]);
    }
    await touchBoard(a.boardId);
    return c.json({ ok: true });
  });

  app.delete("/api/automations/:a", async (c) => {
    const a = await ruleOf(c);
    await db.query("update automations set archived = true, archived_at = now() where id = $1", [a.id]);
    await touchBoard(a.boardId);
    return c.json({ ok: true });
  });

  app.post("/api/automations/:a/restore", async (c) => {
    const a = await ruleOf(c, true);
    await db.query("update automations set archived = false, archived_at = null where id = $1", [a.id]);
    await touchBoard(a.boardId);
    return c.json({ ok: true });
  });

  // ---------- inbox ----------

  app.get("/api/notifications", async (c) => {
    const rows = await db.query<Notification>(
      `select n.id, n.item_id, n.board_id, n.body, n.read, n.created_at from notifications n
        where n.user_id = $1 order by n.created_at desc limit 100`, [c.get("user").id]);
    return c.json({ notifications: rows });
  });

  app.post("/api/notifications/read", async (c) => {
    await db.query("update notifications set read = true where user_id = $1 and not read", [c.get("user").id]);
    return c.json({ ok: true });
  });

  // ---------- importing from monday.com ----------
  // The token arrives with each request and is only held for as long as that
  // request (or the import it starts) runs.

  const imports = new Map<string, ImportProgress & { workspaceId: string }>();
  const mondayFor = (b: Record<string, unknown>) => mondayClient(str(b.token, "The monday token", 2000), opts.mondayFetch);
  const mondayFail = (e: unknown): never => { if (e instanceof MondayError) fail(400, e.message); throw e; };

  app.post("/api/workspaces/:w/import/monday/scan", async (c) => {
    await requireWs(c, true);
    const b = await body(c);
    return c.json(await scanMonday(db, mondayFor(b), c.req.param("w")).catch(mondayFail));
  });

  app.post("/api/workspaces/:w/import/monday/run", async (c) => {
    await requireWs(c, true);
    const w = c.req.param("w");
    const b = await body(c);
    const boardIds = Array.isArray(b.boardIds) ? b.boardIds.map(String).filter(Boolean).slice(0, 2000) : [];
    if (!boardIds.length) fail(400, "Pick at least one board to bring across.");
    if ([...imports.values()].some((j) => j.workspaceId === w && j.state === "running")) fail(409, "An import is already running for this team.");
    const gql = mondayFor(b);
    const id = uid();
    const job: ImportProgress & { workspaceId: string } = {
      workspaceId: w, state: "running", boardsTotal: boardIds.length, boardsDone: 0, current: null,
      items: 0, updates: 0, people: 0, skipped: [], notes: [], error: null,
    };
    imports.set(id, job);
    void importMonday(db, gql, {
      workspaceId: w, userId: c.get("user").id, boardIds,
      withPeople: b.withPeople !== false, withUpdates: b.withUpdates !== false, replace: b.replace === true,
    }, job).then(
      () => { job.state = "done"; },
      (e) => { job.state = "failed"; job.error = e instanceof MondayError ? e.message : "The import stopped unexpectedly. Boards already brought across are complete; run it again to carry on."; if (!(e instanceof MondayError)) console.error(e); },
    ).finally(() => { job.current = null; publish(w, { type: "boards" }); publish(w, { type: "team" }); });
    return c.json({ id });
  });

  app.get("/api/workspaces/:w/import/:job", async (c) => {
    await requireWs(c, true);
    const job = imports.get(c.req.param("job"));
    if (!job || job.workspaceId !== c.req.param("w")) fail(404, "That import isn't running any more.");
    const { workspaceId: _w, ...rest } = job!;
    return c.json(rest);
  });

  // ---------- development helpers ----------

  app.post("/api/dev/seed", async (c) => {
    if (!opts.devLogin) fail(404, "Not found.");
    const id = await seedSample(db, c.get("user").id);
    return c.json({ id });
  });

  /** Bring back the items whose wait is over; the server calls this every minute. */
  const tick = async (now?: Date) => { await announce(await runReminders(db, now)); };
  return Object.assign(app, { tick });
}
