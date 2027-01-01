import {
  dark,
  lineAt,
  paintArrows,
  paintStacks,
  rank,
  roles,
  stackMarks,
  type Mark,
  type Role,
  type Stack,
} from "./indicators";
import { phraseSymbols } from "./phrase-symbol";
import type { Lane } from "./wave-painter";
import { callAt, type DetailCalls } from "./call-positions";
import { cueColor, cueText, cuePaths, type CueArt } from "./cue-art";
import {
  mixDiamonds,
  noteFont,
  tagSpan,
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
  return a?.ink === b?.ink && a?.icon === b?.icon && a?.weight === b?.weight;
}

function sameNote(a: Tag, b: Tag) {
  return (
    a.at === b.at &&
    a.end === b.end &&
    a.bottom === b.bottom &&
    a.place === b.place &&
    a.hot === b.hot &&
    a.width === b.width &&
    a.left === b.left &&
    a.role === b.role &&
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
    a.guide === b.guide &&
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

export const flagsOf = ({ place, width, bottom }: Tag, overview: boolean) =>
  overview && place ? "none" : !width ? undefined : bottom ? "top" : "bottom";

// Everything that stands on one position of the track, for as long as the
// window of nearby marks lasts.
function standing(lane: Lane, marks: Marks, { back, next, guide }: Calls) {
  const { overview, span, loop_in, loop_out, loopPin, cue } = lane;
  const found: Mark[] = [];
  const add = (role: Role, at?: number | null) => {
    if (at != null) found.push({ at, role, turn: role === "back" ? -1 : 1 });
  };
  const from = overview ? 0 : (marks.first ?? 0);
  const wide = { ...marks, w: overview ? lane.w : 1.5 * lane.w };
  const x = (at: number) => ((at - from) * lane.w) / span;
  for (const { p, bass } of visibleSections(wide, x)) {
    if (bass != null) add("bass", p.bass_at);
    if (!p.diamond) continue;
    const { role, turn } = phraseSymbols[p.phase];
    const faint = !turn && p.origin !== "manual";
    found.push({ at: p.at, role, turn, faint });
  }
  if (lane.markers) {
    if (marks.notes)
      for (const n of marks.notes)
        found.push({
          at: n.at,
          role: n.role,
          ink: cueColor(n.art.ink),
          flags: flagsOf(n, overview),
        });
    else
      for (const p of marks.points) {
        const role = p.art?.weight ?? "thin";
        found.push({ at: p.at, role, ink: pointColor(p) });
      }
    add("cue", cue);
  }
  if (loop_out > loop_in) {
    add("loop", loop_in);
    add("loop", loop_out);
  } else add("loop", loopPin);
  add("back", back);
  add("next", next);
  add("guide", guide ?? lane.guide);
  return stackMarks(found, (lane.w * lane.scale) / span);
}

type Calls = { back?: number; next?: number; guide?: number };
// The blue guide and an arrow never share a place. The guide says more.
function callsOf({ calls }: Lane, head: number): Calls {
  if (!calls) return {};
  const back = callAt(calls.stops, head, false),
    next = callAt(calls.stops, head, true);
  return {
    back: calls.hideBack ? undefined : back,
    next: calls.hideNext ? undefined : next,
    guide: calls.hideBack ? back : calls.hideNext ? next : undefined,
  };
}

type Marks = Pick<
  Lane,
  "points" | "notes" | "sections" | "cue" | "w" | "markers"
> & { first?: number };

// Keep an extra quarter span either side so a steady scroll can reuse this
// list. Preserve source order, including unsorted notes and delayed bass hits.
// The painters still decide exact visibility at the current playhead. The
// tags of a flag that has just left the view stay for the same reason.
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
      tagSpan(n, atLast(n.at))[0] <= w + 6 &&
      (tagSpan(n, atFirst(n.at))[1] + 10 >= -widestLabel - 7 ||
        (n.end != null && atFirst(n.end) > 0)),
  );
  return { first, last, points, sections, notes, cue, w, markers };
}

export class WaveOverlay {
  private labels = new Map<string, number>();
  private widestLabel = 0;
  private window?: ReturnType<typeof nearby>;
  private stacked?: { marks: Marks; calls: Calls; stacks: Stack[] };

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
    if (changed) this.window = this.stacked = undefined;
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

  private stacks(lane: Lane, marks: Marks, head: number) {
    // Sixteen bars from the needle is no place of its own. See paintRelative.
    const calls = lane.calls?.stops.offset ? {} : callsOf(lane, head);
    const last = this.stacked;
    if (
      last?.marks === marks &&
      last.calls.back === calls.back &&
      last.calls.next === calls.next &&
      last.calls.guide === calls.guide
    )
      return last.stacks;
    const stacks = standing(lane, marks, calls);
    this.stacked = { marks, calls, stacks };
    return stacks;
  }

