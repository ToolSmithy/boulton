/* Drive build: point the app's /api calls and its live stream at the
   engine in this tab. The rest of the app does not know the difference. */
import { listen, localFetch, takeCopy, useCopy } from "./engine.ts";
import * as sync from "./sync.ts";
import { rawDb } from "./engine.ts";
const { startSync, syncNow } = sync;
if (import.meta.env.DEV) Object.assign(window, { boultonSync: sync, boultonDb: rawDb });

// development only: load or take a whole copy from the console
if (import.meta.env.DEV) Object.assign(window, {
  boultonUseCopy: useCopy, boultonTakeCopy: takeCopy,
  /** Google's sign-in for Drive in THIS tab (automated tests cannot reach its pop-up window). */
  boultonDriveInTab: () => {
    location.href = "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
      client_id: import.meta.env.VITE_TS_GOOGLE_CLIENT_ID, response_type: "token", prompt: "select_account",
      redirect_uri: location.origin + "/drive-test.html", scope: "https://www.googleapis.com/auth/drive.file",
      state: "app:" + location.pathname + location.hash,
    });
  },
});

const realFetch = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
  if (url.origin !== location.origin || !url.pathname.startsWith("/api/")) return realFetch(input, init);
  if (input instanceof Request) {
    const body = ["GET", "HEAD"].includes(input.method) ? undefined : await input.arrayBuffer();
    return localFetch(url.pathname + url.search, { method: input.method, headers: input.headers, body });
  }
  return localFetch(url.pathname + url.search, init);
}) as typeof window.fetch;

const RealEvents = window.EventSource;
/** The team's "this changed" notes, heard straight from the engine. */
class LocalEvents {
  onmessage: ((m: { data: string }) => void) | null = null;
  private stop: () => void;
  constructor(url: string) {
    const w = url.match(/^\/api\/workspaces\/([^/]+)\/events/)?.[1] ?? "";
    this.stop = listen(w, (e) => this.onmessage?.({ data: JSON.stringify(e) }));
  }
  close() { this.stop(); }
}
window.EventSource = function (url: string | URL, o?: EventSourceInit) {
  return String(url).startsWith("/api/") ? new LocalEvents(String(url)) : new RealEvents(url, o);
} as unknown as typeof EventSource;

// Teams saved to Google Drive: keep in step while the app is open, and
// send a change on its way soon after it is made here.
startSync();
let soon: ReturnType<typeof setTimeout> | undefined;
const after = window.fetch;
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const res = await after(input, init);
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (method !== "GET" && String(input instanceof Request ? input.url : input).includes("/api/")) {
    clearTimeout(soon);
    soon = setTimeout(() => void syncNow().catch(() => {}), 800);
  }
  return res;
}) as typeof window.fetch;
