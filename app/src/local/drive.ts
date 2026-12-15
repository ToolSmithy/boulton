/* Google Drive, with the smallest permission there is (drive.file: only
   files this app made, or that the person picked for it). PROVING GROUND:
   once the two-person test passes this moves into the family kit. */
const SCOPE = "https://www.googleapis.com/auth/drive.file";
const FOLDER = "application/vnd.google-apps.folder";
const API = "https://www.googleapis.com/drive/v3";
const UP = "https://www.googleapis.com/upload/drive/v3";

type G = {
  accounts: { oauth2: { initTokenClient(o: {
    client_id: string; scope: string;
    callback: (r: { access_token?: string; error?: string }) => void;
  }): { requestAccessToken(o?: { prompt?: string }): void } } };
};
const load = (src: string) => new Promise<void>((ok, bad) => {
  if (document.querySelector(`script[src="${src}"]`)) return ok();
  const s = document.createElement("script");
  s.src = src; s.onload = () => ok(); s.onerror = () => bad(new Error("could not load " + src));
  document.head.appendChild(s);
});

export class DriveError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export class Drive {
  token = "";
  clientId: string; apiKey: string; appId: string;
  constructor(o: { clientId: string; apiKey: string; appId: string }) {
    this.clientId = o.clientId; this.apiKey = o.apiKey; this.appId = o.appId;
  }

  /** Opens Google's own window, so call it from a click. */
  async connect(): Promise<void> {
    await load("https://accounts.google.com/gsi/client");
    const g = (window as unknown as { google: G }).google;
    this.token = await new Promise<string>((ok, bad) => {
      g.accounts.oauth2.initTokenClient({
        client_id: this.clientId, scope: SCOPE,
        callback: (r) => (r.access_token ? ok(r.access_token) : bad(new Error(r.error ?? "refused"))),
      }).requestAccessToken();
    });
  }

  async call<T = unknown>(url: string, init: RequestInit = {}): Promise<T> {
    const r = await fetch(url, { ...init, headers: { authorization: `Bearer ${this.token}`, ...(init.headers ?? {}) } });
    if (!r.ok) {
      const j = await r.json().catch(() => null) as { error?: { message?: string } } | null;
      throw new DriveError(r.status, j?.error?.message ?? r.statusText);
    }
    return (r.status === 204 ? null : await r.json()) as T;
  }

  me() {
    return this.call<{ user: { emailAddress: string; displayName: string } }>(`${API}/about?fields=user`);
  }

