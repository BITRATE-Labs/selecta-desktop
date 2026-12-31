import { boundaryName, phrasePhase, type Phase } from "./phrase-symbol.ts";
import type { PhraseMarker, Song } from "./api";
import { sectionAt, type sections } from "./anatomy.ts";
import { label, look, markers, ownFirst, type Marker } from "./markers.ts";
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

// Only estimates yield to nearby flags. Never hide a correction or a delayed bass hit.
export function* visibleSections(lane: Marks, x: (at: number) => number) {
  let previous = -Infinity;
  for (const p of lane.sections ?? []) {
    const px = x(p.at);
    const bass = p.diamond && p.bass_at != null ? x(p.bass_at) : undefined;
    const tick = bass != null && bass >= 0 && bass <= lane.w;
    if ((px < 0 || px > lane.w) && !tick) continue;
    if (
      p.origin === "estimated" &&
      !tick &&
      (px - previous < 10 ||
        (lane.markers &&
          (Math.abs(x(lane.cue) - px) < 7 ||
            lane.points.some((point) => Math.abs(x(point.at) - px) < 9))))
    )
      continue;
    previous = px;
    yield { p, px, bass: tick ? bass : undefined };
  }
}

export function nearestSection(
  lane: Marks,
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

function hasTag(m: Marker) {
  return (!m.memory && m.slot == null) || m.look || m.name || m.note || m.hover;
}

// Fit each flag to the next line on its edge once per zoom.
function noteLayout(
  rows: Marker[],
  w: number,
  h: number,
  span: number,
  overview: boolean,
) {
  const thin = h < 50;
  // Keep one flag for coincident lines, with every name in the hover.
  const space = rows.map(() => 0);
  if (overview || !(h >= 16 && span > 0 && w > 0)) return { thin, space };
  const previous = [-1, -1];
  for (const [i, m] of rows.entries()) {
    // On the shortest lanes the two 16 px flags share vertical space.
    const edge = Number(thin && h >= 34 && m.slot != null);
    const j = previous[edge];
    if (j >= 0) {
      if (rows[j].at === m.at && hasTag(rows[j])) continue;
      space[j] = Math.min(space[j], ((m.at - rows[j].at) * w) / span - 4);
    }
    previous[edge] = i;
    space[i] = thin ? 220 : 300;
  }
  return { thin, space };
}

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
  const { thin, space } = noteLayout(rows, w, h, span, overview);
  return rows.map((m, i) => {
    const hot = m.slot != null,
      bottom = thin && hot,
      place = !hot && !m.memory;
    const tag = fitTag(m, thin, hasTag(m) ? space[i] : 0, widthOf);
    const hint = label(m) + (m.note ? "\n" + m.note : "");
    return {
      at: m.at,
      end: m.end,
      key: m.key,
      hot,
      bottom,
      place,
      art: look(m),
      ...tag,
      hint,
    };
  });
}
export type WaveNote = ReturnType<typeof waveNotes>[number];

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
    if (
      dx >= 0 &&
      dx < n.width &&
      (n.bottom ? h - y : y) <= (h < 50 ? 16 : 18)
    ) {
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
