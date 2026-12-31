// The waveform of every Stage picture. It is made for video: soft shapes in
// the deck's colour, deep for bass and light for highs, that stay calm over
// any visual and survive a small stream. The DJ's own waveforms are separate.
import { hsv, readHex, rgb, type Hex } from "./color-value";
import type { DeckView } from "./stage-draw";
import { bandHeights, bandReach, heldBands, waveScale } from "./wave-envelope";

const silent = new Uint8Array();
const unit = 256;

/** Keep the enclosing layer's opacity for the trace, playhead and lettering. */
export function waveBackdrop(
  ctx: CanvasRenderingContext2D,
  alpha: number,
  fill: string,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  if (alpha <= 0) return;
  const previous = ctx.globalAlpha;
  ctx.globalAlpha = previous * alpha;
  ctx.fillStyle = fill;
  ctx.fillRect(x, y, w, h);
  ctx.globalAlpha = previous;
}

/** The deck's colour for the bass, the middle and the highs. */
function tones(color: string) {
  const base = readHex(color.slice(0, color.length <= 5 ? 4 : 7)) ?? "#39dce2";
  const { h, s, v } = hsv(base);
  // Bass leans to the deeper neighbour: cyan to blue, orange to red.
  const deep = h + (h < 60 ? -5 : h < 170 ? 6 : 8);
  return {
    bass: rgb({ h: (deep + 360) % 360, s: Math.min(100, s * 1.18), v }),
    body: rgb({ h, s: s * 0.72, v: 100 }),
    high: rgb({ h, s: s * 0.1, v: 100 }),
  };
}
const see = (color: Hex, alpha: number) =>
  color +
  Math.round(alpha * 255)
    .toString(16)
    .padStart(2, "0");

function smooth(line: Float32Array) {
  for (let pass = 0; pass < 2; pass++) {
    let before = line[0];
    for (let i = 1; i < line.length - 1; i++) {
      const now = line[i];
      line[i] = (before + 2 * now + line[i + 1]) / 4;
      before = now;
    }
  }
  return line;
}

let thinner: OffscreenCanvas[] | undefined;
/** Solid at one end and clear at the other. */
function slope(solid: number) {
  const canvas = new OffscreenCanvas(64, 1);
  const pen = canvas.getContext("2d")!;
  const fill = pen.createLinearGradient(solid, 0, 64 - solid, 0);
  fill.addColorStop(0, "#000");
  fill.addColorStop(1, "#0000");
  pen.fillStyle = fill;
  pen.fillRect(0, 0, 64, 1);
  return canvas;
}

/** One deck's picture on a ring of small tiles. A tile is painted once, as it
 * scrolls in. Every other frame only copies. */
export class DeckWave {
  private readonly ring = new OffscreenCanvas(1, 1);
  private readonly pen = this.ring.getContext("2d")!;
  private readonly view = new OffscreenCanvas(1, 1);
  private readonly to = this.view.getContext("2d")!;
  private tiles: number[] = [];
  private bins: Uint8Array = silent;
  private length = 0;
  private span = 0;
  private color = "";
  private light?: OffscreenCanvas;

  /** The music around the playhead in a rectangle of the layer. `sharp` is the
   * pixels painted for each of its units. More than one costs more than soft
   * shapes gain. `tall` is the lane's height in pixels, `free` where names end. */
  draw(
    ctx: CanvasRenderingContext2D,
    d: DeckView,
    beats: number,
    color: string,
    x: number,
    y: number,
    w: number,
    h: number,
    sharp: number,
    tall = Math.max(4, Math.round(h * sharp)),
    free = 0,
  ) {
    const wide = Math.max(8, Math.round(w * sharp));
    const span = (d.beat > 0 ? d.beat : 24000) * beats;
    this.setup(d, span, color, wide, tall);
    const start = ((d.pos - span / 2) * wide) / span;
    const whole = Math.floor(start);
    if (this.bins.length && d.length) {
      this.scroll(whole, span / wide);
      this.to.globalAlpha = 1;
      this.to.clearRect(0, 0, wide, tall);
      this.veil(whole, Math.round(free * sharp));
      // Whole pixels until here. The rest of the step costs nothing extra.
      const rest = ((start - whole) * w) / wide;
      ctx.drawImage(this.view, x - rest, y, w, h);
    }
    const light = (this.light ??= this.shine(tall));
    const broad = (light.width * h) / tall;
    ctx.drawImage(light, x + (w - broad) / 2, y, broad, h);
  }

  private setup(
    d: DeckView,
    span: number,
    color: string,
    wide: number,
    tall: number,
  ) {
    const { ring, view } = this;
    const bins = d.bins ?? silent;
    const width = (Math.ceil(wide / unit) + 1) * unit;
    if (view.width !== wide) view.width = wide;
    if (view.height !== tall) view.height = tall;
    if (this.color !== color || ring.height !== tall) this.light = undefined;
    if (
      this.bins === bins &&
      this.length === d.length &&
      this.span === span &&
      this.color === color &&
      ring.width === width &&
      ring.height === tall
    )
      return;
    this.bins = bins;
    this.length = d.length;
    this.span = span;
    this.color = color;
    ring.width = width;
    ring.height = tall;
    this.tiles.length = 0;
  }

  private scroll(start: number, frames: number) {
    const count = this.ring.width / unit;
    const end = start + this.view.width;
    for (let i = Math.floor(start / unit); i * unit < end; i++) {
      const place = ((i % count) + count) % count;
      if (this.tiles[place] === i) continue;
      this.tiles[place] = i;
      this.paint(place, i * unit, frames);
    }
  }

