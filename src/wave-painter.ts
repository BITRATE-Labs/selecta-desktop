import { atScreen, horizon, type WaveId, type Anchor } from "./transport-view";
import type { CueArt } from "./cue-art";
import type { DetailCalls } from "./call-positions";
import { swatchInk, type Hex } from "./color-value.ts";
import {
  bandHeights,
  bandLevels,
  bandReach,
  classicBands,
  columnHeight,
  overviewHeight,
  detailOf,
  heldBands,
  keepSwings,
  previewGroups,
  rgbColumn,
  rgbOverview,
  stackedBands,
  swingColumn,
  swingsOf,
  waveScale,
} from "./wave-envelope";
import { type WaveNote, type WaveSection } from "./wave-markers";
import { roles, whole } from "./indicators";
import { WaveOverlay, margin, sameOverlay, type Context } from "./wave-overlay";
export { keepSwings, swingsOf };
// Rust sends peak, bass, body and treble in that order for each bin.
export type Bands = Uint8Array;
export type WaveColor = "3band" | "3band-classic" | "rgb" | "deck";
type Tag = Omit<WaveNote, "key" | "hint">;
export type Lane = WaveId & {
  w: number;
  h: number;
  scale: number;
  text: number;
  beat: number;
  playhead?: number;
  span: number;
  grid: number;
  color: string;
  cue: number;
  calls?: DetailCalls;
  /** Where this deck lines up with the other. */
  guide?: number;
  markers: boolean;
  sections?: WaveSection[];
  mixTags?: {
    at: number;
    color: string;
    offMaster?: true;
    favorite?: true;
    mix?: import("./mix-snapshot").MixSnapshot;
  }[];
  /** Locally detected vocal regions, in source frames. */
  vocals?: [number, number][];
  vocalColor?: string;
  barColor?: Hex;
  half?: boolean;
  points: { at: number; hot: boolean; art?: CueArt; ink?: CueArt["ink"] }[];
  /** Only the DJ's desk supplies this layer. Public pictures stay full height. */
  notes?: Tag[];
  ruler: boolean;
  waveColor: WaveColor;
  fitQuiet: boolean;
  split?: boolean;
  loopPin?: number | null;
  loop_in: number;
  loop_out: number;
  overview: boolean;
};
type Surface = OffscreenCanvas | HTMLCanvasElement;
const noLayer = new Float32Array();
function surface(width: number, height: number): Surface {
  if (typeof OffscreenCanvas !== "undefined")
    return new OffscreenCanvas(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

// When a measured bin spans multiple device pixels, trace its high and low
// at the actual sample centre. Repeating the pair at each column would turn
// one bass cycle into several wide rectangles.
function traceSwings(
  ctx: Context,
  sample: NonNullable<ReturnType<typeof swingColumn>>,
  origin: number,
  step: number,
  data: Bands,
  width: number,
  base: number,
  half: boolean,
) {
  // Include one point beyond each edge so consecutive strips meet. At the
  // actual ends of the recording, extend only as far as the audio.
  const detail = detailOf(data);
  const ratio = detail ? (2 * detail.length) / data.length : 1;
  const count = detail ? detail.length / 2 : data.length / 4;
  origin *= ratio;
  step *= ratio;
  const preview = previewGroups(data);
  const guard = preview?.stride ?? 1;
  const first = Math.max(-1, Math.floor(origin - guard));
  const last = Math.min(count, Math.ceil(origin + width * step + guard));
  const below = new Float32Array(2 * (last - first + 2));
  let n = 0,
    previous = 0;
  function point(x: number, high: number, low: number) {
    ctx.lineTo(x, base - high);
    below[n++] = x;
    below[n++] = low;
  }
  for (let i = first; i <= last;) {
    const size = preview && i >= 0 && i < count ? preview.width(i) : 1;
    const x = (Math.max(0, Math.min(count, i + size / 2)) - origin) / step;
    const at = Math.max(0, Math.min(count - 1, i));
    const [top, bottom] = sample(at / ratio, (at + 1) / ratio);
    const height = half
      ? base * Math.max(Math.abs(top), Math.abs(bottom))
      : Math.max(base * top, 0.5 + base * bottom);
    // A preview peak can represent several bins. Never extend its attack
    // into the quieter block that came before it.
    if (size > 1 && n && height > previous)
      point((i - origin) / step, previous, below[n - 1]);
    point(
      x,
      height,
      half ? base : base - Math.min(base * bottom, base * top - 0.5),
    );
    previous = height;
    i += size;
  }
  for (let i = n - 2; i >= 0; i -= 2) ctx.lineTo(below[i], below[i + 1]);
}

function bandLayers(n: number, mode: WaveColor) {
  const separate = mode === "3band" || mode === "3band-classic";
  const lows = separate ? new Float32Array(n) : noLayer,
    mids = separate ? new Float32Array(n) : noLayer,
    highs = separate ? new Float32Array(n) : noLayer;
  return { lows, mids, highs };
}

// Keep the exact trace open for fine positioning. At the opposite extreme
// enough samples already fall in each pixel to form a solid shape.
function rgbShade(framesPerPixel: number) {
  const near = Math.max(0, Math.min(1, (framesPerPixel - 24) / 44));
  const far = (1430 - framesPerPixel) / 1030;
  return {
    opacity: 0.78 * Math.max(0, Math.min(near, far)),
    lift: 0.69 * near,
  };
}

function liftDarkInk(ink: number[], amount: number) {
  const light = ink[0] * 0.213 + ink[1] * 0.715 + ink[2] * 0.072;
  const lift = (Math.max(0, 125 - light) / 255) * amount;
  for (let i = 0; i < 3; i++) ink[i] += (255 - ink[i]) * lift;
}

function waveContours(
  data: Bands,
  reference: Bands | undefined,
  gain: number,
  mode: WaveColor,
  tiny: boolean,
  step: number,
  deviceScale: number,
) {
  // The sound itself differs above and below the middle line.
  const swing =
    !tiny && (mode === "rgb" || mode === "deck")
      ? swingColumn(data, gain, reference)
      : undefined;
  const rgb = mode === "rgb";
  const detail = rgb ? detailOf(data) : undefined;
  const stride = detail ? (step * (2 * detail.length)) / data.length : step;
  const magnified = rgb && stride < deviceScale && swing;
  return { swing, magnified };
}

export function drawWave(
  ctx: Context,
  data: Bands,
  start: number,
  span: number,
  len: number,
  w: number,
  h: number,
  color: string,
  mode: WaveColor,
  tiny: boolean,
  fitQuiet = true,
  reference?: Bands,
  ghost = false,
  half = false,
  deviceScale = 1,
) {
  const count = data.length / 4;
  const source = reference ?? data;
  const gain = fitQuiet ? waveScale(source) : 1;
  const levels = fitQuiet ? bandLevels(source) : undefined;
  const reach = fitQuiet ? bandReach(source) : undefined;
  const step = ((span / len) * count) / w;
  const origin = (start / len) * count;
  // Upper half rises from the bottom edge with twice the vertical reach.
  const n = Math.ceil(w),
    base = half ? h : h / 2;
  const first = Math.max(0, Math.floor(-origin / step)),
    end = Math.min(n, Math.ceil((count - origin) / step));
  if (first >= end) return;
  const rgb = mode === "rgb";
  const { swing, magnified } = waveContours(
    data,
    reference,
    gain,
    mode,
    tiny,
    step,
    deviceScale,
  );
  const outer = magnified ? noLayer : new Float32Array(n);
  const under = swing && !half && !magnified ? new Float32Array(n) : outer;
  const { lows, mids, highs } = bandLayers(n, mode);
  const inks = rgb && !ghost ? new ImageData(n, 1) : undefined;
  const shade = rgbShade(inks && swing ? span / (w * deviceScale) : 0);
  const body = shade.opacity ? new Float32Array(n) : undefined;
  // 1,600 frames are 33 ms, about one and a half cycles of a low bass note.
  const bassSpan = (1600 / len) * count,
    tintSpan = (576 / len) * count;
  // Held for 75 ms, which is 3,600 frames.
  const held =
    mode === "3band" && !tiny
      ? heldBands(
          data,
          origin + first * step,
          origin + end * step,
          (3600 / len) * count,
          gain,
        )
      : undefined;
  // Both of these nest the bands, so each edge is one plain outline.
  const nested = mode === "3band-classic" || (mode === "3band" && tiny);
  if (mode === "deck" || rgb) sampleWave();
  else sampleBands();

  function sampleSwing(x: number, [top, bottom]: readonly number[]) {
    if (half) {
      outer[x] = base * Math.max(Math.abs(top), Math.abs(bottom));
      return;
    }
    // Deck colour is a solid shape. RGB leaves the gaps open.
    const least = rgb ? -base : 0;
    outer[x] = Math.max(least, base * top);
    under[x] = Math.max(least, -base * bottom);
  }

  function sampleShape() {
    // The magnified ghost uses traceSwings directly.
    if (magnified) return;
    const heightAt = tiny ? overviewHeight : columnHeight;
    for (let x = first; x < end; x++) {
      const a = origin + x * step,
        b = a + step;
      if (swing) sampleSwing(x, swing(a, b));
      else outer[x] = base * heightAt(data, a, b, gain);
    }
  }

  function sampleWave() {
    if (!inks) return sampleShape();
    const envelope = magnified ? undefined : swing;
    const sampleColor: typeof rgbColumn = tiny ? rgbOverview : rgbColumn;
    for (let x = first; x < end; x++) {
      const a = origin + x * step,
        b = a + step;
      if (envelope) sampleSwing(x, envelope(a, b));
      const { height, ink } = sampleColor(
        data,
        a,
        b,
        gain,
        bassSpan,
        tintSpan,
        !!body,
      );
      if (!swing) outer[x] = base * height;
      if (body) body[x] = base * height;
      if (shade.lift && height) liftDarkInk(ink, shade.lift);
      inks.data.set(ink, x * 4);
      // A muted stem leaves no line across the full track behind it.
      inks.data[x * 4 + 3] = height && 255;
    }
  }

  function sampleBands() {
    for (let x = first; x < end; x++) {
      const a = origin + x * step,
        b = a + step;
      const { low, mid, high } =
        mode === "3band-classic"
          ? classicBands(data, a, b, gain)
          : held
            ? bandHeights(held, a, b, reach)
            : stackedBands(data, a, b, levels);
      outer[x] = base * Math.max(low, mid, high);
      lows[x] = base * low;
      mids[x] = base * mid;
      highs[x] = base * high;
    }
  }

  // Draw mirrored envelopes as continuous paths, with no per-bin DOM nodes.
  function outline(points: Float32Array, below = points) {
    ctx.beginPath();
    if (open) {
      ctx.moveTo(first, base - points[first]);
      for (let x = first; x < end; x++) ctx.lineTo(x + 0.5, base - points[x]);
      ctx.lineTo(end, base - points[end - 1]);
      ctx.lineTo(end, base + below[end - 1]);
      for (let x = end - 1; x >= first; x--)
        ctx.lineTo(x + 0.5, base + below[x]);
      ctx.lineTo(first, base + below[first]);
    } else {
      ctx.moveTo(first, base);
      for (let x = first; x < end; x++) ctx.lineTo(x, base - points[x]);
      if (half) ctx.lineTo(end - 1, base);
      else
        for (let x = end - 1; x >= first; x--) ctx.lineTo(x, base + below[x]);
    }
    ctx.closePath();
  }
  function band(
    points: Float32Array,
    paint: string | CanvasPattern,
    opacity: number,
    below = points,
  ) {
    ctx.globalAlpha = opacity;
    ctx.fillStyle = paint;
    outline(points, below);
    ctx.fill();
  }
  function columns(paint: string | CanvasPattern, opacity: number) {
    ctx.beginPath();
    if (magnified)
      traceSwings(ctx, magnified, origin, step, data, w, base, half);
    else outline(outer, under);
    ctx.closePath();
    ctx.globalAlpha = opacity;
    ctx.fillStyle = paint;
    if (magnified) {
      ctx.save();
      ctx.clip();
      ctx.fillRect(0, 0, n, h);
      ctx.restore();
    } else ctx.fill();
  }
  // Join the upper and lower edges separately through the pixel centres.
  // A thin trace can travel across the centre without a gap or a vertical bar.
  const open = rgb && under !== outer;
  if (open) {
    for (let x = first; x < end; x++) {
      const radius = Math.max(0, (1 - outer[x] - under[x]) / 2);
      outer[x] += radius;
      under[x] += radius;
    }
  }
  if (ghost) {
    if (magnified) columns("#a8c4df", 0.32);
    else band(outer, "#a8c4df", 0.32, under);
    ctx.globalAlpha = 1;
    return;
  }
  if (inks) {
    // One fill with a row of colours costs far less than a fill per column.
    const row = surface(n, 1);
    (row.getContext("2d") as Context).putImageData(inks, 0, 0);
    const colors = ctx.createPattern(row, "repeat-y")!;
    if (body) band(body, colors, shade.opacity);
    if (magnified) columns(colors, 1);
    else band(outer, colors, 1, under);
    return;
  }
  if (nested) {
    const [high, mid, low] =
      mode === "3band"
        ? ["#ffffff", "#ffa600", "#0055e1"]
        : ["#f8faff", "#ff9844", "#248aff"];
    band(highs, high, tiny && mode !== "3band" ? 0.86 : 1);
    band(mids, mid, 1);
    band(lows, low, 1);
    return;
  }
  if (mode === "3band") {
    // Lows at the back, then mids, then highs. Each overlap has its own flat
    // shade in Rekordbox, which no single opacity would give.
    const both = (a: Float32Array, b: Float32Array) =>
      a.map((v, x) => Math.min(v, b[x]));
    band(lows, "#0055e1", 1);
    band(mids, "#ffa600", 1);
    band(both(lows, mids), "#b4690a", 1);
    band(highs, "#ffffff", 1);
    band(both(highs, lows), "#d6e4fa", 1);
    band(both(highs, mids), "#f5ebd7", 1);
    return;
  }
  const layer = (share: number, paint: string, opacity: number) => {
    const scaled = (points: Float32Array) => points.map((v) => v * share);
    band(scaled(outer), paint, opacity, scaled(under));
  };
  layer(1, color, tiny ? 0.86 : 1);
  layer(0.77, color, 1);
  layer(0.52, "#07111e", tiny ? 0.32 : 0.44);
  ctx.globalAlpha = 1;
}

function unchanged(a: Lane, b: Lane) {
  return (
    a.id === b.id &&
    a.split === b.split &&
    a.length === b.length &&
    a.w === b.w &&
    a.h === b.h &&
    a.scale === b.scale &&
    a.span === b.span &&
    a.color === b.color &&
    a.half === b.half &&
    (a.overview ||
      (a.text === b.text &&
        a.beat === b.beat &&
        a.grid === b.grid &&
        a.ruler === b.ruler &&
        a.barColor === b.barColor)) &&
    a.waveColor === b.waveColor &&
    a.fitQuiet === b.fitQuiet &&
    margin(a) === margin(b) &&
    a.overview === b.overview
  );
}
/** The transport supplies position independently of the desk's snapshots. */
export function sameDrawing(a: Lane, b: Lane) {
  return (
    a.side === b.side &&
    a.fixed === b.fixed &&
    a.playhead === b.playhead &&
    a.rev === b.rev &&
    a.text === b.text &&
    unchanged(a, b) &&
    sameOverlay(a, b)
  );
}

/** The fewest screen pixels, up to `most`, that hold a whole number of
 * drawing columns. A strip that starts on such a step shows the same lines
 * after each redraw. At 125% or 150% scaling, any other start picks other
 * bins or falls between two pixels. */
function wholeStep(scale: number, most: number) {
  for (let n = 1; n <= 20 && n * scale <= most; n++)
    if (Math.abs(n * scale - Math.round(n * scale)) < 1e-4)
      return Math.round(n * scale);
  return 1;
}
// Cache the ruler and the three audio envelopes together. A steady deck
// advances its window through this strip without tracing the paths again.
export class Painter {
  private tile?: Surface;
  private last?: Lane;
  private data?: Bands;
  private first = 0;
  private drawn = -Infinity;
  private marksChanged = true;
  private under = "";
  private current?: Lane;
  private readonly overlay = new WaveOverlay();
  private bins: Bands = new Uint8Array();
  private halves?: [Bands, Bands];
  private ctx: Context;
  // The overview keeps its lines and markers on a second canvas, above the
  // shade over the played part.
  constructor(
    private canvas: Surface,
    private marks: Surface = canvas,
  ) {
    this.ctx = canvas.getContext("2d")! as Context;
  }
  setup(lane: Lane, data?: Bands) {
    if (data) {
      this.bins = data;
      this.halves = undefined;
    }
    if (this.overlay.setup(this.ctx, lane, this.current)) {
      this.marksChanged = true;
      if (this.marks === this.canvas) this.drawn = -Infinity;
    }
    this.current = lane;
  }
  /** A new place for the same drawing keeps everything already laid out. */
  move(pos: number) {
    if (this.current) this.current.pos = pos;
  }
  draw(frame: Anchor | undefined, t: number) {
    const lane = this.current;
    if (!lane || lane.w <= 0 || lane.h <= 0) return;
    const { w, h, scale, span, side, overview, length } = lane;
    const width = Math.max(1, Math.round(w * scale)),
      height = Math.max(1, Math.round(h * scale));
    const pixels = w * scale;
    const p = atScreen(frame, lane, t);
    if (overview && this.marks !== this.canvas) {
      const painted = this.overview(lane, width, height, p);
      return { moving: false, painted, p, side };
    }
    const head = frame?.decks[side];
    const moving = !!(
      frame &&
      head &&
      head.speed &&
      head.id === lane.id &&
      head.rev === lane.rev &&
      !overview &&
      !lane.fixed &&
      t - frame.when < (frame.reach ?? horizon)
    );
    // The needle has a whole pixel. A deck at rest puts the music on whole
    // pixels too, so every line is sharp and stands exactly on its beat.
    const perFrame = pixels / Math.max(1, span);
    const needle = Math.round(pixels * (lane.playhead ?? 0.5));
    const exact = overview ? 0 : p * perFrame - needle;
    const start = moving ? exact : Math.round(exact);
    const guard = overview ? 0 : Math.min(width, 4096);
    const miss =
      !this.tile ||
      !this.last ||
      !unchanged(this.last, lane) ||
      this.data !== this.bins ||
      start < this.first ||
      start > this.first + guard;
    if (!miss && start === this.drawn)
      return { moving, painted: false, p, side };
    const ctx = this.ctx;
    if (miss) {
      // Classic keeps its own grid.
      const step =
        lane.waveColor === "3band-classic" ? 1 : wholeStep(scale, guard / 2);
      this.first = overview
        ? 0
        : Math.floor((start - guard * 0.25) / step) * step;
      this.last = lane;
      this.data = this.bins;
      if (this.canvas.width !== width) this.canvas.width = width;
      if (this.canvas.height !== height) this.canvas.height = height;
      const tile = (this.tile ??= surface(width + guard, height));
      if (tile.width !== width + guard) tile.width = width + guard;
      if (tile.height !== height) tile.height = height;
      const off = tile.getContext("2d")! as Context;
      off.clearRect(0, 0, tile.width, tile.height);
      off.save();
      off.setTransform(scale, 0, 0, scale, 0, 0);
      this.strip(
        off,
        lane,
        (this.first * span) / pixels,
        (span * tile.width) / pixels,
        tile.width / scale,
      );
      off.restore();
    }
    this.drawn = start;
    ctx.resetTransform();
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(this.tile!, this.first - start, 0);
    if (length) {
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      this.overlay.draw(ctx, lane, Math.round(exact), p);
    }
    return { moving, painted: true, p, side };
  }
  // A whole-track view never scrolls. Keep the two visible canvases as its
  // cache so adding a cue cannot clear the peaks, or vice versa.
  private overview(lane: Lane, width: number, height: number, p: number) {
    const under = lane.length ? this.overlay.under(lane, p) : "";
    if (under !== this.under) this.marksChanged = true;
    this.under = under;
    const audioChanged =
      !this.last || !unchanged(this.last, lane) || this.data !== this.bins;
    if (!audioChanged && !this.marksChanged) return false;
    const begin = (surface: Surface) => {
      if (surface.width !== width) surface.width = width;
      if (surface.height !== height) surface.height = height;
      const ctx = surface.getContext("2d")! as Context;
      ctx.clearRect(0, 0, width, height);
      ctx.save();
      ctx.scale(lane.scale, lane.scale);
      return ctx;
    };
    if (audioChanged) {
      const ctx = begin(this.canvas);
      this.strip(ctx, lane, 0, lane.span, lane.w);
      ctx.restore();
      this.data = this.bins;
      this.last = lane;
    }
    if (this.marksChanged) {
      const ctx = begin(this.marks);
      if (lane.length) this.overlay.draw(ctx, lane, 0, p);
      ctx.restore();
      this.marksChanged = false;
    }
    return true;
  }
  // A split layer holds the full track first and then the chosen stems.
  private parts() {
    if (this.halves) return this.halves;
    const half = this.bins.length / 2,
      swings = swingsOf(this.bins);
    const cut = (at: number) => {
      const bins = this.bins.subarray(at * half, (at + 1) * half);
      keepSwings(
        bins,
        swings?.subarray((at * half) / 2, ((at + 1) * half) / 2),
      );
      return bins;
    };
    return (this.halves = [cut(0), cut(1)]);
  }
  private strip(
    ctx: Context,
    lane: Lane,
    from: number,
    span: number,
    w: number,
  ) {
    const { overview, waveColor, color, length } = lane;
    const top = margin(lane),
      h = lane.h - top;
    if (top) ctx.translate(0, top);
    const ready = length > 0;
    const [peaks, shown] = lane.split ? this.parts() : [this.bins, this.bins];
    if (ready && peaks.length && lane.split)
      drawWave(
        ctx,
        peaks,
        from,
        span,
        length,
        w,
        h,
        color,
        waveColor,
        overview,
        lane.fitQuiet,
        peaks,
        true,
        lane.half,
        lane.scale,
      );
    if (ready && peaks.length)
      drawWave(
        ctx,
        shown,
        from,
        span,
        length,
        w,
        h,
        color,
        waveColor,
        overview,
        lane.fitQuiet,
        peaks,
        false,
        lane.half,
        lane.scale,
      );
    if (!lane.half) {
      ctx.fillStyle = "#05080c52";
      ctx.fillRect(0, h / 2, w, 1);
    }
    if (ready && !overview) this.rule(ctx, lane, from, span, w);
  }
  private rule(
    ctx: Context,
    lane: Lane,
    from: number,
    span: number,
    w: number,
  ) {
    const { beat, grid, text, length } = lane;
    const h = lane.h - margin(lane);
    if (!lane.ruler) return;
    const fs = Math.max(span, 1) / w;
    const beatWidth = beat / fs;
    const first = Math.floor((from - grid) / beat);
    const contrast = lane.barColor ? swatchInk(lane.barColor) : undefined;
    ctx.textBaseline = "top";
    for (let b = first; b <= first + span / beat + 1; b++) {
      const t = grid + b * beat;
      if (t < 0 || t >= length) continue;
      const bar = b % 4 === 0;
      // Thin by level when zoomed out: beats need 8 px, bars 6 px.
      if (bar ? 4 * beatWidth < 6 : beatWidth < 8) continue;
      const x = Math.round(((t - from) / fs) * lane.scale) / lane.scale;
      const role = bar ? roles.bar : roles.beat;
      const ink = (bar && lane.barColor) || role.ink;
      const line = whole(role.width, lane.scale) / lane.scale;
      const back = (whole(role.width, lane.scale) >> 1) / lane.scale;
      if (bar && contrast) {
        // Keep the downbeat distinct through both peaks and silence.
        ctx.fillStyle = contrast;
        ctx.globalAlpha = 0.65;
        ctx.fillRect(x - back - 1, 0, line + 2, h);
      }
      ctx.fillStyle = ink;
      // Full-height lines, faint for beats and stronger for bars, each
      // capped at both edges by a flat-tipped wedge.
      ctx.globalAlpha = bar ? (contrast ? 1 : 0.72) : 0.34;
      ctx.fillRect(x - back, 0, line, h);
      const cap = bar ? 4 : 2,
        depth = bar ? 6 : 3;
      ctx.globalAlpha = bar ? 1 : 0.85;
      for (const [edge, dir] of [
        [0, 1],
        [h, -1],
      ]) {
        ctx.beginPath();
        ctx.moveTo(x - cap, edge);
        ctx.lineTo(x + cap, edge);
        ctx.lineTo(x + 0.5, edge + dir * depth);
        ctx.lineTo(x - 0.5, edge + dir * depth);
        ctx.fill();
      }
      if (bar && b >= 0 && beatWidth * 4 > 100 && h >= 40) {
        const size = Math.min(10 * text, h * 0.2);
        ctx.font = "600 " + size + "px Segoe UI";
        const label = String(1 + b / 4);
        const left = x + cap + 2;
        // Tags fill the first 18 pixels. A number below them is never cut.
        const top = margin(lane) ? 8 : 2;
        ctx.globalAlpha = contrast ? 1 : 0.8;
        ctx.fillStyle = contrast ?? "#090f18";
        ctx.fillRect(
          left - 1,
          top - 1,
          ctx.measureText(label).width + 3,
          size + 2,
        );
        ctx.fillStyle = ink;
        ctx.fillText(label, left, top);
      }
      ctx.globalAlpha = 1;
    }
  }
}
