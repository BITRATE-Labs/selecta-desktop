import type { Song } from "./api";
import type { Source } from "./source-sections";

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
export const computersSource: Source = {
  key: "computers",
  name: "My computers",
};
const prefix = "pc:";
export const computerSource = (computer: string) => prefix + computer;
export const isComputer = (id: string) => id.startsWith(prefix);
/** One playlist of a computer, as a source of the browser. */
export const computerList = (owner: string, key: string) =>
  key === "all" ? owner : owner + "/" + key;
/** Its parts again. No key means every track of that computer. */
export function computerParts(source: string) {
  if (!isComputer(source)) return;
  const [computer, key] = source.slice(prefix.length).split("/");
  return { computer, key };
}
/** A row's ID names the computer and its row there, never a local file. */
export function computerOrigin(id: string) {
  const cut = id.indexOf(":", prefix.length);
  if (!isComputer(id) || cut < 0) return;
  return { computer: id.slice(prefix.length, cut), key: id.slice(cut + 1) };
}
export function computerSong(computer: string, row: Listed): Song {
  return {
    id: computerSource(computer) + ":" + row.key,
    ...(row.id && { fileId: row.id }),
    path: "",
    title: row.title || "Untitled",
    artist: row.artist,
    key: row.musical_key,
    tagged: !!row.bpm,
    marks: { bpm: row.bpm || 120, grid: 0, cue: 0, drop: 0 },
    meta: row.seconds ? { TotalTime: String(row.seconds) } : {},
    remote: true,
    from: computersSource,
    unavailable: row.unavailable || undefined,
  };
}
function hasCueRecord(
  mine: NonNullable<Song["mine"]>,
  written: Record<string, unknown>,
) {
  const pins = mine.pinned ?? [];
  return (
    ((!mine.manual || !pins.length) &&
      !Object.keys(written).some((k) => k !== "track")) ||
    pins.includes("cue") ||
    pins.includes("drop")
  );
}
/** Whether anyone decided about cues here. The desk's rule in track_import.rs:
 * an empty record counts, one that only pins the grid or names doesn't. */
function hasCues({ marks, mine, source, notes }: Song) {
  const written = notes?.when ?? {};
  const other = ({ key }: { key: string }) => !Object.hasOwn(written, key);
  if (marks.cue || marks.drop || source?.cues.some(other)) return true;
  if (!mine) return false;
  return (
    hasCueRecord(mine, written) ||
    mine.cues.some(other) ||
    mine.hidden.some((key) => !Object.hasOwn(written, key)) ||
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
    const here = id ? local.get(id) : undefined;
    // A track marked private here asks before a room hears it.
    if (here && !here.unavailable && (here.privateTrack || here.privateList))
      return here;
    const own = id === key || !connected ? here : undefined;
    if (!own || own.unavailable) return song;
    // Without a grid or cues, the other computer may still supply them.
    const grid = own.has_grid || own.marks.grid || !rows[i].bpm;
    return !connected || (grid && hasCues(own)) ? own : song;
  });
}
export const timeLeft = (seconds: number) =>
  Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
