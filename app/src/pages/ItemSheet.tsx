import { useCallback, useEffect, useRef, useState } from "react";
import { Download, FileText, LoaderCircle, MessageCircle, Paperclip, Pencil, Plus, Trash2, X, Zap } from "lucide-react";
import { type BoardDetail, type FileRef, isPicture, type Item, MAX_FILE, type Member, type Update, type User } from "@shared";
import { api, LOCAL, onBoardChanged, openApiFile, upload } from "../api.ts";
import { Ago, ApiImg, Avatar, Button, ConfirmButton, cx, fullDate, inputCls, Sheet, Spinner, useAction, useMedia, useToast } from "../ui.tsx";
import { cellValue, CellView, isStamp, stampOf, StampView } from "./Board.tsx";

const sizeOf = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** The files of one update: pictures are shown, everything else is a download. */
function Files({ files }: { files: FileRef[] }) {
  const pics = files.filter((f) => isPicture(f.mime));
  const rest = files.filter((f) => !isPicture(f.mime));
  return (
    <div className="mt-1.5 space-y-1.5">
      {pics.length > 0 && (
        <div className={cx("grid gap-1.5", pics.length > 1 && "grid-cols-2")}>
          {pics.map((f) => (
            <a key={f.id} href={`/api/files/${f.id}`} target="_blank" rel="noreferrer" title={f.name} className="block overflow-hidden rounded-lg border border-line bg-card"
              onClick={LOCAL ? (e) => { e.preventDefault(); void openApiFile(`/api/files/${f.id}`, f.name, false); } : undefined}>
              <ApiImg src={`/api/files/${f.id}`} alt={f.name} loading="lazy" className={pics.length > 1 ? "aspect-square w-full object-cover" : "mx-auto max-h-80 max-w-full"} />
            </a>
          ))}
        </div>
      )}
      {rest.map((f) => (
        <a key={f.id} href={`/api/files/${f.id}`} download={f.name} className="flex items-center gap-2 rounded-lg border border-line bg-card px-2.5 py-2 text-sm hover:border-accent"
          onClick={LOCAL ? (e) => { e.preventDefault(); void openApiFile(`/api/files/${f.id}`, f.name, true); } : undefined}>
          <FileText size={18} className="shrink-0 text-ink-muted" />
          <span className="min-w-0 flex-1 truncate font-medium">{f.name}</span>
          <span className="shrink-0 text-xs text-ink-muted">{sizeOf(f.size)}</span>
          <Download size={15} className="shrink-0 text-ink-muted" />
        </a>
      ))}
    </div>
  );
}

/** What has been written on an item, and the box for writing more.
 *  `chat` = its own screen on a phone: oldest first, the box fixed at the bottom. */
