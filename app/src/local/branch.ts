/* Test versions. The alpha and beta addresses are by invitation: the
   Tool Smithy site keeps the list of testers, and this asks it at
   sign-in. Which version this is comes from the address, so the very
   same files can be promoted from alpha to beta. */
const SITE = "https://toolsmithy.app";
const env = import.meta.env as Record<string, string | boolean | undefined>;
const host = location.hostname;

export type Branch = "alpha" | "beta";
export const BRANCH: Branch | null =
  host.startsWith("boulton-alpha.") ? "alpha" : host.startsWith("boulton-beta.") ? "beta"
  : env.VITE_BOULTON_BRANCH === "alpha" || env.VITE_BOULTON_BRANCH === "beta" ? env.VITE_BOULTON_BRANCH : null;

/** Why this Google sign-in may not use this test version, or null when it may. */
export async function refusal(credential: string): Promise<string | null> {
  if (!BRANCH) return null;
  let r: { branch?: string; admin?: boolean; invite?: string | null };
  try {
    const res = await fetch(`${SITE}/api/hello`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ credential }),
    });
    if (!res.ok) throw new Error(String(res.status));
    r = await res.json() as typeof r;
  } catch { return "Couldn't check your invitation just now. Check your connection and try again."; }
  const ok = r.admin || r.branch === "alpha" || (BRANCH === "beta" && r.branch === "beta");
  if (!ok && r.invite) return "Your invitation to test is waiting. Open toolsmithy.app, sign in, accept it under the bell, then come back here.";
  return ok ? null : `This is the ${BRANCH} test version of Boulton, and it is by invitation. Ask Tool Smithy to add this Google account as ${BRANCH === "alpha" ? "an alpha" : "a beta"} tester.`;
}

/** One more open: an anonymous count for everyone, and for invited testers their own usage page (the site ignores anyone else). */
export function noteOpen(credential: string): void {
  if (!host.endsWith("toolsmithy.app")) return;
  const post = (path: string, body: unknown) => void fetch(SITE + path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }).catch(() => {});
  post("/api/count", { kind: "open:boulton" });
  post("/api/use", { credential, app: "boulton", what: `signin:${BRANCH ?? "public"}` });
}
