// End-to-end tests of the API against an in-memory database.

import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { mapValues } from "../src/core.ts";
import { migrate, openPglite, type Db } from "../src/db.ts";
import { addDays, ago, describeAutomation, matching, splitEmoji, todayIn, type Automation, type BoardDetail, type Column } from "../src/shared.ts";

let db: Db;
let app: ReturnType<typeof createApp>;

/** A signed-in person: call(method, path, body?) → { status, data }. */
async function person(name: string, email: string) {
  const res = await app.request("/api/auth/dev", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, email }),
  });
  const cookie = res.headers.get("set-cookie")!.split(";")[0];
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await app.request(path, {
      method,
      headers: { cookie, "content-type": "application/json", "x-timezone": "Pacific/Auckland" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, data: (await r.json()) as any };
  };
  const me = (await call("GET", "/api/me")).data;
  return { call, cookie, id: me.user.id as string };
}

const board = async (p: Awaited<ReturnType<typeof person>>, id: string) => (await p.call("GET", `/api/boards/${id}`)).data as BoardDetail;

beforeAll(async () => {
  db = await openPglite();
  await migrate(db);
  app = createApp(db, { devLogin: true, googleClientId: null, secureCookies: false });
});

describe("sign-in", () => {
  it("turns people away until they sign in", async () => {
    const r = await app.request("/api/me");
    expect(r.status).toBe(401);
  });

  it("keeps development sign-in off unless it is switched on", async () => {
    const locked = createApp(db, { devLogin: false, googleClientId: null, secureCookies: true });
    const r = await locked.request("/api/auth/dev", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "X", email: "x@example.com" }),
    });
    expect(r.status).toBe(404);
  });

  it("only lets listed accounts in when the server is locked to them", async () => {
    const g = createApp(db, {
      devLogin: false, googleClientId: "client", secureCookies: true, allowedEmails: ["boss@example.test"],
      verifyGoogle: async (cred) => ({ sub: "sub-" + cred, email: cred === "boss" ? "Boss@Example.test" : "other@example.test", name: cred }),
    });
    const go = (credential: string) => g.request("/api/auth/google", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ credential }),
    });
    expect((await go("other")).status).toBe(403);
    expect((await go("boss")).status).toBe(200);
  });

  it("lets a whole domain in when the list names one", async () => {
    const g = createApp(db, {
      devLogin: false, googleClientId: "client", secureCookies: true, allowedEmails: ["@example.test"],
      verifyGoogle: async (cred) => ({ sub: "dom-" + cred, email: cred === "in" ? "Anyone@Example.test" : "anyone@notexample.test", name: cred }),
    });
    const go = (credential: string) => g.request("/api/auth/google", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ credential }),
    });
    expect((await go("out")).status).toBe(403);
    expect((await go("in")).status).toBe(200);
  });

  it("signs in with a verified Google token and rejects a bad one", async () => {
    const g = createApp(db, {
      devLogin: false, googleClientId: "client", secureCookies: true,
      verifyGoogle: async (cred) => {
        if (cred !== "good") throw new Error("bad");
        return { sub: "g-1", email: "Gia@Example.com", name: "Gia" };
      },
    });
    const post = (credential: string) => g.request("/api/auth/google", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ credential }),
    });
    expect((await post("forged")).status).toBe(401);
    const ok = await post("good");
    expect(ok.status).toBe(200);
    expect(ok.headers.get("set-cookie")).toMatch(/HttpOnly/i);
    expect(ok.headers.get("set-cookie")).toMatch(/Secure/i);
  });
});

describe("teams and invites", () => {
  it("builds a team from accepted invites, tied to the invited email", async () => {
    const ann = await person("Ann", "ann@example.com");
    const bob = await person("Bob", "bob@example.com");
    const eve = await person("Eve", "eve@example.com");
    const w = (await ann.call("POST", "/api/workspaces", { name: "Studio" })).data.id;

    expect((await bob.call("GET", `/api/workspaces/${w}`)).status).toBe(404);
    expect((await ann.call("POST", `/api/workspaces/${w}/invites`, { email: "BOB@example.com", role: "member" })).status).toBe(200);

    const invite = (await bob.call("GET", "/api/me")).data.invites[0];
    expect(invite.workspaceName).toBe("Studio");
    // someone else can't use Bob's invite
    expect((await eve.call("POST", `/api/invites/${invite.id}/accept`)).status).toBe(404);
    expect((await bob.call("POST", `/api/invites/${invite.id}/accept`)).status).toBe(200);

    const team = (await bob.call("GET", `/api/workspaces/${w}`)).data;
    expect(team.members.map((m: any) => m.name).sort()).toEqual(["Ann", "Bob"]);
    expect(team.invites).toEqual([]); // members don't see the invite list
    // members can't invite, and the last owner can't be demoted
    expect((await bob.call("POST", `/api/workspaces/${w}/invites`, { email: "x@example.com" })).status).toBe(403);
    expect((await ann.call("PATCH", `/api/workspaces/${w}/members/${ann.id}`, { role: "member" })).status).toBe(409);
  });
});

describe("board privacy", () => {
  it("hides private boards from everyone not added — owners included", async () => {
    const owner = await person("Olga", "olga@example.com");
    const mem = await person("Mel", "mel@example.com");
    const guest = await person("Gus", "gus@example.com");
    const w = (await owner.call("POST", "/api/workspaces", { name: "Priv" })).data.id;
    for (const [p, role] of [[mem, "member"], [guest, "guest"]] as const) {
      await owner.call("POST", `/api/workspaces/${w}/invites`, { email: (await p.call("GET", "/api/me")).data.user.email, role });
      const inv = (await p.call("GET", "/api/me")).data.invites[0];
      await p.call("POST", `/api/invites/${inv.id}/accept`);
    }
    const open = (await owner.call("POST", `/api/workspaces/${w}/boards`, { name: "Open" })).data.id;
    const secret = (await mem.call("POST", `/api/workspaces/${w}/boards`, { name: "Mel's private", privacy: "private" })).data.id;

    const names = async (p: typeof owner) => (await p.call("GET", `/api/workspaces/${w}`)).data.boards.map((b: any) => b.name);
    expect(await names(owner)).toEqual(["Open"]);
    expect(await names(mem)).toEqual(["Open", "Mel's private"]);
    expect(await names(guest)).toEqual([]);
    expect((await owner.call("GET", `/api/boards/${secret}`)).status).toBe(404);
    expect((await guest.call("GET", `/api/boards/${open}`)).status).toBe(404);

    // a viewer can look but not touch
    await owner.call("PUT", `/api/boards/${open}/members/${guest.id}`, { role: "viewer" });
    const b = await board(guest, open);
    expect(b.board.access).toBe("view");
    expect((await guest.call("POST", `/api/boards/${open}/items`, { groupId: b.groups[0].id, name: "nope" })).status).toBe(403);
    // members edit items but only managers reshape the board
    expect((await mem.call("POST", `/api/boards/${open}/items`, { groupId: b.groups[0].id, name: "yes" })).status).toBe(200);
    expect((await mem.call("POST", `/api/boards/${open}/columns`, { name: "X", type: "text" })).status).toBe(403);
  });
});

