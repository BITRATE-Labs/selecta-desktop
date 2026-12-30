import type { Library, Song } from "../library-data";
import type { Playlist } from "../music";
import type { Taste } from "./sets";
import { displayKey } from "../music.ts";
import { creditOf } from "../display-credits.ts";
import { shownTitle } from "../track-columns.ts";
import { providerReference } from "../deck-drop.ts";
import { genres, styleKey } from "../track-tags.ts";
import {
  count,
  items,
  label,
  normalize,
  numberIn,
  oneOf,
  only,
  requireThat,
  word,
  type Args,
} from "./input.ts";

// Short handles are local to this turn. A guessed ID, path or stale result
// cannot target a recording, even when two copies have the same credit.
class Handles {
  private ids: string[] = [];
  private handles = new Map<string, string>();
  prefix: string;
  constructor(prefix: string) {
    this.prefix = prefix;
  }
  show(id: string) {
    let handle = this.handles.get(id);
    if (!handle) {
      handle = this.prefix + this.ids.push(id);
      this.handles.set(id, handle);
    }
    return handle;
  }
  read(ref: unknown) {
    if (typeof ref !== "string" || !ref.startsWith(this.prefix)) return;
    const id = this.ids[Number(ref.slice(1)) - 1];
    if (id && this.handles.get(id) === ref) return id;
  }
}
export const playable = (s: Song) =>
  !!s.path &&
  !s.unavailable &&
  !s.vaultEntry &&
  !providerReference(s.id) &&
  !s.remote &&
  s.away == null;

export type Source = {
  lib: Library;
  rows: Map<string, Song>;
  lists: Map<string, Playlist>;
};
export function visible({ lib, rows, lists }: Source) {
  const catalog = lib.catalog;
  const locked = new Set(catalog?.private_tracks);
  const hidden = new Set(catalog?.private_lists);
  // Vault and catalog results can refer to the same recording through
  // different handles. A locked local occurrence must cover both.
  for (const song of rows.values()) {
    if (
      song.privateTrack ||
      song.inheritedLock ||
      song.lockReason ||
      song.privateList
    ) {
      locked.add(song.id);
      if (song.fileId) locked.add(song.fileId);
    }
  }
  for (const key of hidden)
    for (const id of lists.get(key)?.ids ?? []) locked.add(id);
  for (const [alias, binding] of Object.entries(catalog?.native_ids ?? {}))
    if (
      locked.has(alias) ||
      catalog?.private_from?.[alias] ||
      catalog?.lock_sources?.[alias]
    )
      locked.add(binding.id);
  const permitted = (id: string) =>
    !locked.has(id) &&
    !catalog?.private_from?.[id] &&
    !catalog?.lock_sources?.[id];
  function track(id: string | undefined) {
    if (!id || !permitted(id)) return;
    const exact = catalog?.native_ids?.[id]?.id;
    if (exact && !permitted(exact)) return;
    const s = (exact && rows.get(exact)) || rows.get(id);
    if (
      !s ||
      s.privateTrack ||
      s.inheritedLock ||
      s.lockReason ||
      s.privateList ||
      s.friendPlay ||
      s.remote ||
      s.away != null ||
      s.room_row ||
      s.roomContribution ||
      s.supplier ||
      !permitted(s.id) ||
      !permitted(s.fileId ?? s.id)
    )
      return;
    return s;
  }
  const publicLists = [...lists.values()].filter(
    (l) => !hidden.has(l.key) && !catalog?.shelf?.[l.key]?.gone,
  );
  return {
    track,
    permitted,
    lists: publicLists,
    personal: new Set(catalog?.playlists.map((l) => l.key)),
    folders: catalog?.folders ?? [],
    songs: () => [
      ...new Set([...rows.keys()].map(track).filter((s): s is Song => !!s)),
    ],
  };
}
export type Index = ReturnType<typeof visible>;
export function nameOf(s: Song) {
  const c = creditOf(s);
  return [label(c.title) || "Untitled", label(c.artist)]
    .filter(Boolean)
    .join(" / ");
}
export function matchesGenre(s: Song, style: string) {
  const key = styleKey(style);
  return [
    ...genres(s.meta?.Genre),
    ...(s.tagGroups ?? s.tags ?? []).map((t) => t.name),
  ].some((g) => styleKey(g) === key || normalize(g).includes(normalize(style)));
}
const term = (x: unknown) => (x == null ? "" : normalize(word(x)));
export const plays = (s: Song) =>
  s.recordingPlays ?? s.localPlays ?? s.sourcePlays ?? 0;
