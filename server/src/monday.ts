// Brings boards across from monday.com through its public API.
//
// The person importing pastes their own monday API token; it is used for the
// requests of that one import and never stored. Everything a board holds comes
// with it: groups, columns, items, values, updates (with replies) and
// sub-items. monday's API does not expose automations, so rules are rebuilt
// by hand afterwards.

import { uid } from "./core.ts";
import type { Db } from "./db.ts";
import { splitEmoji, SWATCHES, type ColumnType, type StatusLabel } from "./shared.ts";

export type Gql = <T = any>(query: string, variables?: Record<string, unknown>) => Promise<T>;

export class MondayError extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A monday API caller that waits out rate limits instead of failing. */
export function mondayClient(token: string, fetchImpl: typeof fetch = fetch): Gql {
  return async (query, variables) => {
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await fetchImpl("https://api.monday.com/v2", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: token, "api-version": "2024-10" },
          body: JSON.stringify({ query, variables }),
        });
      } catch {
        if (attempt < 4) { await sleep(2000 * (attempt + 1)); continue; }
        throw new MondayError("Couldn't reach monday.com. Check the server's internet connection and try again.");
      }
      if (res.status === 401 || res.status === 403) throw new MondayError("monday.com didn't accept that token. Copy it again from monday (Profile picture → Developers → My access tokens).");
      const json = (await res.json().catch(() => null)) as any;
      const errs: any[] = json?.errors ?? (json?.error_message ? [{ message: json.error_message, extensions: { code: json.error_code } }] : []);
      const limited = res.status === 429 || errs.some((e) => /complexity|rate.?limit|minute limit|concurrency/i.test(`${e?.extensions?.code ?? ""} ${e?.message ?? ""}`));
      if (limited && attempt < 8) {
        const wait = Number(errs[0]?.extensions?.retry_in_seconds ?? res.headers.get("retry-after") ?? 15);
        await sleep(Math.min(70, Math.max(2, wait + 1)) * 1000);
        continue;
      }
      if (res.status >= 500 && attempt < 4) { await sleep(3000 * (attempt + 1)); continue; }
      if (errs.length || !json?.data) throw new MondayError(`monday.com answered with an error: ${errs.map((e) => e?.message).filter(Boolean).join("; ") || `status ${res.status}`}`);
      return json.data;
    }
  };
}

// ---------- looking before importing ----------

export interface ScanBoard {
  id: string; name: string; folder: string; kind: string; state: string; itemCount: number;
  /** id of the Boulton board an earlier import made from this one, if any */
  importedAs: string | null;
}
export interface Scan { account: string; boards: ScanBoard[]; people: number }

interface MBoardHead { id: string; name: string; state: string; board_kind: string; type: string | null; items_count: number | null; workspace: { name: string } | null }

export async function scanMonday(db: Db, gql: Gql, workspaceId: string): Promise<Scan> {
  const me = await gql<{ me: { account: { name: string } } }>("{ me { account { name } } }");
  const heads: MBoardHead[] = [];
  for (let page = 1; page < 200; page++) {
    const r = await gql<{ boards: MBoardHead[] }>(
      `query ($page: Int!) { boards(limit: 100, page: $page, state: all) { id name state board_kind type items_count workspace { name } } }`, { page });
    heads.push(...r.boards);
    if (r.boards.length < 100) break;
  }
  const users = await gql<{ users: { id: string }[] }>("{ users(limit: 1000) { id } }");
  const done = await db.query<{ id: string; source: string }>(
    "select id, source from boards where workspace_id = $1 and source like 'monday:%' and not archived", [workspaceId]);
  const bySource = new Map(done.map((d) => [d.source, d.id]));
  const boards = heads
    .filter((b) => (b.type ?? "board") === "board" && b.state !== "deleted")
    .map((b) => ({
      id: String(b.id), name: b.name, folder: b.workspace?.name ?? "Main workspace", kind: b.board_kind, state: b.state,
      itemCount: b.items_count ?? 0, importedAs: bySource.get(`monday:${b.id}`) ?? null,
    }))
    .sort((a, b) => a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name));
  return { account: me.me.account.name, boards, people: users.users.length };
}

// ---------- importing ----------

