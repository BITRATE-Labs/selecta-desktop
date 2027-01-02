import type { Library, Song } from "./api";
import {
  beatportSource,
  folderSource,
  type Source,
} from "./source-sections.ts";
import { computersSource, isComputer } from "./computer-rows.ts";
import { providerReference } from "./deck-drop.ts";

export type Cue = {
  origin?: string;
  key: string;
  name: string;
  at: number;
  end?: number | null;
  slot?: number | null;
  /** A pad can also be a memory cue. Cues without a pad always count. */
  memory?: boolean;
  kind: string;
  /** The look an imported cue arrived with. The DJ's own choice wins. */
  art?: import("./cue-art").CueArt;
};
export type SourceFolder = {
  key: string;
  name: string;
  depth: number;
  at: number;
};
export type Playlist = {
  originIds?: string[];
  overlay?: import("./playlist-additions").Overlay;
  key: string;
  name: string;
  folder: string[];
  ids: string[];
  /** One key per occurrence of a track in this playlist. */
  rows?: string[];
  group?: string;
  from?: string;
  notes?: Record<string, string>;
  // Beatport lists read from Rekordbox's cache: where they came from, and
  // why rows may be missing.
  note?: string;
  warning?: string;
  // An account playlist whose tracks were not read yet.
  unread?: boolean;
};
export function playlistName(
  lists: readonly Pick<Playlist, "name">[] = [],
  now = new Date(),
) {
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return freeName(local.toISOString().slice(0, 19), lists);
}
export function freeName(
  wanted: string,
  lists: readonly Pick<Playlist, "name">[],
) {
  const names = new Set(lists.map((l) => l.name.toLowerCase()));
  let name = wanted;
  for (let n = 2; names.has(name.toLowerCase()); n++)
    name = wanted + " (" + n + ")";
  return name;
}

export type Fields = Record<string, string>;
export type Imported = {
  /** Original Rekordbox on-beat positions, before any local alignment. */
  cue_grid?: import("./linked-cues").CueTiming;
  /** Loaded deck only. Original memory cue frame to its matching phrase. */
  memoryBeats?: ReadonlyMap<number, number>;
  fields: Fields;
  cues: Cue[];
  tempos: Fields[];
  markers: Fields[];
  issue: string;
};
export type Edits = {
  selecta_grid?: boolean;
  source_grid?: { bpm: number; grid: number; has_grid: boolean };
  follows_linked?: string[];
  linked_grid?: { bpm: number; grid: number; length: number };
  phrase_anchor?: number | null;
  primary_drop?: number | null;
  phrases?: import("./api").PhraseOverride[];
  styles?: Record<string, import("./cue-art").CueArt>;
  manual: boolean;
  pinned: string[];
  cues: Cue[];
  hidden: string[];
};
export type Note = { text?: string; hover?: boolean; cue?: Cue };
export type Notes = {
  when?: Record<string, unknown>;
  track?: string;
  on?: Record<string, Note>;
  places?: Cue[];
};
export type LinkedLibrary = {
  rowNotes?: Record<string, Record<string, string>>;
  native?: boolean;
  file: string;
  stamp: string;
  items: Record<string, Imported>;
  lists: Playlist[];
  outline?: SourceFolder[];
  missing: number;
  skipped_refs: number;
};
export const providerNames = {
  serato: "Serato",
  virtualdj: "VirtualDJ",
  traktor: "Traktor Pro",
  engine: "Engine DJ",
  usb: "Rekordbox USB",
  mixxx: "Mixxx",
  djay: "djay Pro",
  itunes: "Apple Music / iTunes",
  musicbee: "MusicBee",
  mediamonkey: "MediaMonkey",
} as const;
export type Provider = keyof typeof providerNames;
export const providers = Object.keys(providerNames) as Provider[];
export function links(catalog: Catalog | undefined) {
  const out: { key: "xml" | Provider; link: LinkedLibrary }[] = [];
  if (catalog?.linked) out.push({ key: "xml", link: catalog.linked });
  for (const key of providers) {
    const source = catalog?.collections?.[key];
    if (source) out.push({ key, link: source.link });
  }
  return out;
}
export const linkSource = (key: "xml" | Provider): Source => ({
  key,
  name: key === "xml" ? "Rekordbox" : providerNames[key],
});
export type Catalog = {
  track_tags?: import("./track-tags").TagLibrary;
  folders?: { key: string; name: string }[];
  shelf?: Record<
    string,
    {
      name?: string;
      from?: string;
      folder?: boolean;
      gone?: boolean;
      rows?: { key: string; note?: string }[];
    }
  >;
  additions?: import("./playlist-additions").Additions[];
  beatport?: import("./beatport").Shelf;
  playlist_references?: Record<
    string,
    {
      title?: string;
      artist?: string;
      key?: string;
      bpm?: string;
      seconds?: string;
      isrc?: string;
      from?: string;
    }
  >;
  private_lists?: string[];
  selecta_links?: Record<string, import("./selecta-data").Link>;
  selecta_files?: Record<string, string>;
  selecta_vault?: string[];
  private_tracks?: string[];
  lock_sources?: Record<string, keyof typeof lockLabels>;
  /** Later versions of private files, and linked rows that hold one. */
  private_from?: Record<string, string>;
  /** Private playlists with a row whose file nobody knows. */
  unread_lists?: string[];
  previews_off?: boolean;
  source_paused?: boolean;
  native_ids?: Record<string, { id: string; stamp: string }>;
  replaced?: Record<string, string>;
  linked?: LinkedLibrary | null;
  collections?: Partial<
    Record<
      Provider,
      {
        link: LinkedLibrary;
        ids: Record<string, { id: string; stamp: string }>;
        volume?: string | null;
      }
    >
  >;
  local: Record<string, Edits>;
  notes?: Record<string, Notes>;
  playlists: Playlist[];
  jumps: number[];
  jumps2?: number[];
};
export type Progress = {
  provider?: Provider;
  active: boolean;
  folder: boolean;
  completed: number;
  total: number;
  cancel: boolean;
};

