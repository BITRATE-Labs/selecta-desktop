import { readHex, swatchInk } from "./color-value";
import { readable } from "./desk-palette";
import { colorOf, face, fit, ink, type Ctx } from "./stage-canvas";
import type { DeckView } from "./stage-draw";
import type { Layout } from "./stage-layout";

/** Keep custom deck swatches intact, lifting only the text colour. */
export function deckInk(layout: Layout, index: number) {
  const raw = colorOf(layout, index);
  const color = readHex(raw.slice(0, raw.length <= 5 ? 4 : 7)) ?? ink;
  return { color, titleColor: readable(color, "#252931", 5) };
}

/** Stable deck order keeps credits alongside their track throughout a mix.
 * The layer bounds are a maximum. A single track occupies just one row. */
export function nowPlaying(
  ctx: Ctx,
  tracks: DeckView[],
  w: number,
  h: number,
  layout: Layout,
) {
  if (!tracks.length || w < 32 || h < 12) return;
  const step = Math.min(w * 0.195, h / tracks.length);
  const compact = step < w * 0.14;
  const gap = step * 0.08;
  const height = step - gap;
  const badge = height * (compact ? 0.79 : 0.64);
  const inset = (height - badge) / 2;
  const x = badge + 2 * inset;
  const room = w - x - Math.max(inset, badge / 4);
  ctx.save();
  ctx.textBaseline = "middle";
  ctx.translate(0, h - tracks.length * step);
  for (const track of tracks) {
    const dj = track.dj?.trim() || track.loadedBy?.trim();
    const credit = dj ? (/^DJ\s/i.test(dj) ? dj : "DJ " + dj) : "";
    const { color, titleColor } = deckInk(layout, track.index);
    ctx.fillStyle = "#070c15e8";
    ctx.beginPath();
    ctx.roundRect(0, 0, w, height, height * 0.16);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(inset, inset, badge, badge, badge * 0.18);
    ctx.fill();
    ctx.fillStyle = swatchInk(color);
    ctx.font = face(badge * 0.68, 700);
    ctx.textAlign = "center";
    ctx.fillText(String(track.index + 1), height / 2, height * 0.49);
    ctx.textAlign = "left";
    const second = credit && !compact;
    const shared = credit && compact;
    const split = shared ? room * 0.6 : room;
    ctx.font = face(height * (compact ? 0.56 : 0.37), 700);
    ctx.fillStyle = titleColor;
    ctx.fillText(
      fit(ctx, track.title, split),
      x,
      height * (second ? 0.31 : 0.49),
    );
    if (credit) {
      ctx.font = face(height * (compact ? 0.49 : 0.29));
      ctx.fillStyle = ink;
      if (compact) {
        ctx.textAlign = "right";
        ctx.fillText(
          fit(ctx, credit, room - split - inset),
          x + room,
          height * 0.49,
        );
      } else ctx.fillText(fit(ctx, credit, room), x, height * 0.72);
    }
    ctx.translate(0, step);
  }
  ctx.restore();
}
