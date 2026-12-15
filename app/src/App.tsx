import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Archive, ArrowRightLeft, ArrowUpDown, ChevronDown, History, Settings, ExternalLink, FolderInput, FolderPlus, LayoutGrid, Lock, LogOut, MoreHorizontal, Plus, RefreshCw, Star, Users, X } from "lucide-react";
import type { BoardSummary, Folder, Invite, Member, User, Workspace } from "@shared";
import { api, ApiError, BOARD_EVENT, forgetEverything, navigate, teamCache, usePath } from "./api.ts";
import { Avatar, BoardIcon, Button, ConfirmButton, cx, Field, inputCls, Popover, Sheet, Spinner, TeamIcon, ToastHost, useAction, useMedia, useToast } from "./ui.tsx";
import { Grip, reorder, startDrag, type Drop } from "./drag.tsx";
import { keep, type Step, useHistory } from "./undo.tsx";
import { HistoryPage } from "./pages/History.tsx";
import { PullRefresh } from "./PullRefresh.tsx";
import { AccountButton, FEEDBACK_URL, Lockup, NavRow, NoticeBell, SearchBox, SideFoot, TopBar, useNavCollapsed } from "./toolsmithy/Shell.tsx";
import { Notes, parseChangelog, WEBSITE_URL } from "./toolsmithy/Updates.tsx";
import { shareSignIn, shareSignOut, sharedSignedOut } from "./toolsmithy/Identity.ts";
import logoUrl from "./toolsmithy/logo.png";
import changelog from "../../CHANGELOG.md?raw";
import { useReleaseUpdate } from "./useReleaseUpdate.ts";
import { APP_NAME, SUBTITLE, VERSION } from "./version.ts";
import { Login, Privacy } from "./pages/Login.tsx";
import { BoardPage } from "./pages/Board.tsx";
import { TeamPage } from "./pages/Team.tsx";
import { InboxPage, InviteCards } from "./pages/Inbox.tsx";
import { ImportPage } from "./pages/Import.tsx";
import { ArchiveBoard, MoveFolder } from "./pages/DeleteDialogs.tsx";
import { ArchivePage } from "./pages/Archive.tsx";

export interface Config {
  devLogin: boolean; googleClientId: string | null;
  /** the stamp of the release the server is running; null in development */
  release?: string | null;
}
export interface Me { user: User; workspaces: Workspace[]; invites: Invite[]; unread: number;
  /** the person's own settings, the same on every device */
  prefs: { newItemTop: boolean } }
export interface WsDetail {
  workspace: Workspace; members: Member[]; invites: Invite[]; boards: BoardSummary[];
  /** the team's folders, in order (a folder can be empty) */
  folders: Folder[];
  /** the person's starred boards from EVERY team they are on, in their own order */
  favourites: BoardSummary[];
}

type Theme = "light" | "dark";

export function Logo({ size = 28 }: { size?: number }) {
  return <img src={logoUrl} alt="" width={size} height={size} draggable={false} className="shrink-0" />;
}

/** The boards in one folder (null = the boards that are in no folder). */
const inFolder = (boards: BoardSummary[], folderId: string | null) => boards.filter((b) => (b.folderId ?? null) === folderId);