type Sources = ReturnType<typeof links>;

function withShelf(lib: Library, sources: Sources): Library {
  const shelf = lib.catalog?.shelf;
  if (!lib.catalog || !shelf) return lib;
  const groups: NonNullable<Catalog["folders"]> = [];
  const notes = new Map<string, Record<string, string>>();
  const providers = new Map(
    sources.map(
      ({ key, link }) => [key === "xml" ? "rekordbox" : key, link] as const,
    ),
  );
  for (const [key, item] of Object.entries(shelf)) {
    if (item.gone) continue;
    if (item.folder && item.name) groups.push({ key, name: item.name });
    const rows = item.rows?.filter((r) => r.note);
    if (!rows?.length) continue;
    const text = Object.fromEntries(rows.map((r) => [r.key, r.note!]));
    const at = key.indexOf(":");
    if (at < 0) notes.set(key, text);
    else {
      const link = providers.get(key.slice(0, at) as Provider | "rekordbox");
      if (link) (link.rowNotes ??= {})[key.slice(at + 1)] = text;
    }
  }
  groups.sort((a, b) => a.name.localeCompare(b.name));
  return {
    ...lib,
    catalog: {
      ...lib.catalog,
      folders: groups,
      playlists: lib.catalog.playlists.map((l) => ({
        ...l,
        from: shelf[l.key]?.from,
        notes: notes.get(l.key),
      })),
    },
  };
}

export function playCount(value?: string) {
  const count = Number(value);
  return Number.isSafeInteger(count) && count > 0 ? count : 0;
}

function importedTracks(sources: Sources) {
  const raw: Record<string, Imported> = {};
  const from: Record<string, Source> = {};
  for (const { key, link } of sources) {
    const source = linkSource(key);
    for (const [id, item] of Object.entries(link.items)) {
      const earlier = raw[id];
      const cues = item.cues.map((c) => ({
        ...c,
        origin: source.name,
      }));
      from[id] ??= source;
      raw[id] = earlier
        ? {
            ...earlier,
            cues: [...earlier.cues, ...cues],
            fields: {
              ...earlier.fields,
              PlayCount: String(
                playCount(earlier.fields.PlayCount) +
                  playCount(item.fields.PlayCount),
              ),
            },
          }
        : { ...item, cues };
    }
  }
  return { raw, from };
}

type Reference = NonNullable<Catalog["playlist_references"]>[string];
function providerRow(id: string, label?: Reference): Song | undefined {
  const provider = providerReference(id);
  if (!provider) return;
  const number = id.split(":")[2];
  return {
    id,
    path: "",
    title: label?.title || provider + " #" + number,
    artist: label?.artist || provider,
    key: label?.key || "",
    tagged: !!Number(label?.bpm),
    marks: { bpm: Number(label?.bpm) || 120, grid: 0, cue: 0, drop: 0 },
    meta: {
      [provider + "ID"]: number,
      ...(label?.isrc ? { ISRC: label.isrc } : {}),
      ...(label?.seconds ? { TotalTime: label.seconds } : {}),
    },
    unavailable: provider + " link · No local audio",
  };
}