  /** The folder with this name (in this parent), made if it is not there. */
  async folder(name: string, parent = "root"): Promise<string> {
    const q = `name = '${name.replace(/'/g, "\\'")}' and mimeType = '${FOLDER}' and '${parent}' in parents and trashed = false`;
    const found = await this.call<{ files: { id: string }[] }>(`${API}/files?q=${encodeURIComponent(q)}&fields=files(id)`);
    if (found.files[0]) return found.files[0].id;
    const made = await this.call<{ id: string }>(`${API}/files?fields=id`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, mimeType: FOLDER, parents: [parent] }),
    });
    return made.id;
  }

  async create(name: string, parent: string, data: unknown): Promise<string> {
    const made = await this.call<{ id: string }>(`${API}/files?fields=id`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, parents: [parent], mimeType: "application/json" }),
    });
    await this.write(made.id, data);
    return made.id;
  }
  /** Any file (a picture, a PDF...) into a folder. */
  async upload(file: File, parent: string): Promise<string> {
    const made = await this.call<{ id: string }>(`${API}/files?fields=id`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: file.name, parents: [parent], mimeType: file.type }),
    });
    await this.call(`${UP}/files/${made.id}?uploadType=media`, {
      method: "PATCH", headers: { "content-type": file.type || "application/octet-stream" }, body: file,
    });
    return made.id;
  }
  /** "Anyone with the link can view." */
  shareByLink(id: string) {
    return this.call(`${API}/files/${id}/permissions`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "anyone", role: "reader" }),
    });
  }
  /** The file's bytes: with this person's sign-in, or (signed out) with the app's key. */
  async bytes(id: string, how: "token" | "key"): Promise<Blob> {
    const r = how === "token"
      ? await fetch(`${API}/files/${id}?alt=media`, { headers: { authorization: `Bearer ${this.token}` } })
      : await fetch(`${API}/files/${id}?alt=media&key=${this.apiKey}`);
    if (!r.ok) {
      const j = await r.json().catch(() => null) as { error?: { message?: string } } | null;
      throw new DriveError(r.status, j?.error?.message ?? r.statusText);
    }
    return r.blob();
  }
  read<T = unknown>(id: string) { return this.call<T>(`${API}/files/${id}?alt=media`); }
  /** With no sign-in at all: works only for what is shared as "anyone with the link". `path` is what follows /drive/v3/. */
  async open<T = unknown>(path: string): Promise<T> {
    const r = await fetch(`${API}/${path}${path.includes("?") ? "&" : "?"}key=${this.apiKey}`);
    if (!r.ok) {
      const j = await r.json().catch(() => null) as { error?: { message?: string } } | null;
      throw new DriveError(r.status, j?.error?.message ?? r.statusText);
    }
    return (await r.json()) as T;
  }
  /** A file's contents: with this person's own pass when Boulton may open it for them, else as a link-shared file. */
  async any<T = unknown>(id: string): Promise<T> {
    if (this.token) {
      try { return await this.read<T>(id); }
      catch (e) { if (!(e instanceof DriveError) || (e.status !== 404 && e.status !== 403)) throw e; }
    }
    return this.open<T>(`files/${id}?alt=media`);
  }
  /** May this person's Boulton open (and so change) this file? */
  async mine(id: string): Promise<boolean> {
    try { await this.call(`${API}/files/${id}?fields=id`); return true; }
    catch (e) { if (e instanceof DriveError && (e.status === 404 || e.status === 403)) return false; throw e; }
  }
  /** A new name and notes for a file (its id stays). */
  label(id: string, name: string, properties: Record<string, string>) {
    return this.call(`${API}/files/${id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, properties }),
    });
  }
  write(id: string, data: unknown) {
    return this.call(`${UP}/files/${id}?uploadType=media`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
    });
  }
  list(parent: string) {
    return this.call<{ files: { id: string; name: string }[] }>(
      `${API}/files?q=${encodeURIComponent(`'${parent}' in parents and trashed = false`)}&fields=files(id,name)`);
  }
  /** With `message`, Google emails the person that message along with its own "shared with you" note. */
  share(id: string, email: string, role: "writer" | "reader" = "writer", message = "") {
    const mail = message ? `sendNotificationEmail=true&emailMessage=${encodeURIComponent(message)}` : "sendNotificationEmail=false";
    return this.call(`${API}/files/${id}/permissions?${mail}`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "user", role, emailAddress: email }),
    });
  }

  /** Google's chooser, opened on exactly these files (or folders). What
   *  the person picks, this app may then open. Resolves the picked ids. */
  async pick(ids: string[], folders = false): Promise<string[]> {
    await load("https://apis.google.com/js/api.js");
    const w = window as unknown as { gapi: { load(n: string, cb: () => void): void }; google: { picker: any } };
    await new Promise<void>((ok) => w.gapi.load("picker", ok));
    const P = w.google.picker;
    return new Promise<string[]>((ok) => {
      const view = new P.DocsView(folders ? P.ViewId.FOLDERS : P.ViewId.DOCS)
        .setFileIds(ids.join(",")).setSelectFolderEnabled(folders).setIncludeFolders(folders);
      new P.PickerBuilder().addView(view).setOAuthToken(this.token).setDeveloperKey(this.apiKey)
        .setAppId(this.appId).enableFeature(P.Feature.MULTISELECT_ENABLED)
        .setCallback((d: { action: string; docs?: { id: string }[] }) => {
          if (d.action === "picked") ok((d.docs ?? []).map((x) => x.id));
          else if (d.action === "cancel") ok([]);
        }).build().setVisible(true);
    });
  }
}
