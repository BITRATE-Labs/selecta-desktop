import type { Song } from "./api";
import type { SourceTrack } from "./beatport-data";
import type { Proposal } from "./beatport";

// This index only supplies choices in the open Beatport panel. No file ID,
// cue or playlist entry changes until the DJ confirms the exact scanned file.
export type Suggestion = {
  song: Song;
  reason: "Catalog number" | "Recording code" | "Track details";
  other?: string;
};
function words(s?: string) {
  return (s ?? "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}
export function credits(raw?: string) {
  return [...new Set((raw ?? "").split(/[,;]/).map(words).filter(Boolean))]
    .sort()
    .join(",");
}
export function title(name: string, mix?: string) {
  const text = words(name),
    version = words(mix);
  return (text.endsWith(version) ? text : text + version).replace(
    /originalmix$/,
    "",
  );
}
// Keep automatic matches as strict as the native playlist importer. A
// shared label or part of an artist name cannot identify the recording.
export function compatible(row: Song, ref: SourceTrack) {
  const duration = Number(row.meta?.TotalTime);
  if (!(
    duration > 0 &&
    ref.seconds > 0 &&
    Math.abs(duration - ref.seconds) <= 2
  ))
    return false;
  const name = title(row.title, row.meta?.Mix);
  if (!name || name !== title(ref.title)) return false;
  const localCode = words(row.meta?.ISRC),
    code = words(ref.isrc);
  if (localCode && code && localCode !== code) return false;
  const localArtist = credits(row.artist),
    artist = credits(ref.artist);
  if (localArtist && artist) return localArtist === artist;
  return code.length === 12 && code === localCode;
}
export function reviewWarning(track: SourceTrack, file: Proposal) {
  const differences: string[] = [];
  if (file.tag && file.prefix && file.tag !== file.prefix) {
    differences.push(
      `File #${file.prefix}, tag #${file.tag}, selected #${track.id}`,
    );
  } else if (file.catalog && file.catalog !== track.id) {
    differences.push(`Tagged #${file.catalog}, selected #${track.id}`);
  }
  if (track.isrc && file.isrc && words(file.isrc) !== words(track.isrc))
    differences.push("ISRC differs");
  if (
    track.artist &&
    file.artist &&
    credits(track.artist) !== credits(file.artist)
  )
    differences.push("Artist differs");
  const seconds = Number(file.duration);
  if (seconds > 0 && track.seconds > 0 && Math.abs(seconds - track.seconds) > 2)
    differences.push("Length differs");
  if (track.title && file.title && title(file.title) !== title(track.title))
    differences.push("Title or mix differs");
  return differences.join(" · ");
}
function numbers(song: Song) {
  const file = song.path.split(/[\\/]/).pop() ?? "";
  const prefix = /^(?:\[([1-9]\d{4,9})\]|([1-9]\d{4,9})(?:_| - |-))/.exec(file);
  const tag = song.meta?.BeatportTag;
  const number = prefix?.[1] || prefix?.[2];
  return { tag, number };
}
export const fileNumber = (song: Song) => numbers(song).number;
export function fileNumberAgrees(song: Song, id: string) {
  const { tag, number } = numbers(song);
  return (!tag || tag === id) && (!number || number === id);
}
// Rekordbox shows an untagged file under its file name: "Artist - Title" or
// "1234567_Title". Read those parts only to suggest a copy.
function described(song: Song) {
  if (song.artist) return song;
  const { number } = numbers(song);
  const name = number
    ? song.title.replace(new RegExp("^\\[?" + number + "[\\]_ -]+"), "")
    : song.title;
  const cut = name.indexOf(" - ");
  return cut < 0
    ? { ...song, title: name }
    : { ...song, artist: name.slice(0, cut), title: name.slice(cut + 3) };
}
// "Ann & Bo", "Ann, Bo" and "Ann" can credit one recording. One whole name
// has to be the same.
function shareArtist(a?: string, b?: string) {
  const names = (s?: string) =>
    (s ?? "")
      .split(/[,;&+/]| (?:feat|ft|featuring|vs|x|and)\.? /i)
      .map(words)
      .filter(Boolean);
  const other = new Set(names(b));
  return names(a).some((n) => other.has(n));
}
function catalog(song: Song) {
  const { tag, number } = numbers(song);
  if (tag && number && tag !== number) return undefined;
  return tag || number;
}
function index(songs: Song[], key: (song: Song) => string | undefined) {
  const by = new Map<string, Song[]>();
  for (const song of songs) {
    const k = key(song);
    if (!k) continue;
    const entries = by.get(k);
    if (entries) entries.push(song);
    else by.set(k, [song]);
  }
  return by;
}

export function localOptions(
  songs: Song[],
  pinned: Record<string, string | null> = {},
) {
  // A title is a weak signal, especially for remixes. Require an artist and
  // the duration as well. Keep version words and don't equate two artist names
  // just because one is part of the other.
  const eligible = songs.filter((s) => s.path && !s.unavailable && !s.remote);
  const byNumber = index(eligible, catalog);
  const byCode = index(eligible, (s) => words(s.meta?.ISRC));
  const byName = index(eligible, (s) => title(described(s).title, s.meta?.Mix));
  const held = new Map(
    Object.entries(pinned).map(([number, edit]) => [edit, number]),
  );
  return (track: SourceTrack, current?: string) => {
    const seen = new Set<string>();
    const options: Suggestion[] = [];
    function add(song: Song, reason: Suggestion["reason"]) {
      if (song.id === current) return;
      const owner =
        held.get(song.id) ??
        (song.meta?.BeatportState ? song.meta.BeatportID : undefined);
      if (owner && owner !== track.id) return;
      const path = song.path.replaceAll("/", "\\").toLowerCase();
      if (seen.has(path)) return;
      const number = catalog(song);
      seen.add(path);
      options.push({
        song,
        reason,
        other: number !== track.id ? number : undefined,
      });
    }
    for (const row of byNumber.get(track.id) ?? []) add(row, "Catalog number");
    if (track.seconds > 0) {
      const close = (s: Song) => {
        const duration = Number(s.meta?.TotalTime);
        return duration > 0 && Math.abs(duration - track.seconds) <= 2;
      };
      const code = words(track.isrc);
      if (code.length === 12) {
        for (const row of byCode.get(code) ?? [])
          if (close(row)) add(row, "Recording code");
      }
      if (track.artist) {
        for (const row of byName.get(title(track.title)) ?? []) {
          const other = words(row.meta?.ISRC);
          if (code && other && other !== code) continue;
          if (shareArtist(described(row).artist, track.artist) && close(row))
            add(row, "Track details");
        }
      }
    }
    return options;
  };
}
