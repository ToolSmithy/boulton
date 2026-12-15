// Every emoji, the way social apps offer them: a search box, the usual
// categories in the usual order, and the ones this person picked lately.
// The list (emoji.json, about 1,700) is loaded only when a picker opens.

import { useEffect, useMemo, useState } from "react";
import { Clock, Search } from "lucide-react";
import { cx, inputCls, Spinner } from "./ui.tsx";

interface EmojiGroup { name: string; emoji: [string, string][] }
const RECENT = "boulton:recentEmoji";
const recents = (): string[] => { try { const v = JSON.parse(localStorage.getItem(RECENT) ?? "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, 24) : []; } catch { return []; } };

export function EmojiGrid({ value, onPick, disabled }: { value: string | null | undefined; onPick: (emoji: string) => void; disabled?: boolean }) {
  const [groups, setGroups] = useState<EmojiGroup[] | null>(null);
  const [recent, setRecent] = useState(recents);
  const [tab, setTab] = useState(() => (recents().length ? -1 : 0));   // -1 = lately used
  const [q, setQ] = useState("");
  useEffect(() => {
    let live = true;
    void import("./emoji.json").then((m) => {
      // an emoji with no name is too new for most phones to draw
      if (live) setGroups((m.default as EmojiGroup[]).map((g) => ({ name: g.name, emoji: g.emoji.filter((e) => e[1]) })));
    });
    return () => { live = false; };
  }, []);
  const needle = q.trim().toLowerCase();
  const list = useMemo<[string, string][]>(() => {
    if (!groups) return [];
    if (needle) return groups.flatMap((g) => g.emoji.filter((e) => e[1].includes(needle) || g.name.toLowerCase().includes(needle))).slice(0, 240);
    if (tab < 0) { const names = new Map(groups.flatMap((g) => g.emoji)); return recent.map((e) => [e, names.get(e) ?? "emoji"]); }
    return groups[tab]?.emoji ?? [];
  }, [groups, needle, tab, recent]);
  const pick = (e: string) => {
    const next = [e, ...recent.filter((x) => x !== e)].slice(0, 24);
    setRecent(next);
    try { localStorage.setItem(RECENT, JSON.stringify(next)); } catch { /* private mode: no memory of it, no harm */ }
    onPick(e);
  };
  if (!groups) return <Spinner label="Loading emoji…" className="py-6" />;
  const tabCls = (on: boolean) => cx("grid h-9 min-w-9 flex-1 place-items-center rounded-lg text-lg", on ? "bg-accent-soft ring-1 ring-accent" : "hover:bg-line/50");
  return (
    <div className="rounded-xl border border-line">
      <div className="relative border-b border-line p-2">
        <Search size={15} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-ink-muted" />
        <input className={cx(inputCls, "!py-1.5 !pl-8 text-sm")} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search emoji, e.g. camera, heart, flag" aria-label="Search emoji" />
      </div>
      {!needle && (
        <div className="flex gap-0.5 overflow-x-auto border-b border-line p-1" role="tablist" aria-label="Emoji categories">
          {recent.length > 0 && <button type="button" role="tab" aria-selected={tab < 0} aria-label="Lately used" title="Lately used" onClick={() => setTab(-1)} className={tabCls(tab < 0)}><Clock size={17} className="text-ink-muted" /></button>}
          {groups.map((g, i) => (
            <button key={g.name} type="button" role="tab" aria-selected={tab === i} aria-label={g.name} title={g.name} onClick={() => setTab(i)} className={tabCls(tab === i)}>{g.emoji[0]?.[0]}</button>
          ))}
        </div>
      )}
      <div className="px-2 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-ink-muted">{needle ? `${list.length} found` : tab < 0 ? "Lately used" : groups[tab]?.name}</div>
      <div className="grid h-56 grid-cols-[repeat(auto-fill,minmax(2.4rem,1fr))] content-start gap-0.5 overflow-y-auto p-1.5">
        {list.map(([e, name]) => (
          <button key={e} type="button" aria-label={name} title={name} disabled={disabled} onClick={() => pick(e)}
            className={cx("grid h-10 place-items-center rounded-lg text-[22px] leading-none hover:bg-line/50", value === e && "bg-accent-soft ring-2 ring-accent")}>{e}</button>
        ))}
        {list.length === 0 && <p className="col-span-full py-6 text-center text-sm text-ink-muted">No emoji by that name.</p>}
      </div>
    </div>
  );
}
