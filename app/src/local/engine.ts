/* Boulton's engine, running inside this browser tab (the Drive build).
   The SAME tested server code (server/src) answers the app's /api calls;
   its database is Postgres-in-the-browser, kept in this browser's own
   storage. There is no server and no network in this file. */
import { noteOpen, refusal } from "./branch.ts";
import { PGlite } from "../../../server/node_modules/@electric-sql/pglite/dist/index.js";
import { createApp, listen, publish } from "../../../server/src/app.ts";
import { migrate, wrapPglite, type Db } from "../../../server/src/db.ts";

// development only: a second "browser" in another tab (sessionStorage is per tab),
// so two people can be tried side by side on one computer
export const PROFILE = (import.meta.env.DEV && sessionStorage.getItem("boulton:profile")) || "";
export const keyFor = (k: string) => (PROFILE ? `${k}:${PROFILE}` : k);
const ACTOR = keyFor("boulton:local:actor");
const STORE = PROFILE ? `boulton-${PROFILE}` : "boulton";
const env = import.meta.env as Record<string, string | boolean | undefined>;
const CLIENT_ID = (env.VITE_TS_GOOGLE_CLIENT_ID as string | undefined) || null;

type Engine = { db: Db; app: ReturnType<typeof createApp> };
let actor: string | null = localStorage.getItem(ACTOR);
let booting: Promise<Engine> | null = null;

/** What Google's signed answer says. It came straight from Google to this
 *  browser, and the only data it opens is this person's own. */
function readGoogle(credential: string) {
  const part = credential.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
  const p = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part), (c) => c.charCodeAt(0)))) as
    { sub: string; email: string; name?: string; picture?: string; aud: string; exp: number; email_verified?: boolean };
  if (p.aud !== CLIENT_ID || p.exp * 1000 < Date.now() || !p.email) throw new Error("not a sign-in for this app");
  return { sub: p.sub, email: p.email, name: p.name ?? p.email, picture: p.picture };
}

let pg: PGlite | null = null;
let ticker: ReturnType<typeof setInterval> | undefined;

let holding = false;
/** Only ONE tab may run the database: two at once would each write over the other. Resolves once this tab holds it. */
async function onlyTab(): Promise<void> {
  if (holding || !("locks" in navigator)) return;
  const name = `boulton-db:${STORE}`;
  const got = await new Promise<boolean>((res) => {
    void navigator.locks.request(name, { ifAvailable: true }, (lock) => {
      res(!!lock);
      return lock ? new Promise<void>(() => {}) : undefined; // held until this tab closes
    });
  });
  if (got) { holding = true; return; }
  document.body.innerHTML = `<div style="min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;background:#16181d;color:#eceef2;text-align:center;padding:1.5rem"><div style="max-width:24rem"><h1 style="font-size:1.3rem;margin:0 0 .5rem">Boulton is open in another tab</h1><p style="color:#a4a9b6;margin:0">Carry on there. This tab takes over by itself when the other one is closed.</p></div></div>`;
  await navigator.locks.request(name, async () => { location.reload(); await new Promise<void>(() => {}); });
}

let again = false;
async function boot(from?: Blob): Promise<Engine> {
  await onlyTab();
  pg = new PGlite(`idb://${STORE}`, from ? { loadDataDir: from } : {});
  await pg.waitReady;
  const db = wrapPglite(pg as never);
  // all or nothing: a tab closed half-way through must not leave a half-made database
  try {
    await pg.exec("begin");
    await migrate(db);
    await pg.exec("commit");
  } catch (e) {
    await pg.exec("rollback").catch(() => {});
    const people = await pg.query<{ n: number }>("select count(*)::int n from users").then((r) => r.rows[0]?.n ?? 0).catch(() => 0);
    if (from || people || again) throw e;
    // a half-made database from an interrupted first start, holding nobody: begin again
    again = true;
    await pg.close().catch(() => {});
    await new Promise<void>((done) => {
      const r = indexedDB.deleteDatabase(`/pglite/${STORE}`);
      r.onsuccess = () => done(); r.onerror = () => done(); r.onblocked = () => done();
    });
    return boot();
  }
  const app = createApp(db, {
    devLogin: !!env.DEV, googleClientId: CLIENT_ID, secureCookies: false,
    verifyGoogle: async (c: string) => readGoogle(c),
    whoIs: () => actor,
  });
  // timed rules ("bring it back in 7 days") run while the app is open
  clearInterval(ticker);
  ticker = setInterval(() => void app.tick().catch((e: unknown) => console.error("tick", e)), 60_000);
  void app.tick().catch(() => {});
  return { db, app };
}
export const engine = () => (booting ??= boot());