describe("automations", () => {
  it("moves an item to a group and stamps today's date when its status changes", async () => {
    const p = await person("Ada", "ada@example.com");
    const w = (await p.call("POST", "/api/workspaces", { name: "Auto" })).data.id;
    const id = (await p.call("POST", `/api/workspaces/${w}/boards`, { name: "Tasks" })).data.id;
    const done = (await p.call("POST", `/api/boards/${id}/groups`, { name: "Complete" })).data.id;
    let b = await board(p, id);
    const status = b.columns.find((c) => c.type === "status")!;
    const date = b.columns.find((c) => c.type === "date")!;
    await p.call("POST", `/api/boards/${id}/automations`, {
      trigger: { type: "status_changed", columnId: status.id, labelId: "done" },
      actions: [{ type: "move_to_group", groupId: done }, { type: "set_date_today", columnId: date.id }],
    });
    const item = (await p.call("POST", `/api/boards/${id}/items`, { groupId: b.groups[0].id, name: "Write tests" })).data.id;

    await p.call("PATCH", `/api/items/${item}`, { values: { [status.id]: "doing" } });
    b = await board(p, id);
    expect(b.items[0].groupId).toBe(b.groups[0].id); // a different status sets nothing off

    await p.call("PATCH", `/api/items/${item}`, { values: { [status.id]: "done" } });
    b = await board(p, id);
    expect(b.items[0].groupId).toBe(done);
    expect(b.items[0].values[date.id]).toBe(todayIn("Pacific/Auckland"));
  });

  it("moves an item to another board, lining columns up by name and keeping the rest", async () => {
    const p = await person("Bea", "bea@example.com");
    const w = (await p.call("POST", "/api/workspaces", { name: "Cross" })).data.id;
    const from = (await p.call("POST", `/api/workspaces/${w}/boards`, { name: "Ideas" })).data.id;
    const to = (await p.call("POST", `/api/workspaces/${w}/boards`, { name: "Booked" })).data.id;
    await p.call("POST", `/api/boards/${from}/columns`, { name: "Hook", type: "text" });
    const src = await board(p, from);
    const status = src.columns.find((c) => c.type === "status")!;
    const hook = src.columns.find((c) => c.name === "Hook")!;
    const date = src.columns.find((c) => c.type === "date")!;
    await p.call("POST", `/api/boards/${from}/automations`, {
      trigger: { type: "status_changed", columnId: status.id, labelId: "done" },
      actions: [{ type: "move_to_board", boardId: to, groupId: null }],
    });
    const item = (await p.call("POST", `/api/boards/${from}/items`, { groupId: src.groups[0].id, name: "Big idea" })).data.id;
    await p.call("PATCH", `/api/items/${item}`, { values: { [hook.id]: "Strong", [date.id]: "2027-02-01" } });
    await p.call("PATCH", `/api/items/${item}`, { values: { [status.id]: "done" } });

    expect((await board(p, from)).items).toHaveLength(0);
    const dst = await board(p, to);
    expect(dst.items).toHaveLength(1);
    const moved = dst.items[0];
    expect(moved.id).toBe(item); // the same item — its updates travel with it
    expect(moved.values[dst.columns.find((c) => c.type === "status")!.id]).toBe("done");
    expect(moved.values[dst.columns.find((c) => c.type === "date")!.id]).toBe("2027-02-01");
    expect(moved.values._carried).toEqual({ Hook: "Strong" });
  });

  it("chains rules but stops a loop", async () => {
    const p = await person("Cy", "cy@example.com");
    const w = (await p.call("POST", "/api/workspaces", { name: "Loop" })).data.id;
    const id = (await p.call("POST", `/api/workspaces/${w}/boards`, { name: "Loop" })).data.id;
    const b = await board(p, id);
    const s = b.columns.find((c) => c.type === "status")!;
    const rule = (from: string, toLabel: string) => p.call("POST", `/api/boards/${id}/automations`, {
      trigger: { type: "status_changed", columnId: s.id, labelId: from }, actions: [{ type: "set_status", columnId: s.id, labelId: toLabel }],
    });
    await rule("todo", "doing");
    await rule("doing", "todo");
    const item = (await p.call("POST", `/api/boards/${id}/items`, { groupId: b.groups[0].id, name: "Spin" })).data.id;
    const r = await p.call("PATCH", `/api/items/${item}`, { values: { [s.id]: "todo" } });
    expect(r.status).toBe(200); // it ends rather than spinning forever
  });

  it("sets a status on new items, notifies people and archives", async () => {
    const p = await person("Di", "di@example.com");
    const q = await person("Ed", "ed@example.com");
    const w = (await p.call("POST", "/api/workspaces", { name: "Misc" })).data.id;
    await p.call("POST", `/api/workspaces/${w}/invites`, { email: "ed@example.com" });
    await q.call("POST", `/api/invites/${(await q.call("GET", "/api/me")).data.invites[0].id}/accept`);
    const id = (await p.call("POST", `/api/workspaces/${w}/boards`, { name: "Misc" })).data.id;
    const b = await board(p, id);
    const s = b.columns.find((c) => c.type === "status")!;
    await p.call("POST", `/api/boards/${id}/automations`, { trigger: { type: "item_created" }, actions: [{ type: "set_status", columnId: s.id, labelId: "todo" }] });
    await p.call("POST", `/api/boards/${id}/automations`, {
      trigger: { type: "status_changed", columnId: s.id, labelId: "stuck" }, actions: [{ type: "notify", userId: q.id }, { type: "post_update", body: "Needs help" }],
    });
    await p.call("POST", `/api/boards/${id}/automations`, { trigger: { type: "status_changed", columnId: s.id, labelId: "done" }, actions: [{ type: "archive" }] });

    const item = (await p.call("POST", `/api/boards/${id}/items`, { groupId: b.groups[0].id, name: "Fix lights" })).data.id;
    expect((await board(p, id)).items[0].values[s.id]).toBe("todo");

    await p.call("PATCH", `/api/items/${item}`, { values: { [s.id]: "stuck" } });
    const inbox = (await q.call("GET", "/api/notifications")).data.notifications;
    expect(inbox[0].body).toBe('"Fix lights": Status changed to Stuck');
    expect((await q.call("GET", "/api/me")).data.unread).toBe(1);
    const ups = (await p.call("GET", `/api/items/${item}/updates`)).data.updates;
    expect(ups.map((u: any) => [u.body, u.auto])).toEqual([["Needs help", true]]);

    await p.call("PATCH", `/api/items/${item}`, { values: { [s.id]: "done" } });
    expect((await board(p, id)).items).toHaveLength(0);
  });

  it("refuses a rule that points at a board its author can't edit", async () => {
    const a = await person("Fay", "fay@example.com");
    const b = await person("Gil", "gil@example.com");
    const w = (await a.call("POST", "/api/workspaces", { name: "Guard" })).data.id;
    await a.call("POST", `/api/workspaces/${w}/invites`, { email: "gil@example.com" });
    await b.call("POST", `/api/invites/${(await b.call("GET", "/api/me")).data.invites[0].id}/accept`);
    const secret = (await a.call("POST", `/api/workspaces/${w}/boards`, { name: "Secret", privacy: "private" })).data.id;
    const mine = (await b.call("POST", `/api/workspaces/${w}/boards`, { name: "Mine" })).data.id;
    const r = await b.call("POST", `/api/boards/${mine}/automations`, { trigger: { type: "item_created" }, actions: [{ type: "create_item", boardId: secret, groupId: null }] });
    expect(r.status).toBe(404);
  });
});

