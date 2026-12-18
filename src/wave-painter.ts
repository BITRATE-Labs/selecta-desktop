import { atScreen, horizon, type WaveId, type Anchor } from "./transport-view";
import { cueColors, cuePaths, type CueArt } from "./cue-art";
import { envelope, division, waveScale } from "./wave-envelope";
// Rust sends peak, bass, body and treble in that order for each bin.
export type Bands = Uint8Array;
export type Lane = WaveId & {
  w: number;
  h: number;
  scale: number;
  text: number;
  beat: number;
  span: number;
  grid: number;
  color: string;
  cue: number;
  drop: number;
  markers: boolean;
  longBars: boolean;
  barOffset: number;
  phraseOffset: number;
  points: { at: number; hot: boolean; auto?: boolean; art?: CueArt }[];
  ruler: boolean;
  frequency: boolean;
  fitQuiet: boolean;
  split?: boolean;
  loop_in: number;
  loop_out: number;
  overview: boolean;
};
type Surface = OffscreenCanvas | HTMLCanvasElement;
const symbols = new Map<string, Path2D>();
function cueSymbol(
  ctx: Context,
  art: CueArt,
  x: number,
  y: number,
  size: number,
) {
  let path = symbols.get(art.icon);
  if (!path) {
    path = new Path2D(cuePaths[art.icon]);
    symbols.set(art.icon, path);
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = "#080d13ed";
  ctx.fillRect(-1, -1, size + 2, size + 2);
  ctx.scale(size / 24, size / 24);
  ctx.strokeStyle = cueColors[art.ink];
  ctx.lineWidth = 2.6;
  ctx.lineJoin = ctx.lineCap = "round";
  ctx.stroke(path);
  ctx.restore();
}
type Context = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

export function drawWave(
  ctx: Context,
  data: Bands,
  start: number,
  span: number,
  len: number,
  w: number,
  h: number,
  color: string,
  spectral: boolean,
  tiny: boolean,
  fitQuiet = true,
  reference?: Bands,
  ghost = false,
) {
  const count = data.length / 4;
  const gain = fitQuiet ? waveScale(reference ?? data) : 1;
  const step = ((span / len) * count) / w;
  const origin = (start / len) * count;
  const n = Math.ceil(w),
    center = h / 2;
  const first = Math.max(0, Math.floor(-origin / step)),
    end = Math.min(n, Math.ceil((count - origin) / step));
  if (first >= end) return;
  const outer = new Float32Array(n),
    body = new Float32Array(n),
    bass = new Float32Array(n);
  for (let x = first; x < end; x++) {
    const a = origin + x * step;
    const { height, mid, low } = envelope(data, a, a + step, gain);
    outer[x] = height * center;
    body[x] = center * (spectral ? mid : height * 0.77);
    bass[x] = center * (spectral ? low : height * 0.52);
  }
  // Draw mirrored envelopes as continuous paths, with no per-bin DOM nodes.
  function band(points: Float32Array, paint: string, opacity: number) {
    ctx.globalAlpha = opacity;
    ctx.fillStyle = paint;
    ctx.beginPath();
    ctx.moveTo(first, center);
    for (let x = first; x < end; x++) ctx.lineTo(x, center - points[x]);
    for (let x = end - 1; x >= first; x--) ctx.lineTo(x, center + points[x]);
    ctx.closePath();
    ctx.fill();
  }
  if (ghost) {
    band(outer, "#a8c4df", 0.32);
    ctx.globalAlpha = 1;
    return;
  }
  band(outer, spectral ? "#f8faff" : color, tiny ? 0.86 : 1);
  band(body, spectral ? "#ff9844" : color, 1);
  band(
    bass,
    spectral ? "#248aff" : "#07111e",
    spectral ? 1 : tiny ? 0.32 : 0.44,
  );
  ctx.globalAlpha = 1;
}

function unchanged(a: Lane, b: Lane) {
  return (
    a.id === b.id &&
    a.rev === b.rev &&
    a.length === b.length &&
    a.w === b.w &&
    a.h === b.h &&
    a.scale === b.scale &&
    a.text === b.text &&
    a.beat === b.beat &&
    a.span === b.span &&
    a.grid === b.grid &&
    a.color === b.color &&
    a.longBars === b.longBars &&
    a.barOffset === b.barOffset &&
    a.phraseOffset === b.phraseOffset &&
    a.ruler === b.ruler &&
    a.frequency === b.frequency &&
    a.fitQuiet === b.fitQuiet &&
    a.overview === b.overview
  );
}
// Cache the ruler and the three audio envelopes together. A steady deck
// advances its window through this strip without tracing the paths again.
export class Painter {
  private tile?: Surface;
  private last?: Lane;
  private data?: Bands;
  private first = 0;
  private drawn = -Infinity;
  private current?: Lane;
  private bins: Bands = new Uint8Array();
  private ctx: Context;
  constructor(private canvas: Surface) {
    this.ctx = canvas.getContext("2d")! as Context;
  }
  setup(lane: Lane, data?: Bands) {
    if (data) this.bins = data;
    if (
      this.current &&
      (lane.cue !== this.current.cue ||
        lane.drop !== this.current.drop ||
        lane.points.length !== this.current.points.length ||
        lane.points.some(
          (p, i) =>
            p.at !== this.current!.points[i].at ||
            p.hot !== this.current!.points[i].hot ||
            p.auto !== this.current!.points[i].auto,
        ) ||
        lane.markers !== this.current.markers ||
        lane.loop_in !== this.current.loop_in ||
        lane.loop_out !== this.current.loop_out)
    )
      this.drawn = -Infinity;
    this.current = lane;
  }
  draw(frame: Anchor | undefined, t: number) {
    const lane = this.current;
    if (!lane || lane.w <= 0 || lane.h <= 0) return;
    const { w, h, scale, span, side, overview, length } = lane;
    const width = Math.max(1, Math.round(w * scale)),
      height = Math.max(1, Math.round(h * scale));
    const pixels = w * scale;
    const p = atScreen(frame, lane, t);
    const from = overview ? 0 : p - span / 2;
    const start = (from * pixels) / Math.max(1, span);
    const guard = overview ? 0 : Math.min(width, 4096);
    const miss =
      !this.tile ||
      !this.last ||
      !unchanged(this.last, lane) ||
      this.data !== this.bins ||
      start < this.first ||
      start > this.first + guard;
    const head = frame?.decks[side];
    const moving = !!(
      frame &&
      head &&
      head.speed &&
      head.id === lane.id &&
      head.rev === lane.rev &&
      !overview &&
      !lane.fixed &&
      t - frame.when < horizon
    );
    if (!miss && start === this.drawn)
      return { moving, painted: false, p, side };
    const ctx = this.ctx;
    if (miss) {
      this.first = overview ? 0 : Math.floor(start - guard * 0.25);
      this.last = lane;
      this.data = this.bins;
      if (this.canvas.width !== width) this.canvas.width = width;
      if (this.canvas.height !== height) this.canvas.height = height;
      const tile = (this.tile ??=
        typeof OffscreenCanvas !== "undefined"
          ? new OffscreenCanvas(width + guard, height)
          : document.createElement("canvas"));
      tile.width = width + guard;
      tile.height = height;
      const off = tile.getContext("2d")! as Context;
      off.setTransform(scale, 0, 0, scale, 0, 0);
      this.strip(
        off,
        lane,
        (this.first * span) / pixels,
        (span * tile.width) / pixels,
        tile.width / scale,
      );
    }
    this.drawn = start;
    ctx.resetTransform();
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(this.tile!, this.first - start, 0);
    if (length) {
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      this.overlay(ctx, lane, from);
    }
    return { moving, painted: true, p, side };
  }
  private strip(
    ctx: Context,
    lane: Lane,
    from: number,
    span: number,
    w: number,
  ) {
    const { h, beat, grid, overview, text, frequency, color, ruler, length } =
      lane;
    const ready = length > 0;
    const peaks = lane.split
      ? this.bins.subarray(0, this.bins.length / 2)
      : this.bins;
    const fs = Math.max(span, 1) / w;
    // Keep phrase ticks out of the waveform. At very wide zooms skip
    // subdivisions before painting so the ruler never becomes a solid bar.
    const beatWidth = beat / fs;
    const inset =
      overview || !ruler ? 0 : Math.min(Math.max(4, Math.round(h * 0.14)), 12);
    if (inset) {
      ctx.fillStyle = "#090f18";
      ctx.fillRect(0, 0, w, inset);
    }
    ctx.save();
    ctx.translate(0, inset);

    if (ready && peaks.length && lane.split)
      drawWave(
        ctx,
        peaks,
        from,
        span,
        length,
        w,
        h - inset,
        color,
        frequency,
        overview,
        lane.fitQuiet,
        peaks,
        true,
      );
    if (ready && peaks.length)
      drawWave(
        ctx,
        lane.split ? this.bins.subarray(peaks.length) : peaks,
        from,
        span,
        length,
        w,
        h - inset,
        color,
        frequency,
        overview,
        lane.fitQuiet,
        peaks,
      );
    ctx.fillStyle = "#05080c52";
    ctx.fillRect(0, (h - inset) / 2, w, 1);
    ctx.restore();
    if (!ready || !ruler) return;
    const first = Math.floor((from - grid) / beat);
    ctx.font =
      "600 " +
      Math.min(Math.round(text * 10), Math.max(9, Math.floor(h * 0.32))) +
      "px Segoe UI";
    ctx.textBaseline = "top";
    for (let b = first; b <= first + span / beat + 1; b++) {
      const t = grid + b * beat;
      if (t < 0 || t >= length) continue;
      const kind = division(
        b,
        lane.barOffset,
        lane.phraseOffset,
        lane.longBars,
      );
      if (
        kind * beatWidth < (kind === 64 ? 2 : kind === 16 ? 6 : 7) ||
        (overview && kind < 16)
      )
        continue;
      const x = Math.round((t - from) / fs);
      const large = kind >= 16;
      const ink =
        kind === 64
          ? "#79f2df"
          : kind === 16
            ? "#ffd794"
            : kind === 4
              ? "#e4edf8"
              : "#97adc6";
      ctx.fillStyle = ink;
      if (overview) {
        ctx.globalAlpha = kind === 64 ? 0.65 : 0.3;
        ctx.fillRect(x, 0, 1, h);
        ctx.globalAlpha = 1;
        if (kind === 64) {
          ctx.beginPath();
          ctx.moveTo(x - 3, h);
          ctx.lineTo(x, h - 4);
          ctx.lineTo(x + 3, h);
          ctx.fill();
        }
        continue;
      }
      // Beat, bar, four bars, sixteen bars. Reserve triangles for landmarks.
      const tick =
        kind === 64
          ? inset
          : large
            ? inset * 0.8
            : kind === 4
              ? inset * 0.6
              : inset * 0.35;
      const line = kind === 64 ? 3 : large || kind === 4 ? 2 : 1;
      ctx.globalAlpha = kind === 1 ? 0.72 : 1;
      ctx.fillRect(
        x - (line >> 1),
        inset - Math.ceil(tick),
        line,
        Math.ceil(tick),
      );
      if (large && beatWidth >= 1) {
        ctx.globalAlpha = kind === 64 ? 0.48 : 0.21;
        ctx.fillRect(x, inset, 1, h - inset);
      }
      if (kind === 64 && beatWidth > 1) {
        ctx.globalAlpha = 1;
        ctx.fillRect(x + 3, 0, 1, inset);
      }
      if (
        large &&
        b >= 0 &&
        beatWidth * kind > 100 &&
        beatWidth > 3 &&
        inset >= 8
      ) {
        ctx.globalAlpha = 0.7;
        ctx.font = Math.min(10 * text, inset + 1) + "px Segoe UI";
        ctx.fillText(String(1 + b / 4), x + (kind === 64 ? 6 : 4), 0);
      }
      ctx.globalAlpha = 1;
    }
  }
  private overlay(ctx: Context, lane: Lane, from: number) {
    const { span, w, h, loop_in, loop_out, cue, drop, markers, text } = lane;
    const x = (v: number) => ((v - from) * w) / span;
    if (
      !lane.overview &&
      loop_out > loop_in &&
      loop_out > from &&
      loop_in < from + span
    ) {
      const l = x(loop_in),
        r = x(loop_out);
      ctx.fillStyle = "#ffc54a38";
      ctx.fillRect(l, 0, r - l, h);
      ctx.fillStyle = "#ffd060";
      ctx.fillRect(l, 0, 2, h);
      ctx.fillRect(r - 2, 0, 2, h);
      ctx.fillRect(l, h - 3, r - l, 3);
      for (const [pos, dir] of [
        [l, 1],
        [r, -1],
      ]) {
        ctx.beginPath();
        ctx.moveTo(pos, 0);
        ctx.lineTo(pos + dir * 8, 0);
        ctx.lineTo(pos, 8);
        ctx.fill();
      }
      const width = Math.min(r, w) - Math.max(l, 0);
      if (width > 85 && h >= 30) {
        const beats = Number(((loop_out - loop_in) / lane.beat).toFixed(2));
        ctx.font = "bold " + Math.min(text * 10, h * 0.29) + "px Segoe UI";
        const label = "LOOP · " + beats;
        const tw = ctx.measureText(label).width + 10;
        const x0 = Math.max(l, 0) + 9;
        ctx.fillStyle = "#ffd060";
        ctx.fillRect(x0, h - 15, tw, 14);
        ctx.fillStyle = "#17120b";
        ctx.textBaseline = "middle";
        ctx.fillText(label, x0 + 5, h - 8);
      }
    }
    if (!markers) return;
    // Memory is above the music, performance points below. The white
    // playhead is drawn on both edges independently of these saved marks.
    function pip(point: number, color: string, top: boolean, tag?: string) {
      const px = x(point);
      if (px < 0 || px > w) return;
      const direction = top ? 1 : -1;
      const baseline = top ? 0 : h;
      const size = lane.overview ? 4 : 5;
      const y = baseline + direction * (size + 2);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#090c11";
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(px - size, baseline);
      ctx.lineTo(px + size, baseline);
      ctx.lineTo(px, y);
      ctx.closePath();
      ctx.stroke();
      ctx.fill();
      ctx.fillRect(
        px - 0.5,
        y,
        1,
        direction * Math.max(0, h * 0.48 - size - 1),
      );
      if (tag && !lane.overview && h > 29) {
        const font = Math.min(11 * text, h * 0.29);
        ctx.font = "bold " + font + "px Segoe UI";
        ctx.textBaseline = "middle";
        const width = ctx.measureText(tag).width + 6;
        const left = px > w * 0.8 ? px - width - size : px + size;
        ctx.fillStyle = "#0a0f17f2";
        ctx.fillRect(left, baseline, width, direction * (font + 4));
        ctx.fillStyle = color;
        ctx.fillText(tag, left + 3, baseline + direction * (font / 2 + 2));
      }
    }
    // Prefer a saved mark when several points compete for the same pixels.
    let previousAuto = -10;
    for (const point of lane.points) {
      if (!point.auto) continue;
      const px = x(point.at);
      if (
        px < 0 ||
        px > w ||
        px - previousAuto < 10 ||
        Math.abs(x(cue) - px) < 7 ||
        (drop > 0 && Math.abs(x(drop) - px) < 7) ||
        lane.points.some((p) => !p.auto && Math.abs(x(p.at) - px) < 9)
      )
        continue;
      previousAuto = px;
      ctx.strokeStyle = "#0b2926";
      ctx.fillStyle = "#64ffcd";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px - 4, 0);
      ctx.lineTo(px + 4, 0);
      ctx.lineTo(px, 6);
      ctx.closePath();
      ctx.stroke();
      ctx.fill();
    }
    let lastTop = -50,
      lastBase = -50;
    for (const { at, hot, auto, art } of lane.points) {
      if (auto) continue;
      pip(at, art ? cueColors[art.ink] : hot ? "#ffa849" : "#ff516d", !hot);
      if (!art || lane.overview || h < 28) continue;
      const px = x(at);
      const size = Math.min(15 * text, h * 0.36);
      if (
        px < 0 ||
        px + size + 8 > w ||
        px - (hot ? lastBase : lastTop) < size + 5
      )
        continue;
      if (hot) lastBase = px;
      else lastTop = px;
      cueSymbol(ctx, art, px + 6, hot ? h - size - 1 : 1, size);
    }
    if (drop > 0 && drop !== cue) pip(drop, "#ccacff", false, "DROP");
    pip(cue, "#ffc354", false, "Cue");
  }
}
