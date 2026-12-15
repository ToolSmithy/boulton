// Choosing a colour: a palette laid out as gradients (one hue per column,
// light at the top to deep at the bottom), plus "Custom" — three sliders for
// hue, saturation and lightness, and a hex code that can be copied or pasted.
import { useState } from "react";
import { Check, ClipboardPaste, Copy, Pipette } from "lucide-react";
import { Button, cx, inkOn, inputCls, useToast } from "./ui.tsx";

export function hslToHex(h: number, s: number, l: number): string {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * c).toString(16).padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

export function hexToHsl(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  const l = (max + min) / 2;
  if (!d) return [0, 0, Math.round(l * 100)];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [Math.round(h * 60), Math.round(s * 100), Math.round(l * 100)];
}

/** "#abc", "abc", "AABBCC" → "#aabbcc"; anything else → null */
export function readHex(text: string): string | null {
  const m = text.trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return null;
  const h = m[1].toLowerCase();
  return `#${h.length === 3 ? [...h].map((c) => c + c).join("") : h}`;
}

const HUES = [352, 20, 36, 48, 88, 145, 174, 198, 218, 244, 272, 326];
// [saturation, lightness] for each row, light to deep
const SHADES: [number, number][] = [[90, 80], [86, 68], [80, 56], [74, 45], [68, 34]];
/** yellows and limes look muddy when dark: keep them a little lighter */
const lift = (h: number, l: number) => (h >= 40 && h <= 95 && l < 60 ? l + 6 : l);
export const PALETTE: string[][] = SHADES.map(([s, l], row) => [
  ...HUES.map((h) => hslToHex(h, s, lift(h, l))),
  hslToHex(220, 8, [84, 68, 52, 36, 20][row]),
]);
const FLAT = PALETTE.flat();

const sliderCls = "h-7 w-full cursor-pointer appearance-none rounded-full border border-line outline-none "
  + "[&::-webkit-slider-thumb]:size-7 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-[3px] [&::-webkit-slider-thumb]:border-white [&::-webkit-slider-thumb]:bg-transparent [&::-webkit-slider-thumb]:shadow-[0_0_0_1px_rgba(0,0,0,.45),inset_0_0_0_1px_rgba(0,0,0,.45)] "
  + "[&::-moz-range-thumb]:size-6 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-[3px] [&::-moz-range-thumb]:border-white [&::-moz-range-thumb]:bg-transparent [&::-moz-range-thumb]:shadow-[0_0_0_1px_rgba(0,0,0,.45)] [&::-moz-range-track]:bg-transparent";

