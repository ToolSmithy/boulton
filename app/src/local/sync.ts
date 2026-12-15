/* Teams over Google Drive (the Drive build).

   A team lives in ONE Drive folder the owner makes and shares:
     team.json        who is in the team and which file each person writes
     data.json        the team as it was when it was first saved
     changes-1..8     one file per person; only that person ever writes it
   Google only lets an app open files the person has picked, so the set
   of files is fixed up front and a teammate picks them all once.

   Every change the engine makes is recorded row by row (database
   triggers). This browser adds its own changes to its own file; it
   reads everyone else's files and applies what is new. When two people
   changed the same row, the later change wins, everywhere.            */
import { Drive, DriveError } from "./drive.ts";
import { busy, getActor, keyFor, localFetch, publish, rawDb, setActor, wipe } from "./engine.ts";
import * as mail from "./mailbox.ts";

const env = import.meta.env as Record<string, string | undefined>;
const API = "https://www.googleapis.com/drive/v3";
const SLOTS = 8;
const TABLES: Record<string, { pk: string[]; where: string }> = {
  workspaces: { pk: ["id"], where: "t.id = $1" },
  memberships: { pk: ["workspace_id", "user_id"], where: "t.workspace_id = $1" },
  invites: { pk: ["id"], where: "t.workspace_id = $1" },
  folders: { pk: ["id"], where: "t.workspace_id = $1" },
  folder_members: { pk: ["folder_id", "user_id"], where: "t.folder_id in (select id from folders where workspace_id = $1)" },
  boards: { pk: ["id"], where: "t.workspace_id = $1" },
  board_members: { pk: ["board_id", "user_id"], where: "t.board_id in (select id from boards where workspace_id = $1)" },
  groups: { pk: ["id"], where: "t.board_id in (select id from boards where workspace_id = $1)" },
  columns: { pk: ["id"], where: "t.board_id in (select id from boards where workspace_id = $1)" },
  items: { pk: ["id"], where: "t.board_id in (select id from boards where workspace_id = $1)" },
  updates: { pk: ["id"], where: "t.item_id in (select i.id from items i join boards b on b.id = i.board_id where b.workspace_id = $1)" },
  files: { pk: ["id"], where: "t.item_id in (select i.id from items i join boards b on b.id = i.board_id where b.workspace_id = $1)" },
  automations: { pk: ["id"], where: "t.board_id in (select id from boards where workspace_id = $1)" },
  favourites: { pk: ["user_id", "board_id"], where: "t.board_id in (select id from boards where workspace_id = $1)" },
  notifications: { pk: ["id"], where: "t.board_id in (select id from boards where workspace_id = $1)" },
  reminders: { pk: ["id"], where: "t.board_id in (select id from boards where workspace_id = $1)" },
};
const ORDER = Object.keys(TABLES);

type Row = Record<string, unknown>;
type Entry = { s: string; t: string; o: "I" | "U" | "D"; k: Row; r: Row | null };
/* `open` = the team's files are shared as "anyone with the link can view": a teammate's Boulton reads them
   with no choosing of files, and only has to be given the ONE file it writes (its own changes file). */
type Manifest = { v: 1; app: "boulton"; ws: string; name: string; owner: string; slots: Record<string, number>; data: string; changes: string[]; open?: boolean; folder?: string };
type ChangesFile = { v: 1; people: Row[]; entries: Entry[] };
type Team = { folder: string; manifest: string; data: string; changes: string[]; me: number; seen: Record<string, number>; versions: Record<string, string>; dirty: boolean; open?: boolean; /** the mailbox knows who is on this team */ mailed?: boolean };
/** What a person's own changes file is called, so it means something in Google's window. */
const passName = (team: string, email: string) => `Boulton pass - ${team} (${email}).json`;
const passNotes = (manifest: string) => ({ boulton: "pass", team: manifest });
/** Share a team's folder and files as "anyone with the link can view". */
async function linkShare(ids: string[]): Promise<void> { for (const id of ids) if (id) await drive.shareByLink(id); }
type Tx = { query<T = Row>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>; exec(sql: string): Promise<unknown> };

export const drive = new Drive({
  clientId: env.VITE_TS_GOOGLE_CLIENT_ID ?? "", apiKey: env.VITE_TS_GOOGLE_API_KEY ?? "", appId: env.VITE_TS_GOOGLE_APP_ID ?? "",
});
const TOKEN = "boulton:driveToken"; // this tab only; Google's pass lasts an hour

// ---------- state kept in this browser ----------
const teamsKey = keyFor("boulton:drive:teams");
const clockKey = keyFor("boulton:drive:clock");
const teams = (): Record<string, Team> => { try { return JSON.parse(localStorage.getItem(teamsKey) ?? "{}"); } catch { return {}; } };
const keep = (all: Record<string, Team>) => localStorage.setItem(teamsKey, JSON.stringify(all));
export const sharedTeam = (ws: string): Team | undefined => teams()[ws];
/** This browser's notes about its teams can outlive the data itself (storage emptied, or rebuilt after a bad start).
 *  A team whose data is not here is forgotten, so it can be fetched again. Answers the teams really held. */
