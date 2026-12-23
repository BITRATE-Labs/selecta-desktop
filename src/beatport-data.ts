import type { Song, Library, Side } from "./api";
import type { Playlist } from "./music";
import { compatible, fileNumberAgrees } from "./beatport-matches.ts";

export type SourceTrack = {
  id: string;
  title: string;
  artist: string;
  label: string;
  isrc: string;
  release_date?: string;
  genre?: string;
  key: string;
  bpm: number;
  seconds: number;
};
export type Status =
  "matched" | "linked" | "missing" | "offline" | "separate" | "review";
export type Recording = { id: string; state: Status };
// `listed` and `cached` come only with lists read from Rekordbox's cache.
type SavedSet = {
  key: string;
  name: string;
  items: SourceTrack[];
  listed?: number;
  cached?: number;
};
const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
// Rekordbox's copy of an account playlist can be partial or missing. An
// account copy can leave out unavailable entries or rows past 5,000.
function describe(list: SavedSet): Pick<Playlist, "note" | "warning"> {
  const n = list.items.length;
  if (list.key.startsWith("bp-playlist-"))
    return list.listed == null || list.listed <= n
      ? {}
      : {
          warning:
            n >= 5000
              ? "Only the first 5,000 tracks are kept"
              : `${(list.listed - n).toLocaleString()} unavailable on Beatport`,
        };
  if (!list.key.startsWith("bp-rekordbox-")) return {};
  if (list.cached == null)
    return {
      warning: "Only the playlist name is cached.",
    };
  const d = new Date(list.cached * 1000);
  const note = `From Rekordbox · cached ${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`;
  return list.listed != null && list.listed !== n
    ? {
        note,
        warning: `${n.toLocaleString()} of ${list.listed.toLocaleString()} tracks cached`,
      }
    : { note };
}
export const notCached = (list: Playlist) =>
  list.key.startsWith("bp-rekordbox-") && !list.note;
export type Shelf = {
  pinned: Record<string, string | null>;
  automatic?: Record<
    string,
    {
      edit: string;
      anchor: string;
      reason: string;
      other_edits: boolean;
      offset: number;
      credit?: string;
    }
  >;
  review?: string[];
  unavailable?: string[];
  roots?: string[];
  original_only?: boolean;
  files: Record<string, string>;
  sets: Record<string, SavedSet>;
  folder?: string | null;
};
export type View = {
  tracks: Song[];
  lists: Playlist[];
  byId: Map<string, Song>;
};
// Mirror cache::reconcile when a background sync retires the selected cache row.
export function syncedPlaylist(cached: SavedSet, sets: Shelf["sets"]) {
  if (!cached.key.startsWith("bp-rekordbox-") || sets[cached.key]) return;
  const sameName = (l: SavedSet) =>
    l.name.toLowerCase() === cached.name.toLowerCase();
  const sameSize = (l: SavedSet) =>
    cached.listed === (l.listed ?? l.items.length);
  const exact = sets[cached.key.replace("bp-rekordbox-", "bp-playlist-")];
  if (exact && (sameName(exact) || sameSize(exact))) return exact.key;
  const matches = Object.values(sets).filter(
    (l) => l.key.startsWith("bp-playlist-") && sameName(l) && sameSize(l),
  );
  return matches.length === 1 ? matches[0].key : undefined;
}
export type EntryPoint = {
  deck?: Side;
  syncPlaylists?: boolean;
  track?: string;
  playlist?: string;
  item?: SourceTrack;
};
export function info(song: Song): SourceTrack {
  return {
    id: song.beatport!.id,
    title: song.title,
    artist: song.artist,
    label: song.meta?.Label ?? "",
    isrc: song.meta?.ISRC ?? "",
    key: song.key,
    bpm: song.tagged ? song.marks.bpm : 0,
    seconds: Number(song.meta?.TotalTime) || 0,
  };
}
export const isReady = (s?: Song) => !!s && !s.unavailable;
export const needsReview = (s?: Song) =>
  !!s?.unavailable &&
  ["review", "offline", "separate"].includes(s.beatport?.state ?? "");
export const fileLabel = (s?: Song) =>
  !s
    ? "Find a file"
    : s.unavailable
      ? ((
          {
            offline: "Offline",
            review: "Review",
            separate: "Unlinked",
          } as Record<string, string>
        )[s.beatport?.state ?? ""] ?? "No file")
      : s.beatport?.state === "matched"
        ? "Matched"
        : "Local";
function marker(track: SourceTrack): Song {
  const { id, title, artist, key, bpm, seconds, label, isrc } = track;
  return {
    id: "bp:" + id,
    title,
    artist,
    key,
    beatport: { id, state: "missing" },
    tagged: bpm > 0,
    marks: { grid: 0, cue: 0, drop: 0, bpm: bpm || 120 },
    meta: { Label: label, ISRC: isrc, TotalTime: String(seconds) },
    path: "",
    unavailable: "Download or locate this Beatport track",
  };
}
// Track IDs name catalog entries. Only a file identity can reach a deck.
// A confirmed local choice wins. Never break a tie by scanning order.
// Count occurrences, including repeats. A mixed playlist may have local
// non-Beatport titles which remain visible in the main browser.
export function localBeatportLists(
  lib: Library,
  songs: ReadonlyMap<string, Song>,
) {
  const sources = [
    ["Beatport", lib.beatport?.lists],
    ["My playlists", lib.catalog?.playlists],
    ["Rekordbox", lib.catalog?.linked?.lists],
  ] as const;
  return sources.flatMap(([source, lists]) =>
    (lists ?? []).flatMap((list) => {
      let entries = 0,
        ready = 0;
      for (const occurrence of list.ids) {
        const row = songs.get(occurrence);
        if (!row?.beatport) continue;
        entries++;
        if (isReady(lib.beatport?.byId.get(row.beatport.id))) ready++;
      }
      if (!entries && source !== "Beatport") return [];
      const path = [source, ...list.folder.filter((n) => n !== source)].join(
        " / ",
      );
      const { key, name, note, warning } = list;
      return [{ key, name, path, entries, ready, note, warning }];
    }),
  );
}

