import type { Zone } from "./stage-layout";
import type { Music } from "./stage-music";

type Look = Pick<Zone, "effects" | "intensity" | "flashes" | "content">;
type Rect = [number, number, number, number];

// All motion follows the transport, including the slow move across a phrase.
// Keep the kick spatial. Only the separate opt-in accent adds light.
export function effectMotion(z: Look, m: Music) {
  if (!m.playing || !z.effects || z.effects === "off" || !(z.intensity > 0))
    return;
  const amount = z.intensity * (1 - 0.72 * m.calm);
  const kick = m.pulse * m.bass;
  const impact = z.effects === "impact";
  const prism = z.effects === "prism";
  const hit = impact && m.sinceDrop >= 0 ? Math.exp(-m.sinceDrop * 1.5) : 0;
  const drive = impact
    ? 0.11 * m.tension ** 2 + 0.16 * hit + 0.065 * m.release
    : 0;
  const zoom =
    amount * (0.032 * m.mid + (prism ? 0.035 : 0.075) * kick + drive);
  const pan = amount * 0.014 * m.mid * Math.sin((m.showBeat * Math.PI) / 8);
  const split = prism
    ? amount * m.high * (0.012 + 0.04 * m.pulse + 0.02 * m.release)
    : 0;
  const echo = impact
    ? amount * (0.23 * hit + 0.12 * kick + 0.07 * m.release)
    : 0;
  return { zoom, pan, split, echo };
}

// One gate across all zones and both sides of a scene dissolve. A paused
// snapshot or a seek must not repeatedly fire an accent on the same downbeat.
export function flashEnvelope() {
  let last = -Infinity,
    beat = -Infinity;
  return (m: Music, t: number) => {
    if (!m.playing || t < last) return 0;
    const lead = m.decks[m.lead];
    if (
      t - last >= 1000 &&
      m.showBeat !== beat &&
      lead?.advance > 0 &&
      ((lead.bar < lead.advance && m.bass > 0.55 && m.calm < 0.5) ||
        (m.sinceDrop >= 0 && m.sinceDrop < lead.advance))
    ) {
      last = t;
      beat = m.showBeat;
    }
    return 0.26 * Math.max(0, 1 - (t - last) / 260) ** 2;
  };
}
const accent = flashEnvelope();

// Extract each complementary channel once per source frame. Repeated tiles
// sample these same two textures, even at different intensities and crops.
type Layer = OffscreenCanvasRenderingContext2D;
const channels = new WeakMap<
  CanvasImageSource,
  { red: Layer; cyan: Layer; t: number }
>();
function separate(source: CanvasImageSource, t: number) {
  let pair = channels.get(source);
  if (pair?.t === t) return pair;
  const { width, height } = source as HTMLCanvasElement | HTMLImageElement;
  const scale = Math.min(1, 1920 / width, 1080 / height);
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  if (!pair || pair.red.canvas.width !== w || pair.red.canvas.height !== h) {
    const red = new OffscreenCanvas(w, h).getContext("2d");
    const cyan = new OffscreenCanvas(w, h).getContext("2d");
    if (!red || !cyan) return;
    pair = { red, cyan, t };
    channels.set(source, pair);
  }
  const tint = (layer: Layer, color: string) => {
    layer.globalCompositeOperation = "copy";
    layer.drawImage(source, 0, 0, w, h);
    layer.globalCompositeOperation = "multiply";
    layer.fillStyle = color;
    layer.fillRect(0, 0, w, h);
    // Preserve transparent portions of uploaded artwork.
    layer.globalCompositeOperation = "destination-in";
    layer.drawImage(source, 0, 0, w, h);
  };
  tint(pair.red, "#f00");
  tint(pair.cyan, "#0ff");
  pair.t = t;
  return pair;
}

export function drawMedia(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  rect: Rect,
  z: Look,
  m: Music,
  t: number,
) {
  const motion = effectMotion(z, m);
  if (!motion) return ctx.drawImage(source, ...rect);
  // Use the fitted *source* centre, never the tile centre. Orbit's second
  // ribbon tile already includes the first tile's width in its x offset.
  const [x, y, w, h] = rect;
  const { zoom, pan, split, echo } = motion;
  const draw = (frame: CanvasImageSource, extra = 0) => {
    const grow = zoom + extra;
    ctx.drawImage(
      frame,
      x + w * (pan - grow / 2),
      y - (h * grow) / 2,
      w * (1 + grow),
      h * (1 + grow),
    );
  };
  // Each still has its own decoded Image. Its pixels never change, even
  // while its crop and channel displacement follow the music.
  const pair =
    split > 0.0005
      ? separate(source, z.content === "image" ? 0 : t)
      : undefined;
  if (pair) {
    draw(pair.cyan.canvas);
    ctx.globalCompositeOperation = "lighter";
    draw(pair.red.canvas, split);
    ctx.globalCompositeOperation = "source-over";
  } else draw(source);
  if (echo > 0.005) {
    ctx.globalAlpha = echo;
    draw(source, 0.09 + 0.12 * m.high);
    ctx.globalAlpha = 1;
  }
  const flash = z.flashes ? accent(m, t) * z.intensity : 0;
  if (flash > 0) {
    ctx.globalCompositeOperation = "screen";
    ctx.globalAlpha = flash;
    draw(source);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }
}
