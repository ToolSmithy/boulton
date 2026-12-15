// "Update" for a web app: the server has started serving a newer release
// than the page that is open. The server stamps each release
// (`release` in GET /api/config); this hook remembers the stamp the page
// was loaded with and offers a reload once the server reports another.

import { useEffect, useMemo, useState } from "react";
import type { UpdateOffer } from "./toolsmithy/Updates.tsx";

const EVERY_MS = 5 * 60 * 1000;
/** coming back to the tab re-checks, but not more often than this */
const MIN_GAP_MS = 30 * 1000;

/** A short label that is different for every release, so "Ignore" hides
 *  one release and not every later one. */
function labelFor(stamp: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(stamp.trim());
  return m ? `release ${m[1]} ${m[2]}` : "New release";
}

/** `loaded` = the release stamp this page started with (null in
 *  development, where there are no releases: the hook then stays quiet). */
export function useReleaseUpdate(loaded: string | null | undefined): UpdateOffer | null {
  const [newer, setNewer] = useState<string | null>(null);

  useEffect(() => {
    if (!loaded) return;
    let stop = false;
    let last = Date.now();
    const check = async () => {
      last = Date.now();
      try {
        const r = await fetch("/api/config", { cache: "no-store" });
        if (!r.ok) return;
        const now = ((await r.json()) as { release?: string | null }).release;
        if (!stop && typeof now === "string" && now) setNewer(now !== loaded ? now : null);
      } catch { /* offline, or the server is mid-restart: try again next time */ }
    };
    const timer = setInterval(() => void check(), EVERY_MS);
    const seen = () => {
      if (document.visibilityState === "visible" && Date.now() - last > MIN_GAP_MS) void check();
    };
    document.addEventListener("visibilitychange", seen);
    return () => {
      stop = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [loaded]);

  return useMemo(() => newer ? {
    version: labelFor(newer),
    notes: "A newer Boulton is ready. Updating reloads this page; your work is already saved.",
    install: async () => { location.reload(); },
  } : null, [newer]);
}