  /** What the playhead changes on a view that doesn't scroll. */
  under(lane: Lane, head: number) {
    const perFrame = (lane.w * lane.scale) / lane.span;
    const at = Math.round(head * perFrame);
    const { offset } = lane.calls?.stops ?? {};
    const { back, next } = callsOf(lane, head);
    const near = this.stacks(lane, this.marks(lane, 0), head).some(
      (s) => s.column === at,
    );
    return [offset ? at : back, offset ? at : next, near && at].join();
  }

  /** `origin` is the device pixel of the track at the left edge. */
  draw(ctx: Context, lane: Lane, origin: number, head: number) {
    const { span, w, scale, markers, notes, overview } = lane;
    const perFrame = (w * scale) / span;
    const x = (v: number) => (v * perFrame - origin) / scale;
    const view = { ctx, lane, x };
    paintLoop(view);
    if (lane.vocals?.length) paintVocals(view, lane.vocals);
    const marks = this.marks(lane, origin / perFrame);
    if (markers && notes && !overview) paintRanges(view, marks.notes!);
    const at = Math.round(head * perFrame);
    const stacks = this.stacks(lane, marks, head);
    paintStacks(ctx, stacks, origin, lane, at);
    if (lane.calls?.stops.offset)
      paintStacks(ctx, relative(lane, head, at), origin, lane);
    paintSections(view, marks, this.labels);
    if (markers && !marks.notes) paintIcons(view, marks.points);
    const tags = (markers && marks.notes) || [];
    paintFoot(view, tags);
    if (!overview) this.tags(view, tags, stacks, origin, at);
    if (markers && lane.mixTags?.length) paintMix(view, lane.mixTags);
    paintArrows(ctx, stacks, origin, lane);
  }

  // A flag that has to lie over a mark that matters more goes behind it.
  private tags(
    view: View,
    tags: Tag[],
    stacks: Stack[],
    origin: number,
    head: number,
  ) {
    const { ctx, lane, x } = view;
    for (const role of ["thin", "bold", "top"] as const) {
      const shown = tags.filter((n) => n.role === role && n.width);
      for (const n of shown) paintTag(view, n);
      const spans = shown.map((n) => tagSpan(n, x(n.at)));
      const above = stacks.filter((s) => {
        const px = (s.column - origin) / lane.scale;
        return (
          s.rank > rank(role) &&
          spans.some(([l, r]) => px > l + 1 && px < r - 1)
        );
      });
      if (above.length) paintStacks(ctx, above, origin, lane, head);
    }
  }
}

