/* ToolSmithy shared sign-in note — KIT FILE, identical in every app.
   Source of truth: `ToolSmithy Master Reference\kit\Identity.ts`.
   Never edit the copy inside an app; change it in the master kit and
   run `python sync-kit.py` there (TSMR §5d).

   Every Tool Smithy WEB app lives on toolsmithy.app or one of its
   sub-addresses. They share one small cookie there that says which
   Google account is signed in. It holds the email address and nothing
   else: no password, no token, nothing that lets anyone in. Each app
   still asks Google itself to confirm who you are; the note only
   tells it which account to ask about, so you are not asked again.

     an address   that account is signed in to Tool Smithy
     "-"          the person signed out (every app follows)
     nothing      never signed in on this browser

   Desktop apps and pages on other addresses (localhost, a self-hosted
   copy) cannot share it; for them these functions quietly do nothing. */

const NAME = "toolsmithy_account";
const HOME = "toolsmithy.app";

/** true on toolsmithy.app and its sub-addresses */
export function onToolSmithy(): boolean {
  const h = typeof location === "undefined" ? "" : location.hostname;
  return h === HOME || h.endsWith("." + HOME);
}

function raw(): string | null {
  if (typeof document === "undefined") return null;
  const m = document.cookie.match(
    new RegExp("(?:^|; )" + NAME + "=([^;]*)"));
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return null; }
}

/** The address signed in to Tool Smithy on this browser, if any. */
export function sharedAccount(): string | null {
  const v = raw();
  return v && v !== "-" && v.includes("@") ? v : null;
}

/** true when the person signed out of Tool Smithy in another app */
export function sharedSignedOut(): boolean {
  return raw() === "-";
}

function write(value: string) {
  if (!onToolSmithy()) return;
  document.cookie = `${NAME}=${encodeURIComponent(value)}; ` +
    `domain=.${HOME}; path=/; max-age=31536000; secure; samesite=lax`;
}

/** Call when someone signs in to this app. */
export function shareSignIn(email: string) {
  if (email && sharedAccount() !== email) write(email);
}

/** Call when someone signs out of this app. */
export function shareSignOut() {
  write("-");
}
