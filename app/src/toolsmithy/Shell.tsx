/* ToolSmithy shell kit — KIT FILE, identical in every app.
   Source of truth: `ToolSmithy Master Reference\kit\Shell.tsx`.
   Never edit the copy inside an app; change it in the master kit and
   run `python sync-kit.py` there (TSMR §3a).

   The family layout (TSMR §3a), same place in every app:
     top left     hamburger + logo + NAME / subtitle
     top centre   search (only on apps or screens that have one)
     top right    app extras · help · notifications · light/dark · account
     bottom left  Settings + Send feedback (foot of the sidebar)        */
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Bell, ChevronDown, CircleQuestionMark, Menu, MessageSquareWarning, Moon,
  Search, Settings, Sun, UserRound, X, type LucideIcon,
} from "lucide-react";
import {
  FAMILY, HOME_LOGO, HOME_URL, addressOf, branchHere, branchOf,
  type Branch,
} from "./Apps";

export const KIT_VERSION = 7;

/** Where "Send feedback" goes in every app. */
export const FEEDBACK_URL = "https://www.patreon.com/c/ToolSmithy";

/* ---------- small parts ---------- */

/** The round 36px button every top-bar control uses. */
export function BarButton({ title, onClick, active, badge, children }: {
  title: string;
  onClick?: () => void;
  active?: boolean;
  badge?: number;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      className={"relative grid size-9 shrink-0 cursor-pointer " +
        "place-items-center rounded-full transition-colors " +
        (active
          ? "bg-accent-soft text-accent-dark dark:text-accent"
          : "text-ink-muted hover:bg-shell hover:text-ink")}
    >
      {children}
      {badge ? (
        <span className="absolute right-0.5 top-0.5 grid min-w-4
          place-items-center rounded-full bg-danger px-1 text-[10px]
          font-bold leading-4 text-white">
          {badge > 99 ? "99+" : badge}
        </span>
      ) : null}
    </button>
  );
}

/** Logo + NAME in capitals with the subtitle beneath — the one
 *  title treatment for the whole family. Fixed proportions: 36px
 *  mark, 15px name, 11px subtitle. In light mode the mark wears a
 *  hairline grey edge, so white parts of the art don't vanish into
 *  the white bar. A test version wears its ALPHA / BETA badge beside
 *  the name (TSMR §3d); the badge reads the address by itself. */
export function Lockup({ logo, name, subtitle, onClick, markOnly, chevron,
  title }: {
  logo: string;
  name: string;
  subtitle: string;
  onClick?: () => void;
  /** phone-width bars: show just the mark */
  markOnly?: boolean;
  /** a small arrow after the name: true = closed, "open" = open */
  chevron?: boolean | "open";
  /** hover words when it is a button */
  title?: string;
}) {
  const branch = branchHere();
  const body = (
    <>
      <img src={logo} width={36} height={36} alt="" aria-hidden
        draggable={false} className="block size-9 shrink-0
          [filter:drop-shadow(0_0_0.6px_rgb(0_0_0_/_0.55))]
          dark:[filter:none]" />
      {!markOnly && (
        <span className="min-w-0 text-left leading-none">
          <span className="flex items-center gap-1.5 whitespace-nowrap
            text-[15px] font-extrabold uppercase tracking-[0.09em]
            text-ink">
            {name}
            <BranchBadge branch={branch} />
          </span>
          <span className="mt-1 block whitespace-nowrap text-[11px]
            font-medium text-ink-muted">
            {subtitle}
          </span>
        </span>
      )}
      {markOnly && <BranchBadge branch={branch} />}
      {chevron && (
        <ChevronDown size={15} className={"-ml-1 shrink-0 text-ink-muted " +
          "transition-transform " + (chevron === "open" ? "rotate-180" : "")} />
      )}
    </>
  );
  const cls = "flex shrink-0 items-center gap-2.5 rounded-lg px-1 py-1";
  return onClick ? (
    <button type="button" onClick={onClick} title={title ?? `About ${name}`}
      className={cls + " cursor-pointer transition-colors " +
        (chevron === "open" ? "bg-shell" : chevron ? "hover:bg-shell" : "")}>
      {body}</button>
  ) : (
    <div className={cls}>{body}</div>
  );
}

/** The small ALPHA / BETA label of a test version. Draws nothing for
 *  the released version. */
export function BranchBadge({ branch }: { branch: Branch }) {
  if (branch === "public") return null;
  return (
    <span title={branch === "alpha"
      ? "Alpha: work in progress, things may change or break"
      : "Beta: an early version being tested before release"}
      className={"rounded px-1 py-px text-[9px] font-extrabold uppercase " +
        "leading-[13px] tracking-[0.08em] " +
        (branch === "alpha"
          ? "bg-warn/20 text-warn" : "bg-accent-soft text-accent-dark " +
            "dark:text-accent")}>
      {branch}
    </span>
  );
}

