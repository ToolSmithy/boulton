// The warnings shown before a board or a group is archived, or a board or a
// whole folder moves to another team. Nothing here destroys anything: an
// archived board or group can be restored.

import { useEffect, useState } from "react";
import { Archive } from "lucide-react";
import type { Folder, FolderMoveBoard, Group, Leaver, User, Workspace } from "@shared";
import { api } from "../api.ts";
import { Avatar, BoardIcon, Button, ConfirmButton, cx, Sheet, Spinner, TeamIcon, useAction } from "../ui.tsx";

interface People { people: User[]; itemCount: number }

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** Archiving a board: says what goes with it and who loses access, then asks twice. */
export function ArchiveBoard({ board, meId, onClose, onArchived }: {
  board: { id: string; name: string }; meId: string; onClose: () => void; /** gets what the server answered, for the Undo button */
  onArchived: (answer: unknown) => void | Promise<void>;
}) {
  const [info, setInfo] = useState<People | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const { run, busy } = useAction();
  useEffect(() => {
    let stop = false;
    api<People>("GET", `/api/boards/${board.id}/people`)
      .then((r) => { if (!stop) setInfo(r); })
      .catch((e) => { if (!stop) setFailed(e instanceof Error ? e.message : "Couldn't check who uses this board."); });
    return () => { stop = true; };
  }, [board.id]);
  const others = info?.people.filter((p) => p.id !== meId) ?? [];
  return (
    <Sheet title="Archive board" onClose={onClose}>
      <div className="space-y-4 p-4">
        <div className="flex items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-warn/15 text-warn"><Archive size={18} /></span>
          <p className="min-w-0 text-sm">
            Archive <b className="break-words">{board.name}</b>?
            {info && <> It holds {plural(info.itemCount, "item")}.</>} It leaves everyone's boards, and stays whole in the Archive, where it can be restored.
          </p>
        </div>
        {failed && <p className="text-sm text-danger">{failed}</p>}
        {!info && !failed && <Spinner label="Checking who uses this board…" className="py-4" />}
        {info && (others.length === 0 ? (
          <p className="rounded-lg bg-shell p-3 text-sm text-ink-muted">Nobody else has access to this board.</p>
        ) : (
          <div className="rounded-lg border border-warn/50 p-3">
            <p className="mb-2 text-sm font-medium">{others.length === 1 ? "This person" : `These ${others.length} people`} will lose access until it is restored:</p>
            <ul className="max-h-48 space-y-1.5 overflow-y-auto">
              {others.map((p) => (
                <li key={p.id} className="flex items-center gap-2 text-sm">
                  <Avatar name={p.name} picture={p.picture} size={26} />
                  <span className="min-w-0 flex-1 truncate">{p.name}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
        <div className="flex gap-2">
          <Button kind="plain" className="flex-1" onClick={onClose}>Keep it</Button>
          {info && (
            <ConfirmButton className="flex-1" busy={busy} confirm="Yes, archive for everyone"
              onConfirm={() => void run(async () => { await onArchived(await api("DELETE", `/api/boards/${board.id}`)); })}>
              Archive board
            </ConfirmButton>
          )}
        </div>
      </div>
    </Sheet>
  );
}

/** Archiving a group: its items go with it, and come back with it. */
export function ArchiveGroup({ group, itemCount, onClose, onConfirm }: {
  group: Group; itemCount: number; onClose: () => void; onConfirm: () => Promise<unknown>;
}) {
  const { run, busy } = useAction();
  return (
    <Sheet title="Archive group" onClose={onClose}>
      <div className="space-y-4 p-4">
        <div className="flex items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-warn/15 text-warn"><Archive size={18} /></span>
          <p className="min-w-0 text-sm">
            Archive the group <b className="break-words">{group.name}</b>?{" "}
            {itemCount === 0
              ? "It is empty."
              : <>Its {plural(itemCount, "item")} will be archived with it, for everyone on this board.</>}{" "}
            It can be restored from the board's settings, under Archive.
          </p>
        </div>
        <div className="flex gap-2">
          <Button kind="plain" className="flex-1" onClick={onClose}>Keep it</Button>
          <ConfirmButton className="flex-1" busy={busy} confirm={itemCount ? `Yes, archive ${plural(itemCount, "item")}` : "Yes, archive group"}
            onConfirm={() => void run(onConfirm)}>
            Archive group
          </ConfirmButton>
        </div>
      </div>
    </Sheet>
  );
}

/** The teams to choose between when something moves. */
function TeamChoice({ teams, to, onPick }: { teams: Workspace[]; to: string; onPick: (id: string) => void }) {
  return (
    <div className="space-y-1">
      {teams.map((t) => (
        <button key={t.id} type="button" onClick={() => onPick(t.id)} aria-pressed={to === t.id}
          className={cx("flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left text-sm", to === t.id ? "border-accent bg-accent-soft" : "border-line hover:bg-line/50")}>
          <TeamIcon team={t} size={28} />
          <span className="min-w-0 flex-1 truncate font-medium">{t.name}</span>
        </button>
      ))}
    </div>
  );
}

/** The people who would lose a board, each with a tick to invite them across instead. */
function Leavers({ leaving, canInvite, teamName, invite, flip }: {
  leaving: Leaver[]; canInvite: boolean; teamName: string; invite: Set<string>; flip: (id: string) => void;
}) {
  return (
    <ul className="max-h-56 space-y-1 overflow-y-auto">
      {leaving.map((p) => (
        <li key={p.id}>
          <label className={cx("flex items-center gap-2 rounded-lg px-1 py-1 text-sm", canInvite && !p.invited && "cursor-pointer hover:bg-line/50")}>
            <Avatar name={p.name} picture={p.picture} size={26} />
            <span className="min-w-0 flex-1 truncate">{p.name}</span>
            {p.invited ? <span className="shrink-0 text-xs text-ink-muted">Already invited</span> : canInvite ? (
              <>
                <span className={cx("shrink-0 text-xs", invite.has(p.id) ? "font-medium text-accent" : "text-danger")}>{invite.has(p.id) ? "Send invite" : "Will be removed"}</span>
                <input type="checkbox" className="size-4 shrink-0 accent-(--color-accent)" checked={invite.has(p.id)} onChange={() => flip(p.id)} aria-label={`Invite ${p.name} to ${teamName}`} />
              </>
            ) : <span className="shrink-0 text-xs text-danger">Will be removed</span>}
          </label>
        </li>
      ))}
    </ul>
  );
}

interface MoveCheck { leaving: Leaver[]; canInvite: boolean }

/** Moving a board to another of your teams: shows who would lose it, and lets each be invited across. */
export function MoveBoard({ board, teams, onClose, onMoved }: {
  board: { id: string; name: string };
  /** the other teams this person can add boards to */
  teams: Workspace[];
  onClose: () => void; onMoved: (teamId: string) => void | Promise<void>;
}) {
  const [to, setTo] = useState(teams[0]?.id ?? "");
  const [check, setCheck] = useState<MoveCheck | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [invite, setInvite] = useState<Set<string>>(new Set());
  const { run, busy } = useAction();
  const team = teams.find((t) => t.id === to);

  useEffect(() => {
    if (!to) return;
    let stop = false;
    setCheck(null); setFailed(null); setInvite(new Set());
    api<MoveCheck>("GET", `/api/boards/${board.id}/move?to=${encodeURIComponent(to)}`)
      .then((r) => { if (!stop) setCheck(r); })
      .catch((e) => { if (!stop) setFailed(e instanceof Error ? e.message : "Couldn't check that team."); });
    return () => { stop = true; };
  }, [board.id, to]);

  const flip = (id: string) => setInvite((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const losing = check ? check.leaving.filter((p) => !p.invited && !invite.has(p.id)).length : 0;

  return (
    <Sheet title="Move board to another team" onClose={onClose}>
      <div className="space-y-4 p-4">
        <p className="text-sm">Move <b className="break-words">{board.name}</b> to:</p>
        <TeamChoice teams={teams} to={to} onPick={setTo} />
        {failed && <p className="text-sm text-danger">{failed}</p>}
        {!check && !failed && <Spinner label="Checking who is on that team…" className="py-4" />}
        {check && team && (check.leaving.length === 0 ? (
          <p className="rounded-lg bg-shell p-3 text-sm text-ink-muted">Everyone who can open this board is already on {team.name}. Nobody loses it.</p>
        ) : (
          <div className="rounded-lg border border-danger/40 p-3">
            <p className="mb-2 text-sm font-medium">
              {check.leaving.length === 1 ? "This person isn't" : `These ${check.leaving.length} people aren't`} on {team.name}. They will be removed from the board unless you invite them:
            </p>
            <Leavers leaving={check.leaving} canInvite={check.canInvite} teamName={team.name} invite={invite} flip={flip} />
            <p className="mt-2 text-xs text-ink-muted">
              {check.canInvite
                ? "Tick the people to invite. They get the board back when they accept."
                : `Only an owner or admin of ${team.name} can invite people to it.`}
            </p>
          </div>
        ))}
        <div className="flex gap-2">
          <Button kind="plain" className="flex-1" onClick={onClose}>Leave it here</Button>
          {check && team && (
            <ConfirmButton className="flex-1" busy={busy}
              confirm={losing ? `Yes, move and remove ${losing}` : "Yes, move it"}
              onConfirm={() => void run(async () => { await api("POST", `/api/boards/${board.id}/move`, { to, invite: [...invite] }); await onMoved(to); })}>
              Move board
            </ConfirmButton>
          )}
        </div>
      </div>
    </Sheet>
  );
}

interface FolderCheck { boards: FolderMoveBoard[]; staying: number }

/** Moving a folder and its boards to another team. Each board lists who would
 *  lose it there, with a tick per person to invite them across instead. */
export function MoveFolder({ folder, teams, onClose, onMoved }: {
  folder: Folder;
  /** the other teams this person is an owner or admin of */
  teams: Workspace[];
  onClose: () => void; onMoved: (teamId: string) => void | Promise<void>;
}) {
  const [to, setTo] = useState(teams[0]?.id ?? "");
  const [check, setCheck] = useState<FolderCheck | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  /** ticks, as "<board id> <person id>" */
  const [invite, setInvite] = useState<Set<string>>(new Set());
  const { run, busy } = useAction();
  const team = teams.find((t) => t.id === to);

  useEffect(() => {
    if (!to) return;
    let stop = false;
    setCheck(null); setFailed(null); setInvite(new Set());
    api<FolderCheck>("GET", `/api/folders/${folder.id}/move?to=${encodeURIComponent(to)}`)
      .then((r) => { if (!stop) setCheck(r); })
      .catch((e) => { if (!stop) setFailed(e instanceof Error ? e.message : "Couldn't check that team."); });
    return () => { stop = true; };
  }, [folder.id, to]);

  const key = (b: string, p: string) => `${b} ${p}`;
  const flip = (b: string, p: string) => setInvite((s) => { const n = new Set(s); const k = key(b, p); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const everyone = check ? [...new Map(check.boards.flatMap((b) => b.leaving).map((p) => [p.id, p])).values()] : [];
  const inviteAll = () => setInvite(new Set(check!.boards.flatMap((b) => b.leaving.filter((p) => !p.invited).map((p) => key(b.id, p.id)))));
  const losing = check ? check.boards.reduce((n, b) => n + b.leaving.filter((p) => !p.invited && !invite.has(key(b.id, p.id))).length, 0) : 0;
  const send = () => {
    const byBoard: Record<string, string[]> = {};
    for (const k of invite) { const [b, p] = k.split(" "); (byBoard[b] ??= []).push(p); }
    return api("POST", `/api/folders/${folder.id}/move`, { to, invite: byBoard });
  };

  return (
    <Sheet wide title="Move folder to another team" onClose={onClose}>
      <div className="space-y-4 p-4">
        <p className="text-sm">Move the folder <b className="break-words">{folder.name}</b> and its boards to:</p>
        <TeamChoice teams={teams} to={to} onPick={setTo} />
        {failed && <p className="text-sm text-danger">{failed}</p>}
        {!check && !failed && <Spinner label="Checking each board against that team…" className="py-4" />}
        {check && team && (
          <>
            {check.boards.length === 0 && <p className="rounded-lg bg-shell p-3 text-sm text-ink-muted">There are no boards in this folder that you can move. The empty folder is made on {team.name}.</p>}
            {check.staying > 0 && (
              <p className="rounded-lg border border-warn/50 p-3 text-sm">
                {plural(check.staying, "board")} in this folder {check.staying === 1 ? "is" : "are"} private to other people, so {check.staying === 1 ? "it stays" : "they stay"} here, and so does the folder.
              </p>
            )}
            {everyone.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <p className="min-w-0 flex-1 text-sm">{plural(everyone.length, "person", "people")} on these boards {everyone.length === 1 ? "isn't" : "aren't"} on {team.name}. Choose board by board who to invite across.</p>
                <Button onClick={inviteAll}>Invite everyone</Button>
              </div>
            )}
            <div className="space-y-2">
              {check.boards.map((b) => (
                <div key={b.id} className={cx("rounded-lg border p-3", b.leaving.some((p) => !p.invited && !invite.has(key(b.id, p.id))) ? "border-danger/40" : "border-line")}>
                  <p className="flex items-center gap-2 text-sm font-semibold"><BoardIcon icon={b.icon} size={15} /><span className="min-w-0 flex-1 truncate">{b.name}</span></p>
                  {b.leaving.length === 0
                    ? <p className="mt-1 text-xs text-ink-muted">Everyone who can open it is already on {team.name}.</p>
                    : <div className="mt-2"><Leavers leaving={b.leaving} canInvite teamName={team.name} invite={new Set(b.leaving.filter((p) => invite.has(key(b.id, p.id))).map((p) => p.id))} flip={(p) => flip(b.id, p)} /></div>}
                </div>
              ))}
            </div>
            <p className="text-xs text-ink-muted">Someone invited with one board joins {team.name} when they accept, so they also see its boards that are open to the whole team.</p>
          </>
        )}
        <div className="flex gap-2">
          <Button kind="plain" className="flex-1" onClick={onClose}>Leave it here</Button>
          {check && team && (
            <ConfirmButton className="flex-1" busy={busy}
              confirm={losing ? `Yes, move and remove ${losing}` : `Yes, move ${plural(check.boards.length, "board")}`}
              onConfirm={() => void run(async () => { await send(); await onMoved(to); })}>
              Move folder
            </ConfirmButton>
          )}
        </div>
      </div>
    </Sheet>
  );
}