describe("items", () => {
  it("archives instead of destroying, and restores columns, groups, items, rules and boards", async () => {
    const p = await person("Hal", "hal@example.com");
    const w = (await p.call("POST", "/api/workspaces", { name: "Items" })).data.id;
    const id = (await p.call("POST", `/api/workspaces/${w}/boards`, { name: "Items" })).data.id;
    const col = (await p.call("POST", `/api/boards/${id}/columns`, { name: "Notes", type: "text" })).data.id;
    const g2 = (await p.call("POST", `/api/boards/${id}/groups`, { name: "Later" })).data.id;
    const b = await board(p, id);
    const g1 = b.groups[0].id;
    const item = (await p.call("POST", `/api/boards/${id}/items`, { groupId: g2, name: "Thing" })).data.id;
    const solo = (await p.call("POST", `/api/boards/${id}/items`, { groupId: g2, name: "Solo" })).data.id;
    await p.call("PATCH", `/api/items/${item}`, { values: { [col]: "hello" } });

    // a column: hidden, its values kept, and back whole
    await p.call("DELETE", `/api/columns/${col}`);
    expect((await board(p, id)).columns.map((c) => c.name)).toEqual(["Status", "Date", "Created by"]);
    expect((await p.call("POST", `/api/columns/${col}/restore`)).status).toBe(200);
    const back = await board(p, id);
    expect(back.columns.map((c) => c.name)).toContain("Notes");
    expect(back.items.find((i) => i.id === item)!.values[col]).toBe("hello");

    // an item archived on its own, then its group (which takes the rest with it)
    await p.call("DELETE", `/api/items/${solo}`);
    expect((await p.call("DELETE", `/api/groups/${g2}`)).status).toBe(200);
    const after = await board(p, id);
    expect(after.groups.map((g) => g.name)).toEqual(["To do"]);
    expect(after.items).toEqual([]);
    // the last group stays, and an archived group can't be used
    expect((await p.call("DELETE", `/api/groups/${g1}`)).status).toBe(409);
    expect((await p.call("POST", `/api/boards/${id}/items`, { groupId: g2, name: "Ghost" })).status).toBe(400);

    let arc = (await p.call("GET", `/api/boards/${id}/archive`)).data;
    expect(arc.groups.map((g: any) => [g.name, g.itemCount])).toEqual([["Later", 1]]);
    expect(arc.items.map((i: any) => [i.name, i.groupArchived])).toEqual([["Solo", true]]);
    // its group is archived, so it needs somewhere to go
    expect((await p.call("POST", `/api/items/${solo}/restore`)).status).toBe(409);
    expect((await p.call("POST", `/api/items/${solo}/restore`, { groupId: g1 })).status).toBe(200);
    expect((await board(p, id)).items.map((i) => [i.name, i.groupId])).toEqual([["Solo", g1]]);
    // the group comes back with exactly what went with it
    expect((await p.call("POST", `/api/groups/${g2}/restore`)).status).toBe(200);
    const whole = await board(p, id);
    expect(whole.groups.map((g) => g.name)).toEqual(["To do", "Later"]);
    expect(whole.items.map((i) => i.name).sort()).toEqual(["Solo", "Thing"]);

    // a rule
    const rule = (await p.call("POST", `/api/boards/${id}/automations`, { trigger: { type: "item_created" }, actions: [{ type: "post_update", body: "hi" }] })).data.id;
    await p.call("DELETE", `/api/automations/${rule}`);
    expect((await board(p, id)).automations).toEqual([]);
    arc = (await p.call("GET", `/api/boards/${id}/archive`)).data;
    expect(arc.rules.length).toBe(1);
    await p.call("POST", `/api/automations/${rule}/restore`);
    expect((await board(p, id)).automations.length).toBe(1);

    // the one list of everything archived, newest first, and an archived item read in words
    await p.call("DELETE", `/api/items/${solo}`);
    const all = (await p.call("GET", "/api/archive")).data;
    expect(all.entries.map((e: { kind: string; name: string }) => [e.kind, e.name])).toEqual([["item", "Solo"]]);
    expect(all.entries[0]).toMatchObject({ workspaceName: "Items", boardName: "Items", can: true, groupArchived: false });
    expect((await p.call("GET", "/api/archive?q=zzz")).data.entries).toEqual([]);
    expect((await p.call("GET", "/api/archive?kind=board")).data.entries).toEqual([]);
    await p.call("PATCH", `/api/items/${item}`, { values: { [col]: "hello" } });
    await p.call("DELETE", `/api/items/${item}`);
    expect((await p.call("GET", `/api/archive/items/${item}`)).data.fields).toEqual([{ name: "Notes", text: "hello" }]);
    await p.call("POST", `/api/items/${item}/restore`);
    await p.call("POST", `/api/items/${solo}/restore`);

    // the board itself, restored into a folder of choice
    const f = (await p.call("POST", `/api/workspaces/${w}/folders`, { name: "Shelf" })).data.id;
    await p.call("DELETE", `/api/boards/${id}`);
    expect((await p.call("GET", `/api/boards/${id}`)).status).toBe(404);
    const list = (await p.call("GET", `/api/workspaces/${w}/archive`)).data.boards;
    expect(list.map((x: any) => [x.name, x.itemCount, x.access])).toEqual([["Items", 2, "manage"]]);
    expect((await p.call("POST", `/api/boards/${id}/restore`, { folderId: f })).status).toBe(200);
    expect((await p.call("GET", `/api/workspaces/${w}`)).data.boards.map((x: any) => [x.name, x.folder])).toEqual([["Items", "Shelf"]]);
    expect((await p.call("GET", `/api/workspaces/${w}/archive`)).data.boards).toEqual([]);
  });

  it("gives a board an icon, and puts new items on top when asked", async () => {
    const p = await person("Ivy", "ivy@example.com");
    const w = (await p.call("POST", "/api/workspaces", { name: "Icons" })).data.id;
    const id = (await p.call("POST", `/api/workspaces/${w}/boards`, { name: "Videos" })).data.id;
    await p.call("PATCH", `/api/boards/${id}`, { icon: "🎬" });
    expect((await p.call("GET", `/api/workspaces/${w}`)).data.boards[0].icon).toBe("🎬");
    expect((await board(p, id)).board.icon).toBe("🎬");
    await p.call("PATCH", `/api/boards/${id}`, { icon: null });
    expect((await board(p, id)).board.icon).toBe(null);
    expect(splitEmoji("🎨 STUDIO: Shoot")).toEqual({ icon: "🎨", name: "STUDIO: Shoot" });
    expect(splitEmoji("Sponsors 💰")).toEqual({ icon: "💰", name: "Sponsors" });
    expect(splitEmoji("Plain")).toEqual({ icon: null, name: "Plain" });
    expect(splitEmoji("🎨")).toEqual({ icon: null, name: "🎨" });

    const g = (await board(p, id)).groups[0].id;
    await p.call("POST", `/api/boards/${id}/items`, { groupId: g, name: "one" });
    await p.call("POST", `/api/boards/${id}/items`, { groupId: g, name: "two" });
    await p.call("POST", `/api/boards/${id}/items`, { groupId: g, name: "top", top: true });
    expect((await board(p, id)).items.map((i) => i.name)).toEqual(["top", "one", "two"]);
    expect((await p.call("GET", "/api/me")).data.prefs.newItemTop).toBe(false);
    await p.call("PATCH", "/api/me", { newItemTop: true });
    expect((await p.call("GET", "/api/me")).data.prefs.newItemTop).toBe(true);
  });

  it("says how long ago in two neighbouring units", () => {
    const now = Date.parse("2026-06-15T12:00:00Z");
    const back = (mins: number) => new Date(now - mins * 60000);
    expect(ago(back(0), now)).toBe("just now");
    expect(ago(back(5), now)).toBe("5 minutes ago");
    expect(ago(back(60 * 5 + 2), now)).toBe("5 hours, 2 minutes ago");
    expect(ago(back(1440 * 3 + 60 * 4 + 9), now)).toBe("3 days, 4 hours ago");
    expect(ago(back(10080 * 2 + 30), now)).toBe("2 weeks ago");
    expect(ago(back(10080 * 2 + 1440), now)).toBe("2 weeks, 1 day ago");
  });

  it("moves a whole folder to another team, board by board", async () => {
    const boss = await person("Fo Boss", "fo@example.test");
    const pal = await person("Pat Pal", "pat@example.test");
    const a = (await boss.call("POST", "/api/workspaces", { name: "From" })).data.id;
    const b = (await boss.call("POST", "/api/workspaces", { name: "To" })).data.id;
    await boss.call("POST", `/api/workspaces/${a}/invites`, { email: "pat@example.test", role: "member" });
    await pal.call("POST", `/api/invites/${(await pal.call("GET", "/api/me")).data.invites[0].id}/accept`);
    const f = (await boss.call("POST", `/api/workspaces/${a}/folders`, { name: "Channel" })).data.id;
    const one = (await boss.call("POST", `/api/workspaces/${a}/boards`, { name: "One", folderId: f })).data.id;
    const two = (await boss.call("POST", `/api/workspaces/${a}/boards`, { name: "Two", folderId: f })).data.id;
    // a private board of someone else's stays behind
    await pal.call("POST", `/api/workspaces/${a}/boards`, { name: "Secret", privacy: "private" });
    const secret = (await pal.call("GET", `/api/workspaces/${a}`)).data.boards.find((x: any) => x.name === "Secret").id;
    await db.query("update boards set folder_id = $2 where id = $1", [secret, f]);

    expect((await pal.call("GET", `/api/folders/${f}/move?to=${b}`)).status).toBe(403);
    const check = (await boss.call("GET", `/api/folders/${f}/move?to=${b}`)).data;
    expect(check.boards.map((x: any) => [x.name, x.leaving.map((l: any) => l.name)])).toEqual([["One", ["Pat Pal"]], ["Two", ["Pat Pal"]]]);
    expect(check.staying).toBe(1);

    const r = await boss.call("POST", `/api/folders/${f}/move`, { to: b, invite: { [one]: [pal.id] } });
    expect(r.data).toMatchObject({ moved: 2, staying: 1, invited: 1 });
    const inB = (await boss.call("GET", `/api/workspaces/${b}`)).data;
    expect(inB.folders.map((x: any) => x.name)).toEqual(["Channel"]);
    expect(inB.boards.map((x: any) => [x.name, x.folder])).toEqual([["One", "Channel"], ["Two", "Channel"]]);
    // the old folder stays for the board that couldn't go
    expect((await boss.call("GET", `/api/workspaces/${a}`)).data.folders.map((x: any) => x.name)).toEqual(["Channel"]);
    expect((await pal.call("GET", "/api/me")).data.invites.map((i: any) => i.workspaceName)).toEqual(["To"]);
    expect(two).toBeTruthy();
  });

  it("lets only the people who manage a board delete it or its groups, and lists who loses access", async () => {
    const owner = await person("Dee Owner", "dee@example.test");
    const mem = await person("Max Member", "max@example.test");
    const guest = await person("Gia Guest", "gia@example.test");
    const w = (await owner.call("POST", "/api/workspaces", { name: "Deleting" })).data.id;
    for (const [q, role] of [[mem, "member"], [guest, "guest"]] as const) {
      await owner.call("POST", `/api/workspaces/${w}/invites`, { email: (await q.call("GET", "/api/me")).data.user.email, role });
      await q.call("POST", `/api/invites/${(await q.call("GET", "/api/me")).data.invites[0].id}/accept`);
    }
    const open = (await owner.call("POST", `/api/workspaces/${w}/boards`, { name: "Shared" })).data.id;
    const g2 = (await owner.call("POST", `/api/boards/${open}/groups`, { name: "Later" })).data.id;
    await owner.call("POST", `/api/boards/${open}/items`, { groupId: g2, name: "Thing" });

    // an open board: the team, but not a guest who was never added
    let who = (await owner.call("GET", `/api/boards/${open}/people`)).data;
    expect(who.people.map((x: any) => x.name)).toEqual(["Dee Owner", "Max Member"]);
    expect(who.itemCount).toBe(1);
    await owner.call("PUT", `/api/boards/${open}/members/${guest.id}`, { role: "viewer" });
    who = (await owner.call("GET", `/api/boards/${open}/people`)).data;
    expect(who.people.map((x: any) => x.name)).toEqual(["Dee Owner", "Gia Guest", "Max Member"]);

    // a member edits items but can't delete the group or the board
    expect((await mem.call("DELETE", `/api/groups/${g2}`)).status).toBe(403);
    expect((await mem.call("DELETE", `/api/boards/${open}`)).status).toBe(403);
    // made a manager by the owner, they can
    await owner.call("PUT", `/api/boards/${open}/members/${mem.id}`, { role: "manager" });
    expect((await mem.call("DELETE", `/api/groups/${g2}`)).status).toBe(200);
    expect((await mem.call("DELETE", `/api/boards/${open}`)).status).toBe(200);
    expect((await owner.call("GET", `/api/boards/${open}`)).status).toBe(404);

    // a private board lists only the people added to it
    const secret = (await mem.call("POST", `/api/workspaces/${w}/boards`, { name: "Secret", privacy: "private" })).data.id;
    expect((await mem.call("GET", `/api/boards/${secret}/people`)).data.people.map((x: any) => x.name)).toEqual(["Max Member"]);
    expect((await owner.call("GET", `/api/boards/${secret}/people`)).status).toBe(404);
  });

  it("tells someone when they are assigned", async () => {
    const p = await person("Ida", "ida@example.com");
    const q = await person("Jo", "jo@example.com");
    const w = (await p.call("POST", "/api/workspaces", { name: "Assign" })).data.id;
    await p.call("POST", `/api/workspaces/${w}/invites`, { email: "jo@example.com" });
    await q.call("POST", `/api/invites/${(await q.call("GET", "/api/me")).data.invites[0].id}/accept`);
    const id = (await p.call("POST", `/api/workspaces/${w}/boards`, { name: "Assign" })).data.id;
    const col = (await p.call("POST", `/api/boards/${id}/columns`, { name: "Owner", type: "person" })).data.id;
    const b = await board(p, id);
    const item = (await p.call("POST", `/api/boards/${id}/items`, { groupId: b.groups[0].id, name: "Edit the cut" })).data.id;
    await p.call("PATCH", `/api/items/${item}`, { values: { [col]: q.id } });
    expect((await q.call("GET", "/api/notifications")).data.notifications[0].body).toBe('You were assigned to "Edit the cut"');
  });
});