function referenceRow(id: string, label?: Reference): Song | undefined {
  // It waits for another DJ or computer, or its file is lost.
  if (
    label &&
    (isComputer(id) || /^(?:[0-9a-f]{64}|waiting:[0-9a-f]{16})$/.test(id))
  ) {
    return {
      id,
      path: "",
      title: label.title || "Missing recording",
      artist: label.artist || "",
      key: label.key || "",
      tagged: !!Number(label.bpm),
      marks: { bpm: Number(label.bpm) || 120, grid: 0, cue: 0, drop: 0 },
      meta: {
        ...(label.seconds ? { TotalTime: label.seconds } : {}),
        ...(label.isrc ? { ISRC: label.isrc } : {}),
      },
      unavailable: "No local audio",
      away: label.from || undefined,
      ...(Object.keys(label).some((k) => k.startsWith("submitted:mine-")) && {
        roomContribution: true,
        unavailable: "Waiting for a shared copy",
      }),
    };
  }
  return providerRow(id, label);
}

function playlistSongs(lib: Library) {
  const songs: Song[] = [...lib.songs];
  // References are playlist rows only. Never turn one into a local audio ID.
  const displayed = new Set(songs.map((s) => s.id));
  const labels = lib.catalog?.playlist_references;
  for (const list of lib.catalog?.playlists ?? []) {
    for (const id of list.ids) {
      if (displayed.has(id)) continue;
      const row = referenceRow(id, labels?.[id]);
      if (!row) continue;
      displayed.add(id);
      songs.push(row);
    }
  }
  return songs;
}

const lockLabels = {
  track: "Marked private in the track menu",
  copy: "Same audio as a private track",
  earlier_version: "An earlier version was private",
  private_import: "Imported with private tracks enabled",
  music_folder: "New tracks in this folder were set to private",
  beatport: "Added privately from Beatport",
  transfer: "Copied from a private track on another computer",
  download: "Saved as a private download",
  profile: "Kept private from another profile",
  unverified: "Couldn’t rule out a copy of a private track",
  unknown: "File lock · Reason not recorded",
};

export function privateTracks(catalog: Catalog | undefined, sources: Sources) {
  const locked = new Set(catalog?.private_lists);
  const privateMarks = new Set(catalog?.private_tracks);
  // Covered by an earlier version, or kept from its private playlist.
  const covered = new Set(Object.keys(catalog?.private_from ?? {}));
  const lists = new Map<string, string>();
  const membership = new Map<string, string>();
  for (const list of [
    ...(catalog?.playlists ?? []),
    ...sources.flatMap(({ link }) => link.lists),
  ]) {
    if (!locked.has(list.key)) continue;
    lists.set(list.key, list.name);
    for (const id of list.ids) membership.set(id, list.key);
  }
  for (const list of catalog?.additions ?? []) {
    if (locked.has(list.key))
      for (const row of list.rows) membership.set(row.id, list.key);
  }
  // An identical recording elsewhere can be covered without being a member.
  // Unlike a member, that version can be explicitly unlocked on its own.
  const protectedByList = (id: string) => {
    const source = catalog?.private_from?.[id];
    return (
      membership.has(id) ||
      (!!source && (locked.has(source) || membership.has(source)))
    );
  };
  const reason = (id: string, privateList: boolean) => {
    const file = privateMarks.has(id);
    if (!file && !privateList && !covered.has(id)) return;
    const how = catalog?.lock_sources?.[id];
    const explanation =
      file && how && Object.hasOwn(lockLabels, how)
        ? lockLabels[how]
        : lockLabels.unknown;
    if (!privateList)
      return file ? explanation : "Inherited from a private file";
    const source = catalog?.private_from?.[id] ?? "";
    const name = lists.get(
      membership.get(id) ?? membership.get(source) ?? source,
    );
    const list = name
      ? "Private playlist · " + name
      : "Protected by a private playlist";
    return file ? explanation + " · " + list : list;
  };
  return {
    privateMarks,
    covered,
    privateFromList: new Set(membership.keys()),
    protectedByList,
    reason,
  };
}

function addMissingImports(songs: Song[], raw: Record<string, Imported>) {
  for (const [id, imported] of Object.entries(raw)) {
    if (!imported.issue) continue;
    const fields = imported.fields;
    songs.push({
      id,
      path: fields.Location ?? "",
      title: fields.Name || "Unavailable track",
      artist: fields.Artist ?? "",
      key: fields.Tonality ?? "",
      tagged: !!Number(fields.AverageBpm),
      marks: {
        bpm: Number(fields.AverageBpm) || 120,
        grid: 0,
        cue: 0,
        drop: 0,
      },
      unavailable: imported.issue,
    });
  }
}

