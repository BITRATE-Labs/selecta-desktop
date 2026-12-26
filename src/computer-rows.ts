import type { Song } from "./api";

export type Listed = {
  key: string;
  // The exact file. A linked row has one only after it was copied here.
  id?: string;
  title: string;
  artist: string;
  musical_key: string;
  bpm?: number;
  seconds?: number;
  unavailable?: string;
};
const prefix = "pc:";
export const computerSource = (computer: string) => prefix + computer;
export const isComputer = (id: string) => id.startsWith(prefix);
/** A row's ID names the computer and its row there, never a local file. */
export function computerOrigin(id: string) {
  const cut = id.indexOf(":", prefix.length);
  if (!isComputer(id) || cut < 0) return;
  return { computer: id.slice(prefix.length, cut), key: id.slice(cut + 1) };
}
export function computerSong(computer: string, row: Listed): Song {
  return {
    id: computerSource(computer) + ":" + row.key,
    path: "",
    title: row.title || "Untitled",
    artist: row.artist,
    key: row.musical_key,
    tagged: !!row.bpm,
    marks: { bpm: row.bpm || 120, grid: 0, cue: 0, drop: 0 },
    meta: row.seconds ? { TotalTime: String(row.seconds) } : {},
    remote: true,
    unavailable: row.unavailable || undefined,
  };
}
/** Whether anyone decided about cues here. The desk's rule in track_import.rs:
 * an empty record counts, one that only pins the grid or names doesn't. */
function hasCues({ marks, mine, source }: Song) {
  if (marks.cue || marks.drop || source?.cues.length) return true;
  if (!mine) return false;
  const pins = mine.pinned ?? [];
  return (
    !mine.manual ||
    !pins.length ||
    pins.includes("cue") ||
    pins.includes("drop") ||
    !!mine.cues.length ||
    !!mine.hidden.length ||
    mine.phrases != null ||
    mine.primary_drop != null
  );
}
/** Show this computer's own track where it already has the same file. While
 * connected, ask again for a linked row: the file behind it may have changed. */
export function withLocal(
  rows: Listed[],
  songs: Song[],
  local: ReadonlyMap<string, Song>,
  connected: boolean,
) {
  return songs.map((song, i) => {
    const { id, key } = rows[i];
    const own = id && (id === key || !connected) ? local.get(id) : undefined;
    if (!own || own.unavailable) return song;
    // Without a grid or cues, the other computer may still supply them.
    const grid = own.has_grid || own.marks.grid || !rows[i].bpm;
    return !connected || (grid && hasCues(own)) ? own : song;
  });
}
const mb = (n: number) => (n / 1e6).toFixed(n < 1e7 ? 1 : 0);
export function copyProgress(done: number, total: number) {
  return total
    ? Math.floor((100 * done) / total) +
        "% · " +
        mb(done) +
        " of " +
        mb(total) +
        " MB"
    : "Getting ready…";
}
export const timeLeft = (seconds: number) =>
  Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
