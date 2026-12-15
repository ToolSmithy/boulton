// The monday.com importer, run against a stand-in for monday's API.

import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { migrate, openPglite, type Db } from "../src/db.ts";
import type { BoardDetail } from "../src/shared.ts";

let db: Db;
let app: ReturnType<typeof createApp>;
let calls = 0;
let limitOnce = true;

const USERS = [
  { id: "1", name: "Owner Person", email: "owner@example.test", enabled: true, is_guest: false, is_pending: false },
  { id: "2", name: "Edie Editor", email: "Edie@Example.test", enabled: true, is_guest: false, is_pending: false },
  { id: "3", name: "Gus Guest", email: "gus@example.test", enabled: true, is_guest: true, is_pending: false },
  { id: "4", name: "Former Staff", email: "former@example.test", enabled: false, is_guest: false, is_pending: false },
];

const BOARD = {
  id: "900", name: "Video pipeline", board_kind: "private", workspace: { name: "Studio" },
  owners: [{ id: "1" }], subscribers: [{ id: "2" }, { id: "3" }, { id: "4" }],
  groups: [
    { id: "g_done", title: "Done", color: "#00c875", position: "2", archived: false, deleted: false },
    { id: "g_now", title: "In progress", color: "not-a-colour", position: "1", archived: false, deleted: false },
    { id: "g_gone", title: "Old", color: "#333333", position: "3", archived: true, deleted: false },
  ],
  columns: [
    { id: "name", title: "Name", type: "name", settings_str: "{}", archived: false },
    { id: "status", title: "Status", type: "status", archived: false, settings_str: JSON.stringify({ labels: { "0": "Working", "1": "Done", "5": "" }, labels_colors: { "0": { color: "#fdab3d" }, "1": { color: "#00c875" } } }) },
    { id: "date4", title: "Due", type: "date", settings_str: "{}", archived: false },
    { id: "people", title: "Owner", type: "people", settings_str: "{}", archived: false },
    { id: "numbers", title: "Budget", type: "numbers", settings_str: "{}", archived: false },
    { id: "link", title: "Video", type: "link", settings_str: "{}", archived: false },
    { id: "dropdown", title: "Tags", type: "dropdown", settings_str: "{}", archived: false },
    { id: "mirror", title: "Sponsor", type: "mirror", settings_str: "{}", archived: false },
    { id: "subitems", title: "Subitems", type: "subtasks", settings_str: "{}", archived: false },
    { id: "old", title: "Retired", type: "text", settings_str: "{}", archived: true },
  ],
};

const ITEMS = [
  {
    id: "5001", name: "Sculpture challenge", created_at: "2026-01-05T03:00:00Z", updated_at: "2026-02-01T03:00:00Z", creator_id: "2",
    group: { id: "g_now" },
    column_values: [
      { id: "status", type: "status", text: "Working", value: JSON.stringify({ index: 0 }) },
      { id: "date4", type: "date", text: "2026-03-09", value: JSON.stringify({ date: "2026-03-09", time: "09:00:00" }) },
      { id: "people", type: "people", text: "Edie Editor, Former Staff", value: JSON.stringify({ personsAndTeams: [{ id: 2, kind: "person" }, { id: 4, kind: "person" }] }) },
      { id: "numbers", type: "numbers", text: "1250.5", value: '"1250.5"' },
      { id: "link", type: "link", text: "Cut 1 - https://example.test/v", value: JSON.stringify({ url: "https://example.test/v", text: "Cut 1" }) },
      { id: "dropdown", type: "dropdown", text: "Shorts, Clay", value: JSON.stringify({ ids: [1, 2] }) },
      { id: "mirror", type: "mirror", text: null, value: null, display_value: "Inkwell" },
      { id: "old", type: "text", text: "ignore me", value: '"ignore me"' },
    ],
    updates: [
      { id: "u2", body: "<p>Second</p>", text_body: "Second", created_at: "2026-01-07T00:00:00Z", creator: { id: "1", name: "Owner Person" }, replies: [] },
      { id: "u1", body: "<p>First <b>note</b></p><p>line two</p>", text_body: null, created_at: "2026-01-06T00:00:00Z", creator: { id: "2", name: "Edie Editor" },
        replies: [{ id: "r1", body: "<p>Reply</p>", text_body: "Reply", created_at: "2026-01-06T01:00:00Z", creator: { id: "99", name: "Someone Deleted" } }] },
    ],
    subitems: [{ name: "Buy clay", column_values: [{ text: "Done", column: { title: "Status" } }, { text: "", column: { title: "Owner" } }] }],
  },
  {
    id: "5002", name: "Empty one", created_at: "2026-01-08T00:00:00Z", updated_at: "2026-01-08T00:00:00Z", creator_id: null,
    group: { id: "g_gone" },
    column_values: [{ id: "status", type: "status", text: "", value: null }, { id: "people", type: "people", text: "", value: null }],
    updates: [], subitems: [],
  },
];

