/* Drive build: the soft block over a tab that is not in charge of the data.
   While another tab has the database this one is dimmed and locked; a click
   or key press wakes it, and it clears once everything has been read again. */
import { createRoot, type Root } from "react-dom/client";
import { Spinner } from "../toolsmithy/Spinner.tsx";
import type { Standing } from "./engine.ts";

let veil: HTMLDivElement | null = null;
let root: Root | null = null;
let locked: HTMLElement[] = [];

function lock(on: boolean): void {
  if (on) {
    for (const el of Array.from(document.body.children)) {
      if (el === veil || !(el instanceof HTMLElement) || el.inert) continue;
      el.inert = true; locked.push(el);
    }
  } else {
    for (const el of locked) el.inert = false;
    locked = [];
  }
}

export function showVeil(s: Standing): void {
  if (s === "live") {
    lock(false);
    root?.unmount(); root = null;
    veil?.remove(); veil = null;
    return;
  }
  if (!veil) {
    veil = document.createElement("div");
    veil.style.cssText = "position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;cursor:pointer";
    document.body.appendChild(veil);
    root = createRoot(veil);
  }
  const dark = document.documentElement.classList.contains("dark");
  veil.style.background = dark ? "rgba(0,0,0,.2)" : "rgba(255,255,255,.2)";
  veil.title = s === "away" ? "Boulton is in use in another tab. Click to carry on here." : "";
  lock(true);
  root!.render(s === "back"
    ? <div className="rounded-full border border-line bg-card px-4 py-2 shadow-lg"><Spinner label="Catching up…" /></div>
    : null);
}
