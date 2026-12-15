import { useEffect, useState } from "react";
import type { Invite, Notification } from "@shared";
import { api, navigate } from "../api.ts";
import { Ago, Button, cx, Spinner, useAction } from "../ui.tsx";


/** Open invites to teams: pinned above everything else until answered. */
export function InviteCards({ invites, reloadMe }: { invites: Invite[]; reloadMe: () => Promise<void> }) {
  const { run, busy } = useAction();
  const answer = (id: string, a: "accept" | "decline") => run(async () => { await api("POST", `/api/invites/${id}/${a}`); await reloadMe(); });
  if (!invites.length) return null;
  return (
    <div className="space-y-2">
      {invites.map((i) => (
        <div key={i.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-accent bg-accent-soft p-3">
          <p className="min-w-0 flex-1 basis-56 text-sm"><b>{i.invitedByName}</b> invited you to join the team <b>{i.workspaceName}</b> as {i.role === "admin" ? "an admin" : i.role === "owner" ? "an owner" : `a ${i.role}`}.</p>
          <div className="flex gap-2">
            <Button kind="primary" busy={busy} onClick={() => answer(i.id, "accept")}>Accept</Button>
            <Button kind="ghost" busy={busy} onClick={() => answer(i.id, "decline")}>Reject</Button>
          </div>
        </div>
      ))}
    </div>
  );
}

export function InboxPage({ reloadMe, unread, invites }: { reloadMe: () => Promise<void>; unread: number; invites: Invite[] }) {
  const [list, setList] = useState<Notification[] | null>(null);
  const { run } = useAction();

  useEffect(() => {
    void run(async () => {
      const r = await api<{ notifications: Notification[] }>("GET", "/api/notifications");
      setList(r.notifications);
      if (r.notifications.some((n) => !n.read)) {
        await api("POST", "/api/notifications/read");
        await reloadMe();
      }
    });
    // re-read whenever something new arrives while the page is open
  }, [run, reloadMe, unread]);

  if (!list) return <Spinner label="Loading your inbox…" className="py-16" />;
  return (
    <div className="mx-auto max-w-2xl p-3 md:p-6">
      <h1 className="mb-3 text-lg font-bold">Inbox</h1>
      {invites.length > 0 && <div className="mb-3"><InviteCards invites={invites} reloadMe={reloadMe} /></div>}
      {list.length === 0 && invites.length === 0 && (
        <p className="rounded-xl border border-dashed border-line p-8 text-center text-sm text-ink-muted">
          Nothing yet. You'll hear here when you're assigned to something, when someone replies to you, or when a board rule notifies you.
        </p>
      )}
      <div className="space-y-2">
        {list.map((n) => (
          <button key={n.id} disabled={!n.boardId}
            onClick={() => n.boardId && navigate(n.itemId ? `/b/${n.boardId}/i/${n.itemId}` : `/b/${n.boardId}`)}
            className={cx("flex w-full items-start gap-3 rounded-xl border bg-card p-3 text-left", n.read ? "border-line" : "border-accent")}>
            <span className={cx("mt-1.5 size-2 shrink-0 rounded-full", n.read ? "bg-transparent" : "bg-accent")} />
            <span className="min-w-0 flex-1 text-sm">{n.body}</span>
            <Ago at={n.createdAt} className="shrink-0 text-xs text-ink-muted" />
          </button>
        ))}
      </div>
    </div>
  );
}
