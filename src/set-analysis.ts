import type { Review } from "./api";

type Range = { start: number; end: number };
type Play = Range & { id: string };
type Double = Range & { a: string; b: string };
const hz = 48000;

// Preserve the original passage order and indices used for tracklist export.
function audible(passages: Review["passages"], range: Range): Play[] {
  return passages
    .map(({ id, start, end }) => ({
      id,
      start: Math.max(start, range.start),
      end: Math.min(end, range.end),
    }))
    .filter((p) => p.end > p.start)
    .sort((a, b) => a.start - b.start);
}

function sectionsOf(
  passages: Review["passages"],
  full: Range,
  gapSeconds: number,
) {
  const sections: Range[] = [];
  const gap = Math.max(1, Math.round(gapSeconds * hz));
  for (const { start, end } of audible(passages, full)) {
    const last = sections.at(-1);
    if (!last || start - last.end >= gap) sections.push({ start, end });
    else last.end = Math.max(last.end, end);
  }
  return sections;
}

// Explicit fallback for older sessions without a Performance timestamp.
export function mainSet(passages: Review["passages"], frames: number): Range {
  const full = { start: 0, end: frames };
  const sections = sectionsOf(passages, full, 60);
  return sections.reduce(
    (best, s) => (s.end - s.start > best.end - best.start ? s : best),
    sections[0] ?? full,
  );
}

export function suggestRange(
  passages: Review["passages"],
  frames: number,
  gapSeconds: number,
  edgeSeconds: number,
  start = 0,
): Range {
  const full = { start, end: frames };
  const sections = sectionsOf(passages, full, gapSeconds);
  if (!sections.length) return full;
  // Keep all interior breaks. If every section is short, avoid guessing.
  const substantial = sections.filter(
    (s) => s.end - s.start > Math.round(edgeSeconds * hz),
  );
  const keep = substantial.length ? substantial : sections;
  return { start: keep[0].start, end: keep[keep.length - 1].end };
}

export function detectDoubles(
  passages: Review["passages"],
  range: Range,
  minSeconds: number,
): Double[] {
  // A song may be playing on multiple decks. Union those intervals before
  // measuring overlaps so the same pair is counted only once.
  const songs: Play[] = [];
  const latest = new Map<string, Play>();
  for (const p of audible(passages, range)) {
    const prev = latest.get(p.id);
    if (prev && p.start <= prev.end) prev.end = Math.max(prev.end, p.end);
    else {
      latest.set(p.id, p);
      songs.push(p);
    }
  }
  const minimum = Math.max(1, Math.round(minSeconds * hz));
  const doubles: Double[] = [];
  let active: Play[] = [];
  for (const song of songs) {
    active = active.filter((other) => other.end > song.start);
    for (const other of active) {
      const end = Math.min(other.end, song.end);
      if (end - song.start >= minimum)
        doubles.push({ a: other.id, b: song.id, start: song.start, end });
    }
    active.push(song);
  }
  return doubles;
}
