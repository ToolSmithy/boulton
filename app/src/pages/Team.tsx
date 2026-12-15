import { lazy, Suspense, useState } from "react";
import { Crown, Mail, X } from "lucide-react";
import type { Role, User } from "@shared";
import { api, navigate } from "../api.ts";
import type { WsDetail } from "../App.tsx";
import { Avatar, Button, ConfirmButton, cx, Field, inputCls, Spinner, TeamIcon, useAction } from "../ui.tsx";
import { TeamIconEditor } from "./TeamIconEditor.tsx";

const ROLE_HELP: Record<Role, string> = {
  owner: "Runs the team: everything an admin can do, plus choosing the owners.",
  admin: "Invites and removes people, and manages every board the whole team can see.",
  member: "Sees the team's boards, edits items and creates boards.",
  guest: "Sees only the boards they have been added to.",
};

// Drive build only: the team's Google Drive card (src/local)
const DriveCard = import.meta.env.VITE_BOULTON_DRIVE ? lazy(() => import("../local/DriveTeam.tsx").then((m) => ({ default: m.DriveCard }))) : null;

export function TeamPage({ ws, me, reloadWs, reloadMe }: { ws: WsDetail | null; me: User; reloadWs: () => Promise<void>; reloadMe: () => Promise<void> }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("member");
  const { run, busy } = useAction();
  if (!ws) return <Spinner label="Loading the team…" className="py-16" />;

  const w = ws.workspace;
  const canAdmin = w.role === "owner" || w.role === "admin";
  const roles: Role[] = w.role === "owner" ? ["owner", "admin", "member", "guest"] : ["admin", "member", "guest"];
  const act = (fn: () => Promise<unknown>) => run(async () => { await fn(); await reloadWs(); });

  return (
    <div className="mx-auto max-w-2xl space-y-6 p-3 md:p-6">
      {/* in order: the team's name, its icon, inviting, the people, importing */}
      {DriveCard && <Suspense fallback={null}><DriveCard wsId={ws.workspace.id} canAdmin={ws.workspace.role === "owner" || ws.workspace.role === "admin"} /></Suspense>}
      {canAdmin
        ? <RenameTeam key={w.id} id={w.id} name={w.name} onDone={async () => { await reloadMe(); await reloadWs(); }} />
        : <h1 className="flex items-center gap-2.5 text-lg font-bold"><TeamIcon team={w} size={32} /><span className="min-w-0 truncate">{w.name}</span></h1>}
      {canAdmin && <TeamIconEditor team={w} onDone={async () => { await reloadMe(); await reloadWs(); }} />}

      {canAdmin && (
        <section className="rounded-xl border border-line bg-card p-4">
          <h2 className="mb-1 font-semibold">Invite someone</h2>
          <p className="mb-3 text-sm text-ink-muted">Type the email of their Google account. The invite appears when they sign in with that account — it won't work for anyone else.</p>
          <form className="space-y-3"
            onSubmit={(e) => { e.preventDefault(); void act(async () => { await api("POST", `/api/workspaces/${w.id}/invites`, { email, role }); setEmail(""); }); }}>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input className={inputCls} type="email" placeholder="name@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
              <select className={`${inputCls} sm:w-36`} value={role} onChange={(e) => setRole(e.target.value as Role)}>
                {roles.map((r) => <option key={r} value={r}>{r[0].toUpperCase() + r.slice(1)}</option>)}
              </select>
              <Button type="submit" kind="primary" busy={busy} disabled={!email.trim()}>Invite</Button>
            </div>
            <p className="text-xs text-ink-muted"><b className="capitalize">{role}:</b> {ROLE_HELP[role]}</p>
          </form>
          {ws.invites.length > 0 && (
            <div className="mt-4 space-y-1.5 border-t border-line pt-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Waiting to join</p>
              {ws.invites.map((i) => (
                <div key={i.id} className="flex items-center gap-2 text-sm">
                  <Mail size={15} className="shrink-0 text-ink-muted" />
                  <span className="min-w-0 flex-1 truncate">{i.email}</span>
                  <span className="text-xs capitalize text-ink-muted">{i.role}</span>
                  <button aria-label={`Cancel invite for ${i.email}`} className="grid size-8 place-items-center rounded-full hover:bg-line/50"
                    onClick={() => act(() => api("DELETE", `/api/workspaces/${w.id}/invites/${i.id}`))}><X size={15} /></button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      <section className="rounded-xl border border-line bg-card">
        <h2 className="border-b border-line px-4 py-3 font-semibold">People ({ws.members.length})</h2>
        <p className="border-b border-line px-4 py-2 text-xs text-ink-muted"><Crown size={12} className="mr-1 inline fill-current text-accent" />Team admins invite and remove people, keep the folders, and are admins of every board the whole team can see. More admins can be chosen on each board, in its Sharing settings.</p>
        {ws.members.map((m) => {
          const lockedOwner = m.role === "owner" && w.role !== "owner";
          return (
            <div key={m.id} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 last:border-0">
              <Avatar name={m.name} picture={m.picture} size={36} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{m.name}{m.id === me.id && <span className="text-ink-muted"> (you)</span>}</span>
                <span className="block truncate text-xs text-ink-muted">{m.email}{m.pending && " · hasn't signed in yet"}</span>
              </span>
              {canAdmin && m.pending && m.id !== me.id && (
                <Button onClick={() => {
                  const email = window.prompt(`Which Google account will ${m.name} sign in with?\n\nEverything assigned to or written by them stays with that account.`, m.email);
                  if (email && email.trim()) void act(() => api("POST", `/api/workspaces/${w.id}/members/${m.id}/account`, { email: email.trim() }));
                }}>Change account</Button>
              )}
              {(() => {
                // the crown: the team's admins. An owner always is one.
                const admin = m.role === "owner" || m.role === "admin";
                const can = canAdmin && m.role !== "owner";
                return (
                  <button type="button" disabled={!can || busy} aria-pressed={admin}
                    onClick={() => act(() => api("PATCH", `/api/workspaces/${w.id}/members/${m.id}`, { role: admin ? "member" : "admin" }))}
                    aria-label={m.role === "owner" ? `${m.name} owns the team` : admin ? `Stop ${m.name} being a team admin` : `Make ${m.name} a team admin`}
                    title={m.role === "owner" ? "Owner: always an admin" : admin ? "Team admin (click to remove)" : "Make a team admin"}
                    className={cx("grid size-9 shrink-0 place-items-center rounded-full", admin ? "text-accent" : "text-ink-muted", can ? "hover:bg-line/50" : "cursor-default")}>
                    <Crown size={18} className={admin ? "fill-current" : undefined} />
                  </button>
                );
              })()}
              {canAdmin && !lockedOwner ? (
                <select className={`${inputCls} !w-28`} value={m.role} aria-label={`Role for ${m.name}`}
                  onChange={(e) => act(() => api("PATCH", `/api/workspaces/${w.id}/members/${m.id}`, { role: e.target.value }))}>
                  {(m.role === "owner" ? ["owner", ...roles.filter((r) => r !== "owner")] : roles).map((r) => <option key={r} value={r}>{r[0].toUpperCase() + r.slice(1)}</option>)}
                </select>
              ) : <span className="text-sm capitalize text-ink-muted">{m.role}</span>}
              {(m.id === me.id || (canAdmin && !lockedOwner)) && (
                <ConfirmButton busy={busy} confirm={m.id === me.id ? "Yes, leave" : "Yes, remove"}
                  onConfirm={() => run(async () => { await api("DELETE", `/api/workspaces/${w.id}/members/${m.id}`); await reloadMe(); await reloadWs(); })}>
                  {m.id === me.id ? "Leave" : "Remove"}
                </ConfirmButton>
              )}
            </div>
          );
        })}
      </section>

      {canAdmin && (
        <section className="rounded-xl border border-line bg-card p-4">
          <h2 className="mb-1 font-semibold">Moving from monday.com?</h2>
          <p className="mb-3 text-sm text-ink-muted">Bring your boards across with their groups, columns, items, updates and people. You paste your own monday token; it is used for that import only and never stored.</p>
          <Button onClick={() => navigate("/import")}>Bring boards over from monday.com</Button>
        </section>
      )}
    </div>
  );
}

function RenameTeam({ id, name, onDone }: { id: string; name: string; onDone: () => Promise<void> }) {
  const [value, setValue] = useState(name);
  const { run, busy } = useAction();
  return (
    <form className="rounded-xl border border-line bg-card p-4"
      onSubmit={(e) => { e.preventDefault(); void run(async () => { await api("PATCH", `/api/workspaces/${id}`, { name: value }); await onDone(); }); }}>
      <Field label="Team name">
        <div className="flex gap-2">
          <input className={inputCls} value={value} onChange={(e) => setValue(e.target.value)} />
          <Button type="submit" busy={busy} disabled={!value.trim() || value === name}>Rename</Button>
        </div>
      </Field>
    </form>
  );
}
