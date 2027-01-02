import type { Song, Library, Side } from "./api";
import type { Playlist } from "./music";
import {
  compatible,
  fileNumber,
  fileNumberAgrees,
} from "./beatport-matches.ts";
import { beatportSource } from "./source-sections.ts";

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
function describe(
  list: SavedSet,
): Pick<Playlist, "note" | "warning" | "unread"> {
  const n = list.items.length;
  if (list.key.startsWith("bp-playlist-") && !n && list.listed == null)
    return { note: "Not read yet", unread: true };
  if (list.key.startsWith("bp-playlist-"))
    return list.listed == null || list.listed <= n
      ? {}
      : {
          warning:
            n >= 5000
              ? "First 5,000 tracks only"
              : `${(list.listed - n).toLocaleString()} unavailable on Beatport`,
        };
  if (!list.key.startsWith("bp-rekordbox-")) return {};
  if (list.cached == null)
    return {
      warning: "Tracks not cached",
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
/** The account playlist to read before the others when this one is opened. */
export const unreadId = (list?: Playlist) =>
  list && (list.unread || notCached(list))
    ? list.key.replace(/^\D+/, "")
    : undefined;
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
  /** Why a load could not go on without the panel. */
  problem?: string;
  downloads?: boolean;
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
/** Not on this computer. Loading it downloads it first. */
export const downloadable = (song: Song) =>
  "__TAURI_INTERNALS__" in window &&
  !!song.unavailable &&
  song.beatport?.state === "missing";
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
    from: beatportSource,
    unavailable: "No local file",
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
      const { key, name, note, warning, unread } = list;
      return [{ key, name, path, entries, ready, note, warning, unread }];
    }),
  );
}

function chosenFiles(shelf?: Shelf) {
  const selected = new Map<string, string>();
  for (const [id, choice] of Object.entries(shelf?.automatic ?? {}))
    if (shelf?.pinned[id] === undefined) selected.set(choice.edit, id);
  for (const [id, file] of Object.entries(shelf?.pinned ?? {}))
    if (file) selected.set(file, id);
  return selected;
}

function append<T>(map: Map<string, T[]>, id: string, value: T) {
  const rows = map.get(id);
  if (rows) rows.push(value);
  else map.set(id, [value]);
}

type Numbered = Map<string, Map<string, number>>;

// Files with only a number in their name must agree on one local path.
// Prefer the library's own row over a linked row for the same file.
function rememberNumber(
  numbered: Numbered,
  refs: Map<string, SourceTrack[]>,
  song: Song,
  index: number,
) {
  const id = fileNumber(song);
  if (!id || !refs.has(id) || song.remote || song.unavailable) return;
  const path = song.path.replaceAll("/", "\\").toLowerCase();
  const copies = numbered.get(id) ?? new Map<string, number>();
  if (!copies.has(path) || !song.nativeRow) copies.set(path, index);
  numbered.set(id, copies);
}

function trackArtist(t: Song, key: string, shelf?: Shelf) {
  if (t.artist?.trim()) return t.artist;
  const pick =
    shelf?.pinned[key] === undefined ? shelf?.automatic?.[key] : undefined;
  return pick?.edit === t.id && pick.anchor !== t.id && pick.reason === "audio"
    ? (pick.credit ?? t.artist)
    : t.artist;
}

function tagSong(t: Song, key: string, shelf?: Shelf): Song {
  const state = (t.meta?.BeatportState ??
    (t.unavailable
      ? "missing"
      : shelf?.automatic?.[key]?.edit === t.id
        ? "matched"
        : "linked")) as Status;
  return {
    ...t,
    artist: trackArtist(t, key, shelf),
    beatport: { id: key, state },
  };
}

function catalogNumber(
  row: Song,
  selected: Map<string, string>,
  shelf?: Shelf,
) {
  return (
    selected.get(row.id) ??
    row.meta?.BeatportID ??
    shelf?.files[row.id] ??
    row.meta?.BeatportTag
  );
}

