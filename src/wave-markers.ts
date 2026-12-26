import type { PhraseMarker, Song } from "./api";
import type { Lane } from "./wave-painter";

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
  const groups = new Map<number, string[]>();
  for (const { at, color } of tags) {
    const px = project(at);
    if (px < 0 || px > width) continue;
    const group = groups.get(px);
    if (group) group.push(color);
    else groups.set(px, [color]);
  }
  for (const [px, colors] of groups) {
    const cols = Math.ceil(colors.length / 2);
    const rows = Math.min(colors.length, 2);
    // Allow two pixels per diamond for its outline and separation.
    const step = Math.min(size * 2 + 2, height / rows, width / cols);
    const radius = Math.max(0, step / 2 - 1);
    const left = Math.max(
      0,
      Math.min(width - cols * step, px - (cols * step) / 2),
    );
    for (const [i, color] of colors.entries()) {
      const solo = i % 2 === 0 && i === colors.length - 1;
      const x = left + (Math.floor(i / 2) + 0.5) * step;
      const y = height / 2 + (solo ? 0 : i % 2 ? step / 2 : -step / 2);
      yield { x, y, radius, color };
    }
  }
}

export type WaveSection = PhraseMarker & { diamond: boolean; label?: string };

export function waveSections(
  rows: PhraseMarker[],
  diamond: boolean,
  labels: boolean,
): WaveSection[] {
  if (!diamond && !labels) return [];
  let drop = 0;
  return rows.map((row, i) => ({
    ...row,
    diamond,
    label: labels
      ? "P" + (i + 1) + (row.kind === "drop" ? " · D" + ++drop : "")
      : undefined,
  }));
}

export function sectionHint(p: PhraseMarker) {
  return (
    p.kind +
    " · " +
    (p.origin === "estimated" ? "estimated by counting beats" : p.origin)
  );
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
  const mine = edits?.cues ?? [];
  const hidden = new Set(edits?.hidden);
  const used = new Set(mine.flatMap((c) => (c.slot == null ? [] : [c.slot])));
  const external = (source?.cues ?? []).filter(
    (c) => !hidden.has(c.key) && (c.slot == null || !used.has(c.slot)),
  );
  const saved = [...mine, ...external].map((c) => ({
    at: c.at,
    hot: c.slot != null,
    art: edits?.styles?.[c.key] ?? c.art,
  }));
  return saved.sort((a, b) => a.at - b.at);
}