describe("pure helpers", () => {
  const col = (id: string, name: string, type: Column["type"], labels?: [string, string][]): Column =>
    ({ id, boardId: "b", name, type, ord: 0, settings: labels ? { labels: labels.map(([i, t]) => ({ id: i, text: t, color: "#000" })) } : {} });

  it("matches only enabled rules for the exact status", () => {
    const rules: Automation[] = [
      { id: "1", boardId: "b", enabled: true, trigger: { type: "status_changed", columnId: "s", labelId: "done" }, actions: [] },
      { id: "2", boardId: "b", enabled: false, trigger: { type: "status_changed", columnId: "s", labelId: "done" }, actions: [] },
      { id: "3", boardId: "b", enabled: true, trigger: { type: "item_created" }, actions: [] },
    ];
    expect(matching(rules, { type: "status_changed", itemId: "i", columnId: "s", labelId: "done" }).map((r) => r.id)).toEqual(["1"]);
    expect(matching(rules, { type: "status_changed", itemId: "i", columnId: "s", labelId: "x" })).toEqual([]);
    expect(matching(rules, { type: "item_created", itemId: "i" }).map((r) => r.id)).toEqual(["3"]);
  });

  it("maps status labels by their text and carries what has no home", () => {
    const from = [col("a", "Status", "status", [["x", "Done"]]), col("b", "Stage", "status", [["y", "Rough"]]), col("c", "Price", "number")];
    const to = [col("d", "status", "status", [["z", "done"]]), col("e", "Stage", "text")];
    expect(mapValues({ a: "x", b: "y", c: 12 }, from, to)).toEqual({ d: "z", e: "Rough", _carried: { Price: "12" } });
  });

  it("describes a rule in plain words", () => {
    const text = describeAutomation(
      { trigger: { type: "status_changed", columnId: "a", labelId: "x" }, actions: [{ type: "move_to_group", groupId: "g" }, { type: "set_date_today", columnId: "c" }] },
      { columns: [col("a", "Status", "status", [["x", "Done"]]), col("c", "Date", "date")], groups: [{ id: "g", boardId: "b", name: "Complete", color: "", ord: 0 }], boards: [], people: [] });
    expect(text).toBe("When Status changes to Done, move the item to Complete, then set Date to today");
  });

  it("moves a board to another team, dropping or inviting the people who aren't on it", async () => {
    const boss = await person("Bo Boss", "bo@example.test");
    const stay = await person("Sam Stays", "sam@example.test");
    const come = await person("Cy Comes", "cy@example.test");
    const a = (await boss.call("POST", "/api/workspaces", { name: "Team A" })).data.id;
    const b = (await boss.call("POST", "/api/workspaces", { name: "Team B" })).data.id;
    for (const q of [stay, come]) {
      await boss.call("POST", `/api/workspaces/${a}/invites`, { email: (await q.call("GET", "/api/me")).data.user.email, role: "member" });
      await q.call("POST", `/api/invites/${(await q.call("GET", "/api/me")).data.invites[0].id}/accept`);
    }
    const id = (await boss.call("POST", `/api/workspaces/${a}/boards`, { name: "Roaming" })).data.id;
    await boss.call("PUT", `/api/boards/${id}/members/${come.id}`, { role: "manager" });
    await boss.call("PUT", `/api/boards/${id}/favourite`, { on: true });

    // someone who isn't on team B can't send a board there; a plain member can't move it at all
    expect((await come.call("GET", `/api/boards/${id}/move?to=${b}`)).status).toBe(404);
    expect((await stay.call("GET", `/api/boards/${id}/move?to=${b}`)).status).toBe(403);
    const check = (await boss.call("GET", `/api/boards/${id}/move?to=${b}`)).data;
    expect(check.leaving.map((x: any) => x.name)).toEqual(["Cy Comes", "Sam Stays"]);
    expect(check.canInvite).toBe(true);

    expect((await boss.call("POST", `/api/boards/${id}/move`, { to: b, invite: [come.id] })).status).toBe(200);
    const inB = (await boss.call("GET", `/api/workspaces/${b}`)).data;
    expect(inB.boards.map((x: any) => x.name)).toEqual(["Roaming"]);
    expect((await boss.call("GET", `/api/workspaces/${a}`)).data.boards).toEqual([]);
    // the star came with it, and shows from either team
    expect((await boss.call("GET", `/api/workspaces/${a}`)).data.favourites.map((x: any) => [x.name, x.workspaceName])).toEqual([["Roaming", "Team B"]]);
    // nobody outside the team gets in until they accept the invite
    expect((await stay.call("GET", `/api/boards/${id}`)).status).toBe(404);
    expect((await come.call("GET", `/api/boards/${id}`)).status).toBe(404);
    const inv = (await come.call("GET", "/api/me")).data.invites;
    expect(inv.map((i: any) => i.workspaceName)).toEqual(["Team B"]);
    expect((await stay.call("GET", "/api/me")).data.invites).toEqual([]);
    await come.call("POST", `/api/invites/${inv[0].id}/accept`);
    expect((await come.call("GET", `/api/boards/${id}`)).data.board.access).toBe("manage");
  });

  it("keeps a history, and only takes back what nothing later builds on", async () => {
    const p = await person("Hana History", "hana@example.test");
    const w = (await p.call("POST", "/api/workspaces", { name: "Historians" })).data.id;
    const b = (await p.call("POST", `/api/workspaces/${w}/boards`, { name: "Log" })).data.id;
    const d: any = await board(p, b);
    const g1 = d.groups[0].id;
    const status = d.columns.find((c: any) => c.type === "status");
    const [l1, l2] = status.settings.labels.map((l: any) => l.id);
    const hist = async () => (await p.call("GET", `/api/workspaces/${w}/history`)).data.entries as any[];
    const itemNow = async (id: string): Promise<any> => (await board(p, b)).items.find((i: any) => i.id === id);

    const g2 = (await p.call("POST", `/api/boards/${b}/groups`, { name: "Later" })).data;
    const add = (await p.call("POST", `/api/boards/${b}/items`, { groupId: g2.id, name: "Thing" })).data;
    const s1 = (await p.call("PATCH", `/api/items/${add.id}`, { values: { [status.id]: l1 } })).data.historyId;
    const s2 = (await p.call("PATCH", `/api/items/${add.id}`, { values: { [status.id]: l2 } })).data.historyId;
    const rn = (await p.call("PATCH", `/api/items/${add.id}`, { name: "Thing two" })).data.historyId;
    expect(s1 && s2 && rn && add.historyId && g2.historyId).toBeTruthy();
    // nothing changed: nothing written down
    expect((await p.call("PATCH", `/api/items/${add.id}`, { name: "Thing two" })).data.historyId).toBeUndefined();

    let h = await hist();
    expect(h.map((e) => e.kind)).toEqual(["item.edit", "item.edit", "item.edit", "item.add", "group.add"]);
    const by = (id: string) => h.find((e) => e.id === id);
    expect(by(s1).blockedBy.id).toBe(s2);          // the second status change builds on the first
    expect(by(rn).blockedBy).toBeNull();           // the rename stands alone
    expect(by(add.historyId).blockedBy).not.toBeNull(); // the item was changed after it was added
    expect(by(g2.historyId).blockedBy.id).toBe(add.historyId); // an item was put in the group

    expect((await p.call("POST", `/api/history/${s1}/undo`)).status).toBe(409);
    // the rename alone can go, out of order
    expect((await p.call("POST", `/api/history/${rn}/undo`)).status).toBe(200);
    expect((await itemNow(add.id)).name).toBe("Thing");
    expect((await itemNow(add.id)).values[status.id]).toBe(l2);
    expect((await p.call("POST", `/api/history/${rn}/redo`)).status).toBe(200);
    expect((await itemNow(add.id)).name).toBe("Thing two");

    // a change the history did not see (a rule, another screen) also stops it
    expect((await p.call("POST", `/api/history/${s2}/undo`)).status).toBe(200);
    expect((await itemNow(add.id)).values[status.id]).toBe(l1);
    expect((await p.call("POST", `/api/history/${s2}/redo`)).status).toBe(200);

    // back to a point: everything from the first status change on, newest first
    const back = (await p.call("POST", `/api/history/${s1}/undo-to`)).data;
    expect(back).toEqual({ done: 3, stopped: null });
    const it = await itemNow(add.id);
    expect(it.name).toBe("Thing");
    expect(it.values[status.id]).toBeUndefined();
    // now the item itself, then the group, can go
    expect((await p.call("POST", `/api/history/${g2.historyId}/undo`)).status).toBe(409);
    expect((await p.call("POST", `/api/history/${add.historyId}/undo`)).status).toBe(200);
    expect(await itemNow(add.id)).toBeUndefined();
    expect((await p.call("POST", `/api/history/${g2.historyId}/undo`)).status).toBe(200);
    expect((await board(p, b)).groups.map((g: any) => g.id)).toEqual([g1]);
    h = await hist();
    expect(h.every((e) => e.undone)).toBe(true);
    // the timer: forward again in one go (oldest first), then back; every team in one list, with the particulars
    const all = (await p.call("GET", "/api/history")).data.entries as any[];
    expect(all.map((e) => e.id)).toEqual(h.map((e) => e.id));
    const up = [...all].reverse().map((e) => e.id);
    expect((await p.call("POST", "/api/history/run", { way: "redo", ids: up })).data).toEqual({ done: 5, stopped: null });
    expect((await itemNow(add.id)).name).toBe("Thing two");
    const one: any = (await p.call("GET", `/api/history/${s1}`)).data;
    expect(one.entry.lines).toEqual([{ what: status.name, from: null, to: status.settings.labels[0].text }]);
    expect(one.entry.workspaceName).toBe("Historians");
    expect(one.before.map((x: any) => x.id)).toEqual([g2.historyId, add.historyId]);
    expect(one.after.map((x: any) => x.id)).toEqual([s2]);
    expect((await p.call("GET", `/api/history?teams=nope`)).data.entries).toEqual([]);
    // out of order, it stops at the first that something still builds on
    const bad = (await p.call("POST", "/api/history/run", { way: "undo", ids: [rn, s1, s2] })).data;
    expect(bad.done).toBe(1);
    expect(bad.stopped).toMatch(/builds on it/);
    expect((await p.call("POST", "/api/history/run", { way: "undo", ids: all.map((e) => e.id) })).data).toEqual({ done: 4, stopped: null });
    // someone else can't touch it
    const other = await person("Otis Other", "otis@example.test");
    expect((await other.call("POST", `/api/history/${rn}/redo`)).status).toBe(404);

    // a person's own order of their teams
    const w2 = (await p.call("POST", "/api/workspaces", { name: "Second" })).data.id;
    await p.call("PUT", "/api/me/teams", { ids: [w2, w] });
    expect((await p.call("GET", "/api/me")).data.workspaces.map((x: any) => x.id)).toEqual([w2, w]);
    // archived items show up for the team's Archive page
    const keep = (await p.call("POST", `/api/boards/${b}/items`, { groupId: g1, name: "Gone" })).data.id;
    await p.call("DELETE", `/api/items/${keep}`);
    expect((await p.call("GET", `/api/workspaces/${w}/archive`)).data.inside).toMatchObject([{ boardId: b, items: 2, groups: 1 }]);
  });

  it("carries files on updates, for the people who can see the board only", async () => {
    const p = await person("Fay Files", "fay@example.test");
    const out = await person("Otto Outside", "otto@example.test");
    const w = (await p.call("POST", "/api/workspaces", { name: "Filers" })).data.id;
    const b = (await p.call("POST", `/api/workspaces/${w}/boards`, { name: "Shots" })).data.id;
    const d = await board(p, b);
    const item = (await p.call("POST", `/api/boards/${b}/items`, { groupId: d.groups[0].id, name: "Poster" })).data.id;
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 255, 1, 2]);
    const send = (mime: string, name: string) => app.request(`/api/items/${item}/files`, { method: "POST", headers: { cookie: p.cookie, "content-type": mime, "x-file-name": encodeURIComponent(name) }, body: bytes });
    const pic = (await (await send("image/png", "poster é.png")).json()) as any;
    const page = (await (await send("text/html", "page.html")).json()) as any;
    expect(pic).toMatchObject({ name: "poster é.png", mime: "image/png", size: 12 });
    expect((await p.call("POST", `/api/items/${item}/updates`, { body: "", fileIds: [pic.id, page.id] })).status).toBe(200);
    expect((await p.call("POST", `/api/items/${item}/updates`, { body: "" })).status).toBe(400);
    const ups = (await p.call("GET", `/api/items/${item}/updates`)).data.updates;
    expect(ups[0].files.map((f: any) => f.name)).toEqual(["poster é.png", "page.html"]);
    const got = await app.request(`/api/files/${pic.id}`, { headers: { cookie: p.cookie } });
    expect(got.headers.get("content-type")).toBe("image/png");
    expect([...new Uint8Array(await got.arrayBuffer())]).toEqual([...bytes]);
    // a web page is never shown as one: it is handed over as a download
    const html = await app.request(`/api/files/${page.id}`, { headers: { cookie: p.cookie } });
    expect(html.headers.get("content-type")).toBe("application/octet-stream");
    expect(html.headers.get("content-disposition")).toMatch(/^attachment/);
    expect((await app.request(`/api/files/${pic.id}`, { headers: { cookie: out.cookie } })).status).toBe(404);

    // the writer can reword an update or take it away; an outsider can do neither
    await p.call("POST", `/api/items/${item}/updates`, { body: "Frist draft" });
    const mine = (await p.call("GET", `/api/items/${item}/updates`)).data.updates[1];
    expect(mine.canChange).toBe(true);
    expect((await out.call("PATCH", `/api/updates/${mine.id}`, { body: "Hacked" })).status).toBe(404);
    expect((await p.call("PATCH", `/api/updates/${mine.id}`, { body: "First draft" })).status).toBe(200);
    const again = (await p.call("GET", `/api/items/${item}/updates`)).data.updates[1];
    expect(again.body).toBe("First draft");
    expect(again.editedAt).toBeTruthy();
    expect((await p.call("DELETE", `/api/updates/${mine.id}`)).status).toBe(200);
    expect((await p.call("GET", `/api/items/${item}/updates`)).data.updates).toHaveLength(1);
    expect((await board(p, b)).items.find((i: any) => i.id === item)!.updateCount).toBe(1);
    expect((await p.call("PATCH", `/api/updates/${mine.id}`, { body: "Back" })).status).toBe(404);
  });

  it("puts columns in order, and moves an item across boards by the mover's choices", async () => {
    const p = await person("Col Mover", "col@example.test");
    const w = (await p.call("POST", "/api/workspaces", { name: "Movers" })).data.id;
    const a = (await p.call("POST", `/api/workspaces/${w}/boards`, { name: "From" })).data.id;
    const z = (await p.call("POST", `/api/workspaces/${w}/boards`, { name: "To" })).data.id;
    const cost = (await p.call("POST", `/api/boards/${a}/columns`, { name: "Cost", type: "number" })).data.id;
    const note = (await p.call("POST", `/api/boards/${a}/columns`, { name: "Note", type: "text" })).data.id;
    const da = await board(p, a);
    expect((await p.call("PUT", `/api/boards/${a}/columns/order`, { ids: [note, cost] })).status).toBe(200);
    expect((await board(p, a)).columns.map((c) => c.name)).toEqual(["Note", "Cost", "Status", "Date", "Created by"]);
    const price = (await p.call("POST", `/api/boards/${z}/columns`, { name: "Price", type: "number" })).data.id;
    const words = (await p.call("POST", `/api/boards/${z}/columns`, { name: "Words", type: "text" })).data.id;
    const item = (await p.call("POST", `/api/boards/${a}/items`, { groupId: da.groups[0].id, name: "Crate" })).data.id;
    const status = da.columns.find((c) => c.type === "status")!;
    await p.call("PATCH", `/api/items/${item}`, { values: { [cost]: 12, [note]: "fragile", [status.id]: status.settings.labels![0].id } });
    expect((await p.call("POST", `/api/items/${item}/move`, { boardId: z, map: { [cost]: price, [note]: "drop", [status.id]: words } })).status).toBe(200);
    const moved = (await board(p, z)).items.find((i) => i.id === item)!;
    expect(moved.values[price]).toBe(12);
    expect(moved.values[words]).toBe(status.settings.labels![0].text);
    expect(JSON.stringify(moved.values)).not.toContain("fragile");
  });

  it("lets only the writer reword an update; an admin's removal leaves a note", async () => {
    const boss = await person("Boss", "boss2@example.test");
    const w = (await boss.call("POST", "/api/workspaces", { name: "Words" })).data.id;
    const b = (await boss.call("POST", `/api/workspaces/${w}/boards`, { name: "Notes" })).data.id;
    const mate = await person("Mate", "mate2@example.test");
    await boss.call("POST", `/api/workspaces/${w}/invites`, { email: "mate2@example.test", role: "member" });
    const inv = (await mate.call("GET", "/api/me")).data.invites[0];
    await mate.call("POST", `/api/invites/${inv.id}/accept`);
    const d = await board(boss, b);
    const item = (await boss.call("POST", `/api/boards/${b}/items`, { groupId: d.groups[0].id, name: "Thing" })).data.id;
    await mate.call("POST", `/api/items/${item}/updates`, { body: "Mate's words" });
    const seen = (await boss.call("GET", `/api/items/${item}/updates`)).data.updates[0];
    expect(seen).toMatchObject({ canEdit: false, canChange: true });
    expect((await boss.call("PATCH", `/api/updates/${seen.id}`, { body: "Boss's words" })).status).toBe(403);
    expect((await boss.call("DELETE", `/api/updates/${seen.id}`)).status).toBe(200);
    const left = (await mate.call("GET", `/api/items/${item}/updates`)).data.updates;
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ removed: true, body: "", canChange: false, userName: "Mate" });
    expect((await board(boss, b)).items[0].updateCount).toBe(0);
  });

  it("moves an item to another board, and stops at three status columns", async () => {
    const p = await person("Mia Mover", "mia@example.test");
    const w = (await p.call("POST", "/api/workspaces", { name: "Movers" })).data.id;
    const a = (await p.call("POST", `/api/workspaces/${w}/boards`, { name: "From" })).data.id;
    const z = (await p.call("POST", `/api/workspaces/${w}/boards`, { name: "To" })).data.id;
    const da = await board(p, a);
    const st = da.columns.find((c) => c.type === "status")!;
    const id = (await p.call("POST", `/api/boards/${a}/items`, { groupId: da.groups[0].id, name: "Crate" })).data.id;
    await p.call("PATCH", `/api/items/${id}`, { values: { [st.id]: st.settings.labels![0].id } });
    expect((await p.call("POST", `/api/items/${id}/move`, { boardId: z })).status).toBe(200);
    expect((await board(p, a)).items.length).toBe(0);
    const dz = await board(p, z);
    const zs = dz.columns.find((c) => c.type === "status")!;
    expect(dz.items.map((i) => [i.name, zs.settings.labels!.find((l) => l.id === i.values[zs.id])?.text])).toEqual([["Crate", st.settings.labels![0].text]]);
    expect((await p.call("POST", `/api/boards/${z}/columns`, { name: "S2", type: "status" })).status).toBe(200);
    expect((await p.call("POST", `/api/boards/${z}/columns`, { name: "S3", type: "status" })).status).toBe(200);
    expect((await p.call("POST", `/api/boards/${z}/columns`, { name: "S4", type: "status" })).status).toBe(400);
  });

  it("keeps folders as things of their own: empty, renamed, ordered, removed without losing boards", async () => {
    const boss = await person("Flo Folder", "flo@example.test");
    const mem = await person("Mo Member", "mo@example.test");
    const w = (await boss.call("POST", "/api/workspaces", { name: "Shelves" })).data.id;
    await boss.call("POST", `/api/workspaces/${w}/invites`, { email: "mo@example.test", role: "member" });
    await mem.call("POST", `/api/invites/${(await mem.call("GET", "/api/me")).data.invites[0].id}/accept`);
    // anyone on the team can make a folder, and make it private: then only the
    // people chosen see it and the boards in it, not even the team's owner
    const secret = (await mem.call("POST", `/api/workspaces/${w}/folders`, { name: "Quiet", privacy: "private" })).data.id;
    const hid = (await mem.call("POST", `/api/workspaces/${w}/boards`, { name: "Hidden", folderId: secret })).data.id;
    const seen = async (p: typeof boss) => { const d = (await p.call("GET", `/api/workspaces/${w}`)).data; return [d.folders.some((f: any) => f.id === secret), d.boards.some((b: any) => b.id === hid)]; };
    expect(await seen(mem)).toEqual([true, true]);
    expect(await seen(boss)).toEqual([false, false]);
    expect((await boss.call("GET", `/api/boards/${hid}`)).status).toBe(404);
    expect((await boss.call("PATCH", `/api/folders/${secret}`, { name: "Mine now" })).status).toBe(404);
    await mem.call("PATCH", `/api/folders/${secret}`, { members: [boss.id] });
    expect(await seen(boss)).toEqual([true, true]);
    expect((await mem.call("GET", `/api/folders/${secret}/members`)).data.members.sort()).toEqual([boss.id, mem.id].sort());
    await mem.call("PATCH", `/api/folders/${secret}`, { members: [] });
    expect(await seen(boss)).toEqual([false, false]);
    await mem.call("PATCH", `/api/folders/${secret}`, { privacy: "open" });
    expect(await seen(boss)).toEqual([true, true]);
    await mem.call("DELETE", `/api/boards/${hid}`);
    await mem.call("DELETE", `/api/folders/${secret}`);
    const f1 = (await boss.call("POST", `/api/workspaces/${w}/folders`, { name: "Alpha" })).data.id;
    const f2 = (await boss.call("POST", `/api/workspaces/${w}/folders`, { name: "Beta" })).data.id;
    const b1 = (await boss.call("POST", `/api/workspaces/${w}/boards`, { name: "One", folderId: f1 })).data.id;
    const b2 = (await boss.call("POST", `/api/workspaces/${w}/boards`, { name: "Two", folderId: f1 })).data.id;
    const look = async () => {
      const d = (await boss.call("GET", `/api/workspaces/${w}`)).data;
      return { folders: d.folders.map((f: any) => f.name), boards: d.boards.map((b: any) => [b.name, b.folder]) };
    };
    // deleting the only board in a folder leaves the folder standing
    await boss.call("DELETE", `/api/boards/${b1}`);
    await boss.call("PUT", `/api/workspaces/${w}/arrange`, { folders: [f2, f1], boards: [{ id: b2, folderId: f2 }] });
    expect(await look()).toEqual({ folders: ["Beta", "Alpha"], boards: [["Two", "Beta"]] });
    await boss.call("PATCH", `/api/folders/${f2}`, { name: "Gamma" });
    expect((await look()).boards).toEqual([["Two", "Gamma"]]);
    await boss.call("DELETE", `/api/folders/${f2}`);
    expect(await look()).toEqual({ folders: ["Alpha"], boards: [["Two", null]] });
    // groups go in the order given
    const d = (await boss.call("GET", `/api/boards/${b2}`)).data;
    const g2 = (await boss.call("POST", `/api/boards/${b2}/groups`, { name: "Second" })).data.id;
    await boss.call("PUT", `/api/boards/${b2}/groups/order`, { ids: [g2, d.groups[0].id] });
    expect((await boss.call("GET", `/api/boards/${b2}`)).data.groups.map((g: any) => g.name)).toEqual(["Second", "To do"]);
  });

  it("gives a team an emoji or a picture for its icon", async () => {
    const p = await person("Ike Icon", "ike@example.test");
    const other = await person("Not Here", "nothere@example.test");
    const w = (await p.call("POST", "/api/workspaces", { name: "Iconic" })).data.id;
    const icon = async () => (await p.call("GET", "/api/me")).data.workspaces.find((x: any) => x.id === w).icon;
    expect(await icon()).toBeNull();
    await p.call("PUT", `/api/workspaces/${w}/icon`, { emoji: "🎬", color: "#e2445c" });
    expect(await icon()).toEqual({ emoji: "🎬", color: "#e2445c", image: null });
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    expect((await p.call("PUT", `/api/workspaces/${w}/icon`, { image: "data:text/html;base64,PGI+" })).status).toBe(400);
    expect((await p.call("PUT", `/api/workspaces/${w}/icon`, { image: `data:image/png;base64,${png}` })).status).toBe(200);
    const now = await icon();
    expect(now.image).toMatch(new RegExp(`^/api/workspaces/${w}/icon\\?v=\\d+$`));
    const cookieCall = await app.request(now.image); // not signed in
    expect(cookieCall.status).toBe(401);
    expect((await other.call("GET", now.image)).status).toBe(404);
    await p.call("PUT", `/api/workspaces/${w}/icon`, {});
    expect(await icon()).toBeNull();
  });

  it("keeps favourites per person, and column widths per board", async () => {
    const a = await person("Fav One", "fav1@example.test");
    const w = (await a.call("POST", "/api/workspaces", { name: "Fav team" })).data.id;
    const b1 = (await a.call("POST", `/api/workspaces/${w}/boards`, { name: "One" })).data.id;
    const b2 = (await a.call("POST", `/api/workspaces/${w}/boards`, { name: "Two" })).data.id;
    await a.call("PUT", `/api/boards/${b2}/favourite`, { on: true });
    await a.call("PUT", `/api/boards/${b1}/favourite`, { on: true });
    let boards = (await a.call("GET", `/api/workspaces/${w}`)).data.boards as any[];
    expect(boards.filter((b) => b.favourite).sort((x, y) => x.favOrd - y.favOrd).map((b) => b.name)).toEqual(["Two", "One"]);
    await a.call("PUT", `/api/workspaces/${w}/favourites`, { boardIds: [b1, b2] });
    await a.call("PUT", `/api/boards/${b2}/favourite`, { on: false });
    boards = (await a.call("GET", `/api/workspaces/${w}`)).data.boards as any[];
    expect(boards.filter((b) => b.favourite).map((b) => b.name)).toEqual(["One"]);

    const d = (await a.call("GET", `/api/boards/${b1}`)).data;
    const col = d.columns[0].id;
    expect((await a.call("PUT", `/api/boards/${b1}/widths`, { name: 410, columns: { [col]: 20 } })).status).toBe(200);
    const d2 = (await a.call("GET", `/api/boards/${b1}`)).data;
    expect(d2.board.nameWidth).toBe(410);
    expect(d2.columns[0].width).toBe(60);
    const it = (await a.call("POST", `/api/boards/${b1}/items`, { name: "Thing", groupId: d.groups[0].id })).data.id;
    await a.call("POST", `/api/items/${it}/updates`, { body: "hello" });
    expect((await a.call("GET", `/api/boards/${b1}`)).data.items[0].updateCount).toBe(1);
  });
});

