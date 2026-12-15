// PROOF ONLY (not part of the app yet): boots Boulton's server engine inside
// the browser on an in-memory database and talks to it without any network.
import { PGlite } from "../../../server/node_modules/@electric-sql/pglite/dist/index.js";
import { createApp } from "../../../server/src/app.ts";
import { migrate, type Db } from "../../../server/src/db.ts";

const snake = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

export async function spike() {
  const t0 = performance.now();
  const pg = new PGlite();
  await pg.waitReady;
  const db: Db = {
    async query<T>(sql: string, params: unknown[] = []) {
      const res = await pg.query(sql, params as never[]);
      return (res.rows as Record<string, unknown>[]).map((r) => {
        const o: Record<string, unknown> = {};
        for (const k of Object.keys(r)) o[snake(k)] = r[k] instanceof Date ? (r[k] as Date).toISOString() : r[k];
        return o as T;
      });
    },
    close: () => pg.close(),
  };
  await migrate(db);
  const t1 = performance.now();
  let actor: string | null = null;
  const app = createApp(db, { devLogin: true, googleClientId: null, secureCookies: false, whoIs: () => actor });
  let cookie = "";
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.fetch(new Request("http://boulton.local" + path, {
      method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const login = await call("POST", "/api/auth/dev", { name: "Sam Sample", email: "sam@example.com" });
  // a browser hides Set-Cookie from page code, so read the new session straight from the database
  actor = (await db.query<{ id: string }>("select id from users limit 1"))[0].id;
  const seed = await call("POST", "/api/dev/seed");
  const me = await call("GET", "/api/me") as { status: number; body: { workspaces: { id: string; name: string }[] } };
  if (!me.body?.workspaces?.length) return { bootMs: Math.round(t1 - t0), login, seed, me, cookie };
  const ws = me.body.workspaces[0];
  const detail = await call("GET", `/api/workspaces/${ws.id}`) as { status: number; body: { boards: { id: string; name: string }[] } };
  const board = await call("GET", `/api/boards/${detail.body.boards[0].id}`) as { status: number; body: { items?: unknown[]; groups?: unknown[] } };
  return {
    bootMs: Math.round(t1 - t0), totalMs: Math.round(performance.now() - t0),
    login: login.status, seed: seed.status, team: ws.name,
    boards: detail.body.boards.map((b) => b.name),
    firstBoard: { status: board.status, keys: Object.keys(board.body ?? {}), items: board.body?.items?.length },
  };
}
