import { drawLogoBars, logoPulse, stillBars } from "./logo-bars";
import { markBox, markRect, type Layout } from "./stage-layout";
import type { Music } from "./stage-music";

// On the web several previews and Program can share a page. Each canvas
// needs its own springs so a slower monitor never retimes the live picture.
const pulses = new WeakMap<
  CanvasRenderingContext2D,
  ReturnType<typeof logoPulse>
>();
const reduced = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
type Input = Pick<Music, "playing" | "energy" | "bass" | "pulse">;
function frame(ctx: CanvasRenderingContext2D, t: number, music: Input) {
  if (reduced?.matches) {
    pulses.delete(ctx);
    return stillBars;
  }
  let pulse = pulses.get(ctx);
  if (!pulse) {
    if (!music.playing) return stillBars;
    pulse = logoPulse("stage");
    pulses.set(ctx, pulse);
  }
  return music.playing
    ? pulse(t, music.energy, music.bass, music.pulse)
    : pulse(t, 0, 0);
}

/** The window's four bars with a stronger response to the kick. */
export function drawMark(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  music: Input,
  surface = ctx,
) {
  const unit = Math.min(w / markBox[0], h / markBox[1]);
  const bars = frame(surface, t, music);
  ctx.translate(w / 2, h / 2);
  ctx.scale(unit, unit);
  const { a, b } = ctx.getTransform();
  drawLogoBars(ctx, bars, Math.hypot(a, b));
}

/** Compatibility for layouts made before the mark was a layer. */
export function cornerMark(
  ctx: CanvasRenderingContext2D,
  layout: Pick<Layout, "w" | "h" | "zones" | "cornerMark">,
  t: number,
  music: Input,
) {
  if (layout.cornerMark === false) return;
  // Orbit's frame is packed for many screens: there it is on the front one.
  const front = layout.zones.find((z) => z.id === "tv-front"),
    { x, y, w, h, lw, lh, rotate, flip } = front ?? {
      ...{ x: 0, y: 0, w: layout.w, h: layout.h, rotate: 0, flip: "" },
      ...{ lw: layout.w, lh: layout.h },
    };
  const [left, top, width, height] = markRect(lw, lh, true);
  ctx.save();
  ctx.setTransform(ctx.canvas.width / layout.w, 0, 0, 1, 0, 0);
  ctx.scale(1, ctx.canvas.height / layout.h);
  ctx.translate(x + w / 2, y + h / 2);
  ctx.rotate((rotate * Math.PI) / 180);
  ctx.scale(flip.includes("h") ? -1 : 1, flip.includes("v") ? -1 : 1);
  ctx.translate(left - lw / 2, top - lh / 2);
  drawMark(ctx, width, height, t, music);
  ctx.restore();
}
