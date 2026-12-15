// The team's icon: a picture (chosen, then cropped to a square), or an
// emoji on a colour. The picture is kept on the team's own Boulton server.

import { useEffect, useRef, useState } from "react";
import { ImageUp, Smile, Trash2 } from "lucide-react";
import { SWATCHES, type Workspace } from "@shared";
import { api } from "../api.ts";
import { Button, ConfirmButton, cx, inputCls, Sheet, TeamIcon, useAction, useToast } from "../ui.tsx";
import { ColourPicker } from "../ColourPicker.tsx";
import { EmojiGrid } from "../EmojiGrid.tsx";


export function TeamIconEditor({ team, onDone }: { team: Workspace; onDone: () => Promise<void> }) {
  const toast = useToast();
  const { run, busy } = useAction();
  const file = useRef<HTMLInputElement>(null);
  const [crop, setCrop] = useState<string | null>(null); // object URL of the picture being cropped
  const [emojiOpen, setEmojiOpen] = useState(false);
  const save = (body: unknown) => run(async () => { await api("PUT", `/api/workspaces/${team.id}/icon`, body); await onDone(); return true; });

  return (
    <section className="rounded-xl border border-line bg-card p-4">
      <h2 className="mb-3 font-semibold">Team icon</h2>
      <div className="flex flex-wrap items-center gap-3">
        <TeamIcon team={team} size={56} />
        <div className="flex min-w-0 flex-1 flex-wrap gap-2">
          <Button busy={busy} onClick={() => file.current?.click()}><ImageUp size={16} /> Upload a picture</Button>
          <Button busy={busy} onClick={() => setEmojiOpen(true)}><Smile size={16} /> Pick an emoji</Button>
          {team.icon && <ConfirmButton busy={busy} confirm="Yes, remove it" onConfirm={() => void save({})}><Trash2 size={16} /> Remove</ConfirmButton>}
        </div>
      </div>
      <input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          if (!f.type.startsWith("image/")) return toast("Pick a picture file — a PNG or JPEG.");
          setCrop(URL.createObjectURL(f));
        }} />
      {crop && (
        <Cropper src={crop} busy={busy}
          onClose={() => { URL.revokeObjectURL(crop); setCrop(null); }}
          onSave={async (image) => { if (await save({ image })) { URL.revokeObjectURL(crop); setCrop(null); } }} />
      )}
      {emojiOpen && (
        <EmojiPicker team={team} busy={busy} onClose={() => setEmojiOpen(false)}
          onSave={async (emoji, color) => { if (await save({ emoji, color })) setEmojiOpen(false); }} />
      )}
    </section>
  );
}

const VIEW = 264; // the crop window on screen, px
const OUT = 256;  // the saved picture, px

