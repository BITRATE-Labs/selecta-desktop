// Colours and text layout shared by the 2D Stage surfaces.
import type { Layout } from "./stage-layout";

export type Ctx = CanvasRenderingContext2D;

export const colorOf = (layout: Layout, i: number) =>
  layout.deckColors[i % layout.deckColors.length];

export const ink = "#f4f7fb",
  soft = "#c3cfdc",
  dim = "#7f8b99",
  dark = "#05080c";
export const MIN = 29;
export const face = (px: number, weight = 600) =>
  `${weight} ${Math.round(px)}px "Segoe UI", system-ui, sans-serif`;

// Center the visible digit inside a platter. The font's advance includes
// unequal side bearings, particularly on 1. Reuse the offsets while playing.
const digitOffsets = new Map<string, { x: number; y: number }>();
export function platterNumber(
  ctx: Ctx,
  number: number,
  cx: number,
  cy: number,
) {
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  const text = String(number);
  const key = ctx.font + "/" + text;
  let offset = digitOffsets.get(key);
  if (!offset) {
    const m = ctx.measureText(text);
    offset = {
      x: (m.actualBoundingBoxLeft - m.actualBoundingBoxRight) / 2,
      y: (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2,
    };
    if (digitOffsets.size >= 64) digitOffsets.clear();
    digitOffsets.set(key, offset);
  }
  ctx.fillText(text, cx + offset.x, cy + offset.y);
}

/** Truncate with an ellipsis; no marquees. */
export function fit(ctx: Pick<Ctx, "measureText">, text: string, max: number) {
  if (ctx.measureText(text).width <= max) return text;
  let lo = 0,
    hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid).trimEnd() + "…").width <= max)
      lo = mid;
    else hi = mid - 1;
  }
  return lo ? text.slice(0, lo).trimEnd() + "…" : "";
}
/** Largest size from `px` down to `floor` that fits, then truncate. */
export function label(
  ctx: Ctx,
  text: string,
  x: number,
  y: number,
  max: number,
  px: number,
  color: string,
  floor = MIN,
  weight = 600,
) {
  let size = px;
  ctx.font = face(size, weight);
  const wide = ctx.measureText(text).width;
  if (wide > max) {
    size = Math.max(floor, (px * max) / wide);
    ctx.font = face(size, weight);
  }
  ctx.fillStyle = color;
  ctx.fillText(fit(ctx, text, max), x, y);
  return size;
}
export function pill(ctx: Ctx, x: number, y: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, h, r, Math.min(r / 2, 12));
  ctx.fill();
}

export function centred(
  ctx: Ctx,
  text: string,
  w: number,
  h: number,
  px: number,
  color: string,
  floor = MIN,
) {
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  let size = px;
  ctx.font = face(size);
  const wide = ctx.measureText(text).width;
  if (wide > w * 0.92)
    size = Math.max(floor, Math.floor((size * w * 0.9) / wide));
  ctx.font = face(size);
  ctx.fillStyle = color;
  ctx.fillText(fit(ctx, text, w * 0.92), w / 2, h / 2);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
}
