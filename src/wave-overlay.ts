import { markerPixel, phraseSymbols, phraseBar } from "./phrase-symbol";
import type { Lane } from "./wave-painter";
import { callAt, type DetailCalls } from "./call-positions";
import { cueColor, cueText, cuePaths, type CueArt } from "./cue-art";
import {
  mixDiamonds,
  noteFont,
  visibleSections,
  type WaveSection,
} from "./wave-markers";

export type Context =
  OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
type Tag = NonNullable<Lane["notes"]>[number];
type Point = Lane["points"][number];
type View = { ctx: Context; lane: Lane; x: (at: number) => number };

export function margin(lane: Lane) {
  return lane.notes && !lane.overview && lane.h >= 50 ? 12 : 0;
}

function sectionSize(lane: Lane) {
  return Math.min(11 * lane.text, Math.max(9, lane.h * 0.23));
}

function sameArt(a?: CueArt, b?: CueArt) {
  return a?.ink === b?.ink && a?.icon === b?.icon;
}

function sameNote(a: Tag, b: Tag) {
  return (
    a.at === b.at &&
    a.end === b.end &&
    a.bottom === b.bottom &&
    a.place === b.place &&
    a.hot === b.hot &&
    a.width === b.width &&
    a.head === b.head &&
    a.name === b.name &&
    a.note === b.note &&
    sameArt(a.art, b.art)
  );
}

function samePoint(a: Point, b: Point) {
  return a.at === b.at && a.hot === b.hot && sameArt(a.art, b.art);
}

function sameSection(a: WaveSection, b: WaveSection) {
  return (
    a.at === b.at &&
    a.label === b.label &&
    a.kind === b.kind &&
    a.phase === b.phase &&
    a.origin === b.origin &&
    a.diamond === b.diamond &&
    a.bass_at === b.bass_at
  );
}

function sameRows<T>(
  a: T[] | undefined,
  b: T[] | undefined,
  equal: (a: T, b: T) => boolean,
) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!equal(a[i], b[i])) return false;
  return true;
}

function sameCalls(a?: DetailCalls, b?: DetailCalls) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.hideBack === b.hideBack &&
    a.hideNext === b.hideNext &&
    a.stops.offset === b.stops.offset &&
    a.stops.length === b.stops.length &&
    sameRows(a.stops.markers, b.stops.markers, sameFrame)
  );
}

const sameFrame = (a: number, b: number) => a === b;
type MixTag = NonNullable<Lane["mixTags"]>[number];
function sameMix(a: MixTag, b: MixTag) {
  return (
    a.at === b.at &&
    a.color === b.color &&
    a.offMaster === b.offMaster &&
    a.favorite === b.favorite
  );
}

function sameVocal(a: [number, number], b: [number, number]) {
  return a[0] === b[0] && a[1] === b[1];
}

export function sameOverlay(a: Lane, b: Lane) {
  return (
    a.cue === b.cue &&
    a.markers === b.markers &&
    a.loopPin === b.loopPin &&
    a.loop_in === b.loop_in &&
    a.loop_out === b.loop_out &&
    a.vocalColor === b.vocalColor &&
    sameCalls(a.calls, b.calls) &&
    sameRows(a.mixTags, b.mixTags, sameMix) &&
    sameRows(a.vocals, b.vocals, sameVocal) &&
    sameRows(a.notes, b.notes, sameNote) &&
    sameRows(a.sections, b.sections, sameSection) &&
    sameRows(a.points, b.points, samePoint)
  );
}

