// Types and pure helpers shared by the server and the web app.
// Nothing in here touches the database, the network or the DOM.

export type Role = "owner" | "admin" | "member" | "guest";
export type BoardRole = "manager" | "editor" | "viewer";
export type Access = "none" | "view" | "edit" | "manage";
export type Privacy = "open" | "private";
export type ColumnType = "status" | "text" | "date" | "person" | "number" | "link";

export interface User { id: string; email: string; name: string; picture: string | null }
export interface Member extends User { role: Role; /** has never signed in (came across in an import, say) */ pending?: boolean }
export interface Invite { id: string; workspaceId: string; workspaceName?: string; email: string; role: Role; invitedByName?: string; createdAt: string }
/** A team's icon: a picture (its address), or an emoji on a colour. Null everywhere = the team's initials. */
export interface TeamIcon { emoji: string | null; color: string | null; image: string | null }
export interface Workspace { id: string; name: string; role: Role; icon?: TeamIcon | null }

export interface StatusLabel { id: string; text: string; color: string }
export interface Column { id: string; boardId: string; name: string; type: ColumnType; settings: { labels?: StatusLabel[] }; ord: number; /** table width in px; null = the default for its type */ width?: number | null }
export interface Group { id: string; boardId: string; name: string; color: string; ord: number }
export interface Item {
  id: string; boardId: string; groupId: string; name: string; ord: number;
  values: Record<string, unknown>; createdBy: string; createdAt: string; updatedAt: string;
  /** who changed it last, when that is known */
  updatedBy?: string | null;
  /** how many updates have been written on it */
  updateCount?: number;
  /** the day a rule will bring it back (YYYY-MM-DD), while it is waiting */
  backOn?: string | null;
  /** on that day the rule archives it instead of bringing it back */
  backArchive?: boolean;
}
/** A folder: a named shelf in a team that holds boards. */
export interface Folder { id: string; name: string; ord: number;
  /** private = only the people chosen for it see the folder and the boards in it */
  privacy?: Privacy; /** may this person rename it, share it or delete it */ canManage?: boolean }
export interface BoardSummary { id: string; workspaceId: string; name: string; privacy: Privacy; ord: number; access: Access; itemCount?: number;
  /** its own emoji; null = the plain board symbol */
  icon?: string | null;
  /** the folder it sits in (null = not in a folder); `folder` is that folder's name */
  folderId?: string | null; folder?: string | null; /** where it was imported from, e.g. "monday:123" */ source?: string | null;
  /** starred by the person asking; favOrd is their own order */
  favourite?: boolean; favOrd?: number | null;
  /** width of the item-name column in the table view */
  nameWidth?: number | null;
  /** the team it belongs to, by name (given with favourites, which span teams) */
  workspaceName?: string }
/** What a board has in its archive: everything here can be restored. */
export interface BoardArchive {
  groups: { id: string; name: string; color: string; archivedAt: string | null; itemCount: number }[];
  /** items archived one at a time (those that went with a group come back with it) */
  items: { id: string; name: string; groupId: string; groupName: string; groupArchived: boolean; archivedAt: string | null }[];
  columns: { id: string; name: string; type: ColumnType; archivedAt: string | null }[];
  rules: (Automation & { archivedAt: string | null })[];
}
/** An archived board, as listed in a team's archive. */
export interface ArchivedBoard { id: string; name: string; icon: string | null; access: Access; itemCount: number; archivedAt: string | null; folderId: string | null; folder: string | null }
/** One board of a folder that is moving to another team, with the people who would lose it. */
export interface FolderMoveBoard { id: string; name: string; icon: string | null; leaving: Leaver[] }

/** Someone who would lose a board if it moved to another team. */
export interface Leaver extends User { /** already has an invite to the other team waiting */ invited: boolean }
export interface BoardMember extends User { role: BoardRole }
/** A file attached to an update. Fetched from /api/files/<id>. */
export interface FileRef { id: string; name: string; mime: string; size: number }
export interface Update { id: string; itemId: string; userId: string; userName: string; userPicture: string | null; body: string; auto: boolean; createdAt: string; files?: FileRef[];
  /** when its words were last changed, if ever */
  editedAt?: string | null;
  /** the reader may take it away: they wrote it, or are an admin of the board */
  canChange?: boolean;
  /** the reader may reword it: only the person who wrote it */
  canEdit?: boolean;
  /** an admin took it away: only this note is left, the words are not sent */
  removed?: boolean }
/** the biggest file an update can carry */
export const MAX_FILE = 12 * 1024 * 1024;
/** pictures that are shown in place (everything else is offered as a download) */
export const isPicture = (mime: string) => /^image\/(png|jpeg|gif|webp)$/.test(mime);
export interface Notification { id: string; itemId: string | null; boardId: string | null; body: string; read: boolean; createdAt: string }