// Sixteen bars away moves with the needle, so it keeps its own pixels and
// passes over the marks instead of standing among them.
function relative(lane: Lane, head: number, at: number): Stack[] {
  const { back, next } = callsOf(lane, head);
  const far = Math.round(
    (lane.calls!.stops.offset * lane.w * lane.scale) / lane.span,
  );
  const stacks: Stack[] = [];
  if (back != null)
    stacks.push({
      rank: -1,
      column: at - far,
      marks: [{ at: back, role: "back", turn: -1 }],
    });
  if (next != null)
    stacks.push({
      rank: -1,
      column: at + far,
      marks: [{ at: next, role: "next", turn: 1 }],
    });
  return stacks;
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
function paintTag({ ctx, lane: { w, h, scale }, x: position }: View, n: Tag) {
  const [from, to] = tagSpan(n, position(n.at));
  if (from >= w || to <= 0) return;
  const thin = h < 50,
    height = thin ? 16 : 18,
    size = thin ? 11 : 14;
  // The flag touches its own line. Every other side has a dark edge.
  const column = Math.round(position(n.at) * scale);
  const [l, r] = lineAt(column, n.role, scale);
  const x = n.left ? l / scale - n.width : r / scale,
    y = n.bottom ? h - height : 0,
    mid = y + height / 2 + 0.5;
  ctx.fillStyle = "#0b1019";
  ctx.fillRect(x - Number(n.left), y - 1, n.width + 1, height + 2);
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

function paintLoop({ ctx, lane, x }: View) {
  const { w, h, loop_in, loop_out, overview } = lane;
  const l = Math.max(0, x(loop_in)),
    r = Math.min(w, x(loop_out));
  if (loop_out <= loop_in || r <= l) return;
  ctx.fillStyle = roles.loop.ink + "38";
  ctx.fillRect(l, 0, r - l, h);
  ctx.fillStyle = roles.loop.ink;
  const base = overview ? 2 : 3;
  ctx.fillRect(l, h - base, r - l, base);
}

// The row along the bottom edge. A tag there comes first, then the start cue.
// The loop's own label moves over for them, or goes.
function paintFoot(view: View, notes: Tag[]) {
  const { ctx, lane, x } = view;
  const { w, h, text, overview, loop_in, loop_out, loopPin } = lane;
  if (h < 30) return;
  const taken = notes
    .filter((n) => n.bottom && n.width)
    .map((n) => {
      const [l, r] = tagSpan(n, x(n.at));
      return [l - 3, r + 3];
    });
  const free = (l: number, r: number) =>
    taken.find(([a, b]) => l < b && r > a)?.[1];
  const font = Math.min(11 * text, h * 0.29);
  ctx.font = "bold " + font + "px Segoe UI";
  ctx.textBaseline = "middle";
  function label(name: string, left: number, ink: string, plate: string) {
    const width = ctx.measureText(name).width + 6;
    ctx.fillStyle = plate;
    ctx.fillRect(left, h, width, -(font + 4));
    ctx.fillStyle = ink;
    ctx.fillText(name, left + 3, h - (font / 2 + 2));
    taken.push([left, left + width + 2]);
  }
  const cue = x(lane.cue);
  if (lane.markers && !overview && cue >= 0 && cue <= w) {
    const width = ctx.measureText("Cue").width + 6;
    const left = cue > w * 0.8 ? cue - width - 7 : cue + 7;
    if (free(left, left + width) == null)
      label("Cue", left, roles.cue.ink, dark + "f2");
  }
  const loops = loop_out > loop_in;
  const start = loops ? Math.max(x(loop_in), 0) : x(loopPin ?? NaN);
  const end = loops ? Math.min(x(loop_out), w) : w;
  if (!(start >= 0 && start < w) || (loops && (overview || end - start < 85)))
    return;
  const name = loops
    ? "LOOP · " + Number(((loop_out - loop_in) / lane.beat).toFixed(2))
    : "IN";
  const width = ctx.measureText(name).width + 6;
  let left = start + 9;
  left = free(left, left + width) ?? left;
  if (left + width < end) label(name, left, "#17120b", roles.loop.ink);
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
    const [l, r] = tagSpan(n, x(n.at));
    if (l - 6 < right && r + 6 > left) return true;
  }
  return false;
}

function sectionLabelX(
  lane: Lane,
  p: WaveSection,
  px: number,
  width: number,
  free: (left: number, right: number) => boolean,
) {
  const { w, h } = lane;
  // On short stacked lanes a label can cover much of a beat. Keep
  // labels whole and leave the needle clear without moving the marker.
  const needle =
    !lane.overview && h < 50 ? w * (lane.playhead ?? 0.5) : -Infinity;
  // Before the line first, then after it, clear of the arms and the flags.
  return [
    px - width - (p.phase === "end" ? 14 : 9),
    px + (p.phase === "start" ? 14 : 9),
  ].find(
    (left) =>
      left >= 0 &&
      left + width <= w &&
      (left >= needle + 6 || left + width <= needle - 6) &&
      free(left, left + width),
  );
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
    const { ink } = roles[phraseSymbols[p.phase].role];
    if (bass != null) {
      const from = Math.max(0, px);
      ctx.fillStyle = roles.bass.ink + "80";
      ctx.fillRect(from, h - 2, bass - from, 1);
    }
    if (px < 0 || px > w || !p.label || h < 20) continue;
    const width = labels.get(p.label)!;
    const left = sectionLabelX(
      lane,
      p,
      px,
      width,
      (l, r) => l >= previous + 4 && !coveredLabel(view, notes, l, r),
    );
    if (left === undefined) continue;
    ctx.fillStyle = "#08101aeb";
    ctx.fillRect(left, 0, width, font + 4);
    ctx.fillStyle = ink;
    ctx.fillText(p.label, left + 3, 1);
    previous = Math.max(px, left + width);
  }
}

// How long a saved loop lasts.
function paintRanges({ ctx, lane, x }: View, notes: Tag[]) {
  const { w, h } = lane;
  for (const n of notes) {
    const px = x(n.at),
      end = n.end != null ? x(n.end) : px;
    if (end <= px || px >= w || end <= 0) continue;
    const y = n.hot ? h - 4 : margin(lane);
    ctx.fillStyle = dark;
    ctx.fillRect(px, y - 1, end - px, 6);
    ctx.fillStyle = cueColor(n.art.ink);
    ctx.fillRect(px, y, end - px, 4);
  }
}

function pointColor({ art, ink, hot }: Point) {
  if (art) return cueColor(art.ink);
  if (ink) return cueColor(ink);
  return hot ? "#ffa849" : "#ff516d";
}

function paintIcons({ ctx, lane, x }: View, points: Point[]) {
  const { w, h, text } = lane;
  let lastTop = -50,
    lastBase = -50;
  const size = Math.min(15 * text, h * 0.36);
  for (const point of points) {
    const { hot, art } = point;
    const px = x(point.at);
    if (px < 0 || px > w) continue;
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