async function held(): Promise<Record<string, Team>> {
  const all = teams(), ids = Object.keys(all);
  if (!ids.length) return all;
  const pg = await rawDb();
  const here = new Set((await pg.query<{ id: string }>("select id from workspaces where id = any($1)", [ids])).rows.map((r) => r.id));
  const gone = ids.filter((id) => !here.has(id));
  if (!gone.length) return all;
  for (const id of gone) delete all[id];
  keep(all);
  await pg.query("delete from _sync_mine where ws = any($1)", [gone]).catch(() => {});
  return all;
}

let clock = Number(localStorage.getItem(clockKey) ?? 0);
/** A stamp later than every stamp this browser has made or seen. */
function stampAt(ms: number, slot: number): string {
  clock = Math.max(ms * 1000, clock + 1, Number(localStorage.getItem(clockKey) ?? 0) + 1); // another tab may have stamped since
  localStorage.setItem(clockKey, String(clock));
  return String(clock).padStart(17, "0") + slot;
}
const saw = (stamp: string) => { const n = Number(stamp.slice(0, 17)); if (n > clock) { clock = n; localStorage.setItem(clockKey, String(clock)); } };

// ---------- Google Drive connection ----------
export function connected(): boolean {
  if (drive.token) return true;
  try {
    const t = JSON.parse(sessionStorage.getItem(TOKEN) ?? "null") as { token: string; until: number } | null;
    if (t && t.until > Date.now()) { drive.token = t.token; return true; }
  } catch { /* no pass kept */ }
  return false;
}
/** Opens Google's own window: call it from a click. */
export async function connect(): Promise<void> {
  if (connected()) return;
  await drive.connect();
  const pass = { token: drive.token, until: Date.now() + 50 * 60_000 };
  sessionStorage.setItem(TOKEN, JSON.stringify(pass));
  tabs?.postMessage({ t: "pass", pass });
}
// One Google Drive pass serves every tab of this browser: a new tab asks the others for theirs.
const tabs = "BroadcastChannel" in window ? new BroadcastChannel(keyFor("boulton:drive:pass")) : null;
if (tabs) {
  tabs.onmessage = (e: MessageEvent<{ t: string; pass?: { token: string; until: number } }>) => {
    if (e.data.t === "pass?" && connected()) tabs.postMessage({ t: "pass", pass: JSON.parse(sessionStorage.getItem(TOKEN) ?? "null") });
    else if (e.data.t === "pass" && e.data.pass && e.data.pass.until > Date.now()) {
      let mine: { until: number } | null = null;
      try { mine = JSON.parse(sessionStorage.getItem(TOKEN) ?? "null"); } catch { /* none */ }
      if (mine && mine.until >= e.data.pass.until) return;
      sessionStorage.setItem(TOKEN, JSON.stringify(e.data.pass)); drive.token = e.data.pass.token;
      changed();
    }
  };
  if (!connected()) tabs.postMessage({ t: "pass?" });
}
function lost(e: unknown) {
  if (e instanceof DriveError && e.status === 401) { drive.token = ""; sessionStorage.removeItem(TOKEN); }
}

// ---------- recording changes ----------
let ready: Promise<void> | null = null;
let cols: Record<string, string[]> = {};
async function setUp(): Promise<void> {
  const pg = await rawDb();
  await pg.exec(`
    create table if not exists _sync_log (n bigserial primary key, ws text, tbl text not null, op text not null, pk jsonb not null, "row" jsonb, at timestamptz not null default clock_timestamp());
    create table if not exists _sync_ver (tbl text not null, pk text not null, stamp text not null, primary key (tbl, pk));
    create table if not exists _sync_mine (ws text primary key, entries jsonb not null);
    create or replace function _sync_ws(tbl text, r jsonb) returns text language plpgsql as $f$
    declare w text; b text;
    begin
      if tbl = 'workspaces' then return r->>'id'; end if;
      if tbl in ('memberships','invites','folders','boards') then return r->>'workspace_id'; end if;
      if tbl = 'folder_members' then select workspace_id into w from folders where id = r->>'folder_id'; return w; end if;
      b := r->>'board_id';
      if b is null and (r->>'item_id') is not null then select board_id into b from items where id = r->>'item_id'; end if;
      if b is null then return null; end if;
      select workspace_id into w from boards where id = b;
      return w;
    end $f$;
    create or replace function _sync_note() returns trigger language plpgsql as $f$
    declare r jsonb; k jsonb := '{}'::jsonb; c text;
    begin
      if current_setting('boulton.applying', true) = '1' then return null; end if;
      if tg_op = 'DELETE' then r := to_jsonb(old); else r := to_jsonb(new); end if;
      foreach c in array string_to_array(tg_argv[0], ',') loop k := k || jsonb_build_object(c, r->c); end loop;
      insert into _sync_log (ws, tbl, op, pk, "row") values (_sync_ws(tg_table_name, r), tg_table_name, left(tg_op, 1), k, case when tg_op = 'DELETE' then null else r end);
      return null;
    end $f$;
    ${ORDER.map((t) => `drop trigger if exists _sync on "${t}"; create trigger _sync after insert or update or delete on "${t}" for each row execute function _sync_note('${TABLES[t].pk.join(",")}');`).join("\n")}
  `);
  const got = await pg.query<{ t: string; c: string }>(
    "select table_name as t, column_name as c from information_schema.columns where table_schema = 'public' and table_name = any($1) order by ordinal_position", [[...ORDER, "users"]]);
  cols = {};
  for (const r of got.rows) (cols[r.t] ??= []).push(r.c);
}
const prepared = () => (ready ??= setUp());

