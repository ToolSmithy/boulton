// Starts the server. Settings come from environment variables:
//   PORT               (default 8787)
//   DATABASE_URL       a Postgres connection string; without it the server
//                      keeps its data in a local folder (PGLITE_DIR)
//   GOOGLE_CLIENT_ID   the "Web application" OAuth client used for sign-in
//   BOULTON_DEV_LOGIN  "1" allows name+email sign-in — development only
//   BOULTON_INSECURE_COOKIES "1" when not served over https (local dev)
//   BOULTON_ALLOWED_EMAILS  comma-separated addresses and/or "@domain" entries; when set, only these may sign in
//   BOULTON_STATIC_DIR  folder holding the built web app, served alongside the API
//   RESEND_API_KEY      key of the mail-sending service; without it no email is sent
//   BOULTON_MAIL_FROM   the address invites are sent from, e.g. "Boulton <noreply@example.com>"
//   BOULTON_PUBLIC_URL  where people open the app, for links in emails

import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import { serve } from "@hono/node-server";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { createApp, type GoogleProfile } from "./app.ts";
import { migrate, openPglite, openPostgres } from "./db.ts";

const port = Number(process.env.PORT ?? 8787);
const devLogin = process.env.BOULTON_DEV_LOGIN === "1";
const googleClientId = process.env.GOOGLE_CLIENT_ID || null;

let db;
if (process.env.DATABASE_URL) {
  db = await openPostgres(process.env.DATABASE_URL);
} else {
  const dir = process.env.PGLITE_DIR ?? join(process.env.LOCALAPPDATA ?? ".", "boulton-dev", "pgdata");
  mkdirSync(dir, { recursive: true });
  db = await openPglite(dir);
}
await migrate(db);

const jwks = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));
async function verifyGoogle(credential: string): Promise<GoogleProfile> {
  const { payload } = await jwtVerify(credential, jwks, {
    issuer: ["https://accounts.google.com", "accounts.google.com"],
    audience: googleClientId!,
  });
  if (!payload.sub || typeof payload.email !== "string" || payload.email_verified !== true) throw new Error("unverified");
  return { sub: payload.sub, email: payload.email, name: String(payload.name ?? payload.email), picture: payload.picture as string | undefined };
}

const mailKey = process.env.RESEND_API_KEY, mailFrom = process.env.BOULTON_MAIL_FROM;
async function sendMail(m: { to: string; subject: string; text: string; html: string }) {
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${mailKey}`, "content-type": "application/json" },
    body: JSON.stringify({ from: mailFrom, to: [m.to], subject: m.subject, text: m.text, html: m.html }),
  });
  if (!r.ok) throw new Error(`mail service answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
}

const app = createApp(db, {
  sendMail: mailKey && mailFrom ? sendMail : undefined,
  publicUrl: (process.env.BOULTON_PUBLIC_URL ?? "").replace(/\/+$/, "") || null,
  devLogin,
  googleClientId,
  verifyGoogle: googleClientId ? verifyGoogle : undefined,
  secureCookies: process.env.BOULTON_INSECURE_COOKIES !== "1",
  allowedEmails: (process.env.BOULTON_ALLOWED_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean),
});

// The built web app: real files are served as they are, every other path gets
// index.html so the app's own router can take it from there.
const staticDir = process.env.BOULTON_STATIC_DIR;
if (staticDir) {
  const TYPES: Record<string, string> = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json",
    ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8",
  };
  app.get("*", (c) => {
    const rel = normalize(decodeURIComponent(c.req.path)).replace(/^([/\\])+/, "");
    let file = join(staticDir, rel);
    if (rel.split(sep).includes("..") || !existsSync(file) || !statSync(file).isFile()) file = join(staticDir, "index.html");
    const hashed = file.includes(`${sep}assets${sep}`);
    return c.body(readFileSync(file), 200, {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      "cache-control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
    });
  });
}

// items a rule sent away come back on their day; looked at once a minute
const tick = () => void app.tick().catch((e) => console.error("tick", e));
setTimeout(tick, 5000);
setInterval(tick, 60000);

serve({ fetch: app.fetch, port }, () => {
  console.log(`Boulton server listening on http://localhost:${port}${devLogin ? "  (development sign-in ON)" : ""}`);
});
