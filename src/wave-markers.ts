import { boundaryName, phrasePhase, type Phase } from "./phrase-symbol.ts";
import type { PhraseMarker, Song } from "./api";
import { sectionAt, type sections } from "./anatomy.ts";
import {
  label,
  look,
  markers,
  ownFirst,
  usualWeight,
  type Marker,
} from "./markers.ts";
import { rank } from "./indicators.ts";
import type { Lane } from "./wave-painter";
import type { MixSnapshot } from "./mix-snapshot.ts";

export function waveStart(position: number, span: number, playhead = 0.5) {
  return position - span * playhead;
}

export function playheadPercent(value: number) {
  return Math.min(90, Math.max(10, Math.round(value)));
}

type Marks = Pick<Lane, "points" | "cue" | "sections" | "markers" | "w">;

// Pair marks at the same sample. Only their artwork moves, never the cue.
export function* mixDiamonds(
  tags: NonNullable<Lane["mixTags"]>,
  project: (at: number) => number,
  width: number,
  height: number,
  size: number,
) {
  const groups = new Map<number, typeof tags>();
  for (const tag of tags) {
    const px = project(tag.at);
    if (px < 0 || px > width) continue;
    const group = groups.get(px);
    if (group) group.push(tag);
    else groups.set(px, [tag]);
  }
  for (const [px, points] of groups) {
    const cols = Math.ceil(points.length / 2);
    const rows = Math.min(points.length, 2);
    // Allow two pixels per diamond for its outline and separation.
    const step = Math.min(size * 2 + 2, height / rows, width / cols);
    const radius = Math.max(0, step / 2 - 1);
    const left = Math.max(
      0,
      Math.min(width - cols * step, px - (cols * step) / 2),
    );
    for (const [i, tag] of points.entries()) {
      const solo = i % 2 === 0 && i === points.length - 1;
      const x = left + (Math.floor(i / 2) + 0.5) * step;
      const y = height / 2 + (solo ? 0 : i % 2 ? step / 2 : -step / 2);
      yield {
        x,
        y,
        radius,
        color: tag.color,
        offMaster: tag.offMaster,
        favorite: tag.favorite,
        mix: tag.mix,
        at: tag.at,
      };
    }
  }
}

export type MixMark = {
  at: number;
  color: string;
  offMaster?: true;
  favorite?: true;
  mix: MixSnapshot;
};

export function mixHint(
  tags: Lane["mixTags"],
  project: (at: number) => number,
  [width, height]: readonly number[],
  overview: boolean,
  x: number,
  y: number,
) {
  if (!tags?.length) return;
  for (const dot of mixDiamonds(
    tags,
    project,
    width,
    height,
    overview ? 3.5 : 5,
  )) {
    if (Math.abs(dot.x - x) + Math.abs(dot.y - y) <= dot.radius + 1)
      return {
        at: dot.at,
        hint:
          (dot.favorite ? "Favorite mix" : "Mix mark") +
          (dot.offMaster ? " · Off master" : " · On master"),
        ...(dot.mix &&
        Number.isFinite(dot.mix.pos) &&
        Number.isInteger(dot.mix.side)
          ? {
              mark: {
                at: dot.at,
                color: dot.color,
                offMaster: dot.offMaster,
                favorite: dot.favorite,
                mix: dot.mix,
              },
            }
          : {}),
      };
  }
}

export type WaveSection = PhraseMarker & {
  diamond: boolean;
  phase: Phase;
  label?: string;
  section?: string;
};

export function waveSections(
  rows: PhraseMarker[],
  diamond: boolean,
  labels: boolean,
  parts?: ReturnType<typeof sections>,
): WaveSection[] {
  if (!diamond && !labels) return [];
  let drop = 0;
  return rows.map((row, i) => {
    const s = parts && sectionAt(parts, row.at);
    const section = s && s.name + " " + s.phrase + "/" + s.of;
    const name =
      section ?? "P" + (i + 1) + (row.kind === "drop" ? " · D" + ++drop : "");
    return {
      ...row,
      diamond,
      phase: phrasePhase(row, parts),
      section,
      label: labels ? name : undefined,
    };
  });
}

export function sectionHint(
  p: PhraseMarker & { section?: string; phase?: Phase },
) {
  const edge = boundaryName(p.phase);
  return (edge ? edge + " · " : "") + (p.section ?? p.kind);
}

// Estimates thin out when they crowd each other. Saved points and the start
// cue use other rows, so they hide nothing here. Never hide a correction or a
// delayed bass hit.
export function* visibleSections(
  lane: Pick<Lane, "sections" | "w">,
  x: (at: number) => number,
) {
  let previous = -Infinity;
  for (const p of lane.sections ?? []) {
    const px = x(p.at);
    const bass = p.diamond && p.bass_at != null ? x(p.bass_at) : undefined;
    const tick = bass != null && bass >= 0 && bass <= lane.w;
    if ((px < 0 || px > lane.w) && !tick) continue;
    if (p.origin === "estimated" && !tick && px - previous < 10) continue;
    previous = px;
    yield { p, px, bass: tick ? bass : undefined };
  }
}

