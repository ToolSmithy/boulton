import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, Lock } from "lucide-react";
import { api, navigate } from "../api.ts";
import type { WsDetail } from "../App.tsx";
import { Button, Field, inputCls, Spinner, useAction } from "../ui.tsx";

interface ScanBoard { id: string; name: string; folder: string; kind: string; state: string; itemCount: number; importedAs: string | null }
interface Scan { account: string; boards: ScanBoard[]; people: number }
interface Progress {
  state: "running" | "done" | "failed"; boardsTotal: number; boardsDone: number; current: string | null;
  items: number; updates: number; people: number; skipped: string[]; notes: string[]; error: string | null;
}

/** Brings boards across from monday.com. Owners and admins only. */
export function ImportPage({ ws, reloadWs }: { ws: WsDetail | null; reloadWs: () => Promise<void> }) {
  const [token, setToken] = useState("");
  const [scan, setScan] = useState<Scan | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [withPeople, setWithPeople] = useState(true);
  const [withUpdates, setWithUpdates] = useState(true);
  const [replace, setReplace] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [job, setJob] = useState<string | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const { run, busy } = useAction();
  const timer = useRef<number | undefined>(undefined);

  const w = ws?.workspace;
  const base = w ? `/api/workspaces/${w.id}/import` : "";

  useEffect(() => {
    if (!job || !base) return;
    let stop = false;
    const tick = async () => {
      try {
        const p = await api<Progress>("GET", `${base}/${job}`);
        if (stop) return;
        setProgress(p);
        if (p.state === "running") timer.current = window.setTimeout(tick, 1500);
        else void reloadWs();
      } catch {
        if (!stop) timer.current = window.setTimeout(tick, 4000);
      }
    };
    void tick();
    return () => { stop = true; window.clearTimeout(timer.current); };
  }, [job, base, reloadWs]);

  const visible = useMemo(() => (scan?.boards ?? []).filter((b) => showArchived || b.state === "active"), [scan, showArchived]);
  const folders = useMemo(() => {
    const m = new Map<string, ScanBoard[]>();
    for (const b of visible) m.set(b.folder, [...(m.get(b.folder) ?? []), b]);
    return [...m.entries()];
  }, [visible]);

  if (!ws || !w) return <Spinner label="Loading…" className="py-16" />;
  if (w.role !== "owner" && w.role !== "admin") {
    return <p className="p-6 text-center text-sm text-ink-muted">Only the team's owner or admins can bring boards across.</p>;
  }

  const selectable = (b: ScanBoard) => replace || !b.importedAs;
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const setMany = (list: ScanBoard[], on: boolean) => setPicked((s) => {
    const n = new Set(s);
    for (const b of list) if (on && selectable(b)) n.add(b.id); else n.delete(b.id);
    return n;
  });
  const chosen = visible.filter((b) => picked.has(b.id) && selectable(b));
  const chosenItems = chosen.reduce((n, b) => n + b.itemCount, 0);

  const look = () => run(async () => {
    const s = await api<Scan>("POST", `${base}/monday/scan`, { token });
    setScan(s);
    setPicked(new Set(s.boards.filter((b) => b.state === "active" && !b.importedAs).map((b) => b.id)));
  });
  const start = () => run(async () => {
    const r = await api<{ id: string }>("POST", `${base}/monday/run`, { token, boardIds: chosen.map((b) => b.id), withPeople, withUpdates, replace });
    setProgress(null);
    setJob(r.id);
  });

  const head = (
    <div className="mb-4 flex items-center gap-2">
      <button onClick={() => navigate("/team")} aria-label="Back to the team page" className="rounded-lg p-1.5 hover:bg-line/50"><ArrowLeft size={18} /></button>
      <h1 className="text-lg font-bold">Bring boards over from monday.com</h1>
    </div>
  );

  // ----- running / finished -----
  if (job) {
    const p = progress;
    const pct = p && p.boardsTotal ? Math.round((p.boardsDone / p.boardsTotal) * 100) : 0;
    return (
      <div className="mx-auto max-w-2xl p-3 md:p-6">
        {head}
        <section className="space-y-3 rounded-xl border border-line bg-card p-4">
          {!p ? <Spinner label="Starting…" /> : (
            <>
              <div className="flex items-center justify-between text-sm font-medium">
                <span>{p.state === "running" ? (p.current ? `Bringing across "${p.current}"…` : "Getting ready…") : p.state === "done" ? "All done" : "The import stopped"}</span>
                <span className="tabular-nums text-ink-muted">{p.boardsDone} of {p.boardsTotal} boards</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-line"><div className="h-full bg-accent transition-all" style={{ width: `${p.state === "done" ? 100 : pct}%` }} /></div>
              {p.state === "running" && <Spinner label="Working — big boards take a few minutes. You can leave this page; it carries on." />}
              <p className="text-sm text-ink-muted">{p.items.toLocaleString()} items · {p.updates.toLocaleString()} updates{p.people ? ` · ${p.people} people added to the team` : ""}</p>
              {p.error && <p className="rounded-lg bg-danger/10 p-3 text-sm text-danger">{p.error}</p>}
              {p.skipped.length > 0 && (
                <div className="text-sm"><p className="font-medium">Left alone</p><ul className="list-disc pl-5 text-ink-muted">{p.skipped.map((s, i) => <li key={i}>{s}</li>)}</ul></div>
              )}
              {p.notes.length > 0 && (
                <div className="text-sm"><p className="font-medium">Worth knowing</p><ul className="list-disc pl-5 text-ink-muted">{p.notes.map((s, i) => <li key={i}>{s}</li>)}</ul></div>
              )}
              {p.state !== "running" && (
                <div className="flex gap-2 pt-1">
                  <Button kind="primary" onClick={() => navigate("/")}>See the boards</Button>
                  <Button onClick={() => { setJob(null); setProgress(null); setScan(null); }}>Import more</Button>
                </div>
              )}
            </>
          )}
        </section>
      </div>
    );
  }

  // ----- step 1: the token -----
  if (!scan) {
    return (
      <div className="mx-auto max-w-2xl p-3 md:p-6">
        {head}
        <section className="space-y-3 rounded-xl border border-line bg-card p-4">
          <p className="text-sm text-ink-muted">
            Boards come across with their groups, columns, items, updates and people. Nothing is changed or removed in monday.
          </p>
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            <li>In monday, click your profile picture, then <b>Developers</b>.</li>
            <li>Open <b>My access tokens</b> and copy your personal token.</li>
            <li>Paste it below. It is used for this import only and is not kept.</li>
          </ol>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void look(); }}>
            <Field label="monday access token">
              <input className={inputCls} type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Paste the token here" />
            </Field>
            <Button kind="primary" type="submit" busy={busy} disabled={!token.trim()}>Look at what's there</Button>
          </form>
        </section>
      </div>
    );
  }

  // ----- step 2: choose -----
  const archivedCount = scan.boards.filter((b) => b.state !== "active").length;
  return (
    <div className="mx-auto max-w-2xl p-3 md:p-6">
      {head}
      <p className="mb-3 text-sm text-ink-muted">
        Found <b>{scan.boards.filter((b) => b.state === "active").length}</b> boards and <b>{scan.people}</b> people in <b>{scan.account}</b>. Untick anything you don't want.
      </p>

      <section className="mb-3 space-y-2 rounded-xl border border-line bg-card p-4 text-sm">
        <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5" checked={withPeople} onChange={(e) => setWithPeople(e.target.checked)} />
          <span><b>Add monday's people to this team</b><span className="block text-ink-muted">Keeps who is assigned to what and who wrote each update. monday guests stay guests.</span></span></label>
        <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5" checked={withUpdates} onChange={(e) => setWithUpdates(e.target.checked)} />
          <span><b>Bring the updates on each item</b><span className="block text-ink-muted">The conversation history. Slower on big boards.</span></span></label>
        <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
          <span><b>Import again over boards already brought across</b><span className="block text-ink-muted">The earlier copy here is removed first, including anything changed in it since.</span></span></label>
        {archivedCount > 0 && (
          <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
            <span><b>Show {archivedCount} archived boards too</b></span></label>
        )}
      </section>

      {folders.map(([folder, list]) => {
        const all = list.filter(selectable).every((b) => picked.has(b.id)) && list.some(selectable);
        return (
          <section key={folder} className="mb-3 overflow-hidden rounded-xl border border-line bg-card">
            <label className="flex items-center gap-2 border-b border-line bg-shell px-4 py-2 text-sm font-semibold">
              <input type="checkbox" checked={all} onChange={(e) => setMany(list, e.target.checked)} />
              <span className="flex-1">{folder}</span>
              <span className="text-xs font-normal text-ink-muted">{list.length} boards</span>
            </label>
            {list.map((b) => (
              <label key={b.id} className="flex items-center gap-2 border-b border-line px-4 py-2 text-sm last:border-b-0">
                <input type="checkbox" disabled={!selectable(b)} checked={picked.has(b.id) && selectable(b)} onChange={() => toggle(b.id)} />
                <span className="min-w-0 flex-1 truncate">{b.name}</span>
                {b.kind !== "public" && <Lock size={12} className="shrink-0 text-ink-muted" />}
                {b.state !== "active" && <span className="shrink-0 rounded bg-line px-1.5 text-[11px] text-ink-muted">archived</span>}
                {b.importedAs && <span className="flex shrink-0 items-center gap-1 text-[11px] text-ok"><Check size={12} /> here already</span>}
                <span className="w-16 shrink-0 text-right text-xs tabular-nums text-ink-muted">{b.itemCount.toLocaleString()}</span>
              </label>
            ))}
          </section>
        );
      })}

      <div className="sticky bottom-0 -mx-3 border-t border-line bg-card p-3 md:-mx-6 md:px-6">
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm text-ink-muted">{chosen.length} boards · {chosenItems.toLocaleString()} items</span>
          <Button kind="primary" busy={busy} disabled={!chosen.length} onClick={start}>Bring them across</Button>
        </div>
      </div>
    </div>
  );
}