function historyFilter(a: Args, taste?: Taste) {
  if (a.history == null) return;
  const kind = oneOf(a.history, [
    "practiced",
    "performed",
    "not_performed",
    "this_set",
    "not_this_set",
  ]);
  const set =
    kind === "practiced"
      ? taste?.history?.practiced
      : kind.endsWith("this_set")
        ? taste?.played
        : taste?.history?.performed;
  requireThat(set, "There is no history for this selection.");
  return (s: Song) =>
    (set.has(s.recordingId ?? s.id) || set.has(s.id)) !==
    kind.startsWith("not_");
}
// Prefer named tracks, then versions and whole words. Keep partial matches
// available further down the results for incomplete titles and artist names.
function nameRank(text: string, term: string) {
  if (!term) return 0;
  if (text === term) return 6;
  if (text.startsWith(term + " ")) return 5;
  if ((" " + text + " ").includes(" " + term + " ")) return 4;
  return 0;
}
export function filterTracks(rows: Song[], a: Args, taste?: Taste) {
  const q = term(a.query),
    artist = term(a.artist),
    title = term(a.title),
    key = term(a.key);
  const genre = a.genre == null ? undefined : word(a.genre);
  const min = numberIn(a.minBpm ?? 0, 0, 500),
    max = numberIn(a.maxBpm ?? 500, min, 500);
  const tag = term(a.tag),
    album = term(a.album),
    recordLabel = term(a.label);
  const history = historyFilter(a, taste);
  const minEnergy = count(a.minEnergy ?? 0, 0, 5),
    maxEnergy = count(a.maxEnergy ?? 5, minEnergy, 5);
  const minPlays = count(a.minPlays ?? 0, 0, 1e8),
    maxPlays = count(a.maxPlays ?? 1e8, minPlays, 1e8);
  requireThat(a.playable == null || typeof a.playable === "boolean");
  const words = q.split(" ");
  const matches = [];
  for (const s of rows) {
    const c = creditOf(s),
      bpm = s.marks.bpm || Number(s.meta?.BPM) || 0;
    if (
      (a.playable != null && a.playable !== playable(s)) ||
      (!bpm && (a.minBpm != null || a.maxBpm != null)) ||
      bpm < min ||
      bpm > max ||
      ((a.minEnergy != null || a.maxEnergy != null) &&
        (s.energy == null || s.energy < minEnergy || s.energy > maxEnergy)) ||
      plays(s) < minPlays ||
      plays(s) > maxPlays ||
      (album && !normalize(s.meta?.Album ?? "").includes(album)) ||
      (recordLabel && !normalize(s.meta?.Label ?? "").includes(recordLabel)) ||
      (history && !history(s)) ||
      (genre && !matchesGenre(s, genre))
    )
      continue;
    if (tag && !s.tags?.some((t) => normalize(t.name) === tag)) continue;
    if (key && key !== normalize(displayKey(s.key)) && key !== normalize(s.key))
      continue;
    if (!q && !title && !artist) {
      matches.push({ s, score: 0 });
      continue;
    }
    const t = normalize(shownTitle({ title: c.title, meta: s.meta })),
      p = normalize(c.artist);
    if (!p.includes(artist) || !t.includes(title)) continue;
    const fields = nameRank(t, title) + nameRank(p, artist);
    const name = Math.max(nameRank(t, q), nameRank(p, q));
    if (!q || name) {
      matches.push({ s, score: fields + name });
      continue;
    }
    const core = p + " " + t;
    if (words.every((w) => core.includes(w))) {
      matches.push({ s, score: fields + (core.includes(q) ? 3 : 2) });
      continue;
    }
    const other = normalize(
      [
        s.meta?.Genre,
        s.meta?.Album,
        s.meta?.Mix,
        s.meta?.Label,
        ...(s.tags ?? []).map((t) => t.name),
      ].join(" "),
    );
    if (words.every((w) => core.includes(w) || other.includes(w)))
      matches.push({ s, score: fields + 1 });
  }
  return matches.sort((a, b) => b.score - a.score).map((x) => x.s);
}
export function page<T>(rows: T[], a: Args, limit = 40) {
  const offset = count(a.offset ?? 0, 0, 1e7),
    n = count(a.limit ?? Math.min(12, limit), 1, limit);
  return {
    total: rows.length,
    offset,
    next: offset + n < rows.length ? offset + n : null,
    rows: rows.slice(offset, offset + n),
  };
}
export const filters =
  "query title artist album label genre tag key minBpm maxBpm minEnergy maxEnergy minPlays maxPlays history playable playlist";