/** A phrase name stands right of its line and comes into view with it. It
 * only changes sides when something covers that place. */
export function sectionLabelLeft(px: number, width: number, taken: number[][]) {
  const covered = (l: number) =>
    taken.some(([from, to]) => l < to && l + width > from);
  const before = px - width - 7;
  if (!covered(px + 7)) return px + 7;
  return before >= 0 && !covered(before) ? before : undefined;
}

export function nearestSection(
  lane: Pick<Lane, "sections" | "w">,
  x: (at: number) => number,
  pointer: number,
) {
  let nearest: { at: number; hint: string } | undefined;
  let distance = 9;
  for (const { p, px, bass } of visibleSections(lane, x)) {
    if (
      p.diamond &&
      px >= 0 &&
      px <= lane.w &&
      Math.abs(pointer - px) <= distance
    ) {
      distance = Math.abs(pointer - px);
      nearest = { at: p.at, hint: sectionHint(p) };
    }
    if (bass != null && Math.abs(pointer - bass) <= distance) {
      distance = Math.abs(pointer - bass);
      nearest = { at: p.bass_at!, hint: "Bass · " + sectionHint(p) };
    }
  }
  return nearest;
}

export function waveClick(
  lane: Marks & Pick<Lane, "h" | "span" | "length" | "overview">,
  from: number,
  mouseX: number,
  mouseY: number,
  shift: boolean,
  target: number | undefined,
) {
  const fallback = lane.overview ? target : undefined;
  if (shift || !lane.w || !lane.span) return fallback;
  // Leave the middle of the platter available for scratching.
  if (!lane.overview && Math.min(mouseY, lane.h - mouseY) > 8) return;
  const x = (at: number) => ((at - from) * lane.w) / lane.span;
  let nearest: number | undefined;
  let distance = Infinity;
  function consider(at: number) {
    const px = x(at);
    if (at < 0 || at >= lane.length || px < 0 || px > lane.w) return;
    const delta = Math.abs(px - mouseX);
    if (delta <= 8 && delta < distance) {
      distance = delta;
      nearest = at;
    }
  }
  if (lane.markers) {
    for (const point of lane.points) consider(point.at);
    consider(lane.cue);
  }
  for (const { p, bass } of visibleSections(lane, x)) {
    if (p.diamond) consider(p.at);
    if (bass != null) consider(p.bass_at!);
  }
  return nearest ?? fallback;
}

export function wavePoints(
  edits: Song["mine"],
  source: Song["source"],
): Lane["points"] {
  const saved = ownFirst({ mine: edits, source }).map((c) => ({
    at: c.at,
    hot: c.slot != null,
    ink: c.slot != null ? look(c).ink : undefined,
    art: c.look,
  }));
  return saved.sort((a, b) => a.at - b.at);
}

export const noteFont = (thin: boolean, bold: boolean) =>
  (bold ? "700 " : "500 ") + (thin ? 12 : 15) + "px Segoe UI, sans-serif";

let pen: CanvasRenderingContext2D | null;
function measure(text: string, font: string) {
  pen ??= document.createElement("canvas").getContext("2d")!;
  pen.font = font;
  return Math.ceil(pen.measureText(text).width);
}

function fitTag(
  m: Marker,
  thin: boolean,
  room: number,
  widthOf: typeof measure,
) {
  const icon = thin ? 20 : 22;
  const tag = { name: "", note: "", head: 0, width: 0 };
  if (room < icon) return tag;
  tag.head = tag.width = icon;
  if (m.hover) return tag;
  if (m.name) {
    const head = icon + widthOf(m.name, noteFont(thin, true)) + 5;
    if (head > room) return tag;
    tag.head = tag.width = head;
    tag.name = m.name;
  }
  const text = m.note?.replace(/\s+/g, " ").trim();
  if (text) {
    const total = tag.head + widthOf(text, noteFont(thin, false)) + 12;
    if (total <= room) {
      tag.note = text;
      tag.width = total;
    }
  }
  return tag;
}

const isPlace = (m: Marker) => !m.memory && m.slot == null;

// A plain memory cue is only a triangle.
function hasTag(m: Marker) {
  return sign(m) !== memorySign || m.name || m.note || m.hover;
}

const memorySign = "▼";
/** What a tag shows while the DJ has not chosen an icon: the pad's number,
 * or the triangle of a memory cue. A loop starts with the loop icon. */
