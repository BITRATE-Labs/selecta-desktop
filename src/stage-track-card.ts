import { face, fit, ink, label, soft, type Ctx } from "./stage-canvas";
import type { Zone } from "./stage-layout";

function fittingPrefix(ctx: Ctx, rest: string, width: number) {
  const chars = Array.from(rest);
  let lo = 0,
    hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(chars.slice(0, mid).join("")).width <= width) lo = mid;
    else hi = mid - 1;
  }
  return chars.slice(0, lo).join("");
}

// Wrap at a word when possible. Long unbroken names can still use the next line.
function wrap(ctx: Ctx, text: string, width: number, count: number) {
  const result: string[] = [];
  let rest = text.replace(/\s+/gu, " ").trim();
  while (
    rest &&
    result.length < count - 1 &&
    ctx.measureText(rest).width > width
  ) {
    const prefix = fittingPrefix(ctx, rest, width);
    if (!prefix) break;
    const space =
      rest[prefix.length] === " " ? prefix.length : prefix.lastIndexOf(" ");
    // Keep the mix name together when it fits on the next line.
    const group = Math.max(prefix.lastIndexOf(" ("), prefix.lastIndexOf(" ["));
    const end =
      group > 0 && ctx.measureText(rest.slice(group + 1)).width <= width
        ? group
        : space > 0
          ? space
          : prefix.length;
    result.push(rest.slice(0, end));
    rest = rest.slice(end).trimStart();
  }
  if (rest) result.push(rest);
  return result;
}

type Lines = { rows: string[]; size: number };
const cached = new WeakMap<Ctx, Map<string, Lines>>();
export function headline(
  ctx: Ctx,
  text: string,
  width: number,
  count: number,
  preferred: number,
  available: number,
) {
  let cache = cached.get(ctx);
  if (!cache) cached.set(ctx, (cache = new Map()));
  const key = JSON.stringify([text, width, count, preferred, available]);
  const hit = cache.get(key);
  if (hit) return hit;
  const minSize = Math.max(1, Math.round(preferred * 0.78));
  let size = preferred;
  let rows: string[];
  for (;;) {
    ctx.font = face(size, 750);
    rows = wrap(ctx, text, width, count);
    const fits = rows.every((row) => ctx.measureText(row).width <= width);
    const maxSize = Math.max(
      1,
      Math.floor(available / Math.max(1, rows.length) / 1.08),
    );
    if (size > maxSize) {
      size = maxSize;
      continue;
    }
    if (fits) break;
    if (size <= minSize) {
      rows = rows.map((row) => fit(ctx, row, width));
      break;
    }
    size = Math.max(minSize, Math.floor(size * 0.94));
  }
  if (cache.size >= 32) cache.clear();
  const result = { rows, size };
  cache.set(key, result);
  return result;
}

export function cardInfo(
  ctx: Ctx,
  zone: Zone,
  w: number,
  h: number,
  color: string,
  title: string,
  artist: string,
  credit: string,
  cover?: CanvasImageSource,
) {
  const pad = Math.max(1, Math.round(Math.min(h, w) * 0.05));
  const art = !cover
    ? 0
    : Math.max(0, Math.min(h - pad * 2, Math.round(w * zone.artSize)));
  const x = art ? art + pad * 2 : pad;
  const width = w - x - pad;
  if (width < 1 || h < 4) return;
  ctx.textBaseline = "middle";
  if (art) {
    const top = Math.round((h - art) * 0.5);
    ctx.fillStyle = "#202936";
    ctx.fillRect(pad, top, art, art);
    if (cover) ctx.drawImage(cover, pad, top, art, art);
  }
  ctx.textAlign = "left";
  const gap = Math.max(1, Math.round(h * 0.025));
  const byline = artist ? Math.round(Math.min(h * 0.151, width * 0.122)) : 0;
  const detail = credit ? Math.round(Math.min(h * 0.135, width * 0.105)) : 0;
  const sub = (byline ? byline + gap : 0) + (detail ? detail + gap : 0);
  const available = h - pad * 2 - sub;
  const preferred = Math.max(
    1,
    Math.round(Math.min(h * 0.24, width * 0.17) * zone.titleScale),
  );

  const { rows, size: finalSize } = headline(
    ctx,
    title,
    width,
    zone.titleLines,
    preferred,
    available,
  );
  const step = finalSize * 1.08;
  let y = (h - (rows.length * step + sub)) * 0.5;
  ctx.fillStyle = ink;
  ctx.font = face(finalSize, 750);
  for (const row of rows) {
    ctx.fillText(row, x, y + step / 2);
    y += step;
  }
  if (byline) {
    label(
      ctx,
      artist,
      x,
      y + gap + byline / 2,
      width,
      byline,
      soft,
      byline * 0.8,
    );
    y += gap + byline;
  }
  if (detail)
    label(
      ctx,
      credit,
      x,
      y + gap + detail / 2,
      width,
      detail,
      color,
      detail * 0.84,
      700,
    );
}
