/* Boulton's engine, running inside this browser tab (the Drive build).
   The SAME tested server code (server/src) answers the app's /api calls;
   its database is Postgres-in-the-browser, kept in this browser's own
   storage. There is no server and no network in this file. */
import { noteOpen, refusal } from "./branch.ts";
import { dropPass, takePass } from "./mailbox.ts";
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

// ---------- several tabs, one database ----------
// Any number of tabs may be open. Only ONE at a time runs the database (two at
// once would each write over the other): the tab being used. A tab that is
// looked at or clicked asks for it; the tab that has it finishes what it is
// doing, puts the database away and lets go. A tab that does not answer (the
// phone froze it) has it taken off it, and starts afresh when it wakes.
const ME = Math.random().toString(36).slice(2) + Date.now().toString(36);
const LOCK = `boulton-db:${STORE}`;
const LEADER = keyFor("boulton:leader");
const LOCKS = "locks" in navigator;
const chan = "BroadcastChannel" in window ? new BroadcastChannel(`boulton:tabs:${STORE}`) : null;
let state: "asleep" | "asking" | "leading" | "dead" = "asleep";
let term = 0;                       // which go at leading this is
let letGo: (() => void) | null = null;
let active = 0;                     // pieces of work using the database right now
let idle: (() => void)[] = [];
let waiters: (() => void)[] = [];   // work waiting for this tab to have the database
let lastAck = 0;
let first = true;
const regained = new Set<() => void>();
/** Called when this tab has the database back after another tab had it: what is on screen may be old. */
export const onRegain = (fn: () => void) => { regained.add(fn); };
const never = () => new Promise<never>(() => {});
/** How this tab stands: "live" = it has the database and shows the latest; "away" = another tab has it;
 *  "back" = taking it back and reading everything again. Only a "live" tab may be worked in. */
export type Standing = "live" | "away" | "back";
let standing: Standing = "live";
const watchers = new Set<(s: Standing) => void>();
export const onStanding = (fn: (s: Standing) => void) => { watchers.add(fn); fn(standing); };
function stand(s: Standing): void { if (s !== standing) { standing = s; watchers.forEach((fn) => fn(s)); } }
/** Resolves when no work has been under way for a moment (what was asked for on coming back has been read). */
async function settled(): Promise<void> {
  const until = Date.now() + 10_000;
  let quiet = 0;
  while (quiet < 5 && Date.now() < until && state === "leading") {
    await new Promise((r) => setTimeout(r, 50));
    quiet = active === 0 ? quiet + 1 : 0;
  }
}

let up = false; // the database in this tab is open and ready
/** Another tab took the database while this one could not answer. What this tab holds in memory is out of date and must never be written. */
function die(): void {
  if (state === "dead") return;
  clearInterval(ticker);
  if (up && active === 0) { // nothing under way: just drop it, and ask again when this tab is next used
    pg = null; booting = null; letGo = null; up = false; state = "asleep";
    stand("away");
    return;
  }
  state = "dead";
  location.reload();
}
const mineStill = () => !LOCKS || localStorage.getItem(LEADER) === ME;
function start(): void {
  const again = !first; first = false;
  const who = localStorage.getItem(ACTOR);
  if (again && who !== actor) { state = "dead"; location.reload(); return; } // signed in or out in another tab
  actor = who;
  up = false;
  const mine = (booting = boot());
  void mine.then(() => { if (booting === mine) up = true; }, () => {});
  const go = () => { for (const w of waiters.splice(0)) w(); };
  void booting.then(async () => {
    go();
    if (!again) return;
    regained.forEach((fn) => fn());
    await settled();
    if (state === "leading") stand("live");
  }, () => { go(); stand("live"); });
}
function lead(): void {
  if (state !== "asleep") return;
  if (!LOCKS) { state = "leading"; if (!first) stand("back"); start(); return; }
  state = "asking";
  if (!first) stand("back");
  const began = Date.now(); lastAck = 0;
  const stop = new AbortController();
  let nag: ReturnType<typeof setInterval> | undefined;
  const ask = (o: LockOptions) => {
    let my = 0; // set once this request is given the database
    navigator.locks.request(LOCK, o, () => mine((my = ++term))).catch(() => { if (my && state === "leading" && term === my) die(); });
  };
  const mine = (my: number) => {
    clearInterval(nag);
    localStorage.setItem(LEADER, ME);
    state = "leading";
    start();
    return new Promise<void>((res) => { letGo = res; }).finally(() => { if (my === term) letGo = null; });
  };
  ask({ signal: stop.signal });
  chan?.postMessage({ t: "want", from: ME });
  nag = setInterval(() => {
    if (state !== "asking") { clearInterval(nag); return; }
    chan?.postMessage({ t: "want", from: ME });
    if (Date.now() - Math.max(began, lastAck) > 4000) { // nobody answers: that tab is frozen
      clearInterval(nag); stop.abort();
      ask({ steal: true });
    }
  }, 600);
}
let handing = false;
async function handOver(): Promise<void> {
  if (handing) return;
  handing = true;
  try {
    await booting?.catch(() => {});
    while (active > 0) await new Promise<void>((r) => idle.push(r));
    if (state !== "leading") return;
    if (!mineStill()) { die(); return; }
    state = "asleep"; up = false;
    stand("away");
    clearInterval(ticker);
    await pg?.close().catch(() => {});
    pg = null; booting = null;
    letGo?.();
  } finally { handing = false; }
}
if (chan) chan.onmessage = (e: MessageEvent<{ t: string; from?: string }>) => {
  if (e.data.t === "ack") lastAck = Date.now();
  else if (e.data.t === "want" && state === "leading") {
    if (!mineStill()) { die(); return; }
    chan.postMessage({ t: "ack" }); void handOver();
  }
};
const inUse = () => document.visibilityState === "visible" && (first || document.hasFocus());
const nudge = () => { if (state === "asleep" && document.visibilityState === "visible") lead(); };
document.addEventListener("visibilitychange", nudge);
window.addEventListener("focus", nudge);
window.addEventListener("pointerdown", nudge, true);
window.addEventListener("keydown", nudge, true);
if (inUse()) lead();

/** Resolves once this tab has the database. */
function awake(): Promise<void> {
  if (state === "dead") return never();
  if (state === "leading") {
    if (mineStill()) return Promise.resolve();
    die();
    if ((state as string) === "dead") return never();
  }
  if (state === "asleep" && inUse()) lead();
  return new Promise<void>((r) => waiters.push(r));
}
/** Do a piece of work with the database: waits until this tab has it, and the database is not handed to another tab half-way through. */
export async function busy<T>(fn: () => Promise<T>): Promise<T> {
  await awake();
  active++;
  try { return await fn(); }
  finally { if (--active === 0) for (const r of idle.splice(0)) r(); }
}

let again = false;
async function boot(from?: Blob): Promise<Engine> {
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
  ticker = setInterval(() => void busy(() => app.tick()).catch((e: unknown) => console.error("tick", e)), 60_000);
  void busy(() => app.tick()).catch(() => {});
  return { db, app };
}
export const engine = async (): Promise<Engine> => { await awake(); return booting!; };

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
export function localFetch(path: string, init: RequestInit = {}): Promise<Response> { return busy(() => answer(path, init)); }
async function answer(path: string, init: RequestInit): Promise<Response> {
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
    if (b.credential) void takePass(b.credential); // lets teams reach this person without a link (mailbox.ts)
  }
  if (route === "/api/auth/logout") { actor = null; localStorage.removeItem(ACTOR); dropPass(); }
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
