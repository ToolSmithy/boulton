// Undo and redo: a short memory of what was just done on a page, and how to
// take each thing back. Used by a board, and by the Boards and Favourites pages.
import { useCallback, useEffect, useState } from "react";
import { Redo2, Undo2 } from "lucide-react";
import { api } from "./api.ts";
import { cx, useToast } from "./ui.tsx";

/** What a saving request answers with when the server wrote the action into the history. */
export interface Kept { historyId?: string }
/** The step for something the server has in its history: it checks, then takes it back or does it again. */
export const stepOf = (label: string, id: string): Step => ({
  label, undo: () => api("POST", `/api/history/${id}/undo`), redo: () => api("POST", `/api/history/${id}/redo`),
});
/** Remember an answer from the server for the Undo button, if it wrote the action down. */
export const keep = (record: (s: Step) => void, label: string, r: unknown) => {
  const id = (r as Kept | undefined)?.historyId;
  if (id) record(stepOf(label, id));
};

/** One thing that was done, and how to take it back / do it again. */
export interface Step { label: string; undo: () => Promise<unknown>; redo: () => Promise<unknown> }

export interface History {
  record: (step: Step) => void;
  go: (dir: "undo" | "redo") => Promise<void>;
  undo: Step[]; redo: Step[]; busy: boolean;
}

/** `after` re-reads the page once a step has been taken back or done again. */
export function useHistory(after: () => Promise<unknown>): History {
  const toast = useToast();
  const [hist, setHist] = useState<{ undo: Step[]; redo: Step[] }>({ undo: [], redo: [] });
  const [busy, setBusy] = useState(false);
  const record = useCallback((step: Step) => setHist((h) => ({ undo: [...h.undo.slice(-49), step], redo: [] })), []);
  const go = useCallback(async (dir: "undo" | "redo") => {
    const step = hist[dir][hist[dir].length - 1];
    if (!step || busy) return;
    setBusy(true);
    try {
      await step[dir]();
      setHist((h) => dir === "undo"
        ? { undo: h.undo.slice(0, -1), redo: [...h.redo, step] }
        : { undo: [...h.undo, step], redo: h.redo.slice(0, -1) });
      toast(`${dir === "undo" ? "Undid" : "Redid"}: ${step.label}`, "ok");
    } catch (e) {
      // it can no longer be taken back (someone else changed it since): drop it
      setHist((h) => ({ ...h, [dir]: h[dir].slice(0, -1) }));
      toast(e instanceof Error ? e.message : "That couldn't be undone.");
    }
    setBusy(false);
    await after();
  }, [hist, busy, after, toast]);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return; // typing has its own undo
      const k = e.key.toLowerCase();
      if (k === "z") { e.preventDefault(); void go(e.shiftKey ? "redo" : "undo"); }
      else if (k === "y") { e.preventDefault(); void go("redo"); }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [go]);
  return { record, go, undo: hist.undo, redo: hist.redo, busy };
}

/** The floating Undo / Redo pair, bottom-centre of whatever (relative) box holds it.
 *  It appears once something has been done that can be taken back. */
export function UndoBar({ history, className }: { history: History; className?: string }) {
  if (!history.undo.length && !history.redo.length) return null;
  return (
    <div className={cx("pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center", className)}>
      <div className="pointer-events-auto flex items-center rounded-full border border-ink-muted/40 bg-card p-0.5 shadow-lg">
        {(["undo", "redo"] as const).map((dir) => {
          const step = history[dir][history[dir].length - 1];
          const Icon = dir === "undo" ? Undo2 : Redo2;
          const name = dir === "undo" ? "Undo" : "Redo";
          return (
            <button key={dir} disabled={!step || history.busy} onClick={() => void history.go(dir)} aria-label={step ? `${name}: ${step.label}` : `Nothing to ${dir}`}
              title={step ? `${name}: ${step.label}${dir === "undo" ? " (Ctrl+Z)" : " (Ctrl+Shift+Z)"}` : `Nothing to ${dir}`}
              className="flex h-8 items-center gap-1 rounded-full px-2.5 text-xs font-medium text-ink enabled:hover:bg-line/60 enabled:active:bg-line/60 disabled:text-ink-muted">
              <Icon size={14} />{name}
            </button>
          );
        })}
      </div>
    </div>
  );
}
