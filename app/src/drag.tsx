// Drag to reorder, by a grip handle. Pointer-based, so it works the same
// with a mouse and a finger. Rows mark themselves with data attributes:
//   data-drop="<kind>" data-drop-id="<id>"   something that can be picked up and dropped beside
//   data-zone="<kind>" data-zone-id="<id>"   a container of such rows (a group, a folder) that
//                                            takes a drop even when empty; it should hold
//                                            nothing but those rows
//   data-drag-hide="<kind>"                  folded away while that kind is being dragged
//                                            (a folder's boards, a group's items)
// While dragging, the thing itself floats under the pointer, and the rows it
// passes slide out of its way, so what you see is what a drop would give.

import type { PointerEvent as ReactPointerEvent } from "react";
import { GripVertical } from "lucide-react";
import { cx } from "./ui.tsx";

export interface Drop {
  id: string;
  /** the row it was dropped beside (null = into an empty container) */
  targetId: string | null;
  /** below the target rather than above it */
  after: boolean;
  /** the container it landed in, when the kind has containers */
  zoneId: string | null;
}

interface Row { el: HTMLElement; id: string; /** from its zone's top-left, as first laid out */ x: number; y: number; w: number; h: number; /** was after the dragged row, in its zone */ late: boolean }
interface Zone { el: HTMLElement; rows: Row[]; /** rows sit side by side (a grid of cards), not in one column */ grid: boolean; /** every place, the dragged row's included (grid only) */ slots: { x: number; y: number }[] }

const SLIDE = "transform 170ms cubic-bezier(.2,.7,.3,1)";