function Updates({ item, me, canEdit, chat }: { item: Item; me: User; canEdit: boolean; chat: boolean }) {
  const toast = useToast();
  const [updates, setUpdates] = useState<Update[] | null>(null);
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<FileRef[]>([]);
  const [sending, setSending] = useState(0);
  const { run, busy } = useAction();
  const pick = useRef<HTMLInputElement>(null);
  const end = useRef<HTMLDivElement>(null);

  const loadUpdates = useCallback(async () => {
    const r = await api<{ updates: Update[] }>("GET", `/api/items/${item.id}/updates`).catch(() => null);
    if (r) setUpdates(r.updates);
  }, [item.id]);
  useEffect(() => {
    void loadUpdates();
    return onBoardChanged(item.boardId, () => void loadUpdates());
  }, [item.boardId, loadUpdates]);
  // on its own screen the newest sits at the bottom, beside the box
  const count = updates?.length ?? -1;
  useEffect(() => { if (chat && count >= 0) end.current?.scrollIntoView({ block: "end" }); }, [chat, count]);

  const add = async (list: FileList | null) => {
    for (const f of Array.from(list ?? [])) {
      if (f.size > MAX_FILE) { toast(`"${f.name}" is too big. Files can be up to ${MAX_FILE / 1048576} MB.`); continue; }
      setSending((n) => n + 1);
      try {
        const kept = await upload<FileRef>(`/api/items/${item.id}/files`, f);
        setFiles((x) => [...x, kept]);
      } catch (e) {
        toast(e instanceof Error ? e.message : `"${f.name}" didn't upload.`);
      }
      setSending((n) => n - 1);
    }
    if (pick.current) pick.current.value = "";
  };
  /** the update being reworded, and its words so far */
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  /** the update whose bin was pressed once: pressing again takes it away */
  const [armed, setArmed] = useState<string | null>(null);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(null), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  const saveEdit = () => editing && void run(async () => {
    await api("PATCH", `/api/updates/${editing.id}`, { body: editing.text });
    setEditing(null);
    await loadUpdates();
  });
  const remove = (id: string) => void run(async () => {
    await api("DELETE", `/api/updates/${id}`);
    setArmed(null);
    await loadUpdates();
  });
  const post = () => void run(async () => {
    await api("POST", `/api/items/${item.id}/updates`, { body: draft, fileIds: files.map((f) => f.id) });
    setDraft(""); setFiles([]);
    await loadUpdates();
  });

  const box = canEdit && (
    <form onSubmit={(e) => { e.preventDefault(); post(); }}
      className={cx(chat ? "sticky bottom-0 border-t border-line bg-card px-3 py-2.5" : "mb-3")}>
      {(files.length > 0 || sending > 0) && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {files.map((f) => (
            <span key={f.id} className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-line bg-shell py-1 pl-1 pr-1 text-xs">
              {isPicture(f.mime) ? <ApiImg src={`/api/files/${f.id}`} alt="" className="size-6 rounded-full object-cover" /> : <Paperclip size={14} className="ml-1.5 shrink-0 text-ink-muted" />}
              <span className="min-w-0 truncate">{f.name}</span>
              <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles((x) => x.filter((y) => y.id !== f.id))} className="grid size-5 shrink-0 place-items-center rounded-full hover:bg-line"><X size={12} /></button>
            </span>
          ))}
          {sending > 0 && <span className="inline-flex items-center gap-1.5 rounded-full border border-line px-2.5 py-1 text-xs text-ink-muted"><LoaderCircle size={13} className="animate-spin" /> Uploading…</span>}
        </div>
      )}
      <div className="flex items-end gap-2">
        {!chat && <Avatar name={me.name} picture={me.picture} size={32} />}
        <input ref={pick} type="file" multiple hidden onChange={(e) => void add(e.target.files)} />
        <button type="button" aria-label="Attach files or pictures" title="Attach files or pictures" onClick={() => pick.current?.click()}
          className="grid size-10 shrink-0 place-items-center rounded-lg border border-line text-ink-muted hover:bg-shell"><Plus size={19} /></button>
        <textarea rows={draft.includes("\n") || draft.length > 60 ? 3 : 1} className={inputCls} placeholder="Write an update…" value={draft} onChange={(e) => setDraft(e.target.value)} />
        <Button type="submit" kind="primary" busy={busy} disabled={sending > 0 || (!draft.trim() && files.length === 0)}>Post</Button>
      </div>
    </form>
  );
  const shown = updates ? (chat ? updates : [...updates].reverse()) : [];
  const list = !updates ? <Spinner label="Loading updates…" className="py-4" /> : updates.length === 0
    ? (chat
      ? <div className="grid flex-1 place-items-center px-6 py-10 text-center"><div><MessageCircle size={34} className="mx-auto mb-2 text-ink-muted/50" /><p className="font-semibold">No updates yet</p><p className="mt-1 text-sm text-ink-muted">Write the first one below. Tap + to add files or pictures.</p></div></div>
      : <p className="text-sm text-ink-muted">No updates yet.</p>)
    : (
      <div className="space-y-3">
        {shown.map((u) => (
          <div key={u.id} className="flex items-start gap-2">
            {u.auto ? <span className="grid size-8 shrink-0 place-items-center rounded-full bg-accent-soft text-accent-dark"><Zap size={16} /></span> : <Avatar name={u.userName} picture={u.userPicture} size={32} />}
            <div className="min-w-0 flex-1 rounded-xl bg-shell px-3 py-2">
              {u.removed ? <p className="text-sm italic text-ink-muted">Comment removed by admin</p> : <>
              <div className="flex items-center gap-1">
                <p className="min-w-0 flex-1 truncate text-xs text-ink-muted"><b className="text-ink">{u.auto ? "Board rule" : u.userName}</b> · <Ago at={u.createdAt} />{u.editedAt && " · edited"}</p>
                {u.canChange && editing?.id !== u.id && (armed === u.id
                  ? <button disabled={busy} onClick={() => remove(u.id)} className="h-6 shrink-0 rounded-full bg-danger px-2 text-[11px] font-semibold text-white">Yes, remove</button>
                  : <>
                    {u.canEdit && <button aria-label="Edit this update" title="Edit" onClick={() => setEditing({ id: u.id, text: u.body })} className="grid size-6 shrink-0 place-items-center rounded-full text-ink-muted hover:bg-line hover:text-ink"><Pencil size={13} /></button>}
                    <button aria-label="Remove this update" title="Remove" onClick={() => setArmed(u.id)} className="grid size-6 shrink-0 place-items-center rounded-full text-ink-muted hover:bg-line hover:text-danger"><Trash2 size={13} /></button>
                  </>)}
              </div>
              {editing?.id === u.id ? (
                <form className="mt-1 space-y-1.5" onSubmit={(e) => { e.preventDefault(); saveEdit(); }}>
                  <textarea autoFocus rows={3} className={inputCls} value={editing.text} onChange={(e) => setEditing({ id: u.id, text: e.target.value })} />
                  <div className="flex justify-end gap-1.5">
                    <Button type="button" onClick={() => setEditing(null)}>Cancel</Button>
                    <Button type="submit" kind="primary" busy={busy} disabled={!editing.text.trim() && !u.files?.length}>Save</Button>
                  </div>
                </form>
              ) : u.body && <p className="whitespace-pre-wrap break-words text-sm">{u.body}</p>}
              {!!u.files?.length && <Files files={u.files} />}
              </>}
            </div>
          </div>
        ))}
      </div>
    );
  if (chat) {
    return (
      <div className="flex min-h-full flex-col">
        <div className="flex flex-1 flex-col p-4">{list}<div ref={end} /></div>
        {box}
      </div>
    );
  }
  return (
    <section>
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-muted">Updates</h3>
      {box}
      {list}
    </section>
  );
}

