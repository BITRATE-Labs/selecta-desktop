import type { Library, Song } from "./library-data";
import type { Shelf, SourceTrack } from "./beatport-data";
import { credits, fileNumberAgrees, title } from "./beatport-matches.ts";
import { cleanupMetadata, creditGaps } from "./metadata-cleanup.ts";

// A store listing is a reference. It says nothing about where this copy came
// from or which local file should play when someone loads a Beatport playlist.
type Entry = Pick<
  SourceTrack,
  "id" | "artist" | "title" | "seconds" | "isrc" | "label" | "release_date"
> & { mix?: string };
export type Listing = {
  id: string;
  via: "ISRC" | "Artist, title and length";
  label?: string;
  date?: string;
};
export const validStoreId = (id: unknown): id is string =>
  typeof id === "string" && /^[1-9]\d{0,9}$/.test(id);

export function parseListing(value: string) {
  const match =
    /^https:\/\/(?:www\.)?beatport\.com\/(?:[a-z]{2}\/)?track\/[^/?#\\\s]+\/([1-9]\d{0,9})\/?(?:[?#][^\s]*)?$/i.exec(
      value.trim(),
    );
  return match?.[1];
}
export function storePage(id: string) {
  if (!validStoreId(id)) throw Error("Choose a Beatport track.");
  return "https://www.beatport.com/track/-/" + id;
}
const isrc = (raw?: string) =>
  raw?.trim().replace(/[- ]/g, "").toUpperCase() ?? "";
const knownCode = (value: string) => /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(value);
const seconds = (value: number) =>
  Number.isFinite(value) && value > 0 ? value : 0;
function details(artist: string, name: string, mix?: string) {
  const by = credits(artist),
    track = title(name, mix);
  if (
    !by ||
    !track ||
    /^(unknown(artist)?|variousartists)$/.test(by) ||
    /^(untitled|unknown(title)?|track\d+)$/.test(track)
  )
    return "";
  return by + "/" + track;
}

function attributes(song: Song) {
  const { artist = song.artist, title: name = song.title } =
    cleanupMetadata(song);
  const gaps = creditGaps({ ...song, title: name, artist });
  const fields = song.meta;
  const source = song.source?.fields;
  return {
    key:
      gaps.title || gaps.artist
        ? ""
        : details(artist, name, fields?.Mix ?? source?.Mix),
    code: isrc(fields?.ISRC || source?.ISRC),
    length: seconds(Number(fields?.TotalTime || source?.TotalTime)),
  };
}
function localCopy(song: Song) {
  return (
    !!song.id &&
    !song.remote &&
    !song.unavailable &&
    !song.friendPlay &&
    !song.away &&
    !song.supplier &&
    !song.roomContribution &&
    !song.privateTrack &&
    !song.privateList &&
    !song.inheritedLock &&
    !/^(?:ref|bp|waiting):/.test(song.id)
  );
}
export function canSuggestListing(song: Song) {
  return (
    localCopy(song) &&
    !song.beatport &&
    !song.meta?.BeatportID &&
    !song.meta?.BeatportTag
  );
}

type Version = {
  key: string;
  code: string;
  shortest: number;
  longest: number;
  label?: string;
  date?: string;
};
function combine(
  previous: Version | null | undefined,
  row: Entry,
): Version | null {
  const key = details(row.artist, row.title, row.mix);
  const code = isrc(row.isrc);
  const length = seconds(row.seconds);
  const label = row.label?.trim().slice(0, 100) || undefined;
  const date = row.release_date?.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
  if (previous === undefined)
    return { key, code, shortest: length, longest: length, label, date };
  if (
    !previous ||
    (previous.key && key && previous.key !== key) ||
    (previous.code && code && previous.code !== code)
  )
    return null;
  const shortest =
    previous.shortest && length
      ? Math.min(previous.shortest, length)
      : previous.shortest || length;
  const longest = Math.max(previous.longest, length);
  if (longest - shortest > 2) return null;
  return {
    key: previous.key || key,
    code: previous.code || code,
    shortest,
    longest,
    label: previous.label === label ? label : undefined,
    date: previous.date === date ? date : undefined,
  };
}

// Index each store ID once. Two playlists can carry different snapshots of
// the same ID. A conflict in any copy rules it out regardless of scan order.
export function listingIndex(entries: Iterable<Entry>, shelf?: Partial<Shelf>) {
  const records = new Map<string, Version | null>();
  const rejected = new Set(shelf?.review);
  for (const row of entries) {
    if (
      !validStoreId(row.id) ||
      rejected.has(row.id) ||
      shelf?.pinned?.[row.id] === null
    )
      continue;
    records.set(row.id, combine(records.get(row.id), row));
  }
  const byDetails = new Map<string, (Version & { id: string })[]>();
  for (const [id, v] of records) {
    if (!v?.key) continue;
    const group = byDetails.get(v.key);
    if (group) group.push({ ...v, id });
    else byDetails.set(v.key, [{ ...v, id }]);
  }
  return (song: Song): Listing[] => {
    if (!byDetails.size || !canSuggestListing(song)) return [];
    const { key, code, length } = attributes(song);
    const exact: Listing[] = [],
      close: Listing[] = [];
    for (const v of byDetails.get(key) ?? []) {
      if (!fileNumberAgrees(song, v.id) || (code && v.code && code !== v.code))
        continue;
      const timed = !!(length && v.longest);
      if (timed && (length - v.shortest > 2 || v.longest - length > 2))
        continue;
      const sameCode = knownCode(code) && code === v.code;
      if (!sameCode && !timed) continue;
      (sameCode ? exact : close).push({
        id: v.id,
        via: sameCode ? "ISRC" : "Artist, title and length",
        label: v.label,
        date: v.date,
      });
    }
    return (exact.length ? exact : close).sort(
      (a, b) => Number(a.id) - Number(b.id),
    );
  };
}
type References = NonNullable<Library["catalog"]>["playlist_references"];
export function* savedListings(
  shelf?: Pick<Shelf, "sets">,
  references?: References,
  songs?: readonly Song[],
) {
  const catalog = new Set<string>();
  for (const set of Object.values(shelf?.sets ?? {})) {
    for (const item of set.items) {
      catalog.add(item.id);
      yield item;
    }
  }
  for (const [ref, t] of Object.entries(references ?? {})) {
    const id = /^ref:beatport:([1-9]\d{0,9})$/.exec(ref)?.[1];
    if (id && t.artist && t.title) {
      catalog.add(id);
      yield {
        id,
        artist: t.artist,
        title: t.title,
        seconds: Number(t.seconds),
        isrc: t.isrc ?? "",
        label: "",
      };
    }
  }
  // A tagged download can be the only copy of a listing on this computer.
  // Prefer store metadata and never propagate an inferred or disputed match.
  for (const song of songs ?? []) {
    const id =
      song.beatport?.id ?? song.meta?.BeatportTag ?? song.meta?.BeatportID;
    if (!validStoreId(id) || catalog.has(id) || !localCopy(song)) continue;
    const state = song.beatport?.state ?? song.meta?.BeatportState;
    if (
      (state && state !== "linked") ||
      !fileNumberAgrees(song, id) ||
      (song.meta?.BeatportID && song.meta.BeatportID !== id)
    )
      continue;
    const fields = song.meta;
    const source = song.source?.fields;
    yield {
      id,
      artist: song.artist,
      title: song.title,
      mix: fields?.Mix ?? source?.Mix,
      seconds: Number(fields?.TotalTime || source?.TotalTime),
      isrc: fields?.ISRC || source?.ISRC || "",
      label: "",
    };
  }
}