/** Everything this browser holds, as one file (what gets saved to Drive). */
export async function takeCopy(): Promise<Blob> {
  await engine();
  return (await pg!.dumpDataDir("gzip")) as Blob;
}

/** Replace what this browser holds with a saved copy (a Drive save, or the
 *  server's data on the day of the move). Whoever was signed in is signed out. */
export async function useCopy(copy: Blob): Promise<void> {
  if (booting) { await booting.catch(() => {}); await pg?.close().catch(() => {}); }
  await new Promise<void>((done, fail) => {
    const r = indexedDB.deleteDatabase(`/pglite/${STORE}`);
    r.onsuccess = () => done(); r.onerror = () => fail(r.error); r.onblocked = () => done();
  });
  actor = null; localStorage.removeItem(ACTOR);
  // the engine tells a packed copy from a plain one by its name: go by the bytes instead
  const head = new Uint8Array(await copy.slice(0, 2).arrayBuffer());
  const packed = head[0] === 0x1f && head[1] === 0x8b;
  booting = boot(new File([copy], packed ? "copy.tar.gz" : "copy.tar", { type: packed ? "application/x-gzip" : "application/x-tar" }));
  await booting;
}

/** Empty this browser's copy and start the page again (the teams stay in Google Drive). */
export async function wipe(): Promise<void> {
  if (booting) { await booting.catch(() => {}); await pg?.close().catch(() => {}); }
  await new Promise<void>((done) => {
    const r = indexedDB.deleteDatabase(`/pglite/${STORE}`);
    r.onsuccess = () => done(); r.onerror = () => done(); r.onblocked = () => done();
  });
  actor = null; localStorage.removeItem(ACTOR);
  location.href = "/";
}

/** Answer one of the app's /api calls from the engine in this tab. */
export async function localFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const { db, app } = await engine();
  const route = path.split("?")[0];
  if (route === "/api/auth/google") {
    // a test version: only people on the testers list may come in (refusal is null on the public address)
    const cred = String((JSON.parse(String(init.body ?? "{}")) as { credential?: string }).credential ?? "");
    const no = await refusal(cred);
    if (no) return new Response(JSON.stringify({ error: no }), { status: 403, headers: { "content-type": "application/json" } });
    noteOpen(cred);
  }
  const res = await app.fetch(new Request("http://boulton.local" + path, init));
  if (res.ok && (route === "/api/auth/google" || route === "/api/auth/dev")) {
    // sessions and cookies mean nothing in here: remember who signed in instead
    const b = JSON.parse(String(init.body ?? "{}")) as { email?: string; credential?: string };
    const email = (b.credential ? readGoogle(b.credential).email : b.email ?? "").trim().toLowerCase();
    actor = (await db.query<{ id: string }>("select id from users where email = $1", [email]))[0]?.id ?? null;
    if (actor) localStorage.setItem(ACTOR, actor); else localStorage.removeItem(ACTOR);
    await db.query("delete from sessions");
  }
  if (route === "/api/auth/logout") { actor = null; localStorage.removeItem(ACTOR); }
  return res;
}

/** The database itself, for the Drive sync (src/local/sync.ts). */
export async function rawDb(): Promise<PGlite> { await engine(); return pg!; }
export const getActor = () => actor;
export function setActor(id: string | null) {
  actor = id;
  if (id) localStorage.setItem(ACTOR, id); else localStorage.removeItem(ACTOR);
}

export { listen, publish };
