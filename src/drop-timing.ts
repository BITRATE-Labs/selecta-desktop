import type { AutoCue, Song } from "./api";

type DropPair = { start: number; bass: number; beats: number };
// Store offsets in source beats. Playback tempo changes both intervals equally.
export function dropBeats(start: number, bass: number, bpm: number) {
  return Math.round(((bass - start) * bpm * 4) / (60 * 48000)) / 4;
}

export function dropPairs(song: Song, bpm = song.marks?.bpm): DropPair[] {
  if (!(bpm > 0)) return [];
  const pairs = new Map<number, DropPair>();
  const add = (start: number, bass: number) => {
    const beats = dropBeats(start, bass, bpm);
    if (beats > 0 && beats <= 32) pairs.set(start, { start, bass, beats });
  };
  for (const p of song.suggestions ?? [])
    if (p.kind === "drop" && p.bass_at != null) add(p.at, p.bass_at);

  // Only intentional labels count. Never assume two arbitrary memory cues
  // represent a delayed drop.
  const mine = song.mine?.cues ?? [];
  const points = [
    ...(song.source?.cues ?? []).filter(
      (c) =>
        !song.mine?.hidden?.includes(c.key) &&
        (c.slot == null || !mine.some((m) => m.slot === c.slot)),
    ),
    ...mine,
  ]
    .filter((c) => /^(drop|bass)$/i.test(c.name?.trim()))
    .sort((a, b) => a.at - b.at);
  let start: number | undefined;
  for (const p of points) {
    if (p.name.trim().toLowerCase() === "drop") start = p.at;
    else if (start != null) {
      add(start, p.at);
      start = undefined;
    }
  }
  return [...pairs.values()];
}

const storage = "selecta-drop-offsets-v1";
const index = new Map<string, number[]>();
export function timingKey(song: Song) {
  const m = song.marks;
  return [song.id, m.bpm, m.grid, m.bar_offset ?? 0, m.phrase_offset ?? 0].join(
    "/",
  );
}
export function knownDrops() {
  return index;
}
let initialized = false;
export function rememberDrops(song: Song, suggestions: AutoCue[]) {
  if (!initialized) {
    initialized = true;
    try {
      const rows: unknown = JSON.parse(localStorage.getItem(storage) ?? "[]");
      if (Array.isArray(rows))
        for (const row of rows.slice(-2000)) {
          if (
            Array.isArray(row) &&
            typeof row[0] === "string" &&
            Array.isArray(row[1]) &&
            row[1].every(Number.isFinite)
          )
            index.set(row[0], row[1]);
        }
    } catch {
      /* Analysis can rebuild this optional cache. */
    }
  }
  const key = timingKey(song);
  const delays = [
    ...new Set(
      dropPairs({
        ...song,
        mine: undefined,
        source: undefined,
        suggestions,
      }).map((p) => p.beats),
    ),
  ];
  if ((index.get(key) ?? []).join() === delays.join()) return;
  index.delete(key);
  if (delays.length) index.set(key, delays);
  if (index.size > 2000) index.delete(index.keys().next().value!);
  try {
    localStorage.setItem(storage, JSON.stringify([...index]));
  } catch {
    /* Keep the session cache. */
  }
}