/** Move what the triggers recorded into each shared team's own list. Runs inside a transaction. */
async function collect(tx: Tx, all: Record<string, Team>): Promise<void> {
  const log = (await tx.query<{ n: string; ws: string | null; tbl: string; op: Entry["o"]; pk: Row; row: Row | null; ms: string }>(
    `select n, ws, tbl, op, pk, "row", (extract(epoch from at) * 1000)::bigint as ms from _sync_log order by n`)).rows;
  if (!log.length) return;
  const add: Record<string, Entry[]> = {};
  for (const l of log) {
    const team = l.ws ? all[l.ws] : undefined;
    const s = stampAt(Number(l.ms), team?.me ?? 9);
    await tx.query("insert into _sync_ver (tbl, pk, stamp) values ($1,$2,$3) on conflict (tbl, pk) do update set stamp = excluded.stamp", [l.tbl, JSON.stringify(l.pk), s]);
    if (team) (add[l.ws!] ??= []).push({ s, t: l.tbl, o: l.op, k: l.pk, r: l.row });
  }
  for (const ws of Object.keys(add)) {
    await tx.query("insert into _sync_mine (ws, entries) values ($1, $2::jsonb) on conflict (ws) do update set entries = _sync_mine.entries || excluded.entries", [ws, JSON.stringify(add[ws])]);
    all[ws].dirty = true;
  }
  await tx.query("delete from _sync_log where n <= $1", [log[log.length - 1].n]);
}

// ---------- applying other people's changes ----------
const q = (c: string) => `"${c}"`;
async function upsert(tx: Tx, tbl: string, rows: Row[]): Promise<number> {
  if (!rows.length) return 0;
  const names = cols[tbl], pk = tbl === "users" ? ["id"] : TABLES[tbl].pk;
  const list = names.map(q).join(", ");
  const rest = names.filter((c) => !pk.includes(c));
  const sql = `insert into ${q(tbl)} (${list}) select ${list} from jsonb_populate_recordset(null::${q(tbl)}, $1::jsonb)
    on conflict (${pk.map(q).join(", ")}) do ${rest.length ? `update set ${rest.map((c) => `${q(c)} = excluded.${q(c)}`).join(", ")}` : "nothing"}`;
  const tryRows = async (some: Row[]) => {
    await tx.exec("savepoint s");
    try { await tx.query(sql, [JSON.stringify(some)]); await tx.exec("release savepoint s"); return true; }
    catch { await tx.exec("rollback to savepoint s"); return false; }
  };
  if (await tryRows(rows)) return rows.length;
  let ok = 0; // one bad row must not hold the others back
  for (const r of rows) if (await tryRows([r])) ok++; else console.warn("sync: could not apply a row of", tbl, r);
  return ok;
}

/** People first: the same person must be the same row in every browser. */
async function applyPeople(tx: Tx, people: Row[]): Promise<void> {
  for (const p of people) {
    const mine = (await tx.query<{ id: string }>("select id from users where email = $1 and id <> $2", [p.email, p.id])).rows[0];
    if (!mine) continue;
    const used = (await tx.query("select 1 from memberships where user_id = $1 limit 1", [mine.id])).rows.length;
    if (used) throw new Error(`${String(p.email)} already has teams in this browser under another record. Joining that is not built yet.`);
    await tx.query("delete from users where id = $1", [mine.id]);
    if (getActor() === mine.id) setActor(String(p.id));
  }
  await upsert(tx, "users", people);
}

async function applyEntries(tx: Tx, entries: Entry[]): Promise<Set<string>> {
  const boards = new Set<string>();
  entries.sort((a, b) => (a.s < b.s ? -1 : a.s > b.s ? 1 : 0));
  let run: Entry[] = [];
  const flush = async () => {
    if (!run.length) return;
    const tbl = run[0].t;
    if (run[0].o === "D") {
      for (const e of run) {
        const keys = Object.keys(e.k);
        await tx.query(`delete from ${q(tbl)} where ${keys.map((c, i) => `${q(c)} = $${i + 1}`).join(" and ")}`, keys.map((c) => e.k[c]));
      }
    } else {
      const last = new Map<string, Row>(); // the same row twice in one go: the later one
      for (const e of run) last.set(JSON.stringify(e.k), e.r!);
      await upsert(tx, tbl, [...last.values()]);
    }
    run = [];
  };
  for (const e of entries) {
    saw(e.s);
    if (!TABLES[e.t]) continue;
    const key = JSON.stringify(e.k);
    const have = (await tx.query<{ stamp: string }>("select stamp from _sync_ver where tbl = $1 and pk = $2", [e.t, key])).rows[0];
    if (have && have.stamp >= e.s) continue; // this browser already holds something newer
    await tx.query("insert into _sync_ver (tbl, pk, stamp) values ($1,$2,$3) on conflict (tbl, pk) do update set stamp = excluded.stamp", [e.t, key, e.s]);
    if (run.length && (run[0].t !== e.t || (run[0].o === "D") !== (e.o === "D"))) await flush();
    run.push(e);
    const b = (e.r ?? e.k).board_id ?? (e.t === "boards" ? e.k.id : null);
    if (b) boards.add(String(b));
    const item = (e.r ?? e.k).item_id;
    if (!b && item) boards.add("item:" + String(item));
  }
  await flush();
  for (const x of [...boards]) {
    if (!x.startsWith("item:")) continue;
    boards.delete(x);
    const b = (await tx.query<{ board_id: string }>("select board_id from items where id = $1", [x.slice(5)])).rows[0];
    if (b) boards.add(b.board_id);
  }
  return boards;
}