export default function App() {
  const [config, setConfig] = useState<Config | null>(null);
  const [me, setMe] = useState<Me | null | undefined>(undefined); // undefined = still checking
  const [bootError, setBootError] = useState<string | null>(null);
  const [theme, setTheme] = useState<Theme>(() =>
    (localStorage.getItem("boulton:theme") as Theme | null) ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    localStorage.setItem("boulton:theme", theme);
  }, [theme]);

  // One sign-in across the Tool Smithy apps (TSMR 5d): tell the others who is
  // signed in here; if the person signed out in one of them, sign out here too.
  const myEmail = me?.user.email;
  useEffect(() => {
    if (!myEmail) return;
    if (sharedSignedOut()) void api("POST", "/api/auth/logout").catch(() => {}).then(() => setMe(null));
    else shareSignIn(myEmail);
  }, [myEmail]);

  const reloadMe = useCallback(async () => {
    try {
      setMe(await api<Me>("GET", "/api/me"));
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setMe(null);
      else setBootError(e instanceof Error ? e.message : "Can't reach Boulton.");
    }
  }, []);

  useEffect(() => {
    document.title = `${APP_NAME} ${VERSION}`;
    let stop = false;
    void (async () => {
      // the server may still be starting (or briefly restarting): keep trying for a few seconds before giving up
      for (let attempt = 0; !stop; attempt++) {
        try {
          setConfig(await api<Config>("GET", "/api/config"));
          break;
        } catch (e) {
          if (attempt >= 8 || !(e instanceof ApiError) || e.status !== 0) return setBootError(e instanceof Error ? e.message : "Can't reach Boulton.");
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
      if (!stop) await reloadMe();
    })();
    return () => { stop = true; };
  }, [reloadMe]);

  let content;
  if (bootError && !me) {
    content = (
      <div className="grid h-full place-items-center p-6 text-center">
        <div>
          <p className="mb-4 text-ink-muted">{bootError}</p>
          <Button kind="primary" onClick={() => location.reload()}>Try again</Button>
        </div>
      </div>
    );
  } else if (location.pathname === "/privacy") {
    content = <Privacy />;
  } else if (me === undefined || !config) {
    content = <Spinner big label="Opening Boulton…" className="h-full" />;
  } else if (me === null) {
    content = <Login config={config} onSignedIn={reloadMe} />;
  } else if (JoinPage && location.pathname === "/join") {
    content = <Suspense fallback={null}><JoinPage onJoined={reloadMe} /></Suspense>;
  } else {
    content = <Shell me={me} config={config} reloadMe={reloadMe} theme={theme} setTheme={setTheme} onSignedOut={() => setMe(null)} />;
  }
  return <ToastHost>{content}</ToastHost>;
}

// Drive build only: where a teammate's link lands (src/local)
const FindMore = import.meta.env.VITE_BOULTON_DRIVE ? lazy(() => import("./local/DriveTeam.tsx").then((m) => ({ default: m.FindMore }))) : null;
const FindingBar = import.meta.env.VITE_BOULTON_DRIVE ? lazy(() => import("./local/DriveTeam.tsx").then((m) => ({ default: m.FindingBar }))) : null;
const Invited = import.meta.env.VITE_BOULTON_DRIVE ? lazy(() => import("./local/DriveTeam.tsx").then((m) => ({ default: m.Invited }))) : null;
const FindTeams = import.meta.env.VITE_BOULTON_DRIVE ? lazy(() => import("./local/DriveTeam.tsx").then((m) => ({ default: m.FindTeams }))) : null;
const JoinPage = import.meta.env.VITE_BOULTON_DRIVE ? lazy(() => import("./local/DriveTeam.tsx").then((m) => ({ default: m.JoinPage }))) : null;

function Shell({ me, config, reloadMe, theme, setTheme, onSignedOut }: {
  me: Me; config: Config; reloadMe: () => Promise<void>; theme: Theme; setTheme: (t: Theme) => void; onSignedOut: () => void;
}) {
  const path = usePath();
  const [wsId, setWsId] = useState<string | null>(() => localStorage.getItem("boulton:workspace"));
  const [ws, setWs] = useState<WsDetail | null>(null);
  const [menu, setMenu] = useState<"team" | "me" | "account" | null>(null);
  /** on a computer the team list drops down from its button: where that button is */
  const [teamAnchor, setTeamAnchor] = useState<DOMRect | null>(null);
  /** "Find a board": typed in the top bar on the home page, or in the sidebar */
  const [find, setFind] = useState("");
  /** the open board's search, typed in the top bar (wide) or the row under it (phone) */
  const [boardQ, setBoardQ] = useState("");
  const desktop = useMedia("(min-width: 768px)");
  const wide = useMedia("(min-width: 1024px)");
  const [navCollapsed, toggleNav] = useNavCollapsed();
  /** the board someone is about to delete (the warning is open) */
  const [deleting, setDeleting] = useState<BoardSummary | null>(null);
  /** the folder being renamed, or "new" while one is being made */
  const [folderEdit, setFolderEdit] = useState<Folder | "new" | "loose" | null>(null);
  const [folderMove, setFolderMove] = useState<Folder | null>(null);
  const toast = useToast();
  /** which list the sidebar shows while a board is open: the one the board was opened from */
  const [section, setSection] = useState<"boards" | "favs">(() => (localStorage.getItem("boulton:section") === "favs" ? "favs" : "boards"));
  useEffect(() => {
    const s = path === "/" ? "boards" : path === "/favourites" ? "favs" : null;
    if (s) { setSection(s); localStorage.setItem("boulton:section", s); }
  }, [path]);
  const [drawer, setDrawer] = useState(false);
  const update = useReleaseUpdate(config.release);
  const [closed, setClosed] = useState<Set<string>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem("boulton:closedFolders") ?? "[]") as string[]); } catch { return new Set(); }
  });

  const current = me.workspaces.find((w) => w.id === wsId) ?? me.workspaces[0] ?? null;
  const currentId = current?.id ?? null;

  // the team on screen right now: an answer about any other team is out of date and dropped
  const liveTeam = useRef(currentId);
  liveTeam.current = currentId;
  const reloadWs = useCallback(async () => {
    if (!currentId) return setWs(null);
    try {
      const fresh = await api<WsDetail>("GET", `/api/workspaces/${currentId}`);
      teamCache.set(currentId, fresh);
      if (liveTeam.current === currentId) setWs(fresh);
    } catch {
      await reloadMe(); // most likely removed from the team
    }
  }, [currentId, reloadMe]);

  useEffect(() => {
    // a team seen before is shown at once, then re-read quietly
    setWs(currentId ? (teamCache.get(currentId) as WsDetail | undefined) ?? null : null);
    if (currentId) localStorage.setItem("boulton:workspace", currentId);
    void reloadWs();
  }, [currentId, reloadWs]);

  // every other team is read ahead in the background, so switching never waits
  const aheadIds = me.workspaces.map((w) => w.id).join(",");
  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      for (const id of aheadIds.split(",").filter(Boolean)) {
        if (!live) return;
        if (id === liveTeam.current || teamCache.has(id)) continue;
        await api<WsDetail>("GET", `/api/workspaces/${id}`).then((w) => { teamCache.set(id, w); }).catch(() => {});
      }
    }, 1200);
    return () => { live = false; clearTimeout(t); };
  }, [aheadIds]);

  // one live stream per team: the server says what changed, we re-read it
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!currentId) return;
    const es = new EventSource(`/api/workspaces/${currentId}/events`);
    const soon = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void reloadWs(), 300);
    };
    es.onmessage = (m) => {
      const e = JSON.parse(m.data) as { type: string; boardId?: string };
      if (e.type === "board" && e.boardId) {
        window.dispatchEvent(new CustomEvent(BOARD_EVENT, { detail: e.boardId }));
        soon();
      } else if (e.type === "inbox") void reloadMe();
      else { soon(); if (e.type === "team") void reloadMe(); }
    };
    return () => es.close();
  }, [currentId, reloadWs, reloadMe]);

  const openBoardId = path.match(/^\/b\/([^/]+)/)?.[1] ?? null;

  /** A board that belongs to another of the person's teams was opened: go to that team. */
  const teamIds = me.workspaces.map((w) => w.id).join(" ");
  const adoptTeam = useCallback((id: string) => {
    if (teamIds.split(" ").includes(id)) setWsId(id);
  }, [teamIds]);

  /** Pull down to refresh (phones): re-read everything on screen. */
  const [refreshes, setRefreshes] = useState(0);
  const refresh = useCallback(async () => {
    if (openBoardId) window.dispatchEvent(new CustomEvent(BOARD_EVENT, { detail: openBoardId }));
    setRefreshes((n) => n + 1);
    await Promise.all([reloadMe(), reloadWs()]);
  }, [openBoardId, reloadMe, reloadWs]);
  useEffect(() => setBoardQ(""), [openBoardId]);

  // The phone drawer is one step of browser history, so the Back button closes it.
  useEffect(() => {
    const on = () => setDrawer((history.state as { drawer?: boolean } | null)?.drawer === true);
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  const openDrawer = () => {
    if (!(history.state as { drawer?: boolean } | null)?.drawer) history.pushState({ drawer: true }, "", location.pathname);
    setDrawer(true);
  };
  const closeDrawer = () => {
    if ((history.state as { drawer?: boolean } | null)?.drawer) history.back(); // the popstate note shuts it
    else setDrawer(false);
  };
  /** Go somewhere from the drawer: the new page takes the drawer's place in history. */
  const drawerGo = (to: string) => {
    if (to === location.pathname) return closeDrawer();
    navigate(to, true);
    setDrawer(false);
  };
  useEffect(() => { if (desktop && drawer) closeDrawer(); }, [desktop]); // eslint-disable-line react-hooks/exhaustive-deps

  const signOut = async () => {
    await api("POST", "/api/auth/logout").catch(() => {});
    forgetEverything();
    shareSignOut(); // the other Tool Smithy apps follow
    onSignedOut();
  };

  const toggleFolder = (f: string) => setClosed((c) => {
    const n = new Set(c);
    if (n.has(f)) n.delete(f); else n.add(f);
    localStorage.setItem("boulton:closedFolders", JSON.stringify([...n]));
    return n;
  });

  // undo / redo for the Boards and Favourites pages: moving, filing, starring and archiving
  const past = useHistory(reloadWs);
  const record = past.record;
  // (every hook sits above this line: the welcome screen and the app must run the same ones, or the page goes blank when the first team arrives)

  if (!current) return <Welcome me={me} config={config} reloadMe={reloadMe} onSignOut={signOut} />;

  const boardMatch = path.match(/^\/b\/([^/]+)(?:\/i\/([^/]+)(\/updates)?)?/);
  const page = boardMatch ? "board" : path === "/team" ? "team" : path === "/import" ? "import" : path === "/inbox" ? "inbox" : path === "/favourites" ? "favs" : path === "/archive" ? "archive" : path === "/history" ? "history" : "home";

  // the phone's bottom tabs; the Inbox is behind the bell in the top bar
  const nav = [
    { key: "home", label: "Boards", icon: LayoutGrid, to: "/" },
    { key: "favs", label: "Favourites", icon: Star, to: "/favourites" },
    { key: "history", label: "History", icon: History, to: "/history" },
  ] as const;

  const feedback = () => window.open(FEEDBACK_URL, "_blank", "noopener");

  /** folders and the order of boards belong to the whole team, so its owner and admins arrange them */
  const canArrange = current.role === "owner" || current.role === "admin";


  /** Show the new order at once, tell the server, then re-read. */
  const arrange = async (next: WsDetail, call: () => Promise<unknown>, label: string) => {
    setWs(next);
    try { keep(record, label, await call()); } catch (e) { toast(e instanceof Error ? e.message : "That didn't save."); }
    await reloadWs();
  };
  const dropBoard = (d: Drop) => {
    const moved = ws?.boards.find((x) => x.id === d.id);
    if (!ws || !moved) return;
    const folderId = d.zoneId || null;
    const list = reorder(inFolder(ws.boards, folderId), { ...moved, folderId }, d);
    const place = new Map(list.map((x, i) => [x.id, i + 1]));
    const boards = ws.boards.map((x) => (place.has(x.id) ? { ...x, folderId, ord: place.get(x.id)! } : x)).sort((x, y) => x.ord - y.ord);
    void arrange({ ...ws, boards }, () => api("PUT", `/api/workspaces/${current.id}/arrange`, { boards: list.map((x) => ({ id: x.id, folderId })) }), `moved "${moved.name}"`);
  };
  const dropFolder = (d: Drop) => {
    const moved = ws?.folders.find((x) => x.id === d.id);
    if (!ws || !moved) return;
    const folders = reorder(ws.folders, moved, d);
    void arrange({ ...ws, folders }, () => api("PUT", `/api/workspaces/${current.id}/arrange`, { folders: folders.map((x) => x.id) }), `moved the folder "${moved.name}"`);
  };
  const dropFav = (d: Drop) => {
    const moved = ws?.favourites.find((x) => x.id === d.id);
    if (!ws || !moved) return;
    const favourites = reorder(ws.favourites, moved, d);
    void arrange({ ...ws, favourites }, () => api("PUT", `/api/workspaces/${current.id}/favourites`, { boardIds: favourites.map((x) => x.id) }), `moved "${moved.name}" in your favourites`);
  };

  /** The sidebar's content: the same in the desktop sidebar and the phone drawer.
   *  Main items on top (Favourites, Boards, Team). Under them, while one of the
   *  first two is in view, its list: your favourites, or the team's folders and
   *  boards. Settings and feedback at the foot.
   *  Collapsed (desktop hamburger) = the main items as icons only. */
  const side = (inDrawer: boolean) => {
    const collapsed = !inDrawer && navCollapsed;
    const go = inDrawer ? drawerGo : (to: string) => navigate(to);
    const open = (m: "team" | "me") => { if (inDrawer) closeDrawer(); setMenu(m); };
    const listing = page === "home" || page === "favs" || page === "board";
    const q = find.trim().toLowerCase();
    const elsewhere = (b: BoardSummary) => (b.workspaceId !== currentId && b.workspaceName ? b.workspaceName : null);
    const boardRow = (b: BoardSummary) => (
      <div key={b.id}
        className={cx("group flex items-center rounded-lg", openBoardId === b.id ? "bg-accent-soft font-medium text-accent-dark dark:text-accent" : "hover:bg-line/50")}>
        <button onClick={() => go(`/b/${b.id}`)} className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pl-2 pr-1 text-left text-sm">
          <BoardIcon icon={b.icon} size={14} />
          <span className="min-w-0 flex-1 truncate">{b.name}</span>
          {elsewhere(b) && <span className="max-w-[40%] shrink-0 truncate rounded bg-line/70 px-1 text-[10px] font-normal text-ink-muted" title={`In the team ${elsewhere(b)}`}>{elsewhere(b)}</span>}
          {b.privacy === "private" && <Lock size={12} className="shrink-0 text-ink-muted" />}
        </button>
        {!inDrawer && <BoardMenu b={b} reloadWs={reloadWs} record={record} onArchive={setDeleting} folders={b.workspaceId === currentId ? ws?.folders ?? [] : []}
          className="mr-1 hidden size-6 shrink-0 place-items-center rounded-full text-ink-muted hover:bg-line hover:text-ink focus-visible:grid group-hover:grid" size={14} />}
      </div>
    );
    const heading = "px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-ink-muted";
    /** one folder and its boards; folder null = the boards that are in no folder */
    const shelf = (folder: Folder | null) => {
      if (!ws) return null;
      const dragOk = canArrange && !q;
      const list = inFolder(ws.boards, folder?.id ?? null).filter((b) => b.name.toLowerCase().includes(q));
      if (list.length === 0 && (q || !folder)) return null;
      const shut = !!folder && closed.has(folder.id) && !q;
      return (
        <div key={folder?.id ?? "none"} data-drop={folder ? "folder" : undefined} data-drop-id={folder?.id}
          className={folder ? "mt-1.5" : undefined}>
          {folder ? (
            <div className="group/f flex items-center">
              {dragOk && <Grip label={folder.name} className="h-7 w-5" onPointerDown={(e) => startDrag(e, { kind: "folder", id: folder.id, label: folder.name, onDrop: dropFolder })} />}
              <button onClick={() => toggleFolder(folder.id)} aria-expanded={!shut} title="Folder"
                className={cx("flex min-w-0 flex-1 items-center gap-1 py-1 pr-1 text-left text-[11px] font-semibold uppercase tracking-wide text-ink-muted hover:text-ink", dragOk ? "pl-0.5" : "pl-3")}>
                <ChevronDown size={12} className={cx("shrink-0 transition-transform", shut && "-rotate-90")} />
                <span className="min-w-0 truncate">{folder.name}</span>
                {folder.privacy === "private" && <Lock size={11} className="shrink-0" aria-label="Private folder" />}
                <span className="flex-1" />
                <span className="font-normal">{list.length}</span>
              </button>
              {folder.canManage && (
                <button aria-label={`Options for the folder ${folder.name}`} title="Rename, share, reorder its boards, move or remove" onClick={() => { if (inDrawer) closeDrawer(); setFolderEdit(folder); }}
                  className={cx("mr-1 size-6 shrink-0 place-items-center rounded-full text-ink-muted hover:bg-line hover:text-ink", inDrawer ? "grid" : "hidden focus-visible:grid group-hover/f:grid")}>
                  <MoreHorizontal size={14} />
                </button>
              )}
            </div>
          ) : ws.folders.length > 0 && <div className={heading}>Not in a folder</div>}
          <div data-drag-hide={folder ? "folder" : undefined}>
            {!shut && list.map(boardRow)}
            {!shut && list.length === 0 && <div className="px-3 py-1 text-xs italic text-ink-muted">Empty folder</div>}
          </div>
        </div>
      );
    };
    return (
      <div className={cx("flex min-h-0 flex-1 flex-col py-3", collapsed ? "px-2" : "px-3")}>
        {!inDrawer && <button aria-haspopup="menu" aria-expanded={menu === "team"} onClick={(e) => { setTeamAnchor(desktop ? e.currentTarget.getBoundingClientRect() : null); open("team"); }} title={collapsed ? `${current.name} — switch team` : "Switch team"}
          className={cx("mb-2 flex shrink-0 items-center gap-2 rounded-lg text-left hover:bg-line/50", collapsed ? "justify-center py-1.5" : "border border-line px-2 py-1.5")}>
          <TeamIcon team={current} size={24} />
          {!collapsed && <span className="min-w-0 flex-1 truncate text-sm font-semibold">{current.name}</span>}
          {!collapsed && <ChevronDown size={14} className="shrink-0 text-ink-muted" />}
        </button>}
        <nav className="flex shrink-0 flex-col gap-1">
          <NavRow icon={Star} label="Favourites" collapsed={collapsed} active={listing && area === "favs"} onClick={() => go("/favourites")} />
          <NavRow icon={LayoutGrid} label="Boards" collapsed={collapsed} active={listing && area === "boards"} onClick={() => go("/")} />
          <NavRow icon={Users} label="Team" collapsed={collapsed} active={page === "team" || page === "import"} onClick={() => go("/team")} />
          <NavRow icon={Archive} label="Archive" collapsed={collapsed} active={page === "archive"} onClick={() => go("/archive")} />
          <NavRow icon={History} label="History" collapsed={collapsed} active={page === "history"} onClick={() => go("/history")} />
        </nav>
        {collapsed || !listing ? <div className="min-h-0 flex-1" /> : (
          <div className="mt-3 flex min-h-0 flex-1 flex-col border-t border-line pt-2">
            <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-1">
              {!ws ? <Spinner className="py-4" /> : area === "favs" ? (
                <>
                  <div className={heading}>Your favourites</div>
                  {ws.favourites.map(boardRow)}
                  {ws.favourites.length === 0 && <p className="px-3 py-1 text-xs text-ink-muted">Star a board and it shows here, whichever team it is in.</p>}
                </>
              ) : (
                <>
                  {ws.boards.length > 8 && <div className="mb-1"><SearchBox value={find} onChange={setFind} placeholder="Find a board" /></div>}
                  {shelf(null)}
                  {ws.folders.map(shelf)}
                  {current.role !== "guest" && !q && (
                    <button onClick={() => { if (inDrawer) closeDrawer(); setFolderEdit("new"); }}
                      className="mt-2 flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left text-xs font-medium text-ink-muted hover:bg-line/50 hover:text-ink">
                      <FolderPlus size={14} /> New folder
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        )}
        <div className="flex shrink-0 flex-col border-t border-line">
          <SideFoot collapsed={collapsed} onSettings={() => open("me")} settingsActive={menu === "me"} onFeedback={feedback} version={`${APP_NAME} ${VERSION}`} />
        </div>
      </div>
    );
  };
  // which list the sidebar shows: on a board, the one the board was opened from
  const area: "boards" | "favs" = page === "home" ? "boards" : page === "favs" ? "favs" : section;

  // one search box for the page in view: the open board's items, or "Find a board" on the home page
  const search = page === "board"
    ? <SearchBox value={boardQ} onChange={setBoardQ} placeholder="Search this board" />
    : page === "home" && ws && ws.boards.length > 8
      ? <SearchBox value={find} onChange={setFind} placeholder="Find a board" />
      : null;

  return (
    <div className="flex h-dvh flex-col">
      <div className="safe-t shrink-0 bg-card">
        <TopBar logo={logoUrl} name={APP_NAME} subtitle={SUBTITLE} markOnly={!desktop}
          onMenu={desktop ? toggleNav : openDrawer}
          onLogo={() => navigate("/")}
          search={wide ? search : undefined}
          onHelp={desktop ? () => setMenu("me") : undefined}
          bell={<NoticeBell count={me.unread + me.invites.length} onOpen={() => navigate("/inbox")} />}
          dark={theme === "dark"} onTheme={(d) => setTheme(d ? "dark" : "light")}
          account={<AccountButton name={me.user.name} picture={me.user.picture ?? undefined} title="Your account" onClick={() => setMenu("account")} />} />
      </div>
      {/* a newer release is being served: one quiet line, no floating dock on the web */}
      {update && (
        <div className="flex shrink-0 items-center justify-center gap-3 border-b border-line bg-accent-soft px-3 py-1.5 text-sm">
          <span className="min-w-0 truncate">A newer {APP_NAME[0] + APP_NAME.slice(1).toLowerCase()} is ready. Your work is already saved.</span>
          <button onClick={() => void update.install()} className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-accent px-3 py-1 text-xs font-semibold text-white hover:bg-accent-dark"><RefreshCw size={13} /> Reload</button>
        </div>
      )}
      {/* below the wide layout, search sits full-width directly under the top bar */}
      {!wide && search && (
        // on a board, scrolling folds this row away: the board page sets --fold as it goes
        <div id="fold-search" className="flex shrink-0 flex-col justify-end overflow-hidden bg-card" style={{ height: "calc(53px - var(--fold, 0px))" }}>
          <div className="h-[53px] shrink-0 border-b border-line px-2.5 py-2">{search}</div>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {desktop && (
          <aside className={cx("flex shrink-0 flex-col border-r border-line bg-card transition-[width] duration-150", navCollapsed ? "w-14" : "w-64")}>{side(false)}</aside>
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="relative flex min-h-0 flex-1 flex-col">
          {FindingBar && <Suspense fallback={null}><FindingBar onFound={reloadMe} /></Suspense>}
          <PullRefresh onRefresh={refresh} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
            {Invited && page === "home" && <Suspense fallback={null}><div className="p-3 pb-0 empty:hidden"><Invited onJoined={reloadMe} /></div></Suspense>}
            {me.invites.length > 0 && page !== "board" && page !== "inbox" && <InviteBanner invites={me.invites} reloadMe={reloadMe} />}
            {page === "board" && boardMatch && (
              <BoardPage key={boardMatch[1]} boardId={boardMatch[1]} itemId={boardMatch[2] ?? null} itemView={boardMatch[3] ? "updates" : "details"} ws={ws} me={me.user} teams={me.workspaces} onTeam={adoptTeam} reloadWs={reloadWs} q={boardQ} newItemTop={me.prefs?.newItemTop ?? false} />
            )}
            {page === "home" && <Home ws={ws} record={record} canCreate={current.role !== "guest"} reloadWs={reloadWs} find={find} onDelete={setDeleting}
              canArrange={canArrange} onDropFolder={dropFolder} onFolder={setFolderEdit} />}
            {page === "favs" && <Favourites ws={ws} record={record} reloadWs={reloadWs} onDelete={setDeleting} onDrop={dropFav} />}
            {page === "archive" && <ArchivePage ws={ws} reloadWs={reloadWs} />}
            {page === "history" && <HistoryPage teams={me.workspaces} reloadWs={reloadWs} />}
            {page === "import" && <ImportPage ws={ws} reloadWs={reloadWs} />}
            {page === "team" && <TeamPage ws={ws} me={me.user} reloadWs={reloadWs} reloadMe={reloadMe} />}
            {page === "inbox" && <InboxPage key={refreshes} reloadMe={reloadMe} unread={me.unread} invites={me.invites} />}
            {/* room for the last card to clear the undo bar */}
            {(page === "home" || page === "favs") && <div className="h-16" />}
          </PullRefresh>
          </div>
          {page !== "board" && (
            <nav className="safe-b flex shrink-0 border-t border-line bg-card md:hidden">
              {nav.map((n) => (
                <button key={n.key} onClick={() => navigate(n.to)}
                  className={cx("relative flex flex-1 flex-col items-center gap-0.5 pt-2 text-[11px] font-medium", page === n.key ? "text-accent" : "text-ink-muted")}>
                  <n.icon size={22} />
                  {n.label}
                </button>
              ))}
              <button onClick={() => { setTeamAnchor(null); setMenu("team"); }} aria-label={`Team: ${current.name}. Switch or create a team`} aria-haspopup="dialog"
                className={cx("flex min-w-0 flex-1 flex-col items-center gap-0.5 pt-1.5 text-[11px] font-medium", page === "team" ? "text-accent" : "text-ink-muted")}>
                <TeamIcon team={current} size={24} />
                <span className="max-w-full truncate px-1">{current.name}</span>
              </button>
            </nav>
          )}
        </div>
      </div>

      {/* phone: the sidebar slides in from the left */}
      {drawer && !desktop && (
        <div className="fixed inset-0 z-50 flex bg-black/50" onMouseDown={(e) => { if (e.target === e.currentTarget) closeDrawer(); }}>
          <aside role="dialog" aria-modal="true" aria-label="Menu" className="drawer-in safe-t safe-b flex h-full w-72 max-w-[85vw] flex-col bg-card shadow-2xl">
            <div className="flex h-14 shrink-0 items-center justify-between border-b border-line px-2.5">
              <Lockup logo={logoUrl} name={APP_NAME} subtitle={SUBTITLE} />
              <button aria-label="Close menu" onClick={closeDrawer} className="grid size-9 place-items-center rounded-full text-ink-muted hover:bg-line/50"><X size={18} /></button>
            </div>
            {side(true)}
          </aside>
        </div>
      )}

      {deleting && (
        <ArchiveBoard board={deleting} meId={me.user.id} onClose={() => setDeleting(null)}
          onArchived={async (answer) => {
            const gone = deleting.id;
            keep(record, `archived "${deleting.name}"`, answer);
            setDeleting(null);
            if (openBoardId === gone) navigate("/", true);
            await reloadWs();
          }} />
      )}
      {folderEdit && ws && (
        <FolderSheet workspaceId={current.id} folder={typeof folderEdit === "string" ? null : folderEdit} loose={folderEdit === "loose"}
          boards={folderEdit === "new" ? [] : inFolder(ws.boards, folderEdit === "loose" ? null : folderEdit.id)} onDropBoard={dropBoard}
          members={ws.members} meId={me.user.id} canArrange={canArrange}
          canMove={me.workspaces.some((t) => t.id !== current.id && (t.role === "owner" || t.role === "admin"))}
          onMove={() => { if (typeof folderEdit !== "string") { setFolderMove(folderEdit); setFolderEdit(null); } }}
          onClose={() => setFolderEdit(null)} onDone={async () => { setFolderEdit(null); await reloadWs(); }} />
      )}
      {folderMove && (
        <MoveFolder folder={folderMove} teams={me.workspaces.filter((t) => t.id !== current.id && (t.role === "owner" || t.role === "admin"))}
          onClose={() => setFolderMove(null)}
          onMoved={async (teamId) => { setFolderMove(null); await reloadMe(); setWsId(teamId); navigate("/"); }} />
      )}
      {menu === "team" && (
        <TeamsSheet teams={me.workspaces} currentId={current.id} onClose={() => setMenu(null)} anchor={teamAnchor}
          onPick={(id) => { setWsId(id); setMenu(null); navigate("/"); }}
          onSettings={(id) => { setWsId(id); setMenu(null); navigate("/team"); }}
          onOrder={async (ids) => { await api("PUT", "/api/me/teams", { ids }).catch(() => toast("That order didn't save.")); await reloadMe(); }}
          onFound={reloadMe}
          onCreated={async (id) => { await reloadMe(); setWsId(id); setMenu(null); navigate("/"); }} />
      )}
      {menu === "account" && (
        <Sheet title="Your Google account" onClose={() => setMenu(null)}>
          <div className="space-y-3 p-4">
            <div className="flex items-center gap-3">
              <AccountButton name={me.user.name} picture={me.user.picture ?? undefined} title={me.user.name} onClick={() => {}} />
              <span className="min-w-0 flex-1"><span className="block truncate font-medium">{me.user.name}</span><span className="block truncate text-sm text-ink-muted">{me.user.email}</span></span>
            </div>
            <p className="text-sm text-ink-muted">You are signed in with this Google account. Your name and picture come from it. To use another account, sign out and sign in with that one.</p>
            <Button className="w-full" onClick={signOut}><LogOut size={16} /> Sign out</Button>
          </div>
        </Sheet>
      )}
      {menu === "me" && (
        <Sheet title="Settings" onClose={() => setMenu(null)}>
          <div className="space-y-3 p-4">
            <div className="rounded-xl border border-line p-3 text-sm">
              <p className="mb-2 font-semibold">Where new items go</p>
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-shell p-1">
                {[false, true].map((top) => {
                  const on = (me.prefs?.newItemTop ?? false) === top;
                  return (
                    <button key={String(top)} aria-pressed={on} disabled={on}
                      onClick={() => void api("PATCH", "/api/me", { newItemTop: top }).then(reloadMe).catch(() => toast("That didn't save."))}
                      className={cx("rounded-md px-2.5 py-2 text-left", on ? "bg-card shadow-sm" : "text-ink-muted hover:text-ink")}>
                      <span className="block font-medium">{top ? "At the top" : "At the bottom"}</span>
                      <span className="block text-xs">{top ? "“Add item” sits above each group, and what you add appears first." : "“Add item” sits under each group, and what you add appears last."}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="rounded-xl border border-line p-3 text-sm">
              <p className="mb-2 font-semibold">How {APP_NAME[0] + APP_NAME.slice(1).toLowerCase()} is organised</p>
              <dl className="space-y-1.5 text-ink-muted">
                {([
                  ["Team", "the people you work with. Everything below belongs to one team."],
                  ["Folder", "a shelf in the sidebar that holds boards, e.g. one per channel or project."],
                  ["Board", "one table of work, e.g. a video pipeline or a sponsor list."],
                  ["Group", "a coloured section inside a board, e.g. To do, Filming, Done."],
                  ["Item", "one row in a group: a video, a task, a deal."],
                ] as const).map(([term, what]) => (
                  <div key={term} className="flex gap-2"><dt className="w-14 shrink-0 font-semibold text-ink">{term}</dt><dd className="min-w-0">{what}</dd></div>
                ))}
              </dl>
              <p className="mt-2 text-ink-muted">Nothing is ever thrown away: boards, groups, items, columns and rules are archived, and can be restored.</p>
            </div>

            <WhatsNew update={update} />

            <div className="rounded-xl border border-line p-3 text-sm">
              <p className="font-semibold">{APP_NAME} · {SUBTITLE}</p>
              <p className="text-ink-muted">Version {VERSION}{config.release ? ` · release ${config.release}` : ""}</p>
              <p className="mt-2 text-ink-muted">Made by Tool Smithy, which exists to share free, useful tools. Open source, MIT licence.</p>
              <p className="mt-1 text-ink-muted">Your team's data lives on your own server and goes nowhere else.</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button onClick={() => window.open(WEBSITE_URL, "_blank", "noopener")}><ExternalLink size={15} /> More Tool Smithy apps</Button>
                <Button onClick={feedback}>Send feedback</Button>
              </div>
            </div>
          </div>
        </Sheet>
      )}
    </div>
  );
}

/** The changelog, newest first: the latest entry open, the rest folded. */
function WhatsNew({ update }: { update: { install: () => Promise<void> } | null }) {
  const entries = parseChangelog(changelog);
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line p-3 text-sm">
        <p className="min-w-0 flex-1 font-semibold">What's new</p>
        {update && <Button kind="primary" onClick={() => void update.install()}><RefreshCw size={15} /> Reload for the newest</Button>}
        <Button onClick={() => setOpen(true)}>Show the change notes</Button>
      </div>
    );
  }
  return (
    <div className="rounded-xl border border-line p-3 text-sm">
      <div className="mb-2 flex items-center gap-2">
        <p className="min-w-0 flex-1 font-semibold">What's new</p>
        {update && <Button kind="primary" onClick={() => void update.install()}><RefreshCw size={15} /> Reload for the newest</Button>}
        <Button onClick={() => setOpen(false)}>Hide</Button>
      </div>
      {(all ? entries : entries.slice(0, 1)).map((e) => (
        <div key={e.version + e.when} className="mb-3 last:mb-0">
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-muted">{e.version}{e.when ? ` · ${e.when}` : ""}</p>
          <Notes text={e.body} />
        </div>
      ))}
      {entries.length > 1 && <button className="mt-1 text-xs font-medium text-accent hover:underline" onClick={() => setAll((v) => !v)}>{all ? "Show only the latest" : `Show all ${entries.length} versions`}</button>}
    </div>
  );
}

/** The teams a person is on: switch, open one's settings, put them in order, or start a new one. */
function TeamsSheet({ teams, currentId, onPick, onSettings, onOrder, onCreated, onFound, onClose, anchor }: {
  /** more teams arrived from Google Drive */ onFound: () => Promise<void>;
  teams: Workspace[]; currentId: string; onClose: () => void;
  /** on a computer: the button it drops down from, instead of opening as a sheet */
  anchor?: DOMRect | null;
  onPick: (id: string) => void; onSettings: (id: string) => void; onOrder: (ids: string[]) => Promise<void>; onCreated: (id: string) => void;
}) {
  /** reordering: the cog of each row becomes a handle until this is switched off or the sheet is closed */
  const [sorting, setSorting] = useState(false);
  const [order, setOrder] = useState<string[] | null>(null);
  const list = order ? order.flatMap((id) => teams.filter((t) => t.id === id)) : teams;
  const drop = (d: Drop) => {
    const moved = list.find((t) => t.id === d.id);
    if (!moved) return;
    const ids = reorder(list, moved, d).map((t) => t.id);
    setOrder(ids);
    void onOrder(ids);
  };
  if (anchor) {
    return (
      <Popover anchor={anchor} onClose={onClose} width={Math.max(280, Math.round(anchor.width))} align="left">
        <div role="menu" aria-label="Your teams">
          <div className="flex items-center px-2 pb-1">
            <span className="min-w-0 flex-1 text-[11px] font-semibold uppercase tracking-wide text-ink-muted">Your teams</span>
            {teams.length > 1 && (
              <button aria-pressed={sorting} title={sorting ? "Stop reordering" : "Reorder your teams"} onClick={() => setSorting((v) => !v)}
                className={cx("flex h-6 items-center gap-1 rounded-full px-2 text-xs font-medium", sorting ? "bg-accent text-white" : "text-ink-muted hover:bg-line/50")}>
                <ArrowUpDown size={12} />{sorting ? "Done" : "Reorder"}
              </button>
            )}
          </div>
          <div>
            {list.map((w) => (
              <div key={w.id} data-drop="team" data-drop-id={w.id} className={cx("flex items-center rounded-lg", w.id === currentId ? "bg-accent-soft" : !sorting && "hover:bg-line/50")}>
                <button role="menuitem" disabled={sorting} onClick={() => onPick(w.id)} className="flex min-w-0 flex-1 items-center gap-2.5 px-2 py-1.5 text-left">
                  <TeamIcon team={w} size={26} />
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{w.name}</span><span className="block text-[11px] capitalize leading-tight text-ink-muted">{w.role}</span></span>
                </button>
                {sorting
                  ? <Grip label={w.name} className="size-9" onPointerDown={(e) => startDrag(e, { kind: "team", id: w.id, label: w.name, onDrop: drop })} />
                  : <button aria-label={`People and settings of ${w.name}`} title={`People and settings of ${w.name}`} onClick={() => onSettings(w.id)}
                      className="mr-0.5 grid size-8 shrink-0 place-items-center rounded-full text-ink-muted hover:bg-line/60 hover:text-ink"><Settings size={15} /></button>}
              </div>
            ))}
          </div>
          <NewTeam onCreated={onCreated} compact />
          {FindMore && <Suspense fallback={null}><FindMore onFound={onFound} /></Suspense>}
        </div>
      </Popover>
    );
  }
  return (
    <Sheet onClose={onClose} title={
      <span className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate">Your teams</span>
        {teams.length > 1 && (
          <button aria-pressed={sorting} aria-label={sorting ? "Stop reordering" : "Reorder your teams"} title={sorting ? "Stop reordering" : "Reorder your teams"} onClick={() => setSorting((v) => !v)}
            className={cx("flex h-9 items-center gap-1.5 rounded-full px-3 text-sm font-medium", sorting ? "bg-accent text-white" : "text-ink-muted hover:bg-line/50")}>
            <ArrowUpDown size={16} />{sorting ? "Done" : "Reorder"}
          </button>
        )}
      </span>}>
      <div className="p-2">
        <div>
          {list.map((w) => (
            <div key={w.id} data-drop="team" data-drop-id={w.id} className={cx("flex items-center rounded-xl", w.id === currentId ? "bg-accent-soft" : !sorting && "hover:bg-line/50")}>
              <button disabled={sorting} onClick={() => onPick(w.id)} className="flex min-w-0 flex-1 items-center gap-3 px-3 py-3 text-left">
                <TeamIcon team={w} size={36} />
                <span className="min-w-0 flex-1"><span className="block truncate font-medium">{w.name}</span><span className="block text-xs capitalize text-ink-muted">{w.role}</span></span>
              </button>
              {sorting
                ? <Grip label={w.name} className="size-12" onPointerDown={(e) => startDrag(e, { kind: "team", id: w.id, label: w.name, onDrop: drop })} />
                : <button aria-label={`People and settings of ${w.name}`} title={`People and settings of ${w.name}`} onClick={() => onSettings(w.id)}
                    className="mr-1 grid size-11 shrink-0 place-items-center rounded-full text-ink-muted hover:bg-line/60 hover:text-ink"><Settings size={19} /></button>}
            </div>
          ))}
        </div>
        <NewTeam onCreated={onCreated} />
        {FindMore && <Suspense fallback={null}><FindMore onFound={onFound} /></Suspense>}
      </div>
    </Sheet>
  );
}

function NewTeam({ onCreated, compact }: { onCreated: (id: string) => void; compact?: boolean }) {
  const [name, setName] = useState("");
  const { run, busy } = useAction();
  return (
    <form className={cx("flex gap-2 border-t border-line", compact ? "mt-1.5 px-1 pb-0.5 pt-2" : "mt-2 p-3")}
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await run(() => api<{ id: string }>("POST", "/api/workspaces", { name }));
        if (r) onCreated(r.id);
      }}>
      <input className={inputCls} placeholder="New team name" value={name} onChange={(e) => setName(e.target.value)} />
      <Button type="submit" kind="primary" busy={busy} disabled={!name.trim()}>Create</Button>
    </form>
  );
}

function InviteBanner({ invites, reloadMe }: { invites: Invite[]; reloadMe: () => Promise<void> }) {
  return <div className="p-3"><InviteCards invites={invites} reloadMe={reloadMe} /></div>;
}

/** First visit: no team yet. One obvious thing to do at a time. */
function Welcome({ me, config, reloadMe, onSignOut }: { me: Me; config: Config; reloadMe: () => Promise<void>; onSignOut: () => void }) {
  const { run, busy } = useAction();
  return (
    <div className="mx-auto flex h-dvh max-w-md flex-col justify-center gap-4 overflow-y-auto p-6">
      <div className="flex items-center gap-3"><Logo size={44} /><div><h1 className="text-xl font-bold">Welcome, {me.user.name.split(" ")[0]}</h1><p className="text-sm text-ink-muted">{APP_NAME} · {SUBTITLE}</p></div></div>
      {me.invites.length > 0 ? (
        <>
          <p className="text-sm text-ink-muted">You've been invited to a team. Join it to see its boards.</p>
          <div className="-mx-3"><InviteBanner invites={me.invites} reloadMe={reloadMe} /></div>
        </>
      ) : (
        <p className="text-sm text-ink-muted">A team is where your boards and people live. Start one below — or ask a teammate to invite <b>{me.user.email}</b> and their invite will appear here.</p>
      )}
      {Invited && <Suspense fallback={null}><Invited onJoined={reloadMe} /></Suspense>}
      {FindTeams && <Suspense fallback={null}><FindTeams onFound={reloadMe} /></Suspense>}
      <div className="rounded-xl border border-line bg-card"><NewTeam onCreated={() => void reloadMe()} /></div>
      {config.devLogin && (
        <Button busy={busy} onClick={() => run(async () => { await api("POST", "/api/dev/seed"); await reloadMe(); })}>
          Load a sample team (development only)
        </Button>
      )}
      <Button kind="ghost" onClick={onSignOut}>Sign out</Button>
    </div>
  );
}

/** One board as a card (the Boards and Favourites pages). `drag` = it carries a handle of that kind. */
/** The "…" on a board: favourite and archive live here, out of the way. */
function BoardMenu({ b, reloadWs, onArchive, className, size, folders, record }: {
  /** remembers what was done, for Undo */
  record: (step: Step) => void;
  b: BoardSummary; reloadWs: () => Promise<void>; onArchive: (b: BoardSummary) => void; className: string; size: number;
  /** folders the board could be moved to */
  folders: Folder[];
}) {
  const toast = useToast();
  const moveTo = (folderId: string | null) => {
    setAt(null);
    void api("PATCH", `/api/boards/${b.id}`, { folderId }).then((r) => { keep(record, `moved "${b.name}" to another folder`, r); return reloadWs(); })
      .catch((e) => toast(e instanceof Error ? e.message : "That didn't save."));
  };
  const places = b.access === "manage" ? folders.filter((f) => f.id !== b.folderId) : [];
  const [at, setAt] = useState<DOMRect | null>(null);
  const row = "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-normal text-ink hover:bg-shell";
  return (
    // clicks in here must not reach the card or row underneath
    <span className="contents" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key !== "Escape") e.stopPropagation(); }}>
      <button aria-label={`Options for ${b.name}`} title="Favourite, move to a folder, archive" aria-haspopup="menu" className={className}
        onClick={(e) => setAt(e.currentTarget.getBoundingClientRect())}><MoreHorizontal size={size} /></button>
      {at && (
        <Popover anchor={at} onClose={() => setAt(null)} width={230}>
          <button className={row} onClick={() => {
            setAt(null);
            const on = !b.favourite;
            void api("PUT", `/api/boards/${b.id}/favourite`, { on }).then((r) => { keep(record, on ? `added "${b.name}" to favourites` : `took "${b.name}" out of favourites`, r); return reloadWs(); }).catch(() => {});
          }}>
            <Star size={16} className={b.favourite ? "fill-warn text-warn" : "text-ink-muted"} /> {b.favourite ? "Remove from favourites" : "Add to favourites"}
          </button>
          {(places.length > 0 || (b.access === "manage" && b.folderId)) && (
            <div className="my-1 border-y border-line py-1">
              <div className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-ink-muted">Move to folder</div>
              {places.map((f) => <button key={f.id} className={row} onClick={() => moveTo(f.id)}><FolderInput size={16} className="shrink-0 text-ink-muted" /><span className="min-w-0 truncate">{f.name}</span></button>)}
              {b.folderId && <button className={row} onClick={() => moveTo(null)}><FolderInput size={16} className="shrink-0 text-ink-muted" /> Not in a folder</button>}
            </div>
          )}
          {b.access === "manage" && (
            <button className={row} onClick={() => { setAt(null); onArchive(b); }}><Archive size={16} className="text-ink-muted" /> Archive board…</button>
          )}
        </Popover>
      )}
    </span>
  );
}

function BoardCard({ b, here, reloadWs, onDelete, drag, folders, record }: {
  record: (step: Step) => void;
  b: BoardSummary; /** the team in view */ here: string; reloadWs: () => Promise<void>; onDelete: (b: BoardSummary) => void;
  drag?: { kind: string; onDrop: (d: Drop) => void };
  /** the folders it could be moved to (its own team's) */
  folders?: Folder[];
}) {
  return (
    <div role="button" tabIndex={0} onClick={() => navigate(`/b/${b.id}`)} onKeyDown={(e) => { if (e.key === "Enter") navigate(`/b/${b.id}`); }}
      data-drop={drag?.kind} data-drop-id={b.id}
      className={cx("flex min-w-0 cursor-pointer items-center gap-1 rounded-xl border border-line bg-card py-1.5 pr-1.5 text-left active:bg-shell md:hover:border-accent", drag ? "pl-1" : "pl-3")}>
      {drag && <Grip label={b.name} className="h-10 w-6" onPointerDown={(e) => startDrag(e, { kind: drag.kind, id: b.id, label: b.name, onDrop: drag.onDrop })} />}
      <BoardIcon icon={b.icon} size={18} className="mr-1.5" />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5 font-semibold"><span className="min-w-0 truncate">{b.name}</span>{b.privacy === "private" && <Lock size={13} className="shrink-0 text-ink-muted" />}{b.favourite && <Star size={12} className="shrink-0 fill-warn text-warn" aria-label="A favourite" />}</span>
        <span className="block truncate text-xs text-ink-muted">{b.itemCount} {b.itemCount === 1 ? "item" : "items"}{b.access === "view" ? " · view only" : ""}{b.workspaceId !== here && b.workspaceName ? ` · ${b.workspaceName}` : ""}</span>
      </span>
      <BoardMenu b={b} reloadWs={reloadWs} record={record} onArchive={onDelete} folders={folders ?? []} size={18}
        className="grid size-9 shrink-0 place-items-center rounded-full text-ink-muted hover:bg-line/50 hover:text-ink" />
    </div>
  );
}

function Home({ ws, canCreate, reloadWs, find, onDelete, canArrange, onDropFolder, onFolder, record }: {
  record: (step: Step) => void;
  ws: WsDetail | null; canCreate: boolean; reloadWs: () => Promise<void>;
  /** open the archive warning for a board (offered only on boards the person manages) */
  onDelete: (b: BoardSummary) => void;
  /** "Find a board", typed in the shell's search box */
  find: string;
  /** the team's owner and admins put boards in order and in folders here, by the handles */
  canArrange: boolean; onDropFolder: (d: Drop) => void;
  /** make a folder ("new"), or open one's options */
  onFolder: (f: Folder | "new" | "loose") => void;
}) {
  const [adding, setAdding] = useState(false);
  if (!ws) return <Spinner label="Loading boards…" className="py-16" />;
  const q = find.trim().toLowerCase();
  const shown = ws.boards.filter((b) => b.name.toLowerCase().includes(q));
  const dragOk = canArrange && !q;
  const shelf = (folder: Folder | null) => {
    const list = inFolder(shown, folder?.id ?? null);
    if (list.length === 0 && (q || !folder)) return null;
    return (
      <div key={folder?.id ?? "none"} className="pb-4" data-drop={folder ? "mfolder" : undefined} data-drop-id={folder?.id}>
        {folder ? (
          <div className="mb-2 flex items-center gap-1 pt-2">
            {dragOk && ws.folders.length > 1 && <Grip label={folder.name} className="-ml-1 h-7 w-5" onPointerDown={(e) => startDrag(e, { kind: "mfolder", id: folder.id, label: folder.name, onDrop: onDropFolder })} />}
            <h2 className="flex min-w-0 flex-1 items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-ink-muted"><span className="min-w-0 truncate">{folder.name}</span>{folder.privacy === "private" && <Lock size={12} className="shrink-0" aria-label="Private folder" />}</h2>
            {folder.canManage && (
              <button aria-label={`Options for the folder ${folder.name}`} title="Rename, share, reorder its boards, move or remove" onClick={() => onFolder(folder)}
                className="grid size-7 shrink-0 place-items-center rounded-full text-ink-muted hover:bg-line/60 hover:text-ink"><MoreHorizontal size={16} /></button>
            )}
          </div>
        ) : ws.folders.length > 0 && (
          <div className="mb-2 flex items-center gap-1">
            <h2 className="min-w-0 flex-1 text-xs font-semibold uppercase tracking-wide text-ink-muted">Not in a folder</h2>
            {canArrange && !q && list.length > 1 && (
              <button aria-label="Put the boards outside a folder in order" title="Reorder these boards" onClick={() => onFolder("loose")}
                className="grid size-7 shrink-0 place-items-center rounded-full text-ink-muted hover:bg-line/60 hover:text-ink"><MoreHorizontal size={16} /></button>
            )}
          </div>
        )}
        <div data-drag-hide={folder ? "mfolder" : undefined}>
          {list.length === 0
            ? <p className="rounded-xl border border-dashed border-line px-3 py-2 text-xs text-ink-muted">This folder is empty. Put a board in it from the board's "…" menu.</p>
            : <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">{list.map((b) => <BoardCard key={b.id} b={b} here={ws.workspace.id} reloadWs={reloadWs} onDelete={onDelete} folders={ws.folders} record={record} />)}</div>}
        </div>
      </div>
    );
  };
  return (
    <div className="mx-auto max-w-3xl p-3 md:p-6">
      <div className="mb-3 flex items-center gap-2">
        <h1 className="min-w-0 flex-1 text-lg font-bold">Boards</h1>
        {canCreate && <Button onClick={() => onFolder("new")}><FolderPlus size={16} /> New folder</Button>}
        {canCreate && <Button kind="primary" onClick={() => setAdding(true)}><Plus size={16} /> New board</Button>}
      </div>
      {ws.boards.length === 0 && (
        <p className="rounded-xl border border-dashed border-line p-8 text-center text-sm text-ink-muted">
          {canCreate ? "No boards yet. A board is a table of the things you track: videos, tasks, sponsor deals." : "Nobody has shared a board with you yet."}
        </p>
      )}
      {shelf(null)}
      {ws.folders.map(shelf)}
      {adding && <NewBoard workspaceId={ws.workspace.id} folders={ws.folders} onClose={() => setAdding(false)} />}
    </div>
  );
}

/** Your starred boards, from every team you are on, in your own order. */
function Favourites({ ws, reloadWs, onDelete, onDrop, record }: { record: (step: Step) => void; ws: WsDetail | null; reloadWs: () => Promise<void>; onDelete: (b: BoardSummary) => void; onDrop: (d: Drop) => void }) {
  if (!ws) return <Spinner label="Loading favourites…" className="py-16" />;
  const drag = ws.favourites.length > 1 ? { kind: "fav", onDrop } : undefined;
  return (
    <div className="mx-auto max-w-3xl p-3 md:p-6">
      <h1 className="mb-3 flex items-center gap-2 text-lg font-bold"><Star size={18} className="fill-warn text-warn" /> Favourites</h1>
      {ws.favourites.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line p-8 text-center text-sm text-ink-muted">
          Nothing starred yet. Tap the star on a board and it shows here, whichever team it is in.
        </p>
      ) : <div className="grid grid-cols-1 gap-2">{ws.favourites.map((b) => <BoardCard key={b.id} b={b} here={ws.workspace.id} reloadWs={reloadWs} onDelete={onDelete} drag={drag} record={record} />)}</div>}
    </div>
  );
}

/** Make a folder; or rename one, put its boards in order, move it to another team, or remove it. */
function FolderSheet({ workspaceId, folder, boards, onDropBoard, canMove, onMove, onClose, onDone, members, meId, canArrange, loose }: {
  workspaceId: string; folder: Folder | null; boards: BoardSummary[]; onDropBoard: (d: Drop) => void;
  /** there is another team this person is an owner or admin of */
  canMove: boolean; onMove: () => void;
  onClose: () => void; onDone: () => Promise<void>;
  members: Member[]; meId: string; /** may put boards in order (the team's owner and admins) */ canArrange: boolean;
  /** only put the boards that are in no folder in order */
  loose?: boolean;
}) {
  const [name, setName] = useState(folder?.name ?? "");
  const [privacy, setPrivacy] = useState<"open" | "private">(folder?.privacy ?? "open");
  const [chosen, setChosen] = useState<Set<string>>(new Set([meId]));
  const [ready, setReady] = useState(!folder);
  const { run, busy } = useAction();
  const act = (fn: () => Promise<unknown>) => run(async () => { await fn(); await onDone(); });
  const n = boards.length;
  useEffect(() => {
    if (!folder) return;
    let live = true;
    void api<{ members: string[] }>("GET", `/api/folders/${folder.id}/members`)
      .then((r) => { if (live) { setChosen(new Set([...r.members, meId])); setReady(true); } })
      .catch(() => { if (live) setReady(true); });
    return () => { live = false; };
  }, [folder, meId]);
  const save = async () => {
    const share = { privacy, ...(privacy === "private" ? { members: [...chosen] } : {}) };
    const id = folder ? folder.id : (await api<{ id: string }>("POST", `/api/workspaces/${workspaceId}/folders`, { name, privacy })).id;
    if (folder || privacy === "private") await api("PATCH", `/api/folders/${id}`, { name, ...share });
  };
  const order = (
    <div>
      <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-ink-muted">{loose ? "Boards not in a folder" : "Boards in this folder"}{n > 1 && canArrange ? ": drag to reorder" : ""}</span>
      <div className="max-h-[50vh] overflow-y-auto rounded-xl border border-line" data-zone="board" data-zone-id={folder?.id ?? ""}>
        {boards.map((b) => (
          <div key={b.id} data-drop="board" data-drop-id={b.id} className="flex items-center gap-1.5 border-b border-line bg-card px-1.5 py-1.5 text-sm last:border-0">
            {n > 1 && canArrange && <Grip label={b.name} className="h-8 w-7" onPointerDown={(e) => startDrag(e, { kind: "board", id: b.id, label: b.name, onDrop: onDropBoard })} />}
            <BoardIcon icon={b.icon} size={15} />
            <span className="min-w-0 flex-1 truncate">{b.name}</span>
          </div>
        ))}
      </div>
    </div>
  );
  if (loose) return <Sheet title="Order of boards" onClose={onClose}><div className="p-4">{order}</div></Sheet>;
  return (
    <Sheet title={folder ? "Folder" : "New folder"} onClose={onClose}>
      <form className="space-y-4 p-4"
        onSubmit={(e) => { e.preventDefault(); if (name.trim()) void act(save); }}>
        <Field label="Folder name" hint="A folder is a shelf in the sidebar that holds boards.">
          <input autoFocus={!folder} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Main channel" />
        </Field>
        <Field label="Who can see it">
          <div className="grid grid-cols-2 gap-2">
            {(["open", "private"] as const).map((p) => (
              <button type="button" key={p} onClick={() => setPrivacy(p)} aria-pressed={privacy === p}
                className={cx("rounded-lg border p-3 text-left text-sm", privacy === p ? "border-accent bg-accent-soft" : "border-line")}>
                <span className="flex items-center gap-1.5 font-semibold">{p === "private" ? <Lock size={14} /> : <Users size={14} />}{p === "open" ? "Whole team" : "Private"}</span>
                <span className="mt-1 block text-xs text-ink-muted">{p === "open" ? "Everyone on the team sees the folder." : "Only the people you tick see it and its boards, not even team owners."}</span>
              </button>
            ))}
          </div>
        </Field>
        {privacy === "private" && (!ready ? <Spinner label="Loading who it is shared with…" /> : (
          <div>
            <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-ink-muted">People who can see this folder</span>
            <div className="max-h-56 overflow-y-auto rounded-xl border border-line">
              {members.map((m) => (
                <label key={m.id} className="flex cursor-pointer items-center gap-2.5 border-b border-line px-3 py-2 text-sm last:border-0">
                  <input type="checkbox" className="size-4 accent-[var(--color-accent)]" checked={chosen.has(m.id)} disabled={m.id === meId}
                    onChange={(e) => setChosen((c) => { const x = new Set(c); if (e.target.checked) x.add(m.id); else x.delete(m.id); return x; })} />
                  <Avatar name={m.name} picture={m.picture} size={24} />
                  <span className="min-w-0 flex-1 truncate">{m.name}{m.id === meId && <span className="text-ink-muted"> (you)</span>}</span>
                </label>
              ))}
            </div>
            <p className="mt-1 text-xs text-ink-muted">Inside the folder each board keeps its own sharing: a private board still shows only to the people added to it.</p>
          </div>
        ))}
        <Button type="submit" kind="primary" busy={busy} disabled={!name.trim() || !ready} className="w-full">{folder ? "Save" : "Create folder"}</Button>
        {folder && n > 0 && order}
        {folder && (
          <div className="flex flex-wrap gap-2 border-t border-line pt-3">
            {canMove && <Button onClick={onMove}><ArrowRightLeft size={16} /> Move to another team…</Button>}
            <ConfirmButton busy={busy} confirm="Yes, delete folder" onConfirm={() => void act(() => api("DELETE", `/api/folders/${folder.id}`))}>Delete folder…</ConfirmButton>
          </div>
        )}
        {folder && (
          <p className="text-xs text-ink-muted">
            Deleting a folder keeps its boards: {n === 0 ? "this one is empty." : `the ${n === 1 ? "board" : `${n} boards`} inside ${n === 1 ? "moves" : "move"} to "Not in a folder".`}
          </p>
        )}
      </form>
    </Sheet>
  );
}

function NewBoard({ workspaceId, folders, onClose }: { workspaceId: string; folders: Folder[]; onClose: () => void }) {
  const [name, setName] = useState("");
  const [folderId, setFolderId] = useState("");
  const [privacy, setPrivacy] = useState<"open" | "private">("open");
  const { run, busy } = useAction();
  return (
    <Sheet title="New board" onClose={onClose}>
      <form className="space-y-4 p-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const r = await run(() => api<{ id: string }>("POST", `/api/workspaces/${workspaceId}/boards`, { name, privacy, folderId: folderId || null }));
          if (r) { onClose(); navigate(`/b/${r.id}`); }
        }}>
        <Field label="Name"><input autoFocus className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Video pipeline" /></Field>
        {folders.length > 0 && (
          <Field label="Folder">
            <select className={inputCls} value={folderId} onChange={(e) => setFolderId(e.target.value)}>
              <option value="">Not in a folder</option>
              {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </Field>
        )}
        <Field label="Who can see it">
          <div className="grid grid-cols-2 gap-2">
            {(["open", "private"] as const).map((p) => (
              <button type="button" key={p} onClick={() => setPrivacy(p)}
                className={cx("rounded-lg border p-3 text-left text-sm", privacy === p ? "border-accent bg-accent-soft" : "border-line")}>
                <span className="flex items-center gap-1.5 font-semibold">{p === "private" ? <Lock size={14} /> : <Users size={14} />}{p === "open" ? "Whole team" : "Private"}</span>
                <span className="mt-1 block text-xs text-ink-muted">{p === "open" ? "Everyone on the team, except guests." : "Only the people you add — not even team owners."}</span>
              </button>
            ))}
          </div>
        </Field>
        <Button type="submit" kind="primary" busy={busy} disabled={!name.trim()} className="w-full">Create board</Button>
      </form>
    </Sheet>
  );
}