describe("items that come back", () => {
  it("sends an item away, and brings it back on its day with a new status", async () => {
    const p = await person("Wren", "wren@example.com");
    const w = (await p.call("POST", "/api/workspaces", { name: "Later" })).data.id;
    const id = (await p.call("POST", `/api/workspaces/${w}/boards`, { name: "Chores" })).data.id;
    const away = (await p.call("POST", `/api/boards/${id}/groups`, { name: "Waiting" })).data.id;
    let b = await board(p, id);
    const home = b.groups[0].id;
    const status = b.columns.find((c) => c.type === "status")!;
    const date = b.columns.find((c) => c.type === "date")!;
    const tz = "Pacific/Auckland";
    const today = todayIn(tz);
    const at = (day: string, hour: number) => new Date(new Date(`${day}T00:00:00Z`).getTime() + (hour - 13) * 3600e3); // NZ summer time is UTC+13

    // already sitting in the waiting group before the rule exists, stamped five days ago
    const old = (await p.call("POST", `/api/boards/${id}/items`, { groupId: away, name: "Old one" })).data.id;
    await p.call("PATCH", `/api/items/${old}`, { values: { [status.id]: "stuck", [date.id]: addDays(today, -5) } });

    const bad = await p.call("POST", `/api/boards/${id}/automations`, {
      trigger: { type: "status_changed", columnId: status.id, labelId: "stuck" },
      actions: [{ type: "come_back", days: 0, awayGroupId: away, columnId: status.id, labelId: "doing", backGroupId: null }],
    });
    expect(bad.status).toBe(400);
    const made = await p.call("POST", `/api/boards/${id}/automations`, {
      trigger: { type: "status_changed", columnId: status.id, labelId: "stuck" },
      actions: [{ type: "set_date_today", columnId: date.id }, { type: "come_back", days: 7, awayGroupId: away, columnId: status.id, labelId: "doing", backGroupId: null }],
    });
    expect(made.data.adopted).toBe(1);

    const a = (await p.call("POST", `/api/boards/${id}/items`, { groupId: home, name: "Ring the bank" })).data.id;
    const c = (await p.call("POST", `/api/boards/${id}/items`, { groupId: home, name: "Changed my mind" })).data.id;
    await p.call("PATCH", `/api/items/${a}`, { values: { [status.id]: "stuck" } });
    await p.call("PATCH", `/api/items/${c}`, { values: { [status.id]: "stuck" } });
    b = await board(p, id);
    const find = (x: string) => b.items.find((i) => i.id === x)!;
    expect(find(a).groupId).toBe(away);
    expect(find(a).backOn).toBe(addDays(today, 7));
    expect(find(old).backOn).toBe(addDays(today, 2));
    // someone deals with one by hand in the meantime
    await p.call("PATCH", `/api/items/${c}`, { values: { [status.id]: "done" } });

    await app.tick(at(addDays(today, 2), 8)); // the day has come, but not the hour
    b = await board(p, id);
    expect(find(old).groupId).toBe(away);
    await app.tick(at(addDays(today, 2), 10));
    b = await board(p, id);
    expect(find(old).values[status.id]).toBe("doing");
    expect(find(old).backOn ?? null).toBeNull();
    expect(find(a).groupId).toBe(away); // not its day yet

    await app.tick(at(addDays(today, 7), 10));
    b = await board(p, id);
    expect(find(a).groupId).toBe(home);
    expect(find(a).values[status.id]).toBe("doing");
    expect(find(c).values[status.id]).toBe("done"); // left alone
    expect(find(c).groupId).toBe(away);
    expect(find(c).backOn ?? null).toBeNull();

    const sentence = describeAutomation(b.automations[0], { columns: b.columns, groups: b.groups, boards: [], people: [] });
    expect(sentence).toContain("7 days later, bring it back to the group it came from with Status set to Working on it");
  });

  it("archives an item when its days are up, or returns it without touching its status", async () => {
    const p = await person("Tern", "tern@example.com");
    const w = (await p.call("POST", "/api/workspaces", { name: "Later two" })).data.id;
    const id = (await p.call("POST", `/api/workspaces/${w}/boards`, { name: "Chores" })).data.id;
    const done = (await p.call("POST", `/api/boards/${id}/groups`, { name: "Complete" })).data.id;
    const wait = (await p.call("POST", `/api/boards/${id}/groups`, { name: "Come back to" })).data.id;
    let b = await board(p, id);
    const home = b.groups[0].id;
    const status = b.columns.find((c) => c.type === "status")!;
    const today = todayIn("Pacific/Auckland");
    const later = (n: number) => new Date(new Date(`${addDays(today, n)}T00:00:00Z`).getTime() - 3600e3); // 10 in the morning there

    const r1 = await p.call("POST", `/api/boards/${id}/automations`, {
      trigger: { type: "status_changed", columnId: status.id, labelId: "done" },
      actions: [{ type: "come_back", days: 30, awayGroupId: done, columnId: status.id, labelId: "todo", backGroupId: home, archive: true }],
    });
    expect(r1.status).toBe(200);
    await p.call("POST", `/api/boards/${id}/automations`, {
      trigger: { type: "status_changed", columnId: status.id, labelId: "doing" },
      actions: [{ type: "come_back", days: 13, awayGroupId: wait, columnId: null, labelId: null, backGroupId: home }],
    });
    const a = (await p.call("POST", `/api/boards/${id}/items`, { groupId: home, name: "Finished" })).data.id;
    const c = (await p.call("POST", `/api/boards/${id}/items`, { groupId: home, name: "Parked" })).data.id;
    await p.call("PATCH", `/api/items/${a}`, { values: { [status.id]: "done" } });
    await p.call("PATCH", `/api/items/${c}`, { values: { [status.id]: "doing" } });
    b = await board(p, id);
    expect(b.items.find((i) => i.id === a)!.groupId).toBe(done);
    expect(b.items.find((i) => i.id === c)!.groupId).toBe(wait);

    await app.tick(later(13));
    b = await board(p, id);
    expect(b.items.find((i) => i.id === c)!.groupId).toBe(home);
    expect(b.items.find((i) => i.id === c)!.values[status.id]).toBe("doing");
    expect(b.items.some((i) => i.id === a)).toBe(true);

    await app.tick(later(30));
    b = await board(p, id);
    expect(b.items.some((i) => i.id === a)).toBe(false); // archived, and restorable from the board's archive
    const gone = (await p.call("GET", `/api/boards/${id}/archive`)).data;
    expect(gone.items.some((i: any) => i.id === a)).toBe(true);
    const words = b.automations.map((r) => describeAutomation(r, { columns: b.columns, groups: b.groups, boards: [], people: [] }));
    expect(words[0]).toContain("30 days later, archive it");
    expect(words[1]).toMatch(/13 days later, bring it back to .+$/);
    expect(words[1]).not.toContain("set to");
  });
});