/** One go at the database with the triggers quiet: nothing applied here is recorded as "my change". */
async function quietly<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  const pg = await rawDb();
  return pg.transaction(async (tx) => {
    await collect(tx as unknown as Tx, live);
    await tx.exec("set local boulton.applying = '1'");
    return fn(tx as unknown as Tx);
  }) as Promise<T>;
}
let live: Record<string, Team> = {};

function tell(ws: string, boards: Iterable<string>) {
  publish(ws, { type: "team" });
  publish(ws, { type: "boards" });
  for (const b of boards) publish(ws, { type: "board", boardId: b });
}

// ---------- the owner: save a team to Drive, add people ----------
export function shareTeam(ws: string): Promise<void> { return busy(() => shareTeam_(ws)); }
async function shareTeam_(ws: string): Promise<void> {
  await prepared(); await connect();
  const pg = await rawDb();
  const name = (await pg.query<{ name: string }>("select name from workspaces where id = $1", [ws])).rows[0]?.name;
  if (!name) throw new Error("That team is not in this browser.");
  const who = (await drive.me()).user.emailAddress.toLowerCase();
  const root = await drive.folder("Tool Smithy");
  const folder = await drive.folder(name, await drive.folder("Teams", root));
  live = teams();
  const snap = await pg.transaction(async (tx) => {
    await collect(tx as unknown as Tx, live); // everything up to this moment is in the snapshot itself
    const tables: Record<string, Row[]> = {};
    for (const t of ORDER) {
      tables[t] = (await tx.query<{ r: Row }>(`select to_jsonb(t) as r from ${q(t)} t where ${TABLES[t].where}`, [ws])).rows.map((x) => x.r);
    }
    return { tables, people: await peopleOf(tx as unknown as Tx, ws) };
  });
  const data = await drive.create("data.json", folder, { v: 1, made: new Date().toISOString(), ...snap });
  const changes = await Promise.all([...Array(SLOTS).keys()].map((i) =>
    drive.create(`changes-${i + 1}.json`, folder, { v: 1, people: [], entries: [] } satisfies ChangesFile)));
  const manifest: Manifest = { v: 1, app: "boulton", ws, name, owner: who, slots: { [who]: 0 }, data, changes, open: true, folder };
  const mid = await drive.create("team.json", folder, manifest);
  await linkShare([folder, mid, data, ...changes]);
  const all = teams();
  all[ws] = { folder, manifest: mid, data, changes, me: 0, seen: {}, versions: {}, dirty: false, open: true };
  keep(all);
}

async function peopleOf(tx: Tx, ws: string): Promise<Row[]> {
  const b = "(select id from boards where workspace_id = $1)";
  const i = `(select id from items where board_id in ${b})`;
  return (await tx.query<{ r: Row }>(`select to_jsonb(u) as r from users u where u.id in (
    select user_id from memberships where workspace_id = $1
    union select created_by from workspaces where id = $1
    union select invited_by from invites where workspace_id = $1
    union select created_by from boards where workspace_id = $1
    union select created_by from folders where workspace_id = $1
    union select user_id from board_members where board_id in ${b}
    union select created_by from automations where board_id in ${b}
    union select user_id from favourites where board_id in ${b}
    union select user_id from notifications where board_id in ${b}
    union select user_id from reminders where board_id in ${b}
    union select created_by from items where board_id in ${b}
    union select user_id from updates where item_id in ${i}
    union select user_id from files where item_id in ${i})`, [ws])).rows.map((x) => x.r);
}

