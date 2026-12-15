/* ToolSmithy loading spinner — KIT FILE, identical in every app.
   Source of truth: `ToolSmithy Master Reference\kit\Spinner.tsx`.
   Never edit the copy inside an app; change it in the master kit and
   run `python sync-kit.py` there (TSMR §3c).

   The app's own logo with its cog turning: the cog (in the app's
   colour) spins, the mark in the middle stays still. The two pictures
   and the point the cog turns around are synced per app
   (spinner-cog.png, spinner-icon.png, spinner-origin.ts).
   Use it for EVERY wait: opening, refreshing, saving, uploading.      */
import cog from "./spinner-cog.png";
import icon from "./spinner-icon.png";
import { ORIGIN } from "./spinner-origin.ts";

const fill = { position: "absolute", inset: 0, width: "100%", height: "100%" } as const;

/** The turning-cog mark on its own, `size` pixels square. */
export function Cog({ size = 20, still = false }: { size?: number; still?: boolean }) {
  return (
    <span aria-hidden className="relative inline-block shrink-0 select-none" style={{ width: size, height: size }}>
      <img src={cog} alt="" draggable={false} className={still ? undefined : "ts-cog-spin"} style={{ ...fill, transformOrigin: ORIGIN }} />
      <img src={icon} alt="" draggable={false} style={fill} />
    </span>
  );
}

/** A small wait, in line with text or inside a button: cog, then words. */
export function Spinner({ label, size = 20, className = "" }: { label?: string; size?: number; className?: string }) {
  return (
    <span role="status" className={`inline-flex items-center justify-center gap-2 text-ink-muted ${className}`}>
      <Cog size={size} />
      {label ? <span className="text-sm">{label}</span> : <span className="sr-only">Loading</span>}
    </span>
  );
}

/** A whole page or panel waiting: a large cog in the middle, words under it. */
export function Loading({ label, size = 72, className = "" }: { label?: string; size?: number; className?: string }) {
  return (
    <div role="status" className={`flex h-full min-h-32 w-full flex-col items-center justify-center gap-3 text-ink-muted ${className}`}>
      <Cog size={size} />
      {label ? <span className="text-sm">{label}</span> : <span className="sr-only">Loading</span>}
    </div>
  );
}