export interface ImportOptions {
  workspaceId: string;
  /** who is running the import; owns anything with no better author */
  userId: string;
  boardIds: string[];
  /** add monday's people to the team so assignments and authorship carry over */
  withPeople: boolean;
  withUpdates: boolean;
  /** import again over an earlier import of the same board (the earlier copy is removed) */
  replace: boolean;
}

export interface ImportProgress {
  state: "running" | "done" | "failed";
  boardsTotal: number; boardsDone: number;
  current: string | null;
  items: number; updates: number; people: number;
  skipped: string[];
  notes: string[];
  error: string | null;
}

interface MUser { id: string; name: string; email: string | null; enabled: boolean; is_guest: boolean; is_pending: boolean | null }
interface MColumn { id: string; title: string; type: string; settings_str: string | null; archived: boolean | null }
interface MGroup { id: string; title: string; color: string | null; position: string | null; archived: boolean | null; deleted: boolean | null }
interface MBoard {
  id: string; name: string; board_kind: string; workspace: { name: string } | null;
  owners: { id: string }[] | null; subscribers: { id: string }[] | null;
  groups: MGroup[]; columns: MColumn[];
}
interface MValue { id: string; type: string; text: string | null; value: string | null; display_value?: string | null }
interface MUpdate { id: string; body: string | null; text_body: string | null; created_at: string | null; creator: { id: string; name: string } | null; replies?: MUpdate[] | null }
interface MItem {
  id: string; name: string; created_at: string | null; updated_at: string | null; creator_id: string | null;
  group: { id: string } | null; column_values: MValue[];
  updates?: MUpdate[] | null;
  subitems?: { name: string; column_values: { text: string | null; column: { title: string } }[] }[] | null;
}

/** monday column type → the Boulton column that holds it. Anything not listed is kept as text. */
const TYPE_MAP: Record<string, ColumnType> = {
  status: "status", color: "status",
  date: "date",
  people: "person", "multiple-person": "person", person: "person",
  numbers: "number", numeric: "number",
  link: "link",
};
/** Columns that hold nothing worth carrying (the item's own name, buttons, the sub-items link…). */
const SKIP_TYPES = new Set(["name", "subtasks", "subitems", "button", "item_id", "progress", "auto_number", "pulse-id", "last_updated", "creation_log"]);

const HEX = /^#[0-9a-f]{6}$/i;
const stripHtml = (s: string) => s
  .replace(/<\s*br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h\d)>/gi, "\n").replace(/<li[^>]*>/gi, "• ")
  .replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/\n{3,}/g, "\n\n").trim();
const parse = (s: string | null | undefined): any => { if (!s) return null; try { return JSON.parse(s); } catch { return null; } };

function statusLabels(settings: any): StatusLabel[] {
  const labels = (settings?.labels ?? {}) as Record<string, string>;
  const colors = (settings?.labels_colors ?? {}) as Record<string, { color?: string }>;
  const order = (settings?.labels_positions_v2 ?? {}) as Record<string, number>;
  return Object.keys(labels)
    .filter((k) => String(labels[k] ?? "").trim() !== "")
    .sort((a, b) => (order[a] ?? Number(a)) - (order[b] ?? Number(b)))
    .map((k, i) => ({ id: `m${k}`, text: String(labels[k]), color: HEX.test(colors[k]?.color ?? "") ? colors[k].color! : SWATCHES[i % SWATCHES.length] }));
}

const ITEM_FIELDS = (withUpdates: boolean, withSubitems: boolean) => `
  id name created_at updated_at creator_id
  group { id }
  column_values { id type text value ... on MirrorValue { display_value } ... on BoardRelationValue { display_value } }
  ${withUpdates ? "updates(limit: 100) { id body text_body created_at creator { id name } replies { id body text_body created_at creator { id name } } }" : ""}
  ${withSubitems ? "subitems { name column_values { text column { title } } }" : ""}`;

