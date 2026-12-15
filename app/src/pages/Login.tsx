import { useEffect, useRef, useState } from "react";
import { api, LOCAL } from "../api.ts";
import type { Config } from "../App.tsx";
import { Logo } from "../App.tsx";
import { Button, Field, inputCls, Spinner, useAction } from "../ui.tsx";
import { APP_NAME, SUBTITLE } from "../version.ts";
import { sharedAccount, shareSignIn } from "../toolsmithy/Identity.ts";
import { BRANCH } from "../local/branch.ts";

declare global {
  interface Window {
    google?: { accounts: { id: {
      initialize(o: { client_id: string; callback: (r: { credential: string }) => void; auto_select?: boolean; login_hint?: string }): void;
      renderButton(el: HTMLElement, o: Record<string, unknown>): void;
      prompt(): void;
    } } };
  }
}

export function Login({ config, onSignedIn }: { config: Config; onSignedIn: () => Promise<void> }) {
  return (
    <div className="mx-auto flex h-dvh max-w-sm flex-col justify-center gap-6 overflow-y-auto p-6">
      <div className="flex flex-col items-center gap-3 text-center">
        <Logo size={72} />
        <div>
          <h1 className="text-2xl font-bold">{APP_NAME}{BRANCH && <span className="ml-2 rounded-full bg-accent px-2 py-0.5 align-middle text-xs font-semibold uppercase tracking-wide text-white">{BRANCH}</span>}</h1>
          <p className="text-sm text-ink-muted">{SUBTITLE} — tasks, meetings and sponsors for your team</p>
        </div>
      </div>
      {config.googleClientId && <GoogleButton clientId={config.googleClientId} onSignedIn={onSignedIn} />}
      {config.devLogin && <DevLogin onSignedIn={onSignedIn} />}
      {!config.googleClientId && !config.devLogin && (
        <p className="rounded-xl border border-line bg-card p-4 text-sm text-ink-muted">
          Sign-in hasn't been set up on this server yet. Whoever runs it needs to add its Google client ID.
        </p>
      )}
      {BRANCH && <p className="text-center text-xs text-ink-muted">A test version, by invitation. {BRANCH === "alpha" ? "It changes often and may break." : "Nearly ready, still being checked."}</p>}
      <a href={LOCAL ? "https://toolsmithy.app/privacy" : "/privacy"} className="text-center text-xs text-ink-muted underline">What Boulton keeps about you</a>
    </div>
  );
}

/** The plain-words privacy page, open to anyone (Google asks for one before outside accounts may sign in). */
export function Privacy() {
  const h = "mt-5 text-base font-semibold";
  // the Drive version has no server of its own: Tool Smithy's page is the true one
  if (LOCAL && !import.meta.env.DEV) { location.replace("https://toolsmithy.app/privacy"); return null; }
  return (
    <div className="h-dvh overflow-y-auto">
      <div className="mx-auto max-w-xl p-6 text-sm leading-relaxed">
        <div className="mb-4 flex items-center gap-3"><Logo size={40} /><h1 className="text-xl font-bold">{APP_NAME}: privacy</h1></div>
        <p>{APP_NAME} is a private work tool. This copy is run by the team that invited you, on that team's own server. Only people the team has allowed can sign in.</p>
        <h2 className={h}>What is kept about you</h2>
        <ul className="ml-5 list-disc space-y-1">
          <li>From your Google account: your name, your email address and your profile picture. Nothing else is asked for, and {APP_NAME} never sees your password.</li>
          <li>What you put in: boards, items, updates, files you attach, and a record of the changes you make so they can be undone.</li>
          <li>One cookie that keeps you signed in on this device. There are no advertising or tracking cookies.</li>
        </ul>
        <h2 className={h}>Where it is kept and who sees it</h2>
        <p>Everything is stored on the team's own server and in that server's backups. It is shown only to the people in your team who have access to the same boards. It is not sold, not shared with anyone else, and not used for advertising.</p>
        <h2 className={h}>Leaving, or having something removed</h2>
        <p>Ask an owner or admin of your team. They can remove you from the team and remove what is held about you.</p>
        <p className="mt-6"><a href="/" className="underline">Back to {APP_NAME}</a></p>
      </div>
    </div>
  );
}

/** The address inside Google's answer (already checked by the server), for the note the other Tool Smithy apps read. */
function emailIn(credential: string): string {
  try {
    const part = credential.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return String(JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part), (c) => c.charCodeAt(0)))).email ?? "");
  } catch { return ""; }
}

function GoogleButton({ clientId, onSignedIn }: { clientId: string; onSignedIn: () => Promise<void> }) {
  const holder = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const { run, busy } = useAction();

  useEffect(() => {
    const start = () => {
      if (!window.google || !holder.current) return;
      // Already signed in to another Tool Smithy app on this browser: ask Google
      // quietly for that same account, so there is nothing to press (TSMR 5d).
      const hint = sharedAccount();
      window.google.accounts.id.initialize({
        client_id: clientId,
        ...(hint ? { auto_select: true, login_hint: hint } : {}),
        callback: (r) => void run(async () => { await api("POST", "/api/auth/google", { credential: r.credential }); shareSignIn(emailIn(r.credential)); await onSignedIn(); }),
      });
      window.google.accounts.id.renderButton(holder.current, { theme: "outline", size: "large", shape: "pill", text: "continue_with", width: 300 });
      setReady(true);
      if (hint) window.google.accounts.id.prompt();
    };
    if (window.google) return start();
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.async = true;
    s.onload = start;
    document.head.appendChild(s);
  }, [clientId, onSignedIn, run]);

  return (
    <div className="flex min-h-11 flex-col items-center gap-2">
      {(!ready || busy) && <Spinner label={busy ? "Signing you in…" : "Loading Google sign-in…"} />}
      <div ref={holder} className={busy ? "hidden" : ""} />
      <p className="text-center text-xs text-ink-muted">Your Google account is only used to know who you are. Boulton never sees your password.</p>
    </div>
  );
}

function DevLogin({ onSignedIn }: { onSignedIn: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const { run, busy } = useAction();
  return (
    <form className="space-y-3 rounded-xl border border-dashed border-warn bg-card p-4"
      onSubmit={(e) => { e.preventDefault(); void run(async () => { await api("POST", "/api/auth/dev", { name, email }); await onSignedIn(); }); }}>
      <p className="text-xs font-semibold uppercase tracking-wide text-warn">Development sign-in</p>
      <p className="text-xs text-ink-muted">This server is in development mode: type any name and email to sign in as that person. It is switched off on the real server.</p>
      <Field label="Name"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" /></Field>
      <Field label="Email"><input className={inputCls} type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" /></Field>
      <Button type="submit" kind="primary" busy={busy} disabled={!name.trim() || !email.trim()} className="w-full">Sign in</Button>
    </form>
  );
}