/** Answers the handful of queries the importer makes. */
const fakeMonday: typeof fetch = async (_url, init) => {
  calls++;
  const { query, variables } = JSON.parse(String(init!.body));
  const token = (init!.headers as Record<string, string>).authorization;
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
  if (token !== "good-token") return json({ errors: [{ message: "Not Authenticated" }] }, 401);
  if (query.includes("me {")) return json({ data: { me: { account: { name: "Example Studio" } } } });
  if (query.includes("users(")) return json({ data: { users: USERS } });
  if (query.includes("items_count")) {
    return json({ data: { boards: variables.page === 1 ? [
      { id: "900", name: "Video pipeline", state: "active", board_kind: "private", type: "board", items_count: 2, workspace: { name: "Studio" } },
      { id: "901", name: "Subitems of Video pipeline", state: "active", board_kind: "public", type: "sub_items_board", items_count: 1, workspace: null },
      { id: "902", name: "Gone", state: "deleted", board_kind: "public", type: "board", items_count: 0, workspace: null },
    ] : [] } });
  }
  if (query.includes("next_items_page")) return json({ data: { next_items_page: { cursor: null, items: [ITEMS[1]] } } });
  if (query.includes("items_page")) {
    if (limitOnce) { limitOnce = false; return json({ errors: [{ message: "Complexity budget exhausted", extensions: { code: "ComplexityException", retry_in_seconds: 0 } }] }); }
    return json({ data: { boards: [{ items_page: { cursor: "next", items: [ITEMS[0]] } }] } });
  }
  if (query.includes("settings_str")) return json({ data: { boards: variables.ids[0] === "900" ? [BOARD] : [] } });
  return json({ errors: [{ message: `unexpected query: ${query.slice(0, 60)}` }] });
};

async function person(name: string, email: string) {
  const res = await app.request("/api/auth/dev", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, email }) });
  const cookie = res.headers.get("set-cookie")!.split(";")[0];
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await app.request(path, { method, headers: { cookie, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, data: (await r.json()) as any };
  };
  return { call, id: (await call("GET", "/api/me")).data.user.id as string };
}

