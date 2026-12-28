import { drawLogoBars, logoPulse, stillBars } from "./logo-bars";
import type { Layout } from "./stage-layout";
import type { Music } from "./stage-music";

// On the web several previews and Program can share a page. Each canvas
// needs its own springs so a slower monitor never retimes the live picture.
const pulses = new WeakMap<
  CanvasRenderingContext2D,
  ReturnType<typeof logoPulse>
>();
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
type Input = Pick<Music, "playing" | "energy" | "bass" | "pulse">;
function frame(ctx: CanvasRenderingContext2D, t: number, music: Input) {
  if (reduced.matches) {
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
export function cornerMark(
  ctx: CanvasRenderingContext2D,
  layout: Pick<Layout, "w" | "h" | "zones">,
  t: number,
  music: Input,
) {
  // Orbit's frame is packed for many screens: there it is on the front one.
  const front = layout.zones.find((z) => z.id === "tv-front"),
    { x, y, w, h, lw, lh, rotate, flip } = front ?? {
      ...{ x: 0, y: 0, w: layout.w, h: layout.h, rotate: 0, flip: "" },
      ...{ lw: layout.w, lh: layout.h },
    };
  const size = 0.05 * Math.max(lh, (lw * 9) / 16),
    unit = size / 24;
  ctx.save();
  ctx.setTransform(ctx.canvas.width / layout.w, 0, 0, 1, 0, 0);
  ctx.scale(1, ctx.canvas.height / layout.h);
  ctx.translate(x + w / 2, y + h / 2);
  ctx.rotate((rotate * Math.PI) / 180);
  ctx.scale(flip.includes("h") ? -1 : 1, flip.includes("v") ? -1 : 1);
  ctx.translate(lw / 2 - size * 2.05 + unit * 16.5, lh / 2 - size * 1.25);
  ctx.scale(unit, unit);
  drawLogoBars(ctx, frame(ctx, t, music), (unit * ctx.canvas.width) / layout.w);
  ctx.restore();
}