// A CALL belongs to the same frame and position as the cue or phrase.
// Rounding it inside the cached strip and again on screen would make it
// wobble by a pixel beside closely spaced markers.
function paintCalls(
  { ctx, lane, x: position }: View,
  { stops, hideBack, hideNext }: DetailCalls,
  head: number,
) {
  const { w, h, span, scale, playhead = 0.5 } = lane;
  function draw(forward: boolean) {
    const at = callAt(stops, head, forward);
    if (at == null) return;
    // Phrase mode is relative to the needle and stays still as the strip moves.
    const px = stops.offset
      ? w * (playhead + (forward ? stops.offset : -stops.offset) / span)
      : position(at);
    if (px < 0 || px >= w) return;
    const x = markerPixel(px, scale);
    ctx.fillStyle = "#07122399";
    ctx.fillRect(x - 1, h * 0.2 - 1, 3, h * 0.8 + 1);
    ctx.fillStyle = forward ? "#73ebd2" : "#f5b66b";
    ctx.fillRect(x, h * 0.2, 1, h * 0.8);
    const edge = forward ? x : x + 1;
    ctx.beginPath();
    ctx.moveTo(edge, h - 9);
    ctx.lineTo(edge + (forward ? 5 : -5), h - 5);
    ctx.lineTo(edge, h - 1);
    ctx.fill();
  }
  if (!hideBack) draw(false);
  if (!hideNext) draw(true);
}

type Marks = Pick<
  Lane,
  "points" | "notes" | "sections" | "cue" | "w" | "markers"
>;

// Keep an extra quarter span either side so a steady scroll can reuse this
// list. Preserve source order, including unsorted notes and delayed bass hits.
// The painters still decide exact visibility at the current playhead.
function nearby(lane: Lane, from: number, widestLabel: number) {
  const { span, w, cue, markers } = lane;
  const first = from - span / 4,
    last = from + span / 4;
  const atFirst = (at: number) => ((at - first) * w) / span;
  const atLast = (at: number) => ((at - last) * w) / span;
  const near = (at: number, pad: number) =>
    atFirst(at) >= -pad && atLast(at) <= w + pad;
  // An estimate yields to flags within nine pixels, even just off the edge.
  const points = lane.points.filter((p) => near(p.at, 9));
  const sections = lane.sections?.filter(
    (p) => near(p.at, 0) || (p.bass_at != null && near(p.bass_at, 0)),
  );
  // A tag outside the view can cover the start of a label (seven pixels
  // before the diamond plus four for clearance). A range can outlive both.
  const notes = lane.notes?.filter(
    (n) =>
      atLast(n.at) <= w + 6 &&
      (atFirst(n.at) + Math.max(6, n.width) + 4 >= -widestLabel - 7 ||
        (n.end != null && atFirst(n.end) > 0)),
  );
  return { first, last, points, sections, notes, cue, w, markers };
}

export class WaveOverlay {
  private labels = new Map<string, number>();
  private widestLabel = 0;
  private window?: ReturnType<typeof nearby>;

  setup(ctx: Context, lane: Lane, previous?: Lane) {
    const resize =
      !previous ||
      previous.id !== lane.id ||
      previous.h !== lane.h ||
      previous.text !== lane.text;
    if (resize) {
      this.labels.clear();
      this.widestLabel = 0;
    }
    if (resize || previous.sections !== lane.sections) this.measure(ctx, lane);
    const changed =
      resize ||
      previous.w !== lane.w ||
      previous.span !== lane.span ||
      previous.length !== lane.length ||
      previous.scale !== lane.scale ||
      !sameOverlay(lane, previous);
    if (changed) this.window = undefined;
    return changed;
  }

  private measure(ctx: Context, lane: Lane) {
    for (const { label } of lane.sections ?? []) {
      if (!label || this.labels.has(label)) continue;
      ctx.font = "bold " + sectionSize(lane) + "px Segoe UI";
      const width = ctx.measureText(label).width + 6;
      this.labels.set(label, width);
      this.widestLabel = Math.max(this.widestLabel, width);
    }
  }

  private marks(lane: Lane, from: number): Marks {
    if (lane.overview || lane.span <= 0) return lane;
    if (!this.window || from < this.window.first || from > this.window.last)
      this.window = nearby(lane, from, this.widestLabel);
    return this.window;
  }

  draw(ctx: Context, lane: Lane, from: number, head = 0) {
    const { span, w, markers } = lane;
    const x = (v: number) => ((v - from) * w) / span;
    const view = { ctx, lane, x };
    paintLoop(view, from);
    if (lane.vocals?.length) paintVocals(view, lane.vocals);
    paintPin(view, from);
    const marks = this.marks(lane, from);
    // Cues and notes at the same beat stay above the phrase line.
    paintSections(view, marks, this.labels);
    if (markers) paintMarkers(view, marks);
    if (lane.calls) paintCalls(view, lane.calls, head);
  }
}

