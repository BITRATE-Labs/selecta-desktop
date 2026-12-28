import {
  browserTracks,
  localStorage,
  watchTrackStorage,
} from "./window-storage.ts";
import type { PhraseMarker, Song } from "./api";

export function isDrop(p: PhraseMarker) {
  return p.kind === "drop" && p.origin !== "estimated";
}

type DropPair = { start: number; bass: number; beats: number };
// Store offsets in source beats. Playback tempo changes both intervals equally.
export function dropBeats(start: number, bass: number, bpm: number) {
  return Math.round(((bass - start) * bpm * 4) / (60 * 48000)) / 4;
}

export function dropPairs(song: Song, bpm = song.marks?.bpm): DropPair[] {
  if (!(bpm > 0)) return [];
  const pairs: DropPair[] = [];
  for (const p of song.phrases ?? []) {
    if (!isDrop(p) || p.bass_at == null) continue;
    const beats = dropBeats(p.at, p.bass_at, bpm);
    if (beats > 0 && beats <= 32)
      pairs.push({ start: p.at, bass: p.bass_at, beats });
  }
  return pairs;
}

export type DropOffset = { beats: number; start?: number };
const storage = "selecta-drop-offsets-v3";
const index = new Map<string, DropOffset[]>();
export function timingKey(song: Song) {
  const m = song.marks;
  return [JSON.stringify(song.id), m.bpm, m.grid].join("/");
}
export function knownDrops() {
  initialize();
  return index;
}
let initialized = false;
let saved: string | undefined;
function readOffsets(raw: string) {
  const rows: unknown = JSON.parse(raw);
  if (!Array.isArray(rows)) return;
  index.clear();
  for (const row of rows.slice(-2000)) {
    if (
      !Array.isArray(row) ||
      typeof row[0] !== "string" ||
      !Array.isArray(row[1])
    )
      continue;
    // v2 only kept the beat delay. Never invent the drop's position.
    const offsets = row[1].map((p) =>
      typeof p === "number" ? { beats: p } : p,
    );
    if (
      offsets.every(
        (p) =>
          Number.isFinite(p?.beats) &&
          p.beats > 0 &&
          p.beats <= 32 &&
          (p.start === undefined ||
            (Number.isSafeInteger(p.start) && p.start >= 0)),
      )
    )
      // 0.8.0 ended each key with two phrase offsets.
      index.set(row[0].replace(/\/\d\/\d$/, ""), offsets);
  }
}
function refresh() {
  try {
    const raw =
      localStorage.getItem(storage) ??
      localStorage.getItem("selecta-drop-offsets-v2") ??
      "[]";
    if (raw !== saved) {
      readOffsets(raw);
      saved = raw;
    }
  } catch {
    /* Analysis can rebuild this optional cache. */
  }
}
function initialize() {
  if (initialized) return;
  initialized = true;
  try {
    localStorage.removeItem("selecta-drop-offsets-v1");
  } catch {
    /* Read-only storage may still supply the cache. */
  }
  refresh();
}
watchTrackStorage(storage, () => {
  if (initialized) refresh();
});
export function rememberDrops(song: Song, phrases: PhraseMarker[]) {
  if (song.remote || song.phraseReadOnly || "roomGrid" in song) return;
  if (initialized && browserTracks) refresh();
  else initialize();
  const key = timingKey(song);
  const delays = dropPairs({ ...song, phrases }).map(({ start, beats }) => ({
    start,
    beats,
  }));
  // A correction also supersedes cached offsets for previous grids.
  const prefix = JSON.stringify(song.id) + "/";
  let removed = false;
  for (const old of index.keys())
    if (old !== key && old.startsWith(prefix)) {
      index.delete(old);
      removed = true;
    }
  if (
    !removed &&
    JSON.stringify(index.get(key) ?? []) === JSON.stringify(delays)
  )
    return;
  index.delete(key);
  if (delays.length) index.set(key, delays);
  if (index.size > 2000) index.delete(index.keys().next().value!);
  try {
    const raw = JSON.stringify([...index]);
    localStorage.setItem(storage, raw);
    saved = raw;
    localStorage.removeItem("selecta-drop-offsets-v2");
  } catch {
    /* Keep the session cache. */
  }
}
