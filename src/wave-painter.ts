import { atScreen, horizon, type WaveId, type Anchor } from "./transport-view";
import { cueColors, cuePaths, type CueArt } from "./cue-art";
import { envelope, division, waveScale } from "./wave-envelope";
import {
  waveStart,
  mixDiamonds,
  visibleSections,
  type WaveSection,
} from "./wave-markers";
// Rust sends peak, bass, body and treble in that order for each bin.
export type Bands = Uint8Array;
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
  markers: boolean;
  sections?: WaveSection[];
  mixTags?: { at: number; color: string }[];
  longBars: boolean;
  phrases?: boolean;
  half?: boolean;
  barOffset: number;
  phraseOffset: number;
  points: { at: number; hot: boolean; art?: CueArt }[];
  ruler: boolean;
  frequency: boolean;
  fitQuiet: boolean;
  split?: boolean;
  loopPin?: number | null;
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
  half = false,
) {
  const count = data.length / 4;
  const gain = fitQuiet ? waveScale(reference ?? data) : 1;
  const step = ((span / len) * count) / w;
  const origin = (start / len) * count;
  // Upper half rises from the bottom edge with twice the vertical reach.
  const n = Math.ceil(w),
    base = half ? h : h / 2;
  const first = Math.max(0, Math.floor(-origin / step)),
    end = Math.min(n, Math.ceil((count - origin) / step));
  if (first >= end) return;
  const outer = new Float32Array(n),
    body = new Float32Array(n),
    bass = new Float32Array(n);
  for (let x = first; x < end; x++) {
    const a = origin + x * step;
    const { height, mid, low } = envelope(data, a, a + step, gain);
    outer[x] = height * base;
    body[x] = base * (spectral ? mid : height * 0.77);
    bass[x] = base * (spectral ? low : height * 0.52);
  }
  // Draw mirrored envelopes as continuous paths, with no per-bin DOM nodes.
  function band(points: Float32Array, paint: string, opacity: number) {
    ctx.globalAlpha = opacity;
    ctx.fillStyle = paint;
    ctx.beginPath();
    ctx.moveTo(first, base);
    for (let x = first; x < end; x++) ctx.lineTo(x, base - points[x]);
    if (half) ctx.lineTo(end - 1, base);
    else for (let x = end - 1; x >= first; x--) ctx.lineTo(x, base + points[x]);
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
    a.phrases === b.phrases &&
    a.half === b.half &&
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
        lane.sections?.length !== this.current.sections?.length ||
        lane.sections?.some(
          (p, i) =>
            p.at !== this.current!.sections?.[i].at ||
            p.label !== this.current!.sections?.[i].label ||
            p.kind !== this.current!.sections?.[i].kind ||
            p.origin !== this.current!.sections?.[i].origin ||
            p.diamond !== this.current!.sections?.[i].diamond ||
            p.bass_at !== this.current!.sections?.[i].bass_at,
        ) ||
        lane.points.length !== this.current.points.length ||
        lane.points.some(
          (p, i) =>
            p.at !== this.current!.points[i].at ||
            p.hot !== this.current!.points[i].hot,
        ) ||
        lane.mixTags !== this.current.mixTags ||
        lane.markers !== this.current.markers ||
        lane.loopPin !== this.current.loopPin ||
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
    const from = overview ? 0 : waveStart(p, span, lane.playhead);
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
    const beatWidth = beat / fs;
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
        frequency,
        overview,
        lane.fitQuiet,
        peaks,
        true,
        lane.half,
      );
    if (ready && peaks.length)
      drawWave(
        ctx,
        lane.split ? this.bins.subarray(peaks.length) : peaks,
        from,
        span,
        length,
        w,
        h,
        color,
        frequency,
        overview,
        lane.fitQuiet,
        peaks,
        false,
        lane.half,
      );
    if (!lane.half) {
      ctx.fillStyle = "#05080c52";
      ctx.fillRect(0, h / 2, w, 1);
    }
    if (!ready || !ruler) return;
    const first = Math.floor((from - grid) / beat);
    ctx.textBaseline = "top";
    for (let b = first; b <= first + span / beat + 1; b++) {
      const t = grid + b * beat;
      if (t < 0 || t >= length) continue;
      // Without phrase lineup every bar looks alike. The overview still
      // marks each fourth bar so the whole track keeps a faint grid.
      const kind = lane.phrases
        ? division(b, lane.barOffset, lane.phraseOffset, lane.longBars)
        : Math.min(overview ? 16 : 4, division(b));
      // Thin by level when zoomed out: beats need 8 px, bars 6 px.
      if (
        kind * beatWidth < (kind === 64 ? 2 : kind === 1 ? 8 : 6) ||
        (overview && kind < 16)
      )
        continue;
      const x = Math.round((t - from) / fs);
      const ink =
        kind === 64
          ? "#79f2df"
          : kind === 16 && lane.phrases
            ? "#ffd794"
            : kind === 1
              ? "#8fa6bf"
              : "#e4edf8";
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
      // Full-height lines, faint for beats and stronger for bars and
      // phrases, each capped at both edges by a flat-tipped wedge.
      const line = kind === 1 ? 1 : kind === 64 ? 3 : 2;
      ctx.globalAlpha = kind === 1 ? 0.34 : kind === 4 ? 0.72 : 0.8;
      ctx.fillRect(x - (line >> 1), 0, line, h);
      const cap = kind === 1 ? 2 : kind === 4 ? 4 : 5,
        depth = kind === 1 ? 3 : kind === 4 ? 6 : 7;
      ctx.globalAlpha = kind === 1 ? 0.85 : 1;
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
      if (
        kind >= (lane.phrases ? 16 : 4) &&
        b >= 0 &&
        beatWidth * kind > 100 &&
        beatWidth > 3 &&
        h >= 40
      ) {
        const size = Math.min(10 * text, h * 0.2);
        ctx.font = "600 " + size + "px Segoe UI";
        const label = String(1 + b / 4);
        const left = x + cap + 2;
        ctx.globalAlpha = 0.8;
        ctx.fillStyle = "#090f18";
        ctx.fillRect(left - 1, 1, ctx.measureText(label).width + 3, size + 2);
        ctx.fillStyle = ink;
        ctx.fillText(label, left, 2);
      }
      ctx.globalAlpha = 1;
    }
  }
  private overlay(ctx: Context, lane: Lane, from: number) {
    const { span, w, h, loop_in, loop_out, cue, markers, text } = lane;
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
      ])
        for (const [edge, up] of [
          [0, 1],
          [h, -1],
        ]) {
          ctx.beginPath();
          ctx.moveTo(pos, edge);
          ctx.lineTo(pos + dir * 8, edge);
          ctx.lineTo(pos, edge + up * 8);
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
    const pin = lane.loopPin;
    if (
      pin != null &&
      loop_out <= loop_in &&
      pin >= from &&
      pin < from + span
    ) {
      const px = Math.round(x(pin));
      const width = h < 18 ? 8 : 19;
      const left = px + width <= w ? px : px - width;
      ctx.fillStyle = "#090c11d9";
      ctx.fillRect(px - 2, 0, 5, h);
      ctx.fillStyle = "#ffd060";
      ctx.fillRect(px - 1, 0, 3, h);
      ctx.fillRect(left, 0, width, Math.min(h, 13));
      if (h >= 18) {
        ctx.font = "bold 10px Segoe UI";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#17120b";
        ctx.fillText("IN", left + 4, 6.5);
      }
    }
    const paintSections = () => {
      const font = Math.min(11 * text, Math.max(9, h * 0.23));
      ctx.font = "bold " + font + "px Segoe UI";
      ctx.textBaseline = "top";
      let previous = -Infinity;
      for (const { p, px, bass } of visibleSections(lane, x)) {
        const ink = p.kind === "drop" ? "#e2baff" : "#aee6f0";
        if (bass != null) {
          ctx.fillStyle = "#64ffcd";
          ctx.fillRect(bass - 1, h - 10, 2, 10);
          ctx.fillRect(bass - 3, h - 3, 6, 3);
          ctx.fillStyle = "#64ffcd80";
          ctx.fillRect(Math.max(0, px), h - 2, bass - Math.max(0, px), 1);
        }
        if (px < 0 || px > w) continue;
        if (p.diamond) {
          const r = lane.overview ? 3.5 : 5;
          const cx = Math.min(w - r - 1, Math.max(r + 1, px));
          ctx.beginPath();
          ctx.moveTo(cx, 1);
          ctx.lineTo(cx + r, 1 + r);
          ctx.lineTo(cx, 1 + 2 * r);
          ctx.lineTo(cx - r, 1 + r);
          ctx.closePath();
          ctx.fillStyle = p.origin === "manual" ? ink : "#08101a";
          ctx.fill();
          ctx.strokeStyle = ink;
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
        if (!p.label || h < 20) continue;
        const width = ctx.measureText(p.label).width + 6;
        const left = px - width - 7;
        if (left < 0 || left < previous + 4) continue;
        ctx.fillStyle = "#08101aeb";
        ctx.fillRect(left, 0, width, font + 4);
        ctx.fillStyle = ink;
        ctx.fillText(p.label, left + 3, 1);
        previous = px;
      }
    };
    if (!markers) return paintSections();
    // Memory is above the music, performance points below. The white
    // playhead is drawn on both edges independently of these saved marks.
    function pip(point: number, color: string, top: boolean, tag?: string) {
      const px = x(point);
      if (px < 0 || px > w) return;
      const direction = top ? 1 : -1;
      const baseline = top ? 0 : h;
      const size = lane.overview ? 4 : 6;
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#090c11";
      // A dark keyline keeps the mark apart from the grid and the music.
      ctx.fillStyle = "#090c11b0";
      ctx.fillRect(px - 2, 0, 4, h);
      ctx.fillStyle = color;
      ctx.fillRect(px - 1, 0, 2, h);
      for (const [edge, dir] of [
        [0, 1],
        [h, -1],
      ]) {
        ctx.beginPath();
        ctx.moveTo(px - size, edge);
        ctx.lineTo(px + size, edge);
        ctx.lineTo(px, edge + dir * (size + 2));
        ctx.closePath();
        ctx.stroke();
        ctx.fill();
      }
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
    let lastTop = -50,
      lastBase = -50;
    for (const { at, hot, art } of lane.points) {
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
    pip(cue, "#ffc354", false, "Cue");
    paintSections();
    // Separate diamonds leave the original cue flag and its color intact.
    if (lane.mixTags?.length) {
      const dots = mixDiamonds(lane.mixTags, x, w, h, lane.overview ? 3.5 : 5);
      for (const { x: px, y: py, radius, color } of dots) {
        ctx.beginPath();
        ctx.moveTo(px, py - radius);
        ctx.lineTo(px + radius, py);
        ctx.lineTo(px, py + radius);
        ctx.lineTo(px - radius, py);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.strokeStyle = "#080b10";
        ctx.lineWidth = 1.5;
        ctx.fill();
        ctx.stroke();
      }
    }
  }
}
