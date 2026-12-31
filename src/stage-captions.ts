import { face, ink, type Ctx } from "./stage-canvas.ts";
import type { LastTrack } from "./stage-last-track.ts";
import type { Mark } from "./shader/mark.ts";
import type { Layout, Zone } from "./stage-layout.ts";

const accent = "#76e7db";
const panel = "rgba(6, 12, 20, 0.88)";

export function startingSoon(ctx: Ctx, w: number, h: number, text: string) {
  const label = text || "Starting soon";
  let size = Math.min(w * 0.08, h * 0.61);
  if (size < 1) return;
  ctx.font = face(size, 700);
  const full = ctx.measureText(label).width + size * 1.2;
  if (full > w) {
    size *= w / full;
    ctx.font = face(size, 700);
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const width = Math.min(w, ctx.measureText(label).width + size * 1.2);
  ctx.fillStyle = panel;
  ctx.beginPath();
  ctx.roundRect(
    (w - width) / 2,
    (h - size * 1.6) / 2,
    width,
    size * 1.6,
    size * 0.12,
  );
  ctx.fill();
  ctx.fillStyle = ink;
  ctx.fillText(label, w / 2, h / 2 - size * 0.04);
}

type Line = {
  title: string;
  artist: string;
  font: string;
  words: string;
  width: number;
  tag: number;
  began: number;
};
const lines = new WeakMap<Zone, Line>();

export function lastTrackTicker(
  ctx: Ctx,
  w: number,
  h: number,
  t: number,
  track: LastTrack | undefined,
  zone: Zone,
) {
  if (!track?.title) return;
  const size = Math.min(h * 0.58, w * 0.036);
  if (size < 1) return;
  const font = face(size, 600);
  ctx.font = font;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const label = "Last track";
  let line = lines.get(zone);
  if (
    !line ||
    line.title !== track.title ||
    line.artist !== track.artist ||
    line.font !== font
  ) {
    const { title, artist } = track;
    const words = (artist ? artist + "  /  " : "") + title;
    line = {
      title,
      artist,
      font,
      words,
      width: ctx.measureText(words).width,
      tag: ctx.measureText(label).width + size * 1.65,
      began: t,
    };
    lines.set(zone, line);
  }
  const y = h / 2 - size * 0.035;
  ctx.fillStyle = panel;
  ctx.fillRect(0, 0, w, h);
  // One measured run repeated in a clipped strip, independent of frame rate.
  const advance = Math.max(size * 12, line.width + size * 4);
  const offset = (Math.max(0, t - line.began) * size * 0.003) % advance;
  ctx.save();
  ctx.beginPath();
  ctx.rect(line.tag, 0, w - line.tag, h);
  ctx.clip();
  for (let x = line.tag + size - offset; x < w; x += advance) {
    ctx.fillStyle = ink;
    ctx.fillText(line.words, x, y);
    ctx.fillStyle = accent;
    ctx.fillRect(
      x + line.width + size * 1.86,
      h / 2 - size * 0.14,
      size * 0.28,
      size * 0.28,
    );
  }
  ctx.restore();
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, line.tag, h);
  ctx.fillStyle = "#07181c";
  ctx.fillText(label, size * 0.825, y);
}

// Clips and stills have no shader pass. Reuse the already decoded logo,
// including its cutout, without a second file read or another GPU pass.
const flat = new WeakMap<Mark, OffscreenCanvas>();
function bitmap(mark: Mark) {
  const cached = flat.get(mark);
  if (cached) return cached;
  const { w, h, paint, far } = mark;
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext("2d")!;
  const pixels = ctx.createImageData(w, h);
  const pixelsPerUnit = w / (2 * mark.box[0]);
  for (let y = 0; y < h; y++) {
    const source = (h - 1 - y) * w;
    pixels.data.set(paint.subarray(source * 4, (source + w) * 4), y * w * 4);
    for (let x = 0; x < w; x++)
      pixels.data[(y * w + x) * 4 + 3] =
        255 * (0.5 - far[source + x] * pixelsPerUnit);
  }
  ctx.putImageData(pixels, 0, 0);
  flat.set(mark, canvas);
  return canvas;
}
export function flatLogo(
  ctx: Ctx,
  layout: Layout,
  logo: { mark: Mark; size: number },
) {
  const front = layout.zones.find((z) => z.id === "tv-front");
  if (!front && layout.zones.some((z) => z.id === "dmx")) return;
  const w = front?.lw ?? layout.w,
    h = front?.lh ?? layout.h;
  const img = bitmap(logo.mark);
  const scale =
    Math.min((w * 0.22) / img.width, (h * 0.22) / img.height) * logo.size;
  const iw = img.width * scale,
    ih = img.height * scale;
  const soon = layout.zones.some(
    (z) => z.content === "starting-soon" && z.opacity > 0,
  );
  ctx.save();
  if (front) {
    ctx.translate(front.x + front.w / 2, front.y + front.h / 2);
    ctx.rotate((front.rotate * Math.PI) / 180);
    ctx.scale(
      front.flip.includes("h") ? -1 : 1,
      front.flip.includes("v") ? -1 : 1,
    );
  } else ctx.translate(w / 2, h / 2);
  ctx.drawImage(img, -iw / 2, (soon ? -h * 0.22 : 0) - ih / 2, iw, ih);
  ctx.restore();
}