export type Trigger =
  | { type: "status_changed"; columnId: string; labelId: string }
  | { type: "item_created" };

export type Action =
  | { type: "move_to_group"; groupId: string }
  | { type: "move_to_board"; boardId: string; groupId: string | null }
  | { type: "create_item"; boardId: string; groupId: string | null }
  | { type: "set_date_today"; columnId: string }
  | { type: "set_status"; columnId: string; labelId: string }
  | { type: "notify"; userId: string }
  | { type: "post_update"; body: string }
  | { type: "archive" }
  /** send it to a waiting group now; after some days bring it back (backGroupId
   *  null = the group it came from), with a status if one is chosen; or, with
   *  `archive`, archive it when the days are up instead of bringing it back */
  | { type: "come_back"; days: number; awayGroupId: string; columnId: string | null; labelId: string | null; backGroupId: string | null; archive?: boolean };

export interface Automation { id: string; boardId: string; enabled: boolean; trigger: Trigger; actions: Action[] }

export interface BoardDetail {
  board: BoardSummary;
  groups: Group[];
  columns: Column[];
  items: Item[];
  automations: Automation[];
  members: BoardMember[];
}

export type BoardEvent =
  | { type: "item_created"; itemId: string }
  | { type: "status_changed"; itemId: string; columnId: string; labelId: string };

const EMOJI = /(?:\p{Regional_Indicator}{2}|\p{Extended_Pictographic}(?:\uFE0F|[\u{1F3FB}-\u{1F3FF}])?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|[\u{1F3FB}-\u{1F3FF}])?)*)/u;

/** Lift the first emoji out of a name: "🎬 Videos" → { icon: "🎬", name: "Videos" }. */
export function splitEmoji(name: string): { icon: string | null; name: string } {
  const m = name.match(EMOJI);
  if (!m) return { icon: null, name };
  const rest = (name.slice(0, m.index) + " " + name.slice(m.index! + m[0].length)).replace(/\s+/g, " ").replace(/^[\s:\-–|·]+|[\s\-–|·]+$/g, "").trim();
  return rest ? { icon: m[0], name: rest } : { icon: null, name };
}

/** "2 weeks, 3 days ago": how long ago something happened, in its two biggest units. */
export function ago(iso: string | number | Date, now: number = Date.now()): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  let mins = Math.floor((now - t) / 60000);
  if (mins < 1) return mins < -1 ? "in the future" : "just now";
  const parts: string[] = [];
  for (const [unit, size] of [["year", 525960], ["week", 10080], ["day", 1440], ["hour", 60], ["minute", 1]] as const) {
    const n = Math.floor(mins / size);
    if (n > 0) { parts.push(`${n} ${unit}${n === 1 ? "" : "s"}`); mins -= n * size; }
    if (parts.length === 2) break;
    if (parts.length === 1 && n === 0) break; // only neighbouring units pair up: "2 weeks, 3 days", never "2 weeks, 5 minutes"
  }
  return `${parts.join(", ")} ago`;
}

/** The automations an event sets off, in the order they were created. */
export function matching(automations: Automation[], ev: BoardEvent): Automation[] {
  return automations.filter((a) => {
    if (!a.enabled) return false;
    if (a.trigger.type === "item_created") return ev.type === "item_created";
    return ev.type === "status_changed" && a.trigger.columnId === ev.columnId && a.trigger.labelId === ev.labelId;
  });
}

/** Label colours offered for statuses and groups. */
export const SWATCHES = [
  "#00c875", "#fdab3d", "#e2445c", "#579bfc", "#a25ddc", "#ff642e",
  "#037f4c", "#66ccff", "#ff158a", "#7f5347", "#c4c4c4", "#333333",
];

export const DEFAULT_LABELS: StatusLabel[] = [
  { id: "todo", text: "To do", color: "#c4c4c4" },
  { id: "doing", text: "Working on it", color: "#fdab3d" },
  { id: "stuck", text: "Stuck", color: "#e2445c" },
  { id: "done", text: "Done", color: "#00c875" },
];

export interface DescribeCtx {
  columns: Column[];
  groups: Group[];
  boards: { id: string; name: string }[];
  people: { id: string; name: string }[];
}

const named = <T extends { id: string; name: string }>(list: T[], id: string | null, missing: string) =>
  list.find((x) => x.id === id)?.name ?? missing;

