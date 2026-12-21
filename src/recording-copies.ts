import type { Song } from "./api";
import { matchesAudio } from "./audio-filter.ts";
const clean = (v: string) => v.trim().normalize("NFC").toLowerCase();
function recording(song: Song) {
  if (song.privateTrack || song.privateList || !matchesAudio(song, true, "any"))
    return;
  const duration = Number(song.meta?.TotalTime);
  const isrc = song.meta?.ISRC?.replace(/[- ]/g, "").toUpperCase() ?? "";
  const store = song.beatport?.id ?? song.meta?.BeatportID ?? "";
  if (
    !/^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/.test(isrc) &&
    !/^[1-9]\d{0,9}$/.test(store)
  )
    return;
  if (
    !Number.isFinite(duration) ||
    duration <= 0 ||
    !song.artist.trim() ||
    !song.title.trim()
  )
    return;
  return JSON.stringify([
    isrc,
    store,
    clean(song.artist),
    clean(song.title),
    duration,
  ]);
}
function quality(s: Song) {
  if (matchesAudio(s, false, "lossless")) return Infinity;
  const rate = Number.parseFloat(s.meta?.BitRate ?? "");
  return Number.isFinite(rate) ? (rate > 10000 ? rate / 1000 : rate) : 0;
}
// Keep original IDs, cue edits and playlist occurrences intact. Only collapse
// the discovery view, never the actual library or an explicitly chosen file.
export function recordingCopies(songs: Song[]) {
  const rows: Song[] = [],
    others: Song[] = [],
    positions = new Map<string, number>();
  for (const song of songs) {
    const key = recording(song),
      at = key ? positions.get(key) : undefined;
    if (at === undefined) {
      if (key) positions.set(key, rows.length);
      rows.push(song);
    } else if (quality(song) > quality(rows[at])) {
      others.push(rows[at]);
      rows[at] = song;
    } else others.push(song);
  }
  return { rows: others.length ? rows : songs, others };
}