export async function importMonday(db: Db, gql: Gql, opts: ImportOptions, p: ImportProgress): Promise<void> {
  // --- people ---
  const mUsers = (await gql<{ users: MUser[] }>("{ users(limit: 1000) { id name email enabled is_guest is_pending } }")).users;
  /** monday user id → Boulton user id (everyone with an email, so old authorship survives) */
  const userOf = new Map<string, string>();
  /** monday user ids that are on the Boulton team and so can be assigned things */
  const onTeam = new Set<string>();
  const nameOf = new Map(mUsers.map((u) => [String(u.id), u.name]));
  const members = await db.query<{ userId: string; email: string }>(
    "select m.user_id, u.email from memberships m join users u on u.id = m.user_id where m.workspace_id = $1", [opts.workspaceId]);
  const memberEmails = new Map(members.map((m) => [m.email, m.userId]));
  for (const u of mUsers) {
    const email = u.email?.trim().toLowerCase();
    if (!email) continue;
    if (memberEmails.has(email)) { userOf.set(String(u.id), memberEmails.get(email)!); onTeam.add(String(u.id)); continue; }
    if (!opts.withPeople) continue;
    let row = (await db.query<{ id: string }>("select id from users where email = $1", [email]))[0];
    if (!row) {
      row = { id: uid() };
      await db.query("insert into users (id, email, name) values ($1,$2,$3)", [row.id, email, (u.name || email).slice(0, 80)]);
    }
    userOf.set(String(u.id), row.id);
    if (u.enabled && !u.is_pending) {
      await db.query("insert into memberships (workspace_id, user_id, role) values ($1,$2,$3) on conflict do nothing",
        [opts.workspaceId, row.id, u.is_guest ? "guest" : "member"]);
      onTeam.add(String(u.id));
      p.people++;
    }
  }

  // --- boards ---
  let ord = (await db.query<{ m: number | null }>("select max(ord) as m from boards where workspace_id = $1", [opts.workspaceId]))[0].m ?? 0;
  for (const boardId of opts.boardIds) {
    const head = (await gql<{ boards: MBoard[] }>(
      `query ($ids: [ID!]) { boards(ids: $ids, state: all) {
         id name board_kind workspace { name } owners { id } subscribers { id }
         groups { id title color position archived deleted }
         columns { id title type settings_str archived } } }`, { ids: [boardId] })).boards[0];
    if (!head) { p.skipped.push(`Board ${boardId}: monday no longer has it`); p.boardsDone++; continue; }
    p.current = head.name;

    const source = `monday:${head.id}`;
    const earlier = await db.query<{ id: string }>("select id from boards where workspace_id = $1 and source = $2 and not archived", [opts.workspaceId, source]);
    if (earlier.length && !opts.replace) { p.skipped.push(`${head.name}: already imported`); p.boardsDone++; continue; }
    for (const e of earlier) await db.query("update boards set archived = true, archived_at = now(), source = null where id = $1", [e.id]); // kept in the archive

    const id = uid();
    try {
    const privacy = head.board_kind === "public" ? "open" : "private";
    // its monday workspace becomes a folder here (made the first time it is needed)
    const folderName = (head.workspace?.name ?? "Main workspace").slice(0, 80);
    let folderId = (await db.query<{ id: string }>("select id from folders where workspace_id = $1 and name = $2", [opts.workspaceId, folderName]))[0]?.id;
    if (!folderId) {
      folderId = uid();
      await db.query("insert into folders (id, workspace_id, name, ord) values ($1,$2,$3,(select coalesce(max(ord), 0) + 1 from folders where workspace_id = $2))", [folderId, opts.workspaceId, folderName]);
    }
    // an emoji typed into the board's name becomes its icon
    const named = splitEmoji(head.name.slice(0, 80) || "Untitled board");
    await db.query("insert into boards (id, workspace_id, name, privacy, ord, created_by, folder_id, source, icon) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [id, opts.workspaceId, named.name, privacy, ++ord, opts.userId, folderId, source, named.icon]);

    // who can manage / see it
    const roles = new Map<string, string>([[opts.userId, "manager"]]);
    for (const o of head.owners ?? []) { const u = userOf.get(String(o.id)); if (u && onTeam.has(String(o.id))) roles.set(u, "manager"); }
    if (privacy === "private") for (const s of head.subscribers ?? []) { const u = userOf.get(String(s.id)); if (u && onTeam.has(String(s.id)) && !roles.has(u)) roles.set(u, "editor"); }
    for (const [u, r] of roles) await db.query("insert into board_members (board_id, user_id, role) values ($1,$2,$3) on conflict do nothing", [id, u, r]);

    // groups
    const groupOf = new Map<string, string>();
    const groups = head.groups.filter((g) => !g.deleted && !g.archived)
      .sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0));
    let gi = 0;
    for (const g of groups) {
      const gid = uid();
      groupOf.set(g.id, gid);
      await db.query("insert into groups (id, board_id, name, color, ord) values ($1,$2,$3,$4,$5)",
        [gid, id, (g.title || "Group").slice(0, 80), HEX.test(g.color ?? "") ? g.color : SWATCHES[gi % SWATCHES.length], ++gi]);
    }
    let fallbackGroup: string | null = null;
    const groupFor = async (mid: string | undefined) => {
      const hit = mid ? groupOf.get(mid) : undefined;
      if (hit) return hit;
      if (!fallbackGroup) {
        fallbackGroup = uid();
        await db.query("insert into groups (id, board_id, name, color, ord) values ($1,$2,'Ungrouped',$3,$4)", [fallbackGroup, id, SWATCHES[10], ++gi]);
      }
      return fallbackGroup;
    };

    // columns
    interface Col { id: string; m: MColumn; type: ColumnType; labels: StatusLabel[] }
    const cols: Col[] = [];
    let ci = 0;
    let hasSubitems = false;
    for (const m of head.columns) {
      if (m.type === "subtasks" || m.type === "subitems") hasSubitems = true;
      if (m.archived || SKIP_TYPES.has(m.type)) continue;
      const type = TYPE_MAP[m.type] ?? "text";
      const labels = type === "status" ? statusLabels(parse(m.settings_str)) : [];
      const cid = uid();
      cols.push({ id: cid, m, type, labels });
      await db.query("insert into columns (id, board_id, name, type, settings, ord) values ($1,$2,$3,$4,$5::jsonb,$6)",
        [cid, id, (m.title || m.type).slice(0, 80), type, JSON.stringify(type === "status" ? { labels } : {}), ++ci]);
    }
    const colOf = new Map(cols.map((c) => [c.m.id, c]));

    // items, a page at a time
    const fields = ITEM_FIELDS(opts.withUpdates, hasSubitems);
    const limit = opts.withUpdates || hasSubitems ? 40 : 100;
    let cursor: string | null = null;
    let first = true;
    let iord = 0;
    const multiPeople = new Set<string>();
    for (;;) {
      let page: { cursor: string | null; items: MItem[] };
      if (first) {
        const r = await gql<{ boards: { items_page: typeof page }[] }>(
          `query ($ids: [ID!], $limit: Int!) { boards(ids: $ids, state: all) { items_page(limit: $limit) { cursor items { ${fields} } } } }`, { ids: [boardId], limit });
        page = r.boards[0].items_page;
        first = false;
      } else {
        const r = await gql<{ next_items_page: typeof page }>(
          `query ($cursor: String!, $limit: Int!) { next_items_page(cursor: $cursor, limit: $limit) { cursor items { ${fields} } } }`, { cursor, limit });
        page = r.next_items_page;
      }

      const itemRows: Record<string, unknown>[] = [];
      const updateRows: Record<string, unknown>[] = [];
      for (const it of page.items) {
        const itemId = uid();
        const values: Record<string, unknown> = {};
        const carried: Record<string, string> = {};
        for (const v of it.column_values) {
          const col = colOf.get(v.id);
          if (!col) continue;
          const raw = parse(v.value);
          const text = (v.text ?? v.display_value ?? "").trim();
          if (col.type === "status") {
            const idx = raw && raw.index !== undefined ? `m${raw.index}` : null;
            const label = col.labels.find((l) => l.id === idx) ?? (text ? col.labels.find((l) => l.text === text) : undefined);
            if (label) values[col.id] = label.id;
          } else if (col.type === "date") {
            const d = String(raw?.date ?? text).slice(0, 10);
            if (/^\d{4}-\d{2}-\d{2}$/.test(d)) values[col.id] = d;
          } else if (col.type === "number") {
            const n = Number(text.replace(/,/g, ""));
            if (text !== "" && Number.isFinite(n)) values[col.id] = n;
          } else if (col.type === "link") {
            const url = String(raw?.url ?? text).trim();
            if (url) values[col.id] = url;
          } else if (col.type === "person") {
            const ids: string[] = (raw?.personsAndTeams ?? []).filter((x: any) => x.kind !== "team").map((x: any) => String(x.id));
            const assignable = ids.filter((i) => onTeam.has(i) && userOf.has(i));
            if (assignable[0]) values[col.id] = userOf.get(assignable[0]);
            // one person per cell here: anyone extra (or no longer on the team) is kept by name
            if (text && (ids.length !== 1 || !assignable[0])) {
              carried[`${col.m.title} (everyone)`] = ids.length ? ids.map((i) => nameOf.get(i) ?? "someone").join(", ") : text;
              if (ids.length > 1) multiPeople.add(col.m.title);
            }
          } else if (text) {
            values[col.id] = text.slice(0, 5000);
          }
        }
        if (Object.keys(carried).length) values._carried = carried;

        const author = (it.creator_id && userOf.get(String(it.creator_id))) || opts.userId;
        itemRows.push({
          id: itemId, board_id: id, group_id: await groupFor(it.group?.id), name: (it.name || "Untitled").slice(0, 300), ord: ++iord,
          values, created_by: author, created_at: it.created_at ?? new Date().toISOString(), updated_at: it.updated_at ?? it.created_at ?? new Date().toISOString(),
          source: `monday:${it.id}`,
        });

        const pushUpdate = (u: MUpdate, reply: boolean) => {
          const who = u.creator ? userOf.get(String(u.creator.id)) : undefined;
          let text = (u.text_body ?? stripHtml(u.body ?? "")).trim();
          if (!text) return;
          if (!who && u.creator?.name) text = `${u.creator.name} wrote: ${text}`;
          if (reply) text = `↳ ${text}`;
          updateRows.push({ id: uid(), item_id: itemId, user_id: who ?? opts.userId, body: text.slice(0, 20000), created_at: u.created_at ?? new Date().toISOString() });
        };
        // monday lists newest first; store oldest first so replies follow what they answer
        for (const u of [...(it.updates ?? [])].reverse()) {
          pushUpdate(u, false);
          for (const r of u.replies ?? []) pushUpdate(r, true);
        }
        if (it.subitems?.length) {
          const lines = it.subitems.map((s) => {
            const extra = s.column_values.filter((c) => c.text?.trim()).map((c) => `${c.column.title}: ${c.text!.trim()}`).join(" · ");
            return `• ${s.name}${extra ? ` — ${extra}` : ""}`;
          });
          updateRows.push({ id: uid(), item_id: itemId, user_id: opts.userId, body: `Sub-items carried over from monday:\n${lines.join("\n")}`.slice(0, 20000), created_at: it.updated_at ?? new Date().toISOString(), auto: true });
        }
      }

      if (itemRows.length) {
        await db.query(
          `insert into items (id, board_id, group_id, name, ord, "values", created_by, created_at, updated_at, source)
           select x.id, x.board_id, x.group_id, x.name, x.ord, x."values", x.created_by, x.created_at, x.updated_at, x.source
             from jsonb_to_recordset($1::jsonb) as x(id text, board_id text, group_id text, name text, ord double precision,
               "values" jsonb, created_by text, created_at timestamptz, updated_at timestamptz, source text)`, [JSON.stringify(itemRows)]);
        p.items += itemRows.length;
      }
      if (updateRows.length) {
        await db.query(
          `insert into updates (id, item_id, user_id, body, auto, created_at)
           select x.id, x.item_id, x.user_id, x.body, coalesce(x.auto, false), x.created_at
             from jsonb_to_recordset($1::jsonb) as x(id text, item_id text, user_id text, body text, auto boolean, created_at timestamptz)`, [JSON.stringify(updateRows)]);
        p.updates += updateRows.length;
      }

      cursor = page.cursor;
      if (!cursor || !page.items.length) break;
    }

    if (!groupOf.size && !fallbackGroup) await groupFor(undefined); // a board always has somewhere to add items
    for (const t of multiPeople) p.notes.push(`${head.name}: "${t}" had several people on some items — the first is assigned, everyone is listed on the item.`);
    } catch (e) {
      // never leave half a board behind: it would look finished and be skipped next time
      await db.query("delete from boards where id = $1", [id]).catch(() => {});
      throw e;
    }
    p.boardsDone++;
  }
  p.current = null;
}