export function attachBeatport(lib: Library): Library {
  const shelf = lib.catalog?.beatport;
  const selected = new Map<string, string>();
  const offline = new Set(shelf?.unavailable);
  const review = new Set(shelf?.review);
  for (const [id, choice] of Object.entries(shelf?.automatic ?? {}))
    if (shelf?.pinned[id] === undefined) selected.set(choice.edit, id);
  for (const [id, file] of Object.entries(shelf?.pinned ?? {}))
    if (file) selected.set(file, id);
  const byId = new Map<string, Song>();
  const files = new Map<string, Song[]>();
  const sets = Object.values(shelf?.sets ?? {});
  const refs = new Map<string, SourceTrack[]>();
  for (const list of sets)
    for (const item of list.items) {
      const prior = refs.get(item.id);
      if (prior) prior.push(item);
      else refs.set(item.id, [item]);
    }
  const songs = lib.songs.map((row) => {
    const t = offline.has(row.id)
      ? {
          ...row,
          unavailable: "This file changed or is offline. Check Music folders.",
        }
      : row;
    const key =
      selected.get(t.id) ??
      t.meta?.BeatportID ??
      shelf?.files[t.id] ??
      t.meta?.BeatportTag;
    if (!key || !/^[1-9]\d{0,9}$/.test(key) || t.remote) return t;
    const state = (t.meta?.BeatportState ??
      (t.unavailable
        ? "missing"
        : shelf?.automatic?.[key]?.edit === t.id
          ? "matched"
          : "linked")) as Status;
    const pick =
      shelf?.pinned[key] === undefined ? shelf?.automatic?.[key] : undefined;
    const credit =
      pick?.edit === t.id && pick.anchor !== t.id && pick.reason === "audio"
        ? pick.credit
        : undefined;
    const song = {
      ...t,
      artist: t.artist?.trim() ? t.artist : (credit ?? t.artist),
      beatport: { id: key, state },
    };
    // A native or XML projection already considered all of its source
    // rows together, including conflicting edits and missing drives.
    if (t.meta?.BeatportState && t.meta.BeatportID === key) {
      const current = byId.get(key);
      if (!current || song.id < current.id) byId.set(key, song);
    }
    if (!t.unavailable) {
      const prior = files.get(key);
      if (prior) prior.push(song);
      else files.set(key, [song]);
    }
    return song;
  });
  for (const id of new Set([...files.keys(), ...refs.keys(), ...byId.keys()])) {
    const pin = shelf?.pinned[id];
    const projected = byId.get(id);
    const undecided = pin === undefined && review.has(id);
    const automatic =
      pin === undefined ? shelf?.automatic?.[id]?.edit : undefined;
    const options = files.get(id) ?? [];
    const references = refs.get(id);
    if (
      projected &&
      (projected.unavailable ||
        (!undecided &&
          (projected.id === pin ||
            (pin === undefined &&
              fileNumberAgrees(projected, id) &&
              references?.every((ref) => compatible(projected, ref)) !==
                false))))
    )
      continue;
    const choice = pin ?? automatic;
    const chosen = undecided
      ? undefined
      : choice
        ? options.find(
            (s) =>
              s.id === choice &&
              (pin ||
                (fileNumberAgrees(s, id) &&
                  references?.every((ref) => compatible(s, ref)) !== false)),
          )
        : pin === undefined &&
            options.length === 1 &&
            fileNumberAgrees(options[0], id) &&
            references?.every((ref) => compatible(options[0], ref)) !== false
          ? options[0]
          : undefined;
    if (chosen) {
      byId.set(id, chosen);
      continue;
    }
    const row = marker(references?.[0] ?? info(projected ?? options[0]));
    const state =
      pin === null
        ? "separate"
        : undecided
          ? "review"
          : choice && !options.some((s) => s.id === choice)
            ? "offline"
            : options.length
              ? "review"
              : "missing";
    row.beatport = { id, state };
    if (state === "review") row.unavailable = "Choose a local copy in Beatport";
    if (state === "separate") row.unavailable = "Local copy unlinked";
    if (state === "offline") row.unavailable = "The linked file is offline";
    byId.set(id, row);
    songs.push(row);
  }
  const lists: Playlist[] = sets.map((list) => ({
    key: list.key,
    name: list.name,
    folder: ["Beatport"],
    originIds: list.items.map((row) => row.id),
    ids: list.items.map((row) => byId.get(row.id)!.id),
    ...describe(list),
  }));
  // By name, with playlists Rekordbox has not cached last.
  const order = new Intl.Collator(undefined, { numeric: true }).compare;
  lists.sort(
    (a, b) =>
      +notCached(a) - +notCached(b) ||
      order(a.name, b.name) ||
      order(a.key, b.key),
  );
  return {
    ...lib,
    songs,
    beatport: { tracks: [...byId.values()], lists, byId },
  };
}