export function sign(m: Pick<Marker, "look" | "memory" | "slot" | "end">) {
  const { icon } = look(m);
  if (m.slot != null)
    return icon === "mark" || (icon === "loop" && m.end != null)
      ? String(m.slot + 1)
      : undefined;
  return m.memory && icon === "mark" ? memorySign : undefined;
}

const weightOf = (m: Marker) => m.look?.weight ?? usualWeight(m);

type Fit = (m: Marker, room: number) => ReturnType<typeof fitTag>;
type Placed = ReturnType<Fit> & { left: boolean };

// Fit each flag between the lines beside it once per zoom. The markers that
// matter more choose first. A flag points right unless that side costs its
// name or hides a marker that matters more, and the left side doesn't.
function noteLayout(rows: Marker[], [w, h, span]: number[], fit: Fit) {
  const most = h < 50 ? 220 : 300;
  const perFrame = w / span;
  const px = rows.map((m) => m.at * perFrame);
  const level = rows.map((m) => rank(weightOf(m)));
  const used = new Map<number | undefined, number>();
  const placed: (Placed | undefined)[] = rows.map(() => undefined);
  const beside = (i: number, step: 1 | -1) => {
    let j = i + step;
    while (rows[j]?.at === rows[i].at) j += step;
    const gap = step > 0 ? rows[i].at : rows[j]?.at;
    const free = rows[j] ? Math.abs(px[j] - px[i]) - 4 : most;
    return { gap, room: Math.min(most, free - (used.get(gap) ?? 0)) };
  };
  const hides = (i: number, from: number, to: number) => {
    const inside = (x: number) => x > from && x < to;
    return rows.some((_, j) => level[j] > level[i] && inside(px[j]));
  };
  // Keep one flag for coincident lines, with every name in the hover.
  const first = rows.map((m) =>
    rows.findIndex((o) => o.at === m.at && hasTag(o)),
  );
  const order = [...rows.keys()].filter((i) => first[i] === i);
  for (const i of order.sort((a, b) => level[b] - level[a] || a - b)) {
    const m = rows[i];
    const after = beside(i, 1),
      before = beside(i, -1);
    const right = fit(m, after.room),
      left = fit(m, before.room);
    const named = left.name.length - right.name.length;
    const better =
      left.head > 0 &&
      (named > 0 || (!named && hides(i, px[i], px[i] + right.width))) &&
      !hides(i, px[i] - left.width, px[i]);
    const turned = m.look?.side ? m.look.side === "left" : better;
    const tag = turned ? left : right;
    const { gap } = turned ? before : after;
    used.set(gap, (used.get(gap) ?? 0) + tag.width + 4);
    placed[i] = { ...tag, left: turned };
  }
  return placed;
}

const noTag = { name: "", note: "", head: 0, width: 0, left: false };

// One private layer, separate from wavePoints and any jump targets.
export function waveNotes(
  song: Pick<Song, "mine" | "notes" | "source"> | undefined,
  w: number,
  h: number,
  span: number,
  overview = false,
  widthOf = measure,
) {
  const rows = markers(song)
    .filter((m) => !m.off)
    .sort((a, b) => a.at - b.at || Number(a.imported) - Number(b.imported));
  const thin = h < 50;
  const tags =
    overview || !(h >= 16 && span > 0 && w > 0)
      ? []
      : noteLayout(rows, [w, h, span], (m, room) =>
          fitTag(m, thin, room, widthOf),
        );
  return rows.map((m, i) => {
    const hot = m.slot != null,
      place = isPlace(m);
    const hint = label(m) + (m.note ? "\n" + m.note : "");
    return {
      at: m.at,
      end: m.end,
      key: m.key,
      hot,
      place,
      sign: sign(m),
      role: weightOf(m),
      art: look(m),
      ...(tags[i] ?? noTag),
      hint,
    };
  });
}
export type WaveNote = ReturnType<typeof waveNotes>[number];

/** Where a flag lies when its line stands at `px`. */
export function tagSpan(n: Pick<WaveNote, "left" | "width">, px: number) {
  return n.left ? [px - n.width, px] : [px, px + n.width];
}

export function nearestNote(
  notes: WaveNote[],
  x: (at: number) => number,
  pointer: number,
  y: number,
  h: number,
) {
  let found: WaveNote | undefined;
  let distance = 6;
  for (const n of notes) {
    const dx = pointer - x(n.at);
    const [from, to] = tagSpan(n, 0);
    if (n.width && dx >= from && dx <= to && y <= (h < 50 ? 16 : 18)) {
      found = n;
      break;
    }
    if (Math.abs(dx) <= distance) {
      found = n;
      distance = Math.abs(dx);
    }
  }
  if (!found) return;
  const at = found.at;
  return {
    at,
    hint: notes
      .filter((n) => n.at === at)
      .map((n) => n.hint)
      .join("\n"),
  };
}