export class Directory {
  tracks = new Handles("t");
  playlists = new Handles("p");
  folders = new Handles("f");
  read: () => Index;
  constructor(read: () => Index) {
    this.read = read;
  }
  track(ref: unknown) {
    const song = this.read().track(this.tracks.read(ref));
    requireThat(song, "Find a current track with search first.");
    return song;
  }
  selection(input: unknown) {
    return items(input).map((i) => this.track(i));
  }
  cards(refs: string[]) {
    return [
      ...new Set(
        refs
          .map((r) => this.read().track(this.tracks.read(r))?.id)
          .filter((id): id is string => !!id),
      ),
    ].slice(0, 100);
  }
  list(ref: unknown) {
    const list = this.read().lists.find(
      (l) => l.key === this.playlists.read(ref),
    );
    requireThat(list, "Look up the current playlist first.");
    return list;
  }
  describe(s: Song) {
    const c = creditOf(s);
    return {
      id: this.tracks.show(s.id),
      title: label(shownTitle({ title: c.title, meta: s.meta })),
      artist: label(c.artist),
      key: label(displayKey(s.key), 12) || undefined,
      bpm: s.marks.bpm || undefined,
      genre: label(s.meta?.Genre, 48) || undefined,
      energy: s.energy,
      plays: plays(s),
      tags: s.tags?.slice(0, 5).map((t) => label(t.name, 28)),
      playable: playable(s),
      reference: providerReference(s.id),
    };
  }
  pool(a: Args) {
    const index = this.read();
    if (a.playlist == null) return index.songs();
    return this.list(a.playlist)
      .ids.map(index.track)
      .filter((s): s is Song => !!s);
  }
  search(a: Args, taste?: Taste) {
    only(a, filters + " offset limit sort");
    const rows = filterTracks(this.pool(a), a, taste);
    const order = oneOf(a.sort ?? "match", [
      "match",
      "plays",
      "least_played",
      "bpm",
      "energy",
    ]);
    if (order === "bpm") rows.sort((x, y) => x.marks.bpm - y.marks.bpm);
    if (order === "energy")
      rows.sort((x, y) => (y.energy ?? 0) - (x.energy ?? 0));
    if (order === "plays" || order === "least_played")
      rows.sort((x, y) => (plays(y) - plays(x)) * (order === "plays" ? 1 : -1));
    const result = page(rows, a);
    return { ...result, rows: result.rows.map((s) => this.describe(s)) };
  }
  browse(a: Args) {
    only(a, "query offset limit foldersOnly");
    requireThat(a.foldersOnly == null || typeof a.foldersOnly === "boolean");
    const q = term(a.query);
    const { lists, folders, personal } = this.read();
    const matches = folders.filter((f) => normalize(f.name).includes(q));
    const describe = (f: { key: string; name: string }) => ({
      id: this.folders.show(f.key),
      name: label(f.name),
    });
    if (a.foldersOnly) {
      const selected = page(matches, a);
      return { ...selected, rows: selected.rows.map(describe) };
    }
    const names = new Map(folders.map((f) => [f.key, f.name]));
    const path = (l: Playlist) => {
      const name = names.get(l.group ?? "");
      return name ? [name] : l.folder;
    };
    const result = page(
      lists.filter((l) =>
        normalize([...path(l), l.name].join(" ")).includes(q),
      ),
      a,
    );
    return {
      ...result,
      rows: result.rows.map((l) => ({
        id: this.playlists.show(l.key),
        name: label(l.name),
        folder: path(l)
          .map((x) => label(x))
          .join(" / "),
        count: l.ids.length,
        editable: personal.has(l.key),
      })),
      folders: matches.slice(0, 40).map(describe),
    };
  }
  contents(a: Args) {
    only(a, "playlist offset limit");
    const list = this.list(a.playlist),
      idx = this.read();
    const result = page(list.ids, a);
    return {
      ...result,
      name: label(list.name),
      rows: result.rows.map((id, i) => {
        const s = idx.track(id);
        return {
          position: result.offset + i + 1,
          ...(s ? this.describe(s) : { unavailable: true }),
        };
      }),
    };
  }
}
