/* The teams mailbox on the Tool Smithy site: how one person's Boulton tells
   another's where to look in Google Drive, so that joining a team needs no
   choosing of files. It carries team ids, addresses and file ids, and never
   a board, an item or a word anyone wrote.

   Everything here is "if it can": with no mailbox (offline, another host,
   a sign-in from before it existed) Boulton falls back to the team link and
   Google's file window. */
import { keyFor } from "./engine.ts";

const SITE = "https://toolsmithy.app";
const KEY_ = () => keyFor("boulton:mail:pass"); // read late: the engine and this file load each other

export type MailTeam = { team: string; name: string; owner: string; file: string | null };

async function call<T>(what: string, body: Record<string, unknown>): Promise<T> {
  const r = await fetch(`${SITE}/api/teams/${what}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  if (r.status === 401) localStorage.removeItem(KEY_()); // the pass ran out: the next sign-in brings a new one
  if (!r.ok) throw new Error(`mailbox ${what}: ${r.status}`);
  return (await r.json()) as T;
}
const pass = () => localStorage.getItem(KEY_());

/** May this browser speak to the mailbox as the signed-in person? */
export const hasPass = () => !!pass();
/** At sign-in: swap Google's one-hour answer for a pass that lasts. */
export function takePass(credential: string): Promise<void> {
  if (!location.hostname.endsWith("toolsmithy.app")) return Promise.resolve();
  return (asking = (async () => {
    try { localStorage.setItem(KEY_(), (await call<{ pass: string }>("pass", { credential })).pass); }
    catch (e) { console.warn("mailbox: no pass", e); }
  })());
}
let asking: Promise<void> | null = null;
/** Done once a pass asked for at sign-in has arrived (or failed). */
export const settled = () => asking ?? Promise.resolve();
export const dropPass = () => localStorage.removeItem(KEY_());

/** The keeper of a team: these people may join it. */
export const add = (team: string, name: string, emails: string[]) => call<{ ok: true }>("add", { pass: pass(), team, name, emails });
/** The teams this person has been added to. */
export const mine = async () => (await call<{ teams: MailTeam[] }>("mine", { pass: pass() })).teams;
/** "My changes for this team are in this file of mine." */
export const file = (team: string, id: string) => call<{ ok: true }>("file", { pass: pass(), team, file: id });
/** Where each person who has joined keeps their changes. */
export const files = async (team: string) => (await call<{ people: { email: string; file: string }[] }>("files", { team })).people;