/** The title block as the way between the family's apps (TSMR §3d):
 *  press it and the five apps drop down, with Tool Smithy's home page
 *  at the foot. The app you are in is marked; pressing it does what
 *  the logo always did (`onHere`: the app's own home or About).
 *  Someone in a test version is taken to the other apps' test
 *  versions where they exist. Apps not online yet open their place on
 *  the home page. */
export function AppSwitch({ logo, name, subtitle, onHere, markOnly,
  onOpenUrl }: {
  logo: string;
  name: string;
  subtitle: string;
  onHere?: () => void;
  markOnly?: boolean;
  /** downloaded apps: open a link in the system browser */
  onOpenUrl?: (url: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const branch = branchHere();
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", down);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("keydown", key);
    };
  }, [open]);
  const go = (url: string) => {
    setOpen(false);
    if (onOpenUrl) onOpenUrl(url);
    else window.location.assign(url);
  };
  const here = name.trim().toLowerCase();
  const row = "flex w-full cursor-pointer items-center gap-3 rounded-lg " +
    "px-2 py-2 text-left hover:bg-shell";
  const words = (top: string, under: string) => (
    <span className="min-w-0 flex-1 leading-none">
      <span className="block text-[13px] font-extrabold uppercase
        tracking-[0.09em] text-ink">{top}</span>
      <span className="mt-1 block text-[11px] font-medium
        text-ink-muted">{under}</span>
    </span>
  );
  return (
    <div ref={box} className="relative min-w-0">
      <Lockup logo={logo} name={name} subtitle={subtitle}
        markOnly={markOnly} chevron={open ? "open" : true}
        title="Switch between Tool Smithy apps"
        onClick={() => setOpen((v) => !v)} />
      {open && (
        <div role="menu" className="absolute left-0 top-12 z-50 w-[300px]
          max-w-[calc(100vw-1rem)] rounded-xl border border-line bg-card
          p-2 text-sm text-ink shadow-xl">
          <div className="px-2 pb-1 pt-1 text-[11px] font-bold uppercase
            tracking-wider text-ink-muted">Tool Smithy apps</div>
          {FAMILY.map((a) => {
            const mine = a.id === here;
            const url = addressOf(a, branch);
            const b = branchOf(a, branch);
            return (
              <button key={a.id} type="button" role="menuitem"
                onClick={() => {
                  if (mine) { setOpen(false); onHere?.(); }
                  else go(url ?? `${HOME_URL}/#app-${a.id}`);
                }}
                className={row + (mine ? " bg-shell" : "")}>
                <img src={a.logo} width={32} height={32} alt="" aria-hidden
                  draggable={false} className="size-8 shrink-0
                    [filter:drop-shadow(0_0_0.6px_rgb(0_0_0_/_0.55))]
                    dark:[filter:none]" />
                {words(a.name, a.subtitle)}
                {mine ? (
                  <span className="shrink-0 text-[11px] font-semibold
                    text-ink-muted">You are here</span>
                ) : url ? <BranchBadge branch={b} /> : (
                  <span className="shrink-0 rounded-full bg-shell px-2
                    py-0.5 text-[10px] font-semibold text-ink-muted">
                    Coming soon</span>
                )}
              </button>
            );
          })}
          <div className="my-1 border-t border-line" />
          <button type="button" role="menuitem" onClick={() => go(HOME_URL)}
            className={row}>
            <img src={HOME_LOGO} width={32} height={32} alt="" aria-hidden
              draggable={false} className="size-8 shrink-0" />
            {words("Tool Smithy", "Home page: about the apps, and feedback")}
          </button>
        </div>
      )}
    </div>
  );
}

/** The centred search field. */
export function SearchBox({ value, onChange, placeholder, autoFocus }: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  return (
    <div className="relative w-full">
      <Search size={16} className="pointer-events-none absolute left-3.5
        top-1/2 -translate-y-1/2 text-ink-muted" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder ?? "Search"}
        autoFocus={autoFocus}
        className="h-9 w-full rounded-full border border-line bg-shell
          pl-10 pr-9 text-sm text-ink outline-none transition-colors
          placeholder:text-ink-muted focus:border-accent focus:bg-card"
      />
      {value && (
        <button type="button" title="Clear search"
          onClick={() => onChange("")}
          className="absolute right-2 top-1/2 grid size-6
            -translate-y-1/2 cursor-pointer place-items-center
            rounded-full text-ink-muted hover:bg-line hover:text-ink">
          <X size={14} />
        </button>
      )}
    </div>
  );
}

