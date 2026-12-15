// One tiny database interface with two backends:
//  - PGlite (Postgres compiled to WebAssembly) for development and tests —
//    nothing to install, data in a folder or in memory;
//  - a real Postgres server (DATABASE_URL) in production.
// Both speak the same SQL, so the rest of the server never knows which it has.

export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  close(): Promise<void>;
}

const snakeToCamel = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

function camelRows<T>(rows: Record<string, unknown>[]): T[] {
  return rows.map((r) => {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(r)) {
      const v = r[k];
      out[snakeToCamel(k)] = v instanceof Date ? v.toISOString() : v;
    }
    return out as T;
  });
}

/** Any PGlite (the browser build opens its own, kept in the browser) as a Db. */
export function wrapPglite(pg: {
  query(sql: string, params?: never[]): Promise<{ rows: unknown[] }>;
  close(): Promise<void>;
}): Db {
  return {
    async query<T>(sql: string, params: unknown[] = []) {
      const res = await pg.query(sql, params as never[]);
      return camelRows<T>(res.rows as Record<string, unknown>[]);
    },
    close: () => pg.close(),
  };
}

export async function openPglite(dataDir?: string): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = dataDir ? new PGlite(dataDir) : new PGlite();
  await pg.waitReady;
  return wrapPglite(pg);
}

export async function openPostgres(url: string): Promise<Db> {
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  return {
    async query<T>(sql: string, params: unknown[] = []) {
      const res = await pool.query(sql, params);
      return camelRows<T>(res.rows);
    },
    close: () => pool.end(),
  };
}

// Each entry runs once, in order. Never edit a shipped entry — append.
import { splitEmoji } from "./shared.ts";