/** Give one more person the team's folder and a file of their own. Answers the link to send them. */
export async function addPerson(ws: string, email: string): Promise<string> {
  await connect();
  const team = teams()[ws];
  if (!team) throw new Error("Save this team to Google Drive first.");
  if (team.me !== 0) throw new Error("Only the person who saved the team to Drive can add people.");
  const e = email.trim().toLowerCase();
  const m = await drive.read<Manifest>(team.manifest);
  if (m.slots[e] === undefined) {
    const taken = new Set(Object.values(m.slots));
    const free = [...Array(SLOTS).keys()].find((n) => !taken.has(n));
    if (free === undefined) throw new Error(`A team on Drive holds up to ${SLOTS} people for now.`);
    // Google itself emails them the link, with its own "shared with you" note
    await drive.share(team.folder, e, "writer", `${m.name} is on Boulton. Open this link to join: ${linkFor(team)}`);
    m.slots[e] = free;
    await drive.write(team.manifest, m);
    await drive.label(team.changes[free], passName(m.name, e), passNotes(team.manifest));
  }
  // a place on the team itself, if they have none yet (409 = already on it), and word to the mailbox so they need no link
  await localFetch(`/api/workspaces/${ws}/invites`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: e, role: "member" }) }).catch(() => {});
  if (mail.hasPass()) await mail.add(team.manifest, m.name, [e]).catch((x) => console.warn("mailbox: add", x));
  return linkFor(team);
}
/** Can people added now join with no link (is the mailbox within reach)? */
export const mailOn = () => mail.hasPass();

/** The owner's Boulton, now and then: tell the mailbox who is on the team, and take up the files that people who joined made for themselves. */
const mailTried = new Map<string, number>();
async function mailRound(ws: string, team: Team): Promise<void> {
  if (team.me !== 0 || !team.open) return;
  if (Date.now() - (mailTried.get(ws) ?? 0) < 30_000) return;
  mailTried.set(ws, Date.now());
  if (!team.mailed && mail.hasPass()) {
    const m = await drive.read<Manifest>(team.manifest);
    const others = Object.keys(m.slots).filter((e) => m.slots[e] !== 0);
    if (others.length) await mail.add(team.manifest, m.name, others);
    team.mailed = true;
  }
  const told = (await mail.files(team.manifest)).filter((p) => !team.changes.includes(p.file));
  if (!told.length) return;
  const m = await drive.read<Manifest>(team.manifest);
  let moved = false;
  for (const p of told) {
    const slot = m.slots[p.email];
    if (!slot || m.changes[slot] === p.file) continue; // not on the team (or the keeper): nothing of theirs is read
    try { await drive.open(`files/${p.file}?fields=id`); } catch { continue; } // not readable yet
    m.changes[slot] = p.file; moved = true;
  }
  if (moved) await drive.write(team.manifest, m);
  follow(team, m);
}
/** Take up the team's list of files as its keeper last wrote it (people's own files replace the ones made for them). */
function follow(team: Team, m: Manifest): void {
  m.changes.forEach((id, slot) => {
    if (slot === team.me || team.changes[slot] === id) return;
    team.changes[slot] = id; delete team.seen[slot];
  });
}
/** This person's own file for a team, in their own Drive: made by their Boulton (so no choosing), readable by link, and made known to the team's keeper through the mailbox. Null when that cannot be done: then the file made for them is chosen in Google's window instead. */
async function ownFile(manifest: string, name: string): Promise<string | null> {
  if (!mail.hasPass()) return null;
  try {
    const q = `properties has { key='boulton' and value='mine' } and properties has { key='team' and value='${manifest}' } and trashed = false`;
    const had = await drive.call<{ files: { id: string }[] }>(`${API}/files?q=${encodeURIComponent(q)}&fields=files(id)&pageSize=1`);
    let id = had.files[0]?.id;
    if (!id) {
      const folder = await drive.folder("Boulton", await drive.folder("Tool Smithy"));
      id = await drive.create(`My changes - ${name}.json`, folder, { v: 1, people: [], entries: [] } satisfies ChangesFile);
      await drive.label(id, `My changes - ${name}.json`, { boulton: "mine", team: manifest });
    }
    await drive.shareByLink(id);
    await mail.file(manifest, id);
    return id;
  } catch (e) { console.warn("sync: no file of my own for this team", e); return null; }
}
/** Teams the mailbox says this person was added to and this browser does not hold yet. */
export async function invitedTeams(): Promise<{ name: string; owner: string; link: TeamLink }[]> {
  await mail.settled();
  if (!mail.hasPass()) return [];
  const here = new Set(Object.values(teams()).map((t) => t.manifest));
  return (await mail.mine()).filter((t) => !here.has(t.team)).map((t) => ({ name: t.name, owner: t.owner, link: { m: t.team } }));
}
const linkFor = (team: Team): string => `${location.origin}/join#2.${team.manifest}`;
/** The link that lets an added person join this team (null until the team is saved to Drive). */
export const teamLink = (ws: string): string | null => { const t = teams()[ws]; return t ? linkFor(t) : null; };
/** One link for several teams. */
export const linkForTeams = (ids: string[]): string => `${location.origin}/join#2.${ids.map((ws) => teams()[ws]?.manifest).filter(Boolean).join(".")}`;