/** A panel that drops from a top-bar button and closes on
 *  click-away or Escape. */
export function BarPopover({ onClose, children, width = 288 }: {
  onClose: () => void;
  children: ReactNode;
  width?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (ref.current && !ref.current.parentElement
        ?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("pointerdown", down);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("keydown", key);
    };
  }, [onClose]);
  return (
    <div ref={ref} style={{ width }}
      className="absolute right-0 top-11 z-50 max-w-[calc(100vw-1rem)]
        rounded-xl border border-line bg-card p-2 text-sm text-ink
        shadow-xl">
      {children}
    </div>
  );
}

export type Notice = {
  id: string;
  title: string;
  body?: string;
  onClick?: () => void;
};

/** The bell. With `onOpen` it is a plain button (apps that have a
 *  real inbox page); otherwise it drops a list of notices. */
export function NoticeBell({ notices = [], count, onOpen }: {
  notices?: Notice[];
  count?: number;
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const n = count ?? notices.length;
  return (
    <div className="relative">
      <BarButton title="Notifications" badge={n} active={open}
        onClick={() => (onOpen ? onOpen() : setOpen((v) => !v))}>
        <Bell size={18} />
      </BarButton>
      {open && (
        <BarPopover onClose={() => setOpen(false)}>
          <div className="px-2 pb-1 pt-1 text-[11px] font-bold uppercase
            tracking-wider text-ink-muted">Notifications</div>
          {notices.length === 0 ? (
            <div className="px-2 py-3 text-ink-muted">
              You're all caught up.
            </div>
          ) : notices.map((x) => (
            <button key={x.id} type="button"
              onClick={() => { setOpen(false); x.onClick?.(); }}
              className="block w-full cursor-pointer rounded-lg px-2
                py-2 text-left hover:bg-shell">
              <div className="font-semibold">{x.title}</div>
              {x.body && (
                <div className="mt-0.5 text-xs leading-relaxed
                  text-ink-muted">{x.body}</div>
              )}
            </button>
          ))}
        </BarPopover>
      )}
    </div>
  );
}

/** The account circle, top right. Shows the picture, else the
 *  initial, else a person outline (signed out). Apps with their own
 *  account menu wrap this or pass their menu as TopBar's `account`. */
export function AccountButton({ name, picture, onClick, title }: {
  name?: string;
  picture?: string;
  onClick?: () => void;
  title?: string;
}) {
  return (
    <button type="button" onClick={onClick}
      title={title ?? (name ? `Signed in as ${name}` : "Sign in")}
      aria-label={title ?? "Account"}
      className={"grid size-8 shrink-0 cursor-pointer place-items-center " +
        "overflow-hidden rounded-full text-[13px] font-bold " +
        "transition-transform hover:scale-105 " +
        (name || picture
          ? "bg-accent text-white"
          : "border border-line bg-shell text-ink-muted")}>
      {picture
        ? <img src={picture} alt="" className="size-full object-cover"
            referrerPolicy="no-referrer" draggable={false} />
        : name ? name.trim().charAt(0).toUpperCase()
        : <UserRound size={16} />}
    </button>
  );
}

/* ---------- the top bar ---------- */

export function TopBar(p: {
  logo: string;
  name: string;
  subtitle: string;
  /** hamburger — leave out on apps with no sidebar */
  onMenu?: () => void;
  /** pressing this app's own row in the switcher (About, or home) */
  onLogo?: () => void;
  /** downloaded apps: how the switcher opens a link (system browser) */
  onOpenUrl?: (url: string) => void;
  /** the centred search; leave out where there is nothing to search */
  search?: ReactNode;
  /** app-specific controls, left of the fixed cluster */
  extras?: ReactNode;
  onHelp?: () => void;
  /** the bell: pass <NoticeBell …/>; leave out to hide it */
  bell?: ReactNode;
  dark: boolean;
  onTheme: (dark: boolean) => void;
  /** the app's account menu button (default: signed-out circle) */
  account?: ReactNode;
  /** phone-width: logo mark only */
  markOnly?: boolean;
}) {
  return (
    <header className="relative z-40 grid h-14 shrink-0 items-center
      gap-3 border-b border-line bg-card px-2.5
      grid-cols-[auto_minmax(0,1fr)_auto]
      lg:grid-cols-[minmax(0,1fr)_minmax(0,560px)_minmax(0,1fr)]">
      <div className="flex min-w-0 items-center gap-1">
        {p.onMenu && (
          <BarButton title="Menu" onClick={p.onMenu}>
            <Menu size={20} />
          </BarButton>
        )}
        <AppSwitch logo={p.logo} name={p.name} subtitle={p.subtitle}
          onHere={p.onLogo} markOnly={p.markOnly} onOpenUrl={p.onOpenUrl} />
      </div>
      <div className="min-w-0">{p.search}</div>
      <div className="flex min-w-0 items-center justify-end gap-1">
        {p.extras}
        {p.onHelp && (
          <BarButton title="Help" onClick={p.onHelp}>
            <CircleQuestionMark size={18} />
          </BarButton>
        )}
        {p.bell}
        <BarButton
          title={`Switch to ${p.dark ? "light" : "dark"} mode`}
          onClick={() => p.onTheme(!p.dark)}>
          {p.dark ? <Sun size={18} /> : <Moon size={18} />}
        </BarButton>
        <div className="ml-1 flex items-center">
          {p.account ?? <AccountButton />}
        </div>
      </div>
    </header>
  );
}

/* ---------- the sidebar ---------- */

export type NavItem<T extends string = string> = {
  id: T;
  label: string;
  icon: LucideIcon;
  badge?: number;
};

const NAV_KEY = "toolsmithy:navCollapsed";

/** Hamburger state: full sidebar or icon rail, remembered. */
export function useNavCollapsed(): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(NAV_KEY) === "1"; }
    catch { return false; }
  });
  const toggle = () => setCollapsed((v) => {
    try { localStorage.setItem(NAV_KEY, v ? "0" : "1"); } catch { /* */ }
    return !v;
  });
  return [collapsed, toggle];
}

