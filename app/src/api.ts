// Talks to the Boulton server. Every call sends the device's timezone so
// "set the date to today" means today where the person is.

import { useEffect, useState } from "react";

/** The Drive build: no server, the engine answers inside this tab. */
export const LOCAL = !!import.meta.env.VITE_BOULTON_DRIVE;

/** An address for a picture or file kept by the engine. With a server the
 *  /api path works as it is; in the Drive build the bytes are fetched from
 *  the engine and handed to the page as a local address. */
/* Small pictures (team icons, thumbnails) are kept once fetched, so they
   show at once the next time instead of flashing in. The address changes
   when the picture does (?v=N), so a kept one is never stale. */
const pictures = new Map<string, string>();
const waiting = new Map<string, Promise<Blob | null>>();
const KEEP_UNDER = 1_000_000;
/** The picture's address, and whether the caller owns it (a big one is not kept, so each use makes and frees its own). */
async function picture(path: string): Promise<{ url: string; mine: boolean } | null> {
  let p = waiting.get(path);
  if (!p) {
    p = fetch(path).then((r) => (r.ok ? r.blob() : null)).catch(() => null).finally(() => { waiting.delete(path); });
    waiting.set(path, p);
  }
  const b = await p;
  if (!b) return null;
  const kept = pictures.get(path);
  if (kept) return { url: kept, mine: false };
  const url = URL.createObjectURL(b);
  if (b.size >= KEEP_UNDER) return { url, mine: true };
  pictures.set(path, url);
  return { url, mine: false };
}
function forgetPictures() { for (const u of pictures.values()) URL.revokeObjectURL(u); pictures.clear(); }

export function useApiSrc(path: string | null | undefined): string | undefined {
  const local = LOCAL && !!path && path.startsWith("/api/");
  const [src, setSrc] = useState<string | undefined>(!path ? undefined : local ? pictures.get(path) : path);
  useEffect(() => {
    if (!path) return setSrc(undefined);
    if (!local) return setSrc(path);
    const kept = pictures.get(path);
    if (kept) return setSrc(kept);
    let url = "", live = true;
    void picture(path).then((u) => {
      if (!u) return;
      if (u.mine) url = u.url;
      if (live) setSrc(u.url); else if (url) URL.revokeObjectURL(url);
    });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [path, local]);
  return src;
}

/** Open or save a kept file (Drive build: links to /api lead nowhere). */
export async function openApiFile(path: string, name: string, save: boolean) {
  const r = await fetch(path);
  if (!r.ok) return;
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement("a");
  a.href = url; a.target = "_blank"; a.rel = "noreferrer";
  if (save) a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export async function api<T = { ok: true }>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: { "content-type": "application/json", "x-timezone": tz },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "Can't reach Boulton right now. Check your connection and try again.");
  }
  // a gateway error means the server itself isn't answering (restarting, or the tunnel is down)
  if (res.status >= 502 && res.status <= 504) throw new ApiError(0, "Can't reach Boulton right now. Check your connection and try again.");
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? "Something went wrong.");
  return data as T;
}

// ---------- a tiny path router (so the phone's Back button works) ----------

export function navigate(path: string, replace = false) {
  if (path === location.pathname) return;
  history[replace ? "replaceState" : "pushState"](null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function usePath(): string {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const on = () => setPath(location.pathname);
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  return path;
}

// ---------- "this board changed" notes from the live stream ----------

export const BOARD_EVENT = "boulton:board";
export function onBoardChanged(boardId: string, fn: () => void): () => void {
  const on = (e: Event) => { if ((e as CustomEvent<string>).detail === boardId) fn(); };
  window.addEventListener(BOARD_EVENT, on);
  return () => window.removeEventListener(BOARD_EVENT, on);
}

/** Send one file as it is (for an update). Answers with what the server kept. */
export async function upload<T>(path: string, file: File): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: "POST", credentials: "same-origin", body: file,
      headers: { "content-type": file.type || "application/octet-stream", "x-file-name": encodeURIComponent(file.name) },
    });
  } catch {
    throw new ApiError(0, "Can't reach Boulton right now. Check your connection and try again.");
  }
  if (res.status >= 502 && res.status <= 504) throw new ApiError(0, "Can't reach Boulton right now. Check your connection and try again.");
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? (res.status === 413 ? "That file is too big." : "Something went wrong."));
  return data as T;
}

/* ----- what is already on hand -----
   Teams and boards that were read once stay in memory, so going back to
   one shows it at once; it is then re-read quietly and corrected if it
   changed. Emptied when the person signs out. */
export const teamCache = new Map<string, unknown>();
const boards = new Map<string, unknown>();
const BOARDS_KEPT = 16;
export const boardCache = {
  get: <T,>(id: string) => boards.get(id) as T | undefined,
  set(id: string, v: unknown) { boards.delete(id); boards.set(id, v); if (boards.size > BOARDS_KEPT) boards.delete(boards.keys().next().value as string); },
  drop: (id: string) => { boards.delete(id); },
};
export function forgetEverything() { teamCache.clear(); boards.clear(); forgetPictures(); }