/** The owner's Boulton, once per team: share the files by link, and give each person's file a name and a note. Teams saved before this was built get it here. */
const openTried = new Map<string, number>();
async function openUp(ws: string, team: Team): Promise<void> {
  if (team.open || team.me !== 0) return;
  if (Date.now() - (openTried.get(ws) ?? 0) < 10 * 60_000) return;
  openTried.set(ws, Date.now());
  const m = await drive.read<Manifest>(team.manifest);
  if (!m.open) {
    await linkShare([team.folder, team.manifest, team.data, ...team.changes]);
    for (const [email, slot] of Object.entries(m.slots)) {
      if (slot !== 0) await drive.label(team.changes[slot], passName(m.name, email), passNotes(team.manifest));
    }
    m.open = true; if (team.folder) m.folder = team.folder;
    await drive.write(team.manifest, m);
  }
  team.open = true;
}
export async function peopleOn(ws: string): Promise<{ email: string; owner: boolean }[]> {
  const team = teams()[ws];
  if (!team || !connected()) return [];
  const m = await drive.any<Manifest>(team.manifest);
  return Object.keys(m.slots).map((email) => ({ email, owner: m.slots[email] === 0 }));
}

// ---------- a teammate: join from the link ----------
export type TeamLink = { n?: string; m: string; d?: string; c?: string[] };
/** The teams a link carries: one, or several packed together as {t: [...]}. */
const JOIN = "boulton:join";
/** The team link this visit arrived with. Signing in first can drop it from the address, so it is kept for this tab. */
export function arrivedLink(): TeamLink[] | null {
  const now = location.pathname === "/join" ? readLink(location.hash) : null;
  if (now) { sessionStorage.setItem(JOIN, location.hash); return now; }
  const kept = sessionStorage.getItem(JOIN);
  return kept ? readLink(kept) : null;
}
export const forgetLink = () => sessionStorage.removeItem(JOIN);
export function readLink(hash: string): TeamLink[] | null {
  try {
    // phones and message apps add their own touches: encoded characters, spaces, line breaks, a missing tail
    let raw = hash.replace(/^#/, "");
    try { raw = decodeURIComponent(raw); } catch { /* as it came */ }
    // the short kind: "2." then one id per team
    const short = raw.replace(/\s/g, "").match(/^2((?:\.[A-Za-z0-9_-]{20,})+)/);
    if (short) return short[1].split(".").filter(Boolean).map((m) => ({ m }));
    let s = raw.replace(/[^A-Za-z0-9+/_-]/g, "").replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    const j = JSON.parse(decodeURIComponent(escape(atob(s)))) as TeamLink | { t: TeamLink[] };
    const all = "t" in j ? j.t : [j];
    return all.length && all.every((x) => x.m) ? all : null;
  } catch { return null; }
}
/** Join every team of a link, asking Google's file window ONCE for all of them. */
export function joinTeams(links: TeamLink[]): Promise<void> { return busy(() => joinTeams_(links)); }
async function joinTeams_(links: TeamLink[]): Promise<void> {
  await prepared(); await connect();
  const who = (await drive.me()).user.emailAddress.toLowerCase();
  const need: string[] = [];
  for (const l of links) {
    const m = await drive.any<Manifest>(l.m).catch(() => null);
    if (m?.open) {
      const slot = m.slots[who];
      if (slot === undefined) throw new Error(`${who} has not been added to ${m.name} yet. Ask ${m.owner} to add that address.`);
      // the one file this person writes: their own, or failing that the one made for them (which has to be chosen)
      if (!(await drive.mine(m.changes[slot])) && !(await ownFile(l.m, m.name))) need.push(m.changes[slot]);
    } else if (!m) {
      // a team saved the older way: every file has to be chosen
      if (!l.d || !l.c) throw new Error("This team is not ready to be joined by link yet. Ask the person who keeps it to open Boulton once, then try again.");
      need.push(l.m, l.d, ...l.c);
    }
  }
  if (need.length) {
    const got = await drive.pick(need);
    if (got.length < need.length) throw new Error(need.length > 1 ? `Please select all ${need.length} files in Google's window, so Boulton can save your changes.` : "Please select the file in Google's window, so Boulton can save your changes.");
  }
  for (const l of links) await joinTeam(l);
}
/** The names of the teams a link is for (read without signing in, when the team is shared by link). */
export async function linkNames(links: TeamLink[]): Promise<string[]> {
  return Promise.all(links.map(async (l) => l.n ?? (await drive.any<Manifest>(l.m).then((m) => m.name).catch(() => ""))));
}
/** Throw away this browser's copy of everything and begin again from Google Drive. Changes not yet shared are sent first when Drive is connected. */
export async function startOver(): Promise<void> {
  if (connected()) await syncNow().catch(() => {});
  localStorage.removeItem(teamsKey);
  await wipe();
}
/** Teams already saved to Google Drive that this browser does not hold yet: the person's own, and any they joined before. */
export function findTeams(): Promise<{ name: string; link: TeamLink }[]> { return busy(() => findTeams_()); }
async function findTeams_(): Promise<{ name: string; link: TeamLink }[]> {
  await prepared(); await connect();
  const list = (q: string, fields: string) => drive.call<{ files: { id: string; properties?: Record<string, string> }[] }>(
    `${API}/files?q=${encodeURIComponent(q)}&fields=files(${fields})&orderBy=modifiedTime desc&pageSize=100`);
  // teams this person keeps (or once chose every file of), and teams they were given a pass file for
  const own = await list("name = 'team.json' and trashed = false", "id");
  const passes = await list("properties has { key='boulton' and value='pass' } and trashed = false", "id,properties").catch(() => ({ files: [] }));
  const made = await list("properties has { key='boulton' and value='mine' } and trashed = false", "id,properties").catch(() => ({ files: [] }));
  const told = await invitedTeams().catch(() => []);
  const who = (await drive.me()).user.emailAddress.toLowerCase();
  const ids = [...new Set([...own.files.map((f) => f.id), ...[...passes.files, ...made.files].map((f) => f.properties?.team ?? "").filter(Boolean), ...told.map((t) => t.link.m)])];
  const have = await held(), seen = new Set<string>(), out: { name: string; link: TeamLink }[] = [];
  for (const id of ids) {
    try {
      const m = await drive.any<Manifest>(id);
      if (m.app !== "boulton" || have[m.ws] || seen.has(m.ws) || m.slots[who] === undefined) continue; // the newest copy of a team wins
      seen.add(m.ws);
      out.push({ name: m.name, link: { m: id, d: m.data, c: m.changes } });
    } catch { /* not one of ours, or not readable: leave it */ }
  }
  return out;
}
/** What "find my teams" is doing right now (null = nothing). Lives here, not in a screen, because the screen changes as soon as the first team arrives. */
export const finding: { now: { name: string; n: number; of: number } | null; note: string } = { now: null, note: "" };
let fetching: Promise<number> | null = null;
/** Fetch every team of mine that this browser does not hold yet. One team failing does not stop the others. Answers how many arrived. */
export function fetchMyTeams(): Promise<number> {
  return (fetching ??= (async () => {
    finding.note = ""; finding.now = { name: "", n: 0, of: 0 }; changed();
    let done = 0; const failed: string[] = [];
    try {
      const found = await findTeams();
      let n = 0;
      for (const f of found) {
        finding.now = { name: f.name, n: ++n, of: found.length }; changed();
        try { await joinTeam(f.link); done++; }
        catch (e) { console.error("fetch team", f.name, e); failed.push(`${f.name} (${e instanceof Error ? e.message : "failed"})`); }
      }
      finding.note = failed.length ? `Couldn't fetch: ${failed.join("; ")}. Try again.` : found.length ? "" : "No other teams found for this Google account. If a teammate added you to one, open the link Google emailed you.";
    } catch (e) {
      finding.note = e instanceof Error ? e.message : "Couldn't look in Google Drive.";
    } finally { finding.now = null; fetching = null; changed(); }
    return done;
  })());
}
/** Pick the team's files (Google asks once), then load the team into this browser. Answers the team's id. */
export function joinTeam(link: TeamLink): Promise<string> { return busy(() => joinTeam_(link)); }
async function joinTeam_(link: TeamLink): Promise<string> {
  await prepared(); await connect();
  let m = await drive.any<Manifest>(link.m).catch(() => null);
  if (!m) { // saved the older way and not chosen yet
    if (!link.d || !link.c) throw new Error("This team is not ready to be joined by link yet. Ask the person who keeps it to open Boulton once, then try again.");
    const want = [link.m, link.d, ...link.c];
    const got = await drive.pick(want);
    if (got.length < want.length) throw new Error(`Please select all ${want.length} files in Google's window, so Boulton may open them.`);
    m = await drive.read<Manifest>(link.m);
  }
  const who = (await drive.me()).user.emailAddress.toLowerCase();
  const slot = m.slots[who];
  if (slot === undefined) throw new Error(`${who} has not been added to this team yet. Ask ${m.owner} to add that address.`);
  const changes = [...m.changes];
  if (!(await drive.mine(changes[slot]))) {
    const own = m.open ? await ownFile(link.m, m.name) : null;
    if (own) changes[slot] = own; // the team's keeper takes it up from the mailbox
    else {
      const got = await drive.pick([changes[slot]]);
      if (!got.length) throw new Error("Please select the file in Google's window, so Boulton can save your changes.");
    }
  }
  const base = await drive.any<{ people: Row[]; tables: Record<string, Row[]> }>(m.data);
  live = teams();
  await quietly(async (tx) => {
    await applyPeople(tx, base.people);
    for (const t of ORDER) await upsert(tx, t, base.tables[t] ?? []);
  });
  const folder = m.folder ?? (await drive.call<{ parents?: string[] }>(`${API}/files/${link.m}?fields=parents`).then((r) => r.parents?.[0], () => undefined)) ?? "";
  const all = teams();
  all[m.ws] = { folder, manifest: link.m, data: m.data, changes, me: slot, seen: {}, versions: {}, dirty: false, open: !!m.open };
  keep(all);
  await syncNow();
  // joining is saying yes: an invitation to this team waiting for this person is accepted
  try {
    const pg = await rawDb();
    const inv = (await pg.query<{ id: string }>("select id from invites where workspace_id = $1 and lower(email) = $2", [m.ws, who])).rows;
    for (const i of inv) await localFetch(`/api/invites/${i.id}/accept`, { method: "POST" });
    if (inv.length) await syncNow();
  } catch (e) { console.warn("sync: could not accept the invitation", e); }
  tell(m.ws, []);
  return m.ws;
}

// ---------- keeping in step ----------
export type SyncState = { at: number | null; error: string | null; busy: boolean };
export const state: SyncState = { at: null, error: null, busy: false };
const watchers = new Set<() => void>();
export const watch = (fn: () => void) => { watchers.add(fn); return () => { watchers.delete(fn); }; };
const changed = () => watchers.forEach((fn) => fn());

let going: Promise<void> | null = null;
export function syncNow(): Promise<void> { return (going ??= busy(once).finally(() => { going = null; })); }

async function once(): Promise<void> {
  await prepared();
  live = await held();
  const pg = await rawDb();
  await pg.transaction((tx) => collect(tx as unknown as Tx, live));
  keep({ ...teams(), ...live });
  if (!Object.keys(live).length) return;
  if (!connected()) { state.error = "Google Drive is not connected in this tab."; changed(); return; }
  state.busy = true; changed();
  try {
    for (const ws of Object.keys(live)) await syncTeam(ws, live[ws]);
    state.at = Date.now(); state.error = null;
  } catch (e) {
    lost(e);
    state.error = e instanceof Error ? e.message : "Could not reach Google Drive.";
  } finally {
    keep({ ...teams(), ...live });
    state.busy = false; changed();
  }
}

/** The version of each other person's changes file: by this person's own pass where Boulton may, else as link-shared files. */
async function versionsOf(team: Team): Promise<Map<string, string>> {
  const want = [...team.changes.filter((_, i) => i !== team.me), team.manifest];
  const out = new Map<string, string>();
  const take = (r: { files: { id: string; version: string }[] }) => { for (const f of r.files) out.set(f.id, f.version); };
  if (team.folder) {
    const q = `files?q=${encodeURIComponent(`'${team.folder}' in parents and trashed = false`)}&fields=files(id,version)&pageSize=100`;
    try { take(await drive.call(`${API}/${q}`)); }
    catch (e) { if (e instanceof DriveError && e.status === 401) throw e; }
    if (want.some((id) => !out.has(id))) try { take(await drive.open(q)); } catch { /* the folder is not shared by link */ }
  }
  await Promise.all(want.filter((id) => !out.has(id)).map(async (id) => {
    out.set(id, (await drive.open<{ version: string }>(`files/${id}?fields=version`)).version);
  })).catch(() => { throw new Error("Could not read your teammates' changes in Google Drive."); });
  return out;
}

async function syncTeam(ws: string, team: Team): Promise<void> {
  const pg = await rawDb();
  await openUp(ws, team).catch((e) => console.warn("sync: could not share the team's files by link yet", e));
  // 1. my changes out, to the one file only I write
  if (team.dirty) {
    const mine = (await pg.query<{ entries: Entry[] }>("select entries from _sync_mine where ws = $1", [ws])).rows[0]?.entries ?? [];
    const me = getActor();
    const meRow = me ? (await pg.query<{ r: Row }>("select to_jsonb(u) as r from users u where id = $1", [me])).rows.map((x) => x.r) : [];
    await drive.write(team.changes[team.me], { v: 1, people: meRow, entries: mine } satisfies ChangesFile);
    team.dirty = (await pg.query<{ n: number }>("select jsonb_array_length(entries) as n from _sync_mine where ws = $1", [ws])).rows[0]?.n !== mine.length;
  }
  // 2. everyone else's in: only files that changed since last time
  await mailRound(ws, team).catch((e) => console.warn("sync: mailbox", e));
  const version = await versionsOf(team);
  // the team's list of files changed (someone joined with a file of their own): follow it
  const mv = version.get(team.manifest);
  if (mv !== undefined && team.versions[team.manifest] !== mv) {
    if (team.versions[team.manifest] !== undefined || team.me !== 0) follow(team, await drive.any<Manifest>(team.manifest));
    team.versions[team.manifest] = mv;
    if (team.changes.some((id, slot) => slot !== team.me && !version.has(id))) return; // new files: read on the next round
  }
  const fresh: Entry[] = []; const people: Row[] = []; const marks: [number, number, string][] = [];
  for (let slot = 0; slot < team.changes.length; slot++) {
    const id = team.changes[slot];
    if (slot === team.me) continue;
    const v = version.get(id);
    if (v === undefined || team.versions[id] === v) continue;
    const file = await drive.any<ChangesFile>(id);
    fresh.push(...file.entries.slice(team.seen[slot] ?? 0));
    people.push(...file.people);
    marks.push([slot, file.entries.length, v]);
  }
  if (!marks.length) return;
  const boards = await quietly(async (tx) => {
    await applyPeople(tx, people);
    return applyEntries(tx, fresh);
  });
  for (const [slot, n, v] of marks) { team.seen[slot] = n; team.versions[team.changes[slot]] = v; }
  if (fresh.length) tell(ws, boards);
}

// While the app is open: look every few seconds, and soon after any change made here.
let started = false;
export function startSync(): void {
  if (started) return;
  started = true;
  const tick = () => { if (document.visibilityState === "visible") void syncNow().catch(() => {}); };
  setInterval(tick, 6000);
  document.addEventListener("visibilitychange", tick);
  tick();
}