export function ItemSheet({ item, detail, members, me, canEdit, view, onView, onEditCell, onPatch, onArchive, onClose }: {
  item: Item; detail: BoardDetail; members: Member[]; me: User; canEdit: boolean;
  /** which half a phone shows: the details, or the updates. A wider screen shows both. */
  view: "details" | "updates"; onView: (v: "details" | "updates") => void;
  onEditCell: (columnId: string) => void;
  /** change the item's name or group (the board remembers it, for undo) */
  onPatch: (body: { name?: string; groupId?: string }, label: string) => void;
  onArchive: () => void; onClose: () => void;
}) {
  const [name, setName] = useState(item.name);
  const both = useMedia("(min-width: 768px)");
  useEffect(() => setName(item.name), [item.name]);

  const commitName = () => {
    const n = name.trim();
    if (n && n !== item.name) onPatch({ name: n }, `renamed "${item.name}"`);
    else setName(item.name);
  };
  const carried = (item.values._carried ?? {}) as Record<string, string>;

  return (
    <Sheet side onClose={onClose} title={<span className="text-sm font-medium text-ink-muted">{detail.board.name}</span>}>
      {!both && (
        <div className="sticky top-0 z-10 border-b border-line bg-card px-3 pb-2 pt-2">
          {view === "updates" && <p className="mb-2 truncate px-1 text-[15px] font-bold" title={item.name}>{item.name}</p>}
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-shell p-1 text-sm font-medium">
            {(["details", "updates"] as const).map((v) => (
              <button key={v} onClick={() => onView(v)} className={cx("flex h-9 items-center justify-center gap-1.5 rounded-md", view === v ? "bg-card shadow-sm" : "text-ink-muted")}>
                {v === "details" ? "Details" : <><MessageCircle size={15} /> Updates{!!item.updateCount && ` · ${item.updateCount}`}</>}
              </button>
            ))}
          </div>
        </div>
      )}
      {!both && view === "updates" ? <Updates item={item} me={me} canEdit={canEdit} chat /> : (
      <div className="space-y-5 p-4">
        <textarea rows={2} disabled={!canEdit} value={name} onChange={(e) => setName(e.target.value)} onBlur={commitName}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); (e.target as HTMLTextAreaElement).blur(); } }}
          className="w-full resize-none rounded-lg border border-transparent bg-transparent px-2 py-1 text-xl font-bold outline-none focus:border-accent enabled:hover:border-line" />

        <div className="overflow-hidden rounded-xl border border-line">
          <div className="flex items-center gap-3 border-b border-line px-3 py-2.5">
            <span className="w-28 shrink-0 text-sm text-ink-muted">Group</span>
            <select disabled={!canEdit} value={item.groupId} onChange={(e) => onPatch({ groupId: e.target.value }, `moved "${item.name}"`)}
              className="min-w-0 flex-1 rounded-md bg-transparent py-1 font-medium outline-none">
              {detail.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </div>
          {detail.columns.map((c) => (
            <button key={c.id} disabled={!canEdit || isStamp(c)} onClick={() => onEditCell(c.id)}
              className={cx("flex w-full items-center gap-3 border-b border-line px-3 py-2.5 text-left last:border-0", canEdit && !isStamp(c) && "hover:bg-shell")}>
              <span className="w-28 shrink-0 truncate text-sm text-ink-muted">{c.name}</span>
              <span className="min-w-0 flex-1 text-sm">{stampOf(c, item, members) ? <StampView stamp={stampOf(c, item, members)!} full /> : <CellView col={c} value={cellValue(c, item)} members={members} full />}</span>
            </button>
          ))}
        </div>

        <p className="px-1 text-xs text-ink-muted">
          Last updated <Ago at={item.updatedAt} /> · {fullDate(item.updatedAt)}<br />
          Created <Ago at={item.createdAt} /> · {fullDate(item.createdAt)}
        </p>

        {Object.keys(carried).length > 0 && (
          <div className="rounded-xl border border-dashed border-line p-3 text-sm">
            <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-muted">Brought over from another board</p>
            <p className="mb-2 text-xs text-ink-muted">This board has no matching column for these, so they are kept here as notes.</p>
            {Object.entries(carried).map(([k, v]) => <p key={k}><span className="text-ink-muted">{k}:</span> {v}</p>)}
          </div>
        )}

        {both && <Updates item={item} me={me} canEdit={canEdit} chat={false} />}

        {canEdit && (
          <div className="border-t border-line pt-4">
            <ConfirmButton confirm="Yes, archive it" onConfirm={() => { onClose(); onArchive(); }}>
              Archive item
            </ConfirmButton>
            <p className="mt-1 text-xs text-ink-muted">It can be restored from the board's settings, under Archive.</p>
          </div>
        )}
      </div>
      )}
    </Sheet>
  );
}