function indexSongs(lib: Library, sets: SavedSet[], shelf?: Shelf) {
  const selected = chosenFiles(shelf);
  const offline = new Set(shelf?.unavailable);
  const byId = new Map<string, Song>();
  const files = new Map<string, Song[]>();
  const refs = new Map<string, SourceTrack[]>();
  for (const list of sets)
    for (const item of list.items) append(refs, item.id, item);
  const numbered: Numbered = new Map();
  const songs = lib.songs.map((row, index) => {
    const t = offline.has(row.id)
      ? {
          ...row,
          unavailable:
            "File changed or offline. Reconnect its drive or choose another.",
          // Another DJ or computer had it when it was put in a playlist.
          away: lib.catalog?.playlist_references?.[row.id]?.from,
        }
      : row;
    const key = catalogNumber(t, selected, shelf);
    if (!key || !/^[1-9]\d{0,9}$/.test(key) || t.remote) {
      rememberNumber(numbered, refs, t, index);
      return t;
    }
    const song = tagSong(t, key, shelf);
    // A native or XML projection already considered all of its source
    // rows together, including conflicting edits and missing drives.
    if (t.meta?.BeatportState && t.meta.BeatportID === key) {
      const current = byId.get(key);
      if (!current || song.id < current.id) byId.set(key, song);
    }
    if (!t.unavailable) append(files, key, song);
    return song;
  });
  return { songs, byId, files, refs, numbered };
}

type Index = ReturnType<typeof indexSongs>;

type Choices = {
  id: string;
  pin?: string | null;
  choice?: string;
  projected?: Song;
  options: Song[];
  references?: SourceTrack[];
  undecided: boolean;
};

function agrees(song: Song, { id, references }: Choices) {
  return (
    fileNumberAgrees(song, id) &&
    references?.every((ref) => compatible(song, ref)) !== false
  );
}

function keepProjection(c: Choices) {
  const { projected, pin, undecided } = c;
  if (!projected) return false;
  if (projected.unavailable) return true;
  return (
    !undecided &&
    (projected.id === pin || (pin === undefined && agrees(projected, c)))
  );
}

// Without tags or a binding, the number in the filename counts only if
// there is one path and all the playlist references agree with the file.
function numberedMatch(c: Choices, { numbered, songs }: Index) {
  const { projected, options, choice, pin, undecided, id, references } = c;
  if (
    projected ||
    options.length ||
    choice ||
    pin !== undefined ||
    undecided ||
    !references
  )
    return;
  const copies = numbered.get(id);
  if (copies?.size !== 1) return;
  const [at] = copies.values();
  const file = songs[at];
  if (!file || !references.every((ref) => compatible(file, ref))) return;
  const song = { ...file, beatport: { id, state: "matched" as const } };
  songs[at] = song;
  return song;
}

function chosenMatch(c: Choices) {
  const { options, pin, choice } = c;
  if (c.undecided) return;
  if (choice)
    return options.find((s) => s.id === choice && (pin || agrees(s, c)));
  if (pin === undefined && options.length === 1 && agrees(options[0], c))
    return options[0];
}

function unresolved({
  id,
  references,
  projected,
  options,
  pin,
  undecided,
  choice,
}: Choices) {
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
  return row;
}

function matchReferences(index: Index, shelf?: Shelf) {
  const { songs, byId, files, refs } = index;
  const review = new Set(shelf?.review);
  for (const id of new Set([...files.keys(), ...refs.keys(), ...byId.keys()])) {
    const pin = shelf?.pinned[id];
    const choices = {
      id,
      pin,
      projected: byId.get(id),
      references: refs.get(id),
      undecided: pin === undefined && review.has(id),
      choice:
        pin === undefined ? shelf?.automatic?.[id]?.edit : (pin ?? undefined),
      options: files.get(id) ?? [],
    };
    if (keepProjection(choices)) continue;
    const matched = numberedMatch(choices, index) ?? chosenMatch(choices);
    const row = matched ?? unresolved(choices);
    byId.set(id, row);
    if (!matched) songs.push(row);
  }
}

export function attachBeatport(lib: Library): Library {
  const shelf = lib.catalog?.beatport;
  const sets = Object.values(shelf?.sets ?? {});
  const index = indexSongs(lib, sets, shelf);
  matchReferences(index, shelf);
  const { songs, byId } = index;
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
/** One short line when nothing in the Beatport list has a file yet. */
export function localHint(
  lib: Library,
  {
    linkedFailed,
    ready,
  }: {
    linkedFailed: boolean;
    // Counts of the whole list, once it is complete.
    ready?: Record<"On disk" | "Possible copies" | "Review", number>;
  },
) {
  if (linkedFailed) return "Rekordbox library didn’t open";
  if (!ready || ready["On disk"] || ready["Possible copies"] || ready.Review)
    return;
  let files = 0,
    offline = 0;
  for (const s of lib.songs) {
    // A streaming entry has an address, not a file.
    if (!s.path || s.remote || /^(\/(?!\/)|\w{2,}:)/.test(s.path)) continue;
    files++;
    if (s.unavailable) offline++;
  }
  if (!files) return "No local songs";
  if (offline * 2 > files)
    return offline.toLocaleString() + " songs on a disconnected drive";
  return "None of your " + files.toLocaleString() + " songs match";
}