function paintMarkers(view: View, marks: Marks) {
  const { ctx, lane, x } = view;
  if (marks.notes) paintNotes(view, marks.notes);
  else paintPoints(view, marks.points);
  paintCue(view);
  if (!lane.overview && marks.notes) {
    for (const n of marks.notes) {
      if (!n.width) continue;
      const px = x(n.at);
      if (px < lane.w && px + n.width > 0) drawTag(ctx, n, px, lane.h);
    }
  }
  if (lane.mixTags?.length) paintMix(view, lane.mixTags);
}

const symbols = new Map<string, Path2D>();
function cueSymbol(
  ctx: Context,
  art: CueArt,
  x: number,
  y: number,
  size: number,
  onTag = false,
) {
  let path = symbols.get(art.icon);
  if (!path) {
    path = new Path2D(cuePaths[art.icon]);
    symbols.set(art.icon, path);
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = "#080d13ed";
  if (!onTag) ctx.fillRect(-1, -1, size + 2, size + 2);
  ctx.scale(size / 24, size / 24);
  ctx.strokeStyle = onTag ? cueText(art.ink) : cueColor(art.ink);
  ctx.lineWidth = 2.6;
  ctx.lineJoin = ctx.lineCap = "round";
  ctx.stroke(path);
  ctx.restore();
}
function drawTag(ctx: Context, n: Tag, px: number, h: number) {
  const thin = h < 50,
    height = thin ? 16 : 18,
    size = thin ? 11 : 14;
  const x = Math.round(px) + 1,
    y = n.bottom ? h - height : 0,
    mid = y + height / 2 + 0.5;
  ctx.fillStyle = "#0b1019";
  ctx.fillRect(x - 1, y - 1, n.width + 3, height + 2);
  ctx.fillStyle = cueColor(n.art.ink);
  ctx.fillRect(x, y, n.head, height);
  cueSymbol(ctx, n.art, x + 4, y + (height - size) / 2, size, true);
  ctx.textBaseline = "middle";
  if (n.name) {
    ctx.font = noteFont(thin, true);
    ctx.fillStyle = cueText(n.art.ink);
    ctx.fillText(n.name, x + size + 8, mid);
  }
  if (n.note) {
    ctx.font = noteFont(thin, false);
    ctx.fillStyle = "#f3f5ff";
    ctx.fillText(n.note, x + n.head + 6, mid);
  }
}

// Give the pink strip a dark edge in both RGB and three-band views. Keep
// the body of the trace clear even on a compact stack of eight decks.
function paintVocals(
  { ctx, lane: { w, h, vocalColor }, x }: View,
  ranges: [number, number][],
) {
  const height = h < 32 ? 2 : 3;
  for (const [start, end] of ranges) {
    const left = Math.max(0, Math.floor(x(start)));
    const right = Math.min(w, Math.ceil(x(end)));
    if (left >= right) continue;
    ctx.fillStyle = "#080f18";
    ctx.fillRect(left, 0, right - left, height + 1);
    ctx.fillStyle = vocalColor ?? "#469fff";
    ctx.fillRect(left, 0, right - left, height);
  }
}

function paintLoop({ ctx, lane, x }: View, from: number) {
  const { span, w, h, loop_in, loop_out, text } = lane;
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
}

function paintPin({ ctx, lane, x }: View, from: number) {
  const { span, w, h, loop_in, loop_out } = lane;
  const pin = lane.loopPin;
  if (pin != null && loop_out <= loop_in && pin >= from && pin < from + span) {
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
}

function paintBass(ctx: Context, px: number, bass: number, h: number) {
  ctx.fillStyle = "#64ffcd";
  ctx.fillRect(bass - 1, h - 10, 2, 10);
  ctx.fillRect(bass - 3, h - 3, 6, 3);
  ctx.fillStyle = "#64ffcd80";
  ctx.fillRect(Math.max(0, px), h - 2, bass - Math.max(0, px), 1);
}

function paintPhrase(
  { ctx, lane: { overview, w, h, scale } }: View,
  px: number,
  ink: string,
  p: WaveSection,
) {
  const { left, thickness, arm } = phraseBar(
    p.phase,
    px,
    w,
    overview,
    overview ? 1 : scale,
  );
  const alpha = ctx.globalAlpha;
  // A narrow dark edge keeps even a one-pixel phrase visible on white peaks.
  ctx.fillStyle = "#070d18a6";
  ctx.fillRect(left - 1, 0, thickness + 2, h);
  ctx.fillStyle = ink;
  ctx.globalAlpha = alpha * (p.origin === "manual" ? 1 : arm ? 0.96 : 0.8);
  ctx.fillRect(left, 0, thickness, h);
  if (arm) {
    const start = arm > 0 ? left + thickness : left;
    ctx.fillRect(start, 0, arm, thickness);
    ctx.fillRect(start, h - thickness, arm, thickness);
  }
  ctx.globalAlpha = alpha;
}

function coveredLabel(
  { x, lane: { h } }: View,
  notes: Tag[] | undefined,
  left: number,
  right: number,
) {
  if (!notes) return false;
  for (const n of notes) {
    if (n.bottom && h >= 34) continue;
    const px = x(n.at);
    if (px - 4 < right && px + Math.max(6, n.width) + 4 > left) return true;
  }
  return false;
}

function sectionLabelX(lane: Lane, p: WaveSection, px: number, width: number) {
  const { w, h } = lane;
  // On short stacked lanes a label can cover much of a beat. Keep
  // labels whole and leave the needle clear without moving the marker.
  const needle =
    !lane.overview && h < 50 ? w * (lane.playhead ?? 0.5) : -Infinity;
  const fits = (left: number) =>
    left >= 0 &&
    left + width <= w &&
    (left >= needle + 6 || left + width <= needle - 6);
  let left = px - width - (p.phase === "end" ? 11 : 7);
  if (!fits(left)) left = px + (p.phase === "start" ? 11 : 7);
  return fits(left) ? left : undefined;
}

function paintSections(view: View, marks: Marks, labels: Map<string, number>) {
  const { ctx, lane, x } = view;
  const { h, w } = lane;
  const notes = marks.markers ? marks.notes : undefined;
  const font = sectionSize(lane);
  ctx.font = "bold " + font + "px Segoe UI";
  ctx.textBaseline = "top";
  let previous = -Infinity;
  for (const { p, px, bass } of visibleSections(marks, x)) {
    const ink = phraseSymbols[p.phase].ink;
    if (bass != null) paintBass(ctx, px, bass, h);
    if (px < 0 || px > w) continue;
    if (p.diamond) paintPhrase(view, px, ink, p);
    if (!p.label || h < 20) continue;
    const width = labels.get(p.label)!;
    const left = sectionLabelX(lane, p, px, width);
    if (
      left === undefined ||
      left < previous + 4 ||
      coveredLabel(view, notes, left, left + width)
    )
      continue;
    ctx.fillStyle = "#08101aeb";
    ctx.fillRect(left, 0, width, font + 4);
    ctx.fillStyle = ink;
    ctx.fillText(p.label, left + 3, 1);
    previous = Math.max(px, left + width);
  }
}

// Memory is above the music, performance points below. The white
// playhead is drawn on both edges independently of these saved marks.
function tip(
  ctx: Context,
  px: number,
  size: number,
  edge: number,
  dir: number,
) {
  ctx.beginPath();
  ctx.moveTo(px - size, edge);
  ctx.lineTo(px + size, edge);
  ctx.lineTo(px, edge + dir * (size + 2));
  ctx.closePath();
  ctx.stroke();
  ctx.fill();
}

function pip({ ctx, lane }: View, px: number, color: string, note?: Tag) {
  const { w, h } = lane;
  if (px < 0 || px > w) return false;
  const size = lane.overview ? 4 : 6;
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "#090c11";
  // A dark keyline keeps the mark apart from the grid and the music.
  ctx.fillStyle = "#090c11b0";
  ctx.fillRect(px - 2, 0, 4, h);
  ctx.fillStyle = color;
  ctx.fillRect(px - 1, 0, 2, h);
  if (lane.overview && note?.place) return true;
  if (!note?.width || note.bottom) tip(ctx, px, size, 0, 1);
  if (!note?.width || !note.bottom) tip(ctx, px, size, h, -1);
  return true;
}

function paintCue(view: View) {
  const {
    ctx,
    lane: { w, h, cue, text, overview },
    x,
  } = view;
  const px = x(cue),
    color = "#ffc354";
  if (!pip(view, px, color) || overview || h <= 29) return;
  const tag = "Cue",
    size = 6;
  const font = Math.min(11 * text, h * 0.29);
  ctx.font = "bold " + font + "px Segoe UI";
  ctx.textBaseline = "middle";
  const width = ctx.measureText(tag).width + 6;
  const left = px > w * 0.8 ? px - width - size : px + size;
  ctx.fillStyle = "#0a0f17f2";
  ctx.fillRect(left, h, width, -(font + 4));
  ctx.fillStyle = color;
  ctx.fillText(tag, left + 3, h - (font / 2 + 2));
}

function paintNotes(view: View, notes: Tag[]) {
  const { ctx, lane, x } = view;
  const { w, h } = lane;
  for (const n of notes) {
    const color = cueColor(n.art.ink);
    const px = x(n.at);
    const end = n.end != null ? x(n.end) : 0;
    if (!lane.overview && n.end != null && n.end > n.at && px < w && end > 0) {
      const y = n.hot ? h - 4 : margin(lane);
      ctx.fillStyle = "#090c11";
      ctx.fillRect(px, y - 1, end - px, 6);
      ctx.fillStyle = color;
      ctx.fillRect(px, y, end - px, 4);
    }
    pip(view, px, color, n);
  }
}

function pointColor({ art, ink, hot }: Point) {
  if (art) return cueColor(art.ink);
  if (ink) return cueColor(ink);
  return hot ? "#ffa849" : "#ff516d";
}

function paintPoints(view: View, points: Point[]) {
  const { ctx, lane, x } = view;
  const { w, h, text } = lane;
  let lastTop = -50,
    lastBase = -50;
  const size = Math.min(15 * text, h * 0.36);
  for (const point of points) {
    const { hot, art } = point;
    const px = x(point.at);
    if (px < 0 || px > w) continue;
    pip(view, px, pointColor(point));
    if (!art || lane.overview || h < 28) continue;
    if (px + size + 8 > w || px - (hot ? lastBase : lastTop) < size + 5)
      continue;
    if (hot) lastBase = px;
    else lastTop = px;
    cueSymbol(ctx, art, px + 6, hot ? h - size - 1 : 1, size);
  }
}

// A gold star, or its outline when the track was off master.
function paintStar(
  ctx: Context,
  x: number,
  y: number,
  radius: number,
  hollow?: boolean,
) {
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 ? radius * 0.5 : radius;
    const turn = (i * Math.PI) / 5;
    ctx.lineTo(x + r * Math.sin(turn), y - r * Math.cos(turn));
  }
  ctx.closePath();
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#080b10";
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = hollow ? "#080b10" : "#ffbd55";
  ctx.fill();
  if (hollow) {
    ctx.strokeStyle = "#ffbd55";
    ctx.lineWidth = 1.25;
    ctx.stroke();
  }
  ctx.restore();
}

// Separate diamonds leave the original cue flag and its color intact. A
// favorite is a gold star in the same place.
function paintMix({ ctx, lane, x }: View, tags: NonNullable<Lane["mixTags"]>) {
  const { w, h } = lane;
  const dots = mixDiamonds(tags, x, w, h, lane.overview ? 3.5 : 5);
  for (const { x: px, y: py, radius, color, offMaster, favorite } of dots) {
    if (favorite) {
      paintStar(ctx, px, py, radius + 2, offMaster);
      continue;
    }
    ctx.beginPath();
    ctx.moveTo(px, py - radius);
    ctx.lineTo(px + radius, py);
    ctx.lineTo(px, py + radius);
    ctx.lineTo(px - radius, py);
    ctx.closePath();
    ctx.fillStyle = offMaster ? "#080b10" : color;
    ctx.strokeStyle = "#080b10";
    ctx.lineWidth = offMaster ? 3 : 1.5;
    ctx.fill();
    ctx.stroke();
    if (offMaster) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }
}
