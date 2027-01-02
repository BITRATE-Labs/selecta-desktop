import type { Review } from "./api";

type Passages = Review["passages"];
type Range = { start: number; end: number };
const hz = 48000;
type Entry = Range & {
  id: string;
  side: number;
  indices: number[];
  spans: Range[];
  bars: number;
  frames: number;
};

// Fader cuts and rests in the music can split a single entrance. Count the
// sound on both sides of a short gap, without counting the gap itself.
export function setEntries(passages: Passages, range: Range) {
  const entries: Entry[] = [];
  const previous = new Map<number, Entry>();
  for (const [i, p] of passages.entries()) {
    const start = Math.max(range.start, p.start);
    const end = Math.min(range.end, p.end);
    if (end <= start) continue;
    const last = previous.get(p.side);
    let row: Entry;
    if (last && last.id === p.id && start - last.end <= 2 * hz) row = last;
    else {
      row = {
        id: p.id,
        side: p.side,
        start,
        end,
        indices: [],
        spans: [],
        bars: 0,
        frames: 0,
      };
      entries.push(row);
      previous.set(p.side, row);
    }
    row.indices.push(i);
    row.spans.push({ start, end });
    row.end = end;
    row.frames += end - start;
    row.bars +=
      p.bars != null && p.bars > 0
        ? (p.bars * (end - start)) / (p.end - p.start)
        : (end - start) / (2 * hz);
  }
  return entries;
}

export function selectedEntries(
  entries: Entry[],
  minimum: number,
  verified?: number[],
) {
  if (verified) {
    const keep = new Set(verified);
    return entries.filter((row) => row.indices.some((i) => keep.has(i)));
  }
  return entries.filter((row) => row.bars + 1e-8 >= minimum);
}

type Credit = { title?: string; artist?: string; masked?: boolean };

/** What a list calls a track. Two copies with one credit read as one track. */
export function trackKey(id: string, track?: Credit) {
  const title = track?.title?.trim();
  const artist = track?.artist?.trim();
  return title && artist && !track?.masked
    ? JSON.stringify([artist.toLowerCase(), title.toLowerCase()])
    : id;
}

/**
 * One row for each track, where it was first played. A short tease before
 * that, which `counts` leaves out, doesn't decide the track's place.
 */
export function onePerTrack<T extends { id: string; start: number }>(
  entries: T[],
  key: (id: string) => string,
  counts: (entry: T) => boolean,
) {
  const rows = new Map<string, T[]>();
  for (const entry of entries) {
    const name = key(entry.id);
    const row = rows.get(name);
    if (row) row.push(entry);
    else rows.set(name, [entry]);
  }
  return [...rows.values()]
    .map((plays) => ({ first: plays.find(counts) ?? plays[0], plays }))
    .sort((a, b) => a.first.start - b.first.start);
}

// Ignore setup and teardown. A suggestion can surface a practice recording
// but cannot mark it as a set or confirm its tracklist.
export function sustainedMix(entries: Entry[]) {
  let start = 0,
    end = 0,
    heard = 0;
  const tracks = new Set<string>();
  const spans = entries
    .filter((row) => row.bars + 1e-8 >= 1)
    .flatMap((row) => row.spans.map((span) => ({ ...span, id: row.id })))
    .sort((a, b) => a.start - b.start);
  for (const row of spans) {
    if (!heard || row.start - end > 30 * hz) {
      start = row.start;
      end = start;
      heard = 0;
      tracks.clear();
    }
    tracks.add(row.id);
    heard += Math.max(0, row.end - Math.max(row.start, end));
    end = Math.max(end, row.end);
    if (
      tracks.size >= 4 &&
      heard >= 12 * 60 * hz &&
      heard >= (end - start) * 0.92
    )
      return true;
  }
  return false;
}
