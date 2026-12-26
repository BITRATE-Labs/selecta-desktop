// Draws the listener's songs as one sea: waves piled on each other, each with
// a small rider on it, the first to arrive on top. One canvas, no layout.
import { bands, ease, pose, RULE, slot, smooth, type Rider } from "./heard";

export type Song = Rider & {
  /** Frames into the song, and its length, on the mixer's 48 kHz clock. */
  pos: number;
  length: number;
  /** From `heights`; undefined until the picture has arrived. */
  wave?: Float32Array;
  secret: boolean;
};
/** Where a rider sits across the lane, and the height of its wave there. */
type Place = { x: number; crest: number };

type Row = { start: number; step: number; up: number[] };

const HZ = 48000;
/** The base line: its edge is just out of sight. */
const UNDER = 2;
const clamp = (x: number) => Math.max(0, Math.min(1, x));
const deep = (c: string) =>
  "rgb(" +
  [1, 3, 5]
    .map((i, n) =>
      Math.round(parseInt(c.slice(i, i + 2), 16) * 0.42 + [10, 15, 21][n]),
    )
    .join() +
  ")";

/** A wave's height at `x`, or the base line's. */
function height(r: Row | undefined, x: number) {
  if (!r) return 0;
  const at = Math.max(0, Math.min(r.up.length - 1.001, (x - r.start) / r.step));
  const i = Math.floor(at);
  return r.up[i] + (r.up[i + 1] - r.up[i]) * (at - i);
}