export function decorate(lib: Library): Library {
  const sources = links(lib.catalog);
  lib = withShelf(lib, sources);
  const { raw, from } = importedTracks(sources);
  const songs = playlistSongs(lib);
  const { privateMarks, covered, privateFromList, protectedByList, reason } =
    privateTracks(lib.catalog, sources);
  const vault = new Set(lib.catalog?.selecta_vault);
  addMissingImports(songs, raw);
  const demos = new Set([lib.demos, lib.practice].flat());
  const whence = (s: Song) =>
    s.id.startsWith("ref:beatport:")
      ? beatportSource
      : isComputer(s.away ?? "")
        ? computersSource
        : s.path && !demos.has(s.id)
          ? folderSource
          : undefined;
  return {
    ...lib,
    songs: songs.map((s) => {
      const source = raw[s.id],
        meta = { ...s.meta, ...source?.fields };
      const privateList = protectedByList(s.id);
      return {
        ...s,
        vaulted: vault.has(s.id),
        vaultFile: vault.has(s.id)
          ? lib.catalog?.selecta_files?.[s.id]
          : undefined,
        privateTrack:
          privateMarks.has(s.id) || (covered.has(s.id) && !privateList),
        privateList,
        lockReason: reason(s.id, privateList),
        inheritedLock:
          covered.has(s.id) &&
          !privateMarks.has(s.id) &&
          !privateFromList.has(s.id),
        meta,
        mine: lib.catalog?.local[s.id],
        notes: lib.catalog?.notes?.[s.id],
        source,
        from: from[s.id] ?? whence(s),
        localPlays: lib.totals?.[s.id] ?? 0,
        sourcePlays: playCount(meta.PlayCount),
      };
    }),
  };
}
// Only a change to play counts can reuse row positions and recording matches.
// Share an opaque key, so a long session never retains earlier song arrays.
const editions = new WeakMap<Song[], object>();
export function songLayout(songs: Song[], like?: Song[]): object {
  let key = editions.get(songs);
  if (!key) editions.set(songs, (key = like ? songLayout(like) : {}));
  return key;
}

// The folder tree, the matches between files and what friends may have need no
// other look when only these change.
const lightFields = new Set<PropertyKey>([
  "marks",
  "tagged",
  "has_grid",
  "key",
  "energy",
  "mine",
  "notes",
  "localPlays",
  "tags",
  "tagGroups",
]);
const lightMeta = new Set<PropertyKey>([
  "GridAnalysis",
  "KeyAnalysis",
  "Loudness",
]);
const lightCatalog = new Set<PropertyKey>(["local", "notes", "track_tags"]);
function sameBut<T extends object>(
  a: T,
  b: T,
  light: ReadonlySet<PropertyKey>,
): boolean {
  const same = (key: PropertyKey) =>
    light.has(key) ||
    a[key as keyof T] === b[key as keyof T] ||
    // The shown credit is made again with its row.
    ((key === "meta" || typeof key === "symbol") &&
      sameBut(a[key as keyof T] ?? {}, b[key as keyof T] ?? {}, lightMeta));
  return Reflect.ownKeys({ ...a, ...b }).every(same);
}
/** Rows that another step put together again can still be the same files. */
export function keepLayout(old: Song[], next: Song[]) {
  if (
    old !== next &&
    old.length === next.length &&
    next.every((s, i) => s === old[i] || sameBut(old[i], s, lightFields))
  )
    editions.set(next, songLayout(old));
}
export const sameLists = (a: Catalog, b: Catalog) =>
  a === b || sameBut(a, b, lightCatalog);

export function reconcilePlays(lib: Library, recent: [string, number][]) {
  // The recent window overlaps older snapshots. A newer play on one
  // deck must not roll another deck's running total backwards.
  let map: Map<string, number> | undefined;
  for (const [id, n] of recent) {
    if (n > (map?.get(id) ?? lib.totals?.[id] ?? 0))
      (map ??= new Map()).set(id, n);
  }
  if (!map) return lib;
  const songs = lib.songs.map((s) =>
    map.has(s.id) ? { ...s, localPlays: map.get(s.id) } : s,
  );
  songLayout(songs, lib.songs);
  return {
    ...lib,
    totals: { ...lib.totals, ...Object.fromEntries(map) },
    songs,
  };
}
export const djPlays = (s: Song) =>
  s.recordingPlays ?? (s.localPlays ?? 0) + (s.sourcePlays ?? 0);