export function ColourPicker({ value, onPick }: { value: string; onPick: (hex: string) => void }) {
  const toast = useToast();
  const current = readHex(value) ?? "#579bfc";
  const [custom, setCustom] = useState(false);
  const [[h, s, l], setHsl] = useState<[number, number, number]>(() => hexToHsl(current));
  const [text, setText] = useState(current);
  const hex = hslToHex(h, s, l);
  const set = (next: [number, number, number]) => { setHsl(next); setText(hslToHex(...next)); };
  const take = (raw: string) => {
    const ok = readHex(raw);
    if (!ok) return false;
    setHsl(hexToHsl(ok)); setText(ok);
    return true;
  };
  const open = () => { setHsl(hexToHsl(current)); setText(current); setCustom(true); };

  if (custom) {
    return (
      <div className="space-y-3">
        <div className="grid h-14 place-items-center rounded-xl text-sm font-semibold" style={{ backgroundColor: hex, color: inkOn(hex) }}>{hex.toUpperCase()}</div>
        {([
          ["Hue", h, 360, (v: number) => set([v, s, l]), `linear-gradient(to right, ${[0, 60, 120, 180, 240, 300, 360].map((x) => hslToHex(x, Math.max(s, 35), Math.min(Math.max(l, 35), 65))).join(", ")})`],
          ["Saturation", s, 100, (v: number) => set([h, v, l]), `linear-gradient(to right, ${hslToHex(h, 0, l)}, ${hslToHex(h, 100, l)})`],
          ["Lightness", l, 100, (v: number) => set([h, s, v]), `linear-gradient(to right, #000000, ${hslToHex(h, s, 50)}, #ffffff)`],
        ] as const).map(([name, v, max, on, bg]) => (
          <label key={name} className="block">
            <span className="mb-1 flex justify-between text-xs font-medium text-ink-muted"><span>{name}</span><span>{v}{name === "Hue" ? "°" : "%"}</span></span>
            <input type="range" min={0} max={max} value={v} aria-label={name} onChange={(e) => on(Number(e.target.value))} className={sliderCls} style={{ backgroundImage: bg }} />
          </label>
        ))}
        <div className="flex items-center gap-2">
          <input className={cx(inputCls, "font-mono uppercase")} aria-label="Hex code" value={text} maxLength={7} spellCheck={false}
            onChange={(e) => { setText(e.target.value); const ok = readHex(e.target.value); if (ok) setHsl(hexToHsl(ok)); }}
            onBlur={() => setText(hex)} />
          <Button title="Copy the hex code" aria-label="Copy the hex code"
            onClick={() => void navigator.clipboard.writeText(hex.toUpperCase()).then(() => toast("Copied " + hex.toUpperCase(), "ok"), () => toast("Couldn't copy. Select the code and copy it by hand."))}><Copy size={16} /></Button>
          <Button title="Paste a hex code" aria-label="Paste a hex code"
            onClick={() => void navigator.clipboard.readText().then((t) => { if (!take(t)) toast("That isn't a hex colour code, like #F3791C."); }, () => toast("Your browser didn't allow that. Paste into the box instead."))}><ClipboardPaste size={16} /></Button>
        </div>
        <div className="flex gap-2">
          <Button kind="primary" className="flex-1" onClick={() => { onPick(hex); setCustom(false); }}><Check size={16} /> Use this colour</Button>
          <Button onClick={() => setCustom(false)}>Back</Button>
        </div>
      </div>
    );
  }
  return (
    <div>
      <div className="grid gap-[3px]" style={{ gridTemplateColumns: `repeat(${PALETTE[0].length}, minmax(0, 1fr))` }}>
        {PALETTE.map((row, r) => row.map((c, i) => (
          <button key={c + i} type="button" aria-label={`Colour ${c}`} onClick={() => onPick(c)}
            className={cx("grid aspect-square place-items-center",
              r === 0 && i === 0 && "rounded-tl-lg", r === 0 && i === row.length - 1 && "rounded-tr-lg",
              r === PALETTE.length - 1 && i === 0 && "rounded-bl-lg", r === PALETTE.length - 1 && i === row.length - 1 && "rounded-br-lg",
              current === c && "z-10 rounded-md ring-2 ring-ink ring-offset-2 ring-offset-card")}
            style={{ backgroundColor: c, color: inkOn(c) }}>{current === c && <Check size={13} strokeWidth={3} />}</button>
        )))}
      </div>
      <button type="button" onClick={open} className="mt-2.5 flex w-full items-center gap-2.5 rounded-lg border border-line px-2.5 py-2 text-left text-sm font-medium hover:bg-shell">
        <span className="size-6 shrink-0 rounded-md border border-line" style={FLAT.includes(current) ? { backgroundImage: "conic-gradient(#e2445c, #fdab3d, #f6d32d, #00c875, #579bfc, #a25ddc, #e2445c)" } : { backgroundColor: current }} />
        <span className="min-w-0 flex-1">Custom colour…{!FLAT.includes(current) && <span className="ml-1.5 font-mono text-xs font-normal text-ink-muted">{current.toUpperCase()}</span>}</span>
        <Pipette size={15} className="shrink-0 text-ink-muted" />
      </button>
    </div>
  );
}