/** A step is SQL, or (for changes SQL can't express) a function. */
const MIGRATIONS: (string | ((db: Db) => Promise<void>))[] = [
  `
  create table users (
    id text primary key,
    google_sub text unique,
    email text not null unique,
    name text not null,
    picture text,
    created_at timestamptz not null default now()
  );
  create table sessions (
    token text primary key,
    user_id text not null references users(id) on delete cascade,
    expires_at timestamptz not null
  );
  create table workspaces (
    id text primary key,
    name text not null,
    created_by text not null references users(id),
    created_at timestamptz not null default now()
  );
  create table memberships (
    workspace_id text not null references workspaces(id) on delete cascade,
    user_id text not null references users(id) on delete cascade,
    role text not null,
    primary key (workspace_id, user_id)
  );
  create table invites (
    id text primary key,
    workspace_id text not null references workspaces(id) on delete cascade,
    email text not null,
    role text not null,
    invited_by text not null references users(id),
    created_at timestamptz not null default now(),
    unique (workspace_id, email)
  );
  create table boards (
    id text primary key,
    workspace_id text not null references workspaces(id) on delete cascade,
    name text not null,
    privacy text not null default 'open',
    ord double precision not null default 0,
    archived boolean not null default false,
    created_by text not null references users(id),
    created_at timestamptz not null default now()
  );
  create table board_members (
    board_id text not null references boards(id) on delete cascade,
    user_id text not null references users(id) on delete cascade,
    role text not null,
    primary key (board_id, user_id)
  );
  create table groups (
    id text primary key,
    board_id text not null references boards(id) on delete cascade,
    name text not null,
    color text not null,
    ord double precision not null default 0
  );
  create table columns (
    id text primary key,
    board_id text not null references boards(id) on delete cascade,
    name text not null,
    type text not null,
    settings jsonb not null default '{}'::jsonb,
    ord double precision not null default 0
  );
  create table items (
    id text primary key,
    board_id text not null references boards(id) on delete cascade,
    group_id text not null references groups(id),
    name text not null,
    ord double precision not null default 0,
    "values" jsonb not null default '{}'::jsonb,
    archived boolean not null default false,
    created_by text not null references users(id),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  create index items_board on items(board_id) where not archived;
  create table updates (
    id text primary key,
    item_id text not null references items(id) on delete cascade,
    user_id text not null references users(id),
    body text not null,
    auto boolean not null default false,
    created_at timestamptz not null default now()
  );
  create index updates_item on updates(item_id);
  create table automations (
    id text primary key,
    board_id text not null references boards(id) on delete cascade,
    enabled boolean not null default true,
    trigger jsonb not null,
    actions jsonb not null,
    created_by text not null references users(id),
    created_at timestamptz not null default now()
  );
  create table notifications (
    id text primary key,
    user_id text not null references users(id) on delete cascade,
    item_id text references items(id) on delete cascade,
    board_id text references boards(id) on delete cascade,
    body text not null,
    read boolean not null default false,
    created_at timestamptz not null default now()
  );
  create index notifications_user on notifications(user_id, read);
  `,
  // folder: a heading boards are listed under. source: where an imported
  // board/item came from ("monday:<id>"), so an import can be re-run safely.
  `
  alter table boards add column folder text;
  alter table boards add column source text;
  alter table items add column source text;
  `,
  // favourites: each person's own starred boards, in their own order.
  // width / name_width: column widths in the table view, shared by the board.
  `
  create table favourites (
    user_id text not null references users(id) on delete cascade,
    board_id text not null references boards(id) on delete cascade,
    ord integer not null default 0,
    primary key (user_id, board_id)
  );
  alter table columns add column width integer;
  alter table boards add column name_width integer;
  `,
  // a deleted group is hidden, not destroyed, so a mistake can be undone
  `
  alter table groups add column archived boolean not null default false;
  `,
  // a team's icon: an emoji on a colour, or a small picture (a data URL, kept
  // here so it is backed up with everything else). icon_v changes with it.
  `
  alter table workspaces add column icon_emoji text;
  alter table workspaces add column icon_color text;
  alter table workspaces add column icon_image text;
  alter table workspaces add column icon_v integer not null default 0;
  `,
  // folders become things of their own (they were only a name on each board),
  // so one can be empty, renamed, put in order and removed.
  `
  create table folders (
    id text primary key,
    workspace_id text not null references workspaces(id) on delete cascade,
    name text not null,
    ord double precision not null default 0,
    created_at timestamptz not null default now()
  );
  alter table boards add column folder_id text references folders(id) on delete set null;
  insert into folders (id, workspace_id, name, ord)
    select md5(f.workspace_id || ':' || f.folder), f.workspace_id, f.folder, row_number() over (partition by f.workspace_id order by f.folder)
      from (select distinct workspace_id, folder from boards where folder is not null and folder <> '') f;
  update boards set folder_id = md5(workspace_id || ':' || folder) where folder is not null and folder <> '';
  `,
  // Nothing is ever destroyed: columns and rules are archived like boards,
  // groups and items already were, and everything remembers when it went.
  // archived_with: the group an item was archived along with, so restoring
  // the group brings back exactly those items.
  // icon: a board's own emoji. new_item_top: a person's choice of where
  // "Add item" sits and where new items land.
  `
  alter table boards add column archived_at timestamptz;
  alter table boards add column icon text;
  alter table groups add column archived_at timestamptz;
  alter table items add column archived_at timestamptz;
  alter table items add column archived_with text;
  alter table columns add column archived boolean not null default false;
  alter table columns add column archived_at timestamptz;
  alter table automations add column archived boolean not null default false;
  alter table automations add column archived_at timestamptz;
  alter table users add column new_item_top boolean not null default false;
  update boards set archived_at = now() where archived;
  update groups set archived_at = now() where archived;
  update items set archived_at = updated_at where archived;
  update items set archived_with = group_id where archived and group_id in (select id from groups where archived);
  `,
  // An emoji typed into a board's name becomes the board's icon.
  async (db) => {
    for (const b of await db.query<{ id: string; name: string }>("select id, name from boards where icon is null")) {
      const s = splitEmoji(b.name);
      if (s.icon) await db.query("update boards set icon = $2, name = $3 where id = $1", [b.id, s.icon, s.name]);
    }
  },
  // A folder can be private: then only the people chosen for it see it and
  // the boards inside. created_by: who made it (they may share and remove it).
  `
  alter table folders add column privacy text not null default 'open';
  alter table folders add column created_by text references users(id) on delete set null;
  create table folder_members (
    folder_id text not null references folders(id) on delete cascade,
    user_id text not null references users(id) on delete cascade,
    primary key (folder_id, user_id)
  );
  `,
  // Files attached to updates. Kept in the database, so they live on the
  // team's own server and travel with its nightly backup.
  `
  create table files (
    id text primary key,
    item_id text not null references items(id) on delete cascade,
    update_id text references updates(id) on delete cascade,
    user_id text not null references users(id),
    name text not null,
    mime text not null,
    size integer not null,
    data bytea not null,
    created_at timestamptz not null default now()
  );
  create index files_update on files(update_id);
  create index files_item on files(item_id);
  `,
  // History: what each person did, with what is needed to take it back.
  // `keys` = what an entry changed, `uses` = what it needs to exist; a later
  // entry that shares them has to be undone first. Also: each person's own
  // order of their teams.
  `
  create table history (
    seq bigserial primary key,
    id text not null unique,
    workspace_id text not null references workspaces(id) on delete cascade,
    board_id text references boards(id) on delete cascade,
    user_id text not null references users(id) on delete cascade,
    kind text not null,
    label text not null,
    data jsonb not null,
    keys jsonb not null default '[]',
    uses jsonb not null default '[]',
    undone boolean not null default false,
    created_at timestamptz not null default now()
  );
  create index history_mine on history(user_id, workspace_id, seq desc);
  create index history_ws on history(workspace_id, seq);
  alter table memberships add column ord integer not null default 0;
  `,
  // 13: updates can be edited, and taken away (kept, like everything else)
  `
  alter table updates add column archived boolean not null default false;
  alter table updates add column edited_at timestamptz;
  `,
  // 14: items a rule has sent away, waiting to be brought back on a day
  `
  create table reminders (
    id text primary key,
    item_id text not null references items(id) on delete cascade,
    automation_id text not null,
    board_id text not null,
    user_id text not null,
    tz text not null default 'UTC',
    due_on text not null,
    from_group_id text,
    action jsonb not null,
    state text not null default 'waiting',
    created_at timestamptz not null default now(),
    done_at timestamptz
  );
  create index reminders_due on reminders(state, due_on);
  create index reminders_item on reminders(item_id);
  `,
  // 15: who took an update away (an admin's removal leaves a note in its place)
  `
  alter table updates add column removed_by text;
  alter table items add column updated_by text;
  `,
];

export async function migrate(db: Db): Promise<void> {
  await db.query("create table if not exists schema_version (v integer not null)");
  const rows = await db.query<{ v: number }>("select v from schema_version");
  let v = rows[0]?.v ?? 0;
  if (!rows.length) await db.query("insert into schema_version (v) values (0)");
  for (; v < MIGRATIONS.length; v++) {
    const step = MIGRATIONS[v];
    if (typeof step === "function") await step(db);
    else for (const stmt of step.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean)) {
      await db.query(stmt);
    }
    await db.query("update schema_version set v = $1", [v + 1]);
  }
}
