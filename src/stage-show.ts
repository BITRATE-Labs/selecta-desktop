// The music clock drives the shared show, level displays and track announcements.
import {
  centred,
  colorOf,
  dark,
  dim,
  face,
  ink,
  label,
  type Ctx,
} from "./stage-canvas";
import { wave } from "./stage-decks";
import type { DeckView, Scene } from "./stage-draw";
import { fabric } from "./stage-fabric";
import type { Layout, Zone } from "./stage-layout";
import { music } from "./stage-music";

// Use the same clock and channel colours for every surface in the room.
export function performanceView(
  ctx: Ctx,
  z: Zone,
  s: Scene,
  w: number,
  h: number,
  layout: Layout,
) {
  const lead = music.decks[music.lead],
    v = lead?.v;
  const accent = colorOf(layout, Math.max(0, music.lead));
  const mirror = z.content === "mirror";
  const split = mirror && z.split === "dj|vj";
  const width = split ? w / 2 : w;
  if (mirror && z.split !== "vj") {
    mirrorDecks(ctx, z, s, width, h, layout);
    if (!split) return;
    ctx.translate(width, 0);
  }
  if (z.content === "wash" || z.content === "spectrum")
    return levels(ctx, z, w, h, accent);
  fabric(ctx, s.t, width, h, mirror ? "mirror" : z.style, z.variant);
  if (mirror || z.style === "pillar" || !v) return;
  announce(ctx, z, v, w, h);
}

function mirrorDecks(
  ctx: Ctx,
  z: Zone,
  s: Scene,
  width: number,
  h: number,
  layout: Layout,
) {
  ctx.fillStyle = dark;
  ctx.fillRect(0, 0, width, h);
  ctx.globalAlpha = 0.45 + 0.55 * music.brightness;
  const row = h / Math.max(1, music.count);
  music.decks.forEach(({ v: d }, i) => {
    const color = colorOf(layout, i);
    ctx.fillStyle = d?.playing ? color : dim;
    ctx.font = face(Math.min(28, row * 0.4), 700);
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(String(i + 1), 8, (i + 0.5) * row);
    if (d?.id)
      wave(
        ctx,
        z.id + "-deck" + i,
        d,
        s,
        36,
        i * row + 4,
        width - 42,
        row - 8,
        12,
        color,
      );
  });
  ctx.globalAlpha = 1;
}

function levels(ctx: Ctx, z: Zone, w: number, h: number, accent: string) {
  ctx.fillStyle = accent;
  if (z.content === "wash") {
    ctx.globalAlpha =
      0.14 +
      0.86 *
        (z.band === "all"
          ? music.energy
          : music[z.band === "low" ? "bass" : z.band]);
    ctx.fillRect(0, 0, w, h);
  } else
    for (let i = 0; i < z.bands; i++) {
      const height = h * music.spectrum[Math.floor((i * 30) / z.bands)];
      ctx.fillRect((i * w) / z.bands, h - height, (w / z.bands) * 0.8, height);
    }
}

function announce(ctx: Ctx, z: Zone, v: DeckView, w: number, h: number) {
  if (
    !music.playing ||
    !v.heard ||
    v.privateTrack ||
    !v.title ||
    z.titles === "never"
  )
    return;
  const a = music.announce;
  if (a.id !== v.id || a.age >= 12) return;
  const alpha = Math.min(1, a.age / 1.4, (12 - a.age) / 2.5);
  const front = z.style === "front";
  ctx.globalAlpha = alpha;
  const inset = w * 0.055;
  const shade = ctx.createLinearGradient(0, 0, 0, h);
  shade.addColorStop(front ? 0 : 0.69, "#02030b00");
  shade.addColorStop(1, "#02030bda");
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, w, h);
  if (front) {
    ctx.fillStyle = "#03031373";
    ctx.fillRect(0, 0, w, h);
    ctx.translate(w * 0.045, 0);
    centred(ctx, v.title, w * 0.91, h, h * 0.27, ink, 42);
  } else {
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    label(
      ctx,
      v.title,
      inset,
      h * 0.89,
      w - 2 * inset,
      h * 0.065,
      ink,
      32,
      600,
    );
  }
}