/** Drag the picture to place it, slide to zoom; what is inside the frame is saved. */
function Cropper({ src, busy, onClose, onSave }: { src: string; busy: boolean; onClose: () => void; onSave: (dataUrl: string) => void }) {
  const toast = useToast();
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pos, setPos] = useState({ x: 0, y: 0 }); // the picture's top-left, relative to the frame
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const im = new Image();
    im.onload = () => {
      const k = VIEW / Math.min(im.naturalWidth, im.naturalHeight);
      setImg(im); setZoom(1);
      setPos({ x: (VIEW - im.naturalWidth * k) / 2, y: (VIEW - im.naturalHeight * k) / 2 });
    };
    im.onerror = () => setFailed(true);
    im.src = src;
  }, [src]);

  const base = img ? VIEW / Math.min(img.naturalWidth, img.naturalHeight) : 1;
  const scale = base * zoom;
  const w = img ? img.naturalWidth * scale : VIEW, h = img ? img.naturalHeight * scale : VIEW;
  const clamp = (p: { x: number; y: number }, ww = w, hh = h) => ({ x: Math.min(0, Math.max(VIEW - ww, p.x)), y: Math.min(0, Math.max(VIEW - hh, p.y)) });

  /** zoom about the middle of the frame */
  const zoomTo = (z: number) => {
    if (!img) return;
    const nz = Math.min(5, Math.max(1, z)), ns = base * nz, f = ns / scale, c = VIEW / 2;
    setZoom(nz);
    setPos((p) => clamp({ x: c - (c - p.x) * f, y: c - (c - p.y) * f }, img.naturalWidth * ns, img.naturalHeight * ns));
  };

  const drag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!img) return;
    e.preventDefault();
    const el = e.currentTarget, x0 = e.clientX, y0 = e.clientY, p0 = pos;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => setPos(clamp({ x: p0.x + ev.clientX - x0, y: p0.y + ev.clientY - y0 }));
    const up = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", up); };
    el.addEventListener("pointermove", move); el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
  };

  const done = () => {
    if (!img) return;
    const canvas = document.createElement("canvas");
    canvas.width = OUT; canvas.height = OUT;
    const g = canvas.getContext("2d");
    if (!g) return toast("This browser couldn't crop the picture.");
    g.imageSmoothingQuality = "high";
    const side = VIEW / scale; // the frame, in the picture's own pixels
    g.drawImage(img, -pos.x / scale, -pos.y / scale, side, side, 0, 0, OUT, OUT);
    let out = canvas.toDataURL("image/webp", 0.9);
    if (!out.startsWith("data:image/webp")) out = canvas.toDataURL("image/png"); // browsers that can't write WebP
    onSave(out);
  };

  return (
    <Sheet title="Crop the picture" onClose={onClose}>
      <div className="space-y-4 p-4">
        {failed ? <p className="text-sm text-danger">That file couldn't be opened as a picture. Try a PNG or JPEG.</p> : (
          <>
            <div onPointerDown={drag} onWheel={(e) => zoomTo(zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1))}
              className="relative mx-auto cursor-grab touch-none select-none overflow-hidden bg-shell active:cursor-grabbing"
              style={{ width: VIEW, height: VIEW, borderRadius: VIEW * 0.28 }}>
              {img
                ? <img src={src} alt="" draggable={false} className="pointer-events-none absolute max-w-none" style={{ left: pos.x, top: pos.y, width: w, height: h }} />
                : <div className="grid h-full place-items-center text-sm text-ink-muted">Opening the picture…</div>}
            </div>
            <label className="flex items-center gap-3 text-sm text-ink-muted">
              Zoom
              <input type="range" min={1} max={5} step={0.01} value={zoom} disabled={!img} onChange={(e) => zoomTo(Number(e.target.value))} className="min-w-0 flex-1 accent-(--color-accent)" />
            </label>
            <p className="text-xs text-ink-muted">Drag the picture to place it. It is saved on your team's own Boulton server.</p>
          </>
        )}
        <div className="flex gap-2">
          <Button className="flex-1" onClick={onClose}>Cancel</Button>
          <Button kind="primary" className="flex-1" busy={busy} disabled={!img} onClick={done}>Use this picture</Button>
        </div>
      </div>
    </Sheet>
  );
}

function EmojiPicker({ team, busy, onClose, onSave }: { team: Workspace; busy: boolean; onClose: () => void; onSave: (emoji: string, color: string) => void }) {
  const [emoji, setEmoji] = useState(team.icon?.emoji ?? "🎬");
  const [color, setColor] = useState(team.icon?.color ?? SWATCHES[3]);
  return (
    <Sheet title="Emoji icon" onClose={onClose}>
      <div className="space-y-4 p-4">
        <div className="flex items-center gap-3">
          <TeamIcon team={{ name: team.name, icon: { emoji: emoji || "?", color, image: null } }} size={56} />
          <input className={inputCls} value={emoji} onChange={(e) => setEmoji(e.target.value)} placeholder="Type or paste any emoji" aria-label="Emoji" />
        </div>
        <EmojiGrid value={emoji} onPick={setEmoji} />
        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink-muted">Background</p>
          <ColourPicker value={color} onPick={setColor} />
        </div>
        <div className="flex gap-2">
          <Button className="flex-1" onClick={onClose}>Cancel</Button>
          <Button kind="primary" className="flex-1" busy={busy} disabled={!emoji.trim()} onClick={() => onSave(emoji.trim(), color)}>Use this icon</Button>
        </div>
      </div>
    </Sheet>
  );
}