export class Sea {
  private g: CanvasRenderingContext2D;
  private canvas: HTMLCanvasElement;
  private w = 0;
  private h = 0;
  private places = new Map<string, Place>();
  private paint = new Map<string, CanvasGradient>();
  private idle = false;
  // Twice is sharp enough on a phone, and a third as much to fill.
  private scale = Math.min(2, devicePixelRatio || 1);
  private gap = 16;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.g = canvas.getContext("2d")!;
  }
  size(w: number, h: number) {
    const { scale } = this;
    this.canvas.width = Math.round(w * scale);
    this.canvas.height = Math.round(h * scale);
    this.g.setTransform(scale, 0, 0, scale, 0, 0);
    this.w = w;
    this.h = h;
    this.paint.clear();
    this.idle = false;
  }

  /** A device that can't keep up gets a softer picture, and smooth motion. */
  private pace(dt: number) {
    this.gap = ease(this.gap, dt, dt, 1000);
    if (this.gap < 22 || this.scale <= 1.25) return;
    this.scale = 1.25;
    this.size(this.w, this.h);
  }

  /** `songs` as they arrived, with their names above `top`, in CSS pixels. */
  draw(songs: Song[], top: number, t: number, dt: number, still: boolean) {
    const { g, w, h } = this;
    if (!w || (this.idle && !songs.length)) return;
    if (songs.length) this.pace(dt);
    g.clearRect(0, 0, w, h);
    this.calm();
    this.idle = !songs.length;
    for (const id of this.places.keys())
      if (!songs.some((k) => k.id === id)) this.places.delete(id);

    const here = songs.filter((k) => !k.leaving);
    for (const k of songs) {
      const to = k.leaving ? 0.5 : slot(here.indexOf(k), here.length);
      const p = this.places.get(k.id);
      if (!p) this.places.set(k.id, { x: to, crest: 0 });
      else if (!k.leaving) p.x = ease(p.x, to, dt, 350);
    }

    const radius = (k: Song) => (w < 600 ? 20 : 24) + 15 * k.size;
    const tall = 1.74 * Math.max(0, ...songs.map(radius)) + 6;
    const parts = bands(songs, h * 0.58, h - top - tall);
    // From the bottom up: each wave stands on the one below it.
    const crests: Row[] = [];
    for (let i = songs.length - 1; i >= 0; i--)
      crests[i] = this.row(songs[i], parts[i], crests[i + 1], dt, still);
    songs.forEach((k, i) => this.wave(k, crests[i]));

    for (const k of songs) {
      const p = this.places.get(k.id)!;
      const r = radius(k);
      const { x, lift, tilt, alpha } = pose(k.grow, k.leaving, still);
      const cx = p.x * w + (x > 0 ? x * (w - p.x * w + r) : x * w);
      const sway = still ? 0 : 0.05 * Math.sin(t / 330 + p.x * 9);
      const y = h + UNDER - p.crest - r * 0.74 - lift * h;
      g.globalAlpha = alpha;
      this.face(cx, Math.max(top + r + 6, y), r, k, tilt + sway);
      g.globalAlpha = 1;
    }
  }

  /** One wave's crest: heights over the base line, a step apart. */
  private row(
    k: Song,
    tall: number,
    below: Row | undefined,
    dt: number,
    still: boolean,
  ): Row {
    const { w } = this;
    const p = this.places.get(k.id)!;
    const speed = w < 600 ? 84 : 112;
    const rx = p.x * w;
    const sec = k.pos / HZ;
    const step = still ? 8 : speed / RULE.rate;
    // The points belong to the song, so the shape slides and never boils.
    const first = still
      ? 0
      : Math.floor((sec - rx / speed) * RULE.rate - 0.5) - 1;
    const start = still ? 0 : rx + ((first + 0.5) / RULE.rate - sec) * speed;
    const rise = smooth(k.grow);
    const level = (i: number, x: number) =>
      still
        ? 0.45 + 0.12 * Math.sin(x / 34 + rx / 40)
        : k.wave
          ? (k.wave[i] ?? 0)
          : 0.42 + 0.12 * Math.sin(i * 0.45);
    const own = (a: number) => tall * (0.3 + 0.7 * a);
    const up: number[] = [];
    for (let n = 0, x = start; x < w + 2 * step; n++, x = start + n * step) {
      // Nothing of it until this part has swept in from the right.
      const shown = still
        ? 1
        : clamp(
            k.leaving
              ? (w * 1.35 * rise - x) / (w * 0.35)
              : (x - w * (1 - rise * 1.35)) / (w * 0.35),
          );
      up.push(height(below, x) + shown * own(level(first + n, x)));
    }
    const under = still ? 0.5 : level(Math.floor(sec * RULE.rate), rx);
    p.crest = ease(p.crest, height(below, rx) + own(under), dt, 40, 160);
    return { start, step, up };
  }

  private wave(k: Song, { start, step, up }: Row) {
    const { g, w, h } = this;
    let fill = this.paint.get(k.color);
    if (!fill) {
      fill = g.createLinearGradient(0, h * 0.42, 0, h);
      fill.addColorStop(0, k.color);
      fill.addColorStop(1, deep(k.color));
      this.paint.set(k.color, fill);
    }
    const y = (i: number) => h + UNDER - up[i];
    g.beginPath();
    g.moveTo(start, y(0));
    for (let i = 1, x = start; i < up.length; i++, x += step)
      g.quadraticCurveTo(x, y(i - 1), x + step / 2, (y(i) + y(i - 1)) / 2);
    g.globalAlpha = Math.min(1, k.grow * 2.5);
    g.strokeStyle = "#ffffffc0";
    g.lineWidth = 3;
    g.stroke();
    g.lineTo(w + 20, h);
    g.lineTo(-20, h);
    g.closePath();
    g.fillStyle = fill;
    g.fill();
    g.globalAlpha = 1;
  }

  private face(x: number, y: number, r: number, k: Song, tilt: number) {
    const { g } = this;
    const dot = (dx: number, dy: number, a: number, b: number, turn = 0) => {
      g.beginPath();
      g.ellipse(dx * r, dy * r, a * r, b * r, turn, 0, 7);
      g.fill();
    };
    g.save();
    g.translate(x, y);
    g.rotate(tilt);
    g.fillStyle = "#0b1220";
    dot(0, 0, 1 + 4 / r, 1 + 4 / r);
    g.fillStyle = k.color;
    dot(0, 0, 1, 1);
    g.fillStyle = "#ffffff38";
    dot(-0.3, -0.48, 0.34, 0.17, -0.5);
    g.fillStyle = g.strokeStyle = "#101725";
    g.lineCap = "round";
    g.lineWidth = r * 0.1;
    if (k.secret) {
      // A song without a name wears sunglasses.
      g.beginPath();
      for (const side of [-0.66, 0.1])
        g.roundRect(side * r, -0.26 * r, 0.56 * r, 0.36 * r, 0.12 * r);
      g.fill();
      g.beginPath();
      g.moveTo(-0.8 * r, -0.22 * r);
      g.lineTo(0.8 * r, -0.22 * r);
      g.stroke();
    } else {
      dot(-0.32, -0.1, 0.1, 0.15);
      dot(0.32, -0.1, 0.1, 0.15);
    }
    g.beginPath();
    g.arc(0, r * 0.16, r * 0.3, 0.25, Math.PI - 0.25);
    g.stroke();
    g.restore();
  }

  private calm() {
    const { g, w, h } = this;
    g.fillStyle = "#39dce224";
    for (const [o, a] of [
      [0, 9],
      [2, 6],
    ]) {
      g.beginPath();
      g.moveTo(0, h);
      for (let x = 0; x <= w + 6; x += 6)
        g.lineTo(x, h - 34 + o * 5 - a * Math.sin(x / 70 + o));
      g.lineTo(w, h);
      g.fill();
    }
  }
}