export function startDrag(e: ReactPointerEvent<HTMLElement>, o: { kind: string; id: string; label: string; onDrop: (d: Drop) => void }) {
  if (e.button !== undefined && e.button > 0) return;
  const grip = e.currentTarget;
  const src = grip.closest<HTMLElement>(`[data-drop="${o.kind}"]`);
  if (!src) return;
  e.preventDefault(); e.stopPropagation();
  const x0 = e.clientX, y0 = e.clientY;
  grip.setPointerCapture(e.pointerId);
  let on = false, x = x0, y = y0, raf = 0;

  const scrollerAt = (el: Element | null): HTMLElement | null => {
    for (let n = el; n; n = n.parentElement) {
      if (!(n instanceof HTMLElement)) continue;
      const oy = getComputedStyle(n).overflowY;
      if ((oy === "auto" || oy === "scroll") && n.scrollHeight > n.clientHeight + 1) return n;
    }
    return null;
  };
  const shown = (el: HTMLElement) => el.getClientRects().length > 0;
  const zoneOf = (el: HTMLElement) => el.parentElement!.closest<HTMLElement>(`[data-zone="${o.kind}"]`) ?? el.parentElement!;

  // set up when the drag really starts
  let ghost: HTMLElement | null = null;
  let zones: Zone[] = [], home: Zone | null = null, homeAt = 0;
  let me = { x: 0, y: 0, w: 0, h: 0 }, step = 0, dx = 0, dy = 0;
  let sc: HTMLElement | null = null;
  let at: { zone: Zone; k: number } | null = null;
  const folded: [HTMLElement, string][] = [];
  const styled = new Map<HTMLElement, string>();   // every element whose inline style we touch, with what it was
  const keep = (el: HTMLElement) => { if (!styled.has(el)) styled.set(el, el.getAttribute("style") ?? ""); };

  const begin = () => {
    // fold away what should not be dragged along, keeping the grabbed row under the pointer
    const before = src.getBoundingClientRect().top;
    for (const el of document.querySelectorAll<HTMLElement>(`[data-drag-hide~="${o.kind}"]`)) { folded.push([el, el.style.display]); el.style.display = "none"; }
    sc = scrollerAt(src);
    if (sc && folded.length) sc.scrollTop += src.getBoundingClientRect().top - before;

    const r = src.getBoundingClientRect();
    const left = Math.max(r.left, 0), width = Math.min(r.right, window.innerWidth) - left;
    dx = Math.min(Math.max(x0 - left, 6), width - 6); dy = Math.min(Math.max(y0 - r.top, 6), r.height - 6);

    // the rows of this kind on screen, by container
    const by = new Map<HTMLElement, HTMLElement[]>();
    for (const z of document.querySelectorAll<HTMLElement>(`[data-zone="${o.kind}"]`)) if (shown(z) || z.offsetParent) by.set(z, []);
    for (const el of document.querySelectorAll<HTMLElement>(`[data-drop="${o.kind}"]`)) {
      if (!shown(el)) continue;
      const z = zoneOf(el);
      by.set(z, [...(by.get(z) ?? []), el]);
    }
    for (const [el, list] of by) {
      const zr = el.getBoundingClientRect();
      const all = list.map((row) => { const b = row.getBoundingClientRect(); return { el: row, id: row.dataset.dropId ?? "", x: b.left - zr.left, y: b.top - zr.top, w: b.width, h: b.height, late: false }; });
      const i = all.findIndex((row) => row.el === src);
      const grid = all.some((row, n) => n > 0 && Math.abs(row.y - all[n - 1].y) < 2);
      const zone: Zone = { el, rows: all.filter((row) => row.el !== src), grid, slots: all.map((row) => ({ x: row.x, y: row.y })) };
      if (i >= 0) {
        home = zone; homeAt = i; me = all[i];
        const gap = all[i + 1] ? all[i + 1].y - (me.y + me.h) : all[i - 1] ? me.y - (all[i - 1].y + all[i - 1].h) : 0;
        step = me.h + Math.max(0, gap);
        all.forEach((row, n) => { row.late = n > i; });
      }
      zones.push(zone);
    }
    if (!home) return false;
    for (const z of zones) { keep(z.el); for (const row of z.rows) { keep(row.el); row.el.style.transition = SLIDE; row.el.style.willChange = "transform"; } }
    // what floats: the row itself, as it looked when picked up
    const copy = src.cloneNode(true) as HTMLElement;
    for (const el of [copy, ...copy.querySelectorAll<HTMLElement>("[data-drop],[data-zone],[id]")]) { el.removeAttribute("data-drop"); el.removeAttribute("data-zone"); el.removeAttribute("id"); }
    Object.assign(copy.style, { width: `${r.width}px`, height: `${r.height}px`, margin: "0", marginLeft: `${r.left - left}px`, transform: "none" });
    ghost = document.createElement("div");
    ghost.setAttribute("aria-hidden", "true");
    ghost.className = "pointer-events-none fixed left-0 top-0 z-[100] overflow-hidden rounded-lg bg-card text-ink shadow-2xl ring-1 ring-accent/50";
    Object.assign(ghost.style, { width: `${width}px`, height: `${r.height}px`, cursor: "grabbing", transformOrigin: `${dx}px ${dy}px` });
    ghost.append(copy);
    document.body.append(ghost);
    // what stays in the list is a faint copy, marking the place it would take
    keep(src);
    Object.assign(src.style, { transition: `${SLIDE}, opacity 120ms`, opacity: "0.28", pointerEvents: "none" });
    document.body.style.userSelect = "none";
    document.body.style.cursor = "grabbing";
    return true;
  };

  /** where the dragged row would sit in a zone, from the zone's top */
  const baseY = (z: Zone, row: Row) => row.y - (z === home && row.late ? step : 0);
  const spotY = (z: Zone, k: number) => {
    if (k < z.rows.length) return baseY(z, z.rows[k]);
    const last = z.rows[z.rows.length - 1];
    return last ? baseY(z, last) + last.h + (step - me.h) : 0;
  };

  const place = (zone: Zone, k: number) => {
    if (at && at.zone === zone && at.k === k) return;
    const was = at?.zone;
    at = { zone, k };
    const away = zone !== home;
    // room is taken from the container it left and given to the one it is over
    home!.el.style.marginBottom = away ? `${-step}px` : styledWas(home!.el, "marginBottom");
    if (was && was !== zone && was !== home) was.el.style.paddingBottom = styledWas(was.el, "paddingBottom");
    if (away) zone.el.style.paddingBottom = `${step}px`;
    for (const z of zones) {
      if (z.grid) {
        // a grid of cards: everyone takes the place their new position has
        const order = z === zone ? [...z.rows.slice(0, k), null, ...z.rows.slice(k)] : z.rows;
        order.forEach((row, n) => { if (row) row.el.style.transform = `translate(${z.slots[n].x - row.x}px, ${z.slots[n].y - row.y}px)`; });
        continue;
      }
      z.rows.forEach((row, n) => {
        const t = (z === home && row.late ? -step : 0) + (z === zone && n >= k ? step : 0);
        row.el.style.transform = t ? `translateY(${t}px)` : "";
      });
    }
    // the faint copy left in the list shows the place it would take
    const to = spot(zone, k), hr = home!.el.getBoundingClientRect();
    src.style.transform = `translate(${to.x - (hr.left + me.x)}px, ${to.y - (hr.top + me.y)}px)`;
  };
  /** where on screen place k of a zone is, right now */
  const spot = (zone: Zone, k: number) => {
    const zr = zone.el.getBoundingClientRect();
    const to = zone.grid ? zone.slots[k] : { x: zone.rows[0]?.x ?? (zone === home ? me.x : 0), y: spotY(zone, k) };
    return { x: zr.left + to.x, y: zr.top + to.y };
  };
  const styledWas = (el: HTMLElement, prop: "marginBottom" | "paddingBottom") => {
    const t = document.createElement("i"); t.setAttribute("style", styled.get(el) ?? ""); return t.style[prop];
  };

  const frame = () => {
    raf = requestAnimationFrame(frame);
    if (!ghost) return;
    const gx = x - dx, gy = y - dy;
    ghost.style.transform = `translate(${gx}px, ${gy}px) rotate(1.2deg) scale(1.02)`;
    const cx0 = gx + ghost.offsetWidth / 2, cy0 = gy + me.h / 2;
    // the container the floating row is over, or nearest to
    let best: Zone | null = null, bestD = Infinity, bestR: DOMRect | null = null;
    for (const z of zones) {
      const r = z.el.getBoundingClientRect();
      const d = Math.max(r.top - cy0, cy0 - r.bottom, 0) + Math.max(r.left - cx0, cx0 - r.right, 0);
      if (d < bestD) { best = z; bestD = d; bestR = r; }
    }
    if (best && bestR) {
      let k = 0;
      if (best.grid) {
        let near = Infinity;
        best.slots.forEach((s, n) => { const d = Math.hypot(bestR!.left + s.x + me.w / 2 - cx0, bestR!.top + s.y + me.h / 2 - cy0); if (d < near) { near = d; k = n; } });
      } else {
        const rel = cy0 - bestR.top;
        for (const row of best.rows) if (baseY(best, row) + row.h / 2 < rel) k++;
      }
      place(best, k);
    }
    // near the top or bottom of the scrolling area, keep scrolling
    if (sc) {
      const r = sc.getBoundingClientRect();
      if (y < r.top + 48) sc.scrollTop -= 9; else if (y > r.bottom - 48) sc.scrollTop += 9;
    }
  };

  /** put every style back, and unfold what was folded */
  const restore = () => {
    for (const [el, was] of styled) { if (was) el.setAttribute("style", was); else el.removeAttribute("style"); }
    for (const [el, was] of folded) el.style.display = was;
    styled.clear(); folded.length = 0;
    if (folded.length === 0 && on) requestAnimationFrame(() => { if (src.isConnected) src.scrollIntoView({ block: "nearest" }); });
  };

  const move = (ev: PointerEvent) => {
    x = ev.clientX; y = ev.clientY;
    if (on || Math.hypot(x - x0, y - y0) < 5) return;
    on = true;
    if (begin()) frame(); else restore();
  };
  const done = (ev: PointerEvent) => {
    grip.removeEventListener("pointermove", move); grip.removeEventListener("pointerup", done); grip.removeEventListener("pointercancel", done);
    cancelAnimationFrame(raf);
    document.body.style.userSelect = ""; document.body.style.cursor = "";
    if (!on || !ghost) return;
    const g = ghost, to = at;
    ghost = null;
    const moved = !!to && ev.type === "pointerup" && !(to.zone === home && to.k === homeAt);
    // the floating row settles into its place, then the list itself takes over
    if (!moved) place(home!, homeAt);
    const land = moved ? spot(to!.zone, to!.k) : spot(home!, homeAt);
    g.style.transition = "transform 140ms ease-out";
    g.style.transform = `translate(${Math.max(land.x, 0)}px, ${land.y}px)`;
    if (!moved) { setTimeout(() => { g.remove(); restore(); }, 150); return; }
    const rows = to!.zone.rows;
    const drop: Drop = {
      id: o.id, zoneId: to!.zone.el.dataset.zoneId ?? null,
      targetId: to!.k < rows.length ? rows[to!.k].id : rows.length ? rows[rows.length - 1].id : null,
      after: to!.k >= rows.length,
    };
    setTimeout(() => {
      g.remove();
      // hold the slid rows where they are until the page redraws in the new order
      let over = false;
      const end = () => { if (over) return; over = true; watch.disconnect(); clearTimeout(limit); for (const el of styled.keys()) el.style.transition = "none"; restore(); };
      const watch = new MutationObserver(end);
      for (const z of zones) watch.observe(z.el, { childList: true });
      const limit = setTimeout(end, 1200);
      o.onDrop(drop);
    }, 140);
  };
  grip.addEventListener("pointermove", move); grip.addEventListener("pointerup", done); grip.addEventListener("pointercancel", done);
}

/** The handle something is dragged by. */
export function Grip({ label, onPointerDown, className }: { label: string; onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void; className?: string }) {
  return (
    <span role="button" data-grip aria-label={`Drag to move ${label}`} title="Drag to reorder" onPointerDown={onPointerDown} onClick={(e) => e.stopPropagation()}
      className={cx("grid shrink-0 cursor-grab touch-none place-items-center text-ink-muted/60 hover:text-ink active:cursor-grabbing", className)}>
      <GripVertical size={14} />
    </span>
  );
}

/** Where a dropped thing goes in a list: the list without it, with it put back beside the target. */
export function reorder<T extends { id: string }>(list: T[], moved: T, d: Drop): T[] {
  const rest = list.filter((x) => x.id !== moved.id);
  const at = d.targetId ? rest.findIndex((x) => x.id === d.targetId) : -1;
  if (at < 0) return [...rest, moved];
  rest.splice(at + (d.after ? 1 : 0), 0, moved);
  return rest;
}