/** Plain-English sentence for one rule, e.g. "When Status changes to Done, move the item to Released". */
export function describeAutomation(a: Pick<Automation, "trigger" | "actions">, ctx: DescribeCtx): string {
  let when = "When an item is created";
  if (a.trigger.type === "status_changed") {
    const t = a.trigger;
    const col = ctx.columns.find((c) => c.id === t.columnId);
    const label = col?.settings.labels?.find((l) => l.id === t.labelId)?.text ?? "a deleted label";
    when = `When ${col?.name ?? "a deleted column"} changes to ${label}`;
  }
  const parts = a.actions.map((act) => {
    switch (act.type) {
      case "move_to_group": return `move the item to ${named(ctx.groups, act.groupId, "a deleted group")}`;
      case "move_to_board": return `move the item to the board ${named(ctx.boards, act.boardId, "a board you can't see")}`;
      case "create_item": return `create a copy in the board ${named(ctx.boards, act.boardId, "a board you can't see")}`;
      case "set_date_today": return `set ${named(ctx.columns, act.columnId, "a deleted column")} to today`;
      case "set_status": {
        const col = ctx.columns.find((c) => c.id === act.columnId);
        return `set ${col?.name ?? "a deleted column"} to ${col?.settings.labels?.find((l) => l.id === act.labelId)?.text ?? "a deleted label"}`;
      }
      case "notify": return `notify ${named(ctx.people, act.userId, "someone who has left")}`;
      case "post_update": return `post the update "${act.body}"`;
      case "archive": return "archive the item";
      case "come_back": {
        const start = `send the item to ${named(ctx.groups, act.awayGroupId, "a deleted group")} and, ${act.days} day${act.days === 1 ? "" : "s"} later, `;
        if (act.archive) return `${start}archive it`;
        const back = act.backGroupId ? named(ctx.groups, act.backGroupId, "a deleted group") : "the group it came from";
        if (!act.columnId) return `${start}bring it back to ${back}`;
        const col = ctx.columns.find((c) => c.id === act.columnId);
        const label = col?.settings.labels?.find((l) => l.id === act.labelId)?.text ?? "a deleted label";
        return `${start}bring it back to ${back} with ${col?.name ?? "a deleted column"} set to ${label}`;
      }
    }
  });
  return `${when}, ${parts.join(", then ") || "do nothing yet"}`;
}

/** Today's date as YYYY-MM-DD in the given IANA timezone. */
export function todayIn(tz: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/** The date n days after a YYYY-MM-DD date. */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The hour of the day (0-23) in the given IANA timezone. */
export function hourIn(tz: string, now = new Date()): number {
  try {
    return Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(now)) % 24;
  } catch {
    return now.getUTCHours();
  }
}

/** One fact about an action: what changed, from what, to what (null = nothing there). */
export interface HistoryLine { what: string; from: string | null; to: string | null }
/** Another action in the same chain as one being looked at. */
export interface HistoryLink { id: string; label: string; byName: string; mine: boolean; undone: boolean; createdAt: string; workspaceId: string }
/** One thing a person did, as the History page shows it. */
export interface HistoryEntry {
  seq: number; id: string; kind: string; label: string; createdAt: string;
  workspaceId: string; workspaceName: string;
  boardId: string | null; boardName: string | null; boardIcon: string | null;
  /** the particulars: which value, from what, to what */
  lines: HistoryLine[];
  /** it has been taken back (and can be done again) */
  undone: boolean;
  /** a later action that builds on this one, so that one has to go first */
  blockedBy: { id: string; label: string; byName: string; mine: boolean; workspaceId: string } | null;
  /** the nearest earlier action of yours that this one builds on */
  follows: { id: string; label: string } | null;
}
/** One action in full: its chain backwards (what it builds on) and forwards (what builds on it), oldest first. */
export interface HistoryDetail { entry: HistoryEntry; before: HistoryLink[]; after: HistoryLink[] }
/** live boards that have something in their own archive */
/** One archived thing in the Archive's list. Everything archived, from every team, newest first. */
export interface ArchiveEntry {
  kind: "board" | "group" | "item" | "column" | "rule";
  id: string; name: string; archivedAt: string | null;
  workspaceId: string; workspaceName: string; workspaceIcon: TeamIcon | null;
  boardId: string; boardName: string; boardIcon: string | null;
  /** this person may restore it */
  can: boolean;
  /** a line of context: the group it was in, what comes back with it */
  note: string | null;
  /** items: the group it was in, and whether that group is archived as well (then one must be chosen) */
  groupId?: string; groupArchived?: boolean;
  /** boards: the folder it was in */
  folderId?: string | null;
  color?: string;
}
/** What an archived item holds, in words. */
export interface ArchivedItemView { fields: { name: string; text: string }[]; updates: number; created: string; by: string | null }
export interface ArchiveInside { boardId: string; name: string; icon: string | null; items: number; groups: number }