export function NavRow({ icon: Icon, label, active, badge, collapsed,
  onClick }: {
  icon: LucideIcon;
  label: string;
  active?: boolean;
  badge?: number;
  collapsed?: boolean;
  onClick?: () => void;
}) {
  return (
    <button type="button" onClick={onClick}
      title={collapsed ? label : undefined}
      className={"relative flex w-full cursor-pointer items-center " +
        "gap-3 rounded-lg py-2.5 text-left text-sm font-medium " +
        "transition-colors " + (collapsed ? "justify-center px-0 " : "px-3 ") +
        (active
          ? "bg-accent-soft text-accent-dark dark:text-accent"
          : "text-ink-muted hover:bg-line/50 hover:text-ink")}>
      <Icon size={18} strokeWidth={active ? 2.4 : 2.1}
        className="shrink-0" />
      {!collapsed && <span className="min-w-0 flex-1 truncate">{label}</span>}
      {badge ? (
        <span className={collapsed
          ? "absolute right-1 top-1 size-2 rounded-full bg-accent"
          : "rounded-full bg-accent px-1.5 py-0.5 text-[10.5px] " +
            "font-semibold leading-none text-white"}>
          {collapsed ? null : badge}
        </span>
      ) : null}
    </button>
  );
}

/** Settings + Send feedback, always the last two rows bottom-left,
 *  with the version beneath. */
export function SideFoot({ collapsed, onSettings, settingsActive,
  onFeedback, version }: {
  collapsed?: boolean;
  onSettings: () => void;
  settingsActive?: boolean;
  onFeedback: () => void;
  version?: string;
}) {
  return (
    <div className="mt-auto flex flex-col gap-1 pt-2">
      <NavRow icon={Settings} label="Settings" collapsed={collapsed}
        active={settingsActive} onClick={onSettings} />
      <NavRow icon={MessageSquareWarning} label="Send feedback"
        collapsed={collapsed} onClick={onFeedback} />
      {version && !collapsed && (
        <div className="px-3 pt-1 text-[11px] text-ink-muted">
          {version}
        </div>
      )}
    </div>
  );
}

/** The standard left sidebar: nav rows on top, anything app-specific
 *  in the middle (`children`), Settings + feedback at the foot. */
export function SideBar<T extends string>(p: {
  items: NavItem<T>[];
  active: T | null;
  onPick: (id: T) => void;
  collapsed?: boolean;
  onSettings: () => void;
  settingsActive?: boolean;
  onFeedback: () => void;
  version?: string;
  children?: ReactNode;
}) {
  return (
    <aside className={"flex shrink-0 flex-col border-r border-line " +
      "bg-card py-3 transition-[width] duration-150 " +
      (p.collapsed ? "w-14 px-2" : "w-52 px-3")}>
      <nav className="flex flex-col gap-1">
        {p.items.map((n) => (
          <NavRow key={n.id} icon={n.icon} label={n.label}
            badge={n.badge} collapsed={p.collapsed}
            active={p.active === n.id} onClick={() => p.onPick(n.id)} />
        ))}
      </nav>
      {p.children}
      <SideFoot collapsed={p.collapsed} onSettings={p.onSettings}
        settingsActive={p.settingsActive} onFeedback={p.onFeedback}
        version={p.version} />
    </aside>
  );
}