  /** The ends melt into the visual, and what has played steps back. */
  private veil(start: number, free: number) {
    const w = this.view.width;
    const played = 0.62,
      near = Math.round(w * 0.47),
      now = Math.round(w / 2),
      far = Math.round(w * 0.88);
    this.copy(start, free, near, played);
    this.copy(start, near, w, 1);
    this.to.globalCompositeOperation = "destination-out";
    this.thin(0, free, Math.min(near, free + Math.round(w * 0.1)), 1);
    this.thin(0, near, now, 1 - played);
    this.thin(1, far, w, 1);
    this.to.globalCompositeOperation = "source-over";
  }
  /** Take away less and less from left to right, or the other way round. */
  private thin(way: 0 | 1, from: number, to: number, alpha: number) {
    this.to.globalAlpha = alpha;
    this.to.drawImage(
      (thinner ??= [slope(0), slope(64)])[way],
      ...([from, 0, to - from, this.view.height] as const),
    );
  }
  private copy(start: number, from: number, to: number, alpha: number) {
    const { ring } = this,
      { width, height } = ring;
    this.to.globalAlpha = alpha;
    while (from < to) {
      const at = (((start + from) % width) + width) % width;
      const n = Math.min(to - from, width - at);
      this.to.drawImage(ring, at, 0, n, height, from, 0, n, height);
      from += n;
    }
  }

  private paint(place: number, at: number, frames: number) {
    const { pen, bins, length } = this;
    const h = this.ring.height,
      middle = h / 2,
      reach = middle - Math.max(1, h * 0.05);
    // Paint past both edges, so that neighbours meet.
    const step = 2,
      past = 4 * Math.ceil(h / 16) + 4,
      n = (unit + 2 * past) / step + 1;
    const perBin = bins.length / 4 / length;
    const origin = (at - past) * frames * perBin,
      wide = step * frames * perBin;
    const gain = waveScale(bins),
      share = bandReach(bins);
    const held = heldBands(
      bins,
      origin,
      origin + n * wide,
      0.11 * 48000 * perBin,
      gain,
    );
    const lines = [0, 1, 2].map(() => new Float32Array(n));
    for (let i = 0; i < n; i++) {
      const a = origin + i * wide;
      if (a < 0 || a + wide > bins.length / 4) continue;
      const { low, mid, high } = bandHeights(held, a, a + wide, share);
      lines[0][i] = Math.min(1, 1.5 * low ** 1.35);
      lines[1][i] = Math.min(0.92, 1.3 * mid ** 1.3);
      lines[2][i] = Math.min(0.8, high ** 1.15);
    }
    const [low, mid, high] = lines.map(smooth);
    const all = low.map((v, i) => Math.max(v, mid[i], high[i]));

    pen.save();
    pen.beginPath();
    pen.rect(place * unit, 0, unit, h);
    pen.clip();
    pen.clearRect(place * unit, 0, unit, h);
    pen.translate(place * unit - past, middle);
    const shape = (line: Float32Array, grow: number) => {
      pen.beginPath();
      pen.moveTo(0, -line[0] * reach - grow);
      for (let i = 1; i < n; i++) pen.lineTo(i * step, -line[i] * reach - grow);
      for (let i = n - 1; i >= 0; i--)
        pen.lineTo(i * step, line[i] * reach + grow);
      pen.fill();
    };
    const glass = (color: Hex, edge: number, core: number) => {
      const fill = pen.createLinearGradient(0, -reach, 0, reach);
      fill.addColorStop(0, see(color, edge));
      fill.addColorStop(0.5, see(color, core));
      fill.addColorStop(1, see(color, edge));
      return fill;
    };
    const ink = tones(this.color);
    // A soft shade first, or a bright visual would wash the colours out.
    pen.fillStyle = "#03071024";
    for (let i = 1; i <= 4; i++) shape(all, (i * h) / 34);
    pen.fillStyle = glass(ink.bass, 0.95, 0.7);
    shape(low, 0.7);
    pen.fillStyle = glass(ink.body, 0.95, 0.78);
    shape(mid, 0.4);
    pen.fillStyle = see(ink.high, 0.96);
    shape(high, 0.5);
    pen.restore();
  }

  /** A short light where the music is now, on a line that fades at both ends. */
  private shine(h: number) {
    const w = 2 * h;
    const light = new OffscreenCanvas(w, h);
    const pen = light.getContext("2d")!;
    const { body, high } = tones(this.color);
    pen.scale(1, h / w);
    const glow = pen.createRadialGradient(h, h, 0, h, h, h);
    glow.addColorStop(0, see(high, 0.85));
    glow.addColorStop(0.2, see(body, 0.5));
    glow.addColorStop(0.5, see(body, 0.17));
    glow.addColorStop(1, see(body, 0));
    pen.fillStyle = glow;
    pen.fillRect(0, 0, w, w);
    const line = pen.createLinearGradient(0, 0, 0, w);
    line.addColorStop(0, "#ffffff00");
    line.addColorStop(0.3, "#ffffff");
    line.addColorStop(0.7, "#ffffff");
    line.addColorStop(1, "#ffffff00");
    const thick = Math.max(1.5, h / 15);
    pen.fillStyle = line;
    pen.fillRect(h - thick / 2, 0, thick, w);
    return light;
  }
}

/** Pixels of the picture for each unit the layer is drawn in. */
export function sharpness(ctx: CanvasRenderingContext2D) {
  const { a, b } = ctx.getTransform();
  return Math.hypot(a, b);
}