async function runImport(p: Awaited<ReturnType<typeof person>>, w: string, extra: Record<string, unknown> = {}) {
  const start = await p.call("POST", `/api/workspaces/${w}/import/monday/run`, { token: "good-token", boardIds: ["900"], ...extra });
  expect(start.status).toBe(200);
  for (let i = 0; i < 200; i++) {
    const s = await p.call("GET", `/api/workspaces/${w}/import/${start.data.id}`);
    if (s.data.state !== "running") return s.data;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("import never finished");
}

beforeAll(async () => {
  db = await openPglite();
  await migrate(db);
  app = createApp(db, { devLogin: true, googleClientId: null, secureCookies: false, mondayFetch: fakeMonday });
});

describe("importing from monday", () => {
  let owner: Awaited<ReturnType<typeof person>>;
  let w: string;

  it("lists what there is to import, without sub-item or deleted boards", async () => {
    owner = await person("Owner Person", "owner@example.test");
    w = (await owner.call("POST", "/api/workspaces", { name: "Studio" })).data.id;
    const bad = await owner.call("POST", `/api/workspaces/${w}/import/monday/scan`, { token: "wrong" });
    expect(bad.status).toBe(400);
    expect(bad.data.error).toMatch(/didn't accept that token/);
    const scan = await owner.call("POST", `/api/workspaces/${w}/import/monday/scan`, { token: "good-token" });
    expect(scan.status).toBe(200);
    expect(scan.data.account).toBe("Example Studio");
    expect(scan.data.boards).toEqual([{ id: "900", name: "Video pipeline", folder: "Studio", kind: "private", state: "active", itemCount: 2, importedAs: null }]);
    expect(scan.data.people).toBe(4);
  });

  it("is for owners and admins only", async () => {
    const member = await person("Mem", "mem@example.test");
    await owner.call("POST", `/api/workspaces/${w}/invites`, { email: "mem@example.test", role: "member" });
    const inv = (await member.call("GET", "/api/me")).data.invites[0];
    await member.call("POST", `/api/invites/${inv.id}/accept`);
    expect((await member.call("POST", `/api/workspaces/${w}/import/monday/scan`, { token: "good-token" })).status).toBe(403);
  });

  it("brings a board across with its groups, columns, values, updates and people", async () => {
    const done = await runImport(owner, w);
    expect(done).toMatchObject({ state: "done", boardsDone: 1, items: 2, updates: 4, people: 2, error: null });
    expect(done.notes.join(" ")).toMatch(/several people/);

    const ws = (await owner.call("GET", `/api/workspaces/${w}`)).data;
    const summary = ws.boards.find((b: any) => b.name === "Video pipeline");
    expect(summary).toMatchObject({ privacy: "private", folder: "Studio", access: "manage", itemCount: 2 });
    // active monday people joined the team; the former one did not
    const roles = Object.fromEntries(ws.members.map((m: any) => [m.email, m.role]));
    expect(roles).toMatchObject({ "edie@example.test": "member", "gus@example.test": "guest" });
    expect(roles["former@example.test"]).toBeUndefined();

    const b = (await owner.call("GET", `/api/boards/${summary.id}`)).data as BoardDetail;
    expect(b.groups.map((g) => g.name)).toEqual(["In progress", "Done", "Ungrouped"]);
    expect(b.groups[0].color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(b.columns.map((c) => `${c.name}:${c.type}`)).toEqual(["Status:status", "Due:date", "Owner:person", "Budget:number", "Video:link", "Tags:text", "Sponsor:text"]);
    const col = (n: string) => b.columns.find((c) => c.name === n)!;
    expect(col("Status").settings.labels).toEqual([{ id: "m0", text: "Working", color: "#fdab3d" }, { id: "m1", text: "Done", color: "#00c875" }]);

    const edie = ws.members.find((m: any) => m.email === "edie@example.test").id;
    const it1 = b.items.find((i) => i.name === "Sculpture challenge")!;
    expect(it1.groupId).toBe(b.groups[0].id);
    expect(it1.createdBy).toBe(edie);
    expect(it1.createdAt.slice(0, 10)).toBe("2026-01-05");
    expect(it1.values).toEqual({
      [col("Status").id]: "m0", [col("Due").id]: "2026-03-09", [col("Owner").id]: edie, [col("Budget").id]: 1250.5,
      [col("Video").id]: "https://example.test/v", [col("Tags").id]: "Shorts, Clay", [col("Sponsor").id]: "Inkwell",
      _carried: { "Owner (everyone)": "Edie Editor, Former Staff" },
    });
    const it2 = b.items.find((i) => i.name === "Empty one")!;
    expect(it2.values).toEqual({});
    expect(it2.groupId).toBe(b.groups[2].id);

    const ups = (await owner.call("GET", `/api/items/${it1.id}/updates`)).data.updates as any[];
    const byTime = [...ups].sort((a, z) => a.createdAt.localeCompare(z.createdAt));
    expect(byTime.map((u) => u.body)).toEqual([
      "First note\nline two", "↳ Someone Deleted wrote: Reply", "Second",
      "Sub-items carried over from monday:\n• Buy clay — Status: Done",
    ]);
    expect(byTime[0].userName).toBe("Edie Editor");

    // board access follows monday: owner manages, subscribers on the team can edit
    expect(b.members.map((m) => `${m.email}:${m.role}`).sort()).toEqual(["edie@example.test:editor", "gus@example.test:editor", "owner@example.test:manager"]);
  });

  it("skips a board it already has, and replaces it when asked", async () => {
    const again = await runImport(owner, w);
    expect(again).toMatchObject({ state: "done", items: 0 });
    expect(again.skipped).toEqual(["Video pipeline: already imported"]);
    const replaced = await runImport(owner, w, { replace: true });
    expect(replaced).toMatchObject({ state: "done", items: 2 });
    const boards = (await owner.call("GET", `/api/workspaces/${w}`)).data.boards.filter((b: any) => b.name === "Video pipeline");
    expect(boards).toHaveLength(1);
    const scan = await owner.call("POST", `/api/workspaces/${w}/import/monday/scan`, { token: "good-token" });
    expect(scan.data.boards[0].importedAs).toBe(boards[0].id);
  });

  it("lets an admin point an imported person at the Google account they really use", async () => {
    const members = async () => (await owner.call("GET", `/api/workspaces/${w}`)).data.members as any[];
    const edie = (await members()).find((m) => m.email === "edie@example.test");
    expect(edie.pending).toBe(true);
    // a fresh address: the stand-in simply takes it
    expect((await owner.call("POST", `/api/workspaces/${w}/members/${edie.id}/account`, { email: "Edie.Real@example.test" })).status).toBe(200);
    expect((await members()).find((m) => m.id === edie.id).email).toBe("edie.real@example.test");

    // an address that already has an account: everything moves to it
    const real = await person("Gus Real", "gus.real@example.test");
    const gus = (await members()).find((m) => m.email === "gus@example.test");
    expect((await owner.call("POST", `/api/workspaces/${w}/members/${gus.id}/account`, { email: "gus.real@example.test" })).status).toBe(200);
    const after = await members();
    expect(after.find((m) => m.id === gus.id)).toBeUndefined();
    expect(after.find((m) => m.id === real.id).role).toBe("guest");
    const boardId = (await owner.call("GET", `/api/workspaces/${w}`)).data.boards.find((b: any) => b.name === "Video pipeline").id;
    const b = (await real.call("GET", `/api/boards/${boardId}`)).data as BoardDetail;
    expect(b.members.find((m) => m.id === real.id)?.role).toBe("editor");
  });

  it("waited out monday's rate limit rather than failing", () => {
    expect(limitOnce).toBe(false);
    expect(calls).toBeGreaterThan(8);
  });
});
