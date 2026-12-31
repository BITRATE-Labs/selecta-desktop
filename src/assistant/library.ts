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

function lockedRow(s: Song) {
  return !!(s.privateTrack || s.inheritedLock || s.lockReason || s.privateList);
}
function guestRow(s: Song) {
  return !!(
    s.friendPlay ||
    s.remote ||
    s.away != null ||
    s.room_row ||
    s.roomContribution ||
    s.supplier
  );
}

// Follow only exact file bindings. Artist, title and inferred recording
// matches do not grant access or change the visibility of a different edit.
function fileLinks({ lib, rows }: Source) {
  const links = new Map<string, string[]>();
  function link(a: string, b: string) {
    const to = links.get(a);
    if (to) to.push(b);
    else links.set(a, [b]);
  }
  function pair(a: string, b: string) {
    if (a === b) return;
    link(a, b);
    link(b, a);
  }
  for (const song of rows.values()) if (song.fileId) pair(song.id, song.fileId);
  for (const [alias, binding] of Object.entries(lib.catalog?.native_ids ?? {}))
    pair(alias, binding.id);
  return links;
}
function catalogLocks({ lib, lists }: Source, hidden: Set<string>) {
  const catalog = lib.catalog;
  if (!catalog) return new Set<string>();
  const locked = new Set([
    ...(catalog.private_tracks ?? []),
    ...Object.keys(catalog.private_from ?? {}),
    ...Object.keys(catalog.lock_sources ?? {}),
  ]);
  for (const key of hidden)
    for (const id of lists.get(key)?.ids ?? []) locked.add(id);
  for (const list of catalog.additions ?? []) {
    if (hidden.has(list.key)) for (const { id } of list.rows) locked.add(id);
  }
  return locked;
}
function lockedFiles(source: Source, hidden: Set<string>) {
  const locked = catalogLocks(source, hidden);
  for (const song of source.rows.values())
    if (lockedRow(song)) locked.add(song.id);
  if (!locked.size) return locked;
  const links = fileLinks(source);
  // Set iteration visits newly discovered IDs once, including cyclic aliases.
  for (const id of locked)
    for (const related of links.get(id) ?? []) locked.add(related);
  return locked;
}

export function visible(source: Source) {
  const { lib, rows, lists } = source;
  const catalog = lib.catalog;
  const hidden = new Set(catalog?.private_lists);
  const locked = lockedFiles(source, hidden);
  const permitted = (id: string) => !locked.has(id);
  function track(id: string | undefined) {
    if (!id || !permitted(id)) return;
    const exact = catalog?.native_ids?.[id]?.id;
    const s = (exact && rows.get(exact)) || rows.get(id);
    if (
      !s ||
      lockedRow(s) ||
      guestRow(s) ||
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

function numericFilter(a: Args) {
  const min = numberIn(a.minBpm ?? 0, 0, 500),
    max = numberIn(a.maxBpm ?? 500, min, 500);
  const minEnergy = count(a.minEnergy ?? 0, 0, 5),
    maxEnergy = count(a.maxEnergy ?? 5, minEnergy, 5);
  const minPlays = count(a.minPlays ?? 0, 0, 1e8),
    maxPlays = count(a.maxPlays ?? 1e8, minPlays, 1e8);
  requireThat(a.playable == null || typeof a.playable === "boolean");
  const byTempo = a.minBpm != null || a.maxBpm != null;
  const byEnergy = a.minEnergy != null || a.maxEnergy != null;
  return (s: Song) => {
    if (a.playable != null && a.playable !== playable(s)) return false;
    const bpm = s.marks.bpm || Number(s.meta?.BPM) || 0;
    if ((!bpm && byTempo) || bpm < min || bpm > max) return false;
    if (
      byEnergy &&
      (s.energy == null || s.energy < minEnergy || s.energy > maxEnergy)
    )
      return false;
    const played = plays(s);
    return played >= minPlays && played <= maxPlays;
  };
}

function releasedOn(s: Song, album: string, recordLabel: string) {
  if (album && !normalize(s.meta?.Album ?? "").includes(album)) return false;
  if (recordLabel && !normalize(s.meta?.Label ?? "").includes(recordLabel))
    return false;
  return true;
}
function tagFilter(a: Args, taste?: Taste) {
  const key = term(a.key);
  const genre = a.genre == null ? undefined : word(a.genre);
  const tag = term(a.tag),
    album = term(a.album),
    recordLabel = term(a.label);
  const history = historyFilter(a, taste);
  return (s: Song) => {
    if (!releasedOn(s, album, recordLabel)) return false;
    if (history && !history(s)) return false;
    if (genre && !matchesGenre(s, genre)) return false;
    if (tag && !s.tags?.some((t) => normalize(t.name) === tag)) return false;
    return (
      !key || key === normalize(displayKey(s.key)) || key === normalize(s.key)
    );
  };
}

function metadataText(s: Song) {
  return normalize(
    [
      s.meta?.Genre,
      s.meta?.Album,
      s.meta?.Mix,
      s.meta?.Label,
      ...(s.tags ?? []).map((t) => t.name),
    ].join(" "),
  );
}

function titleScore(a: Args) {
  const q = term(a.query),
    artist = term(a.artist),
    title = term(a.title);
  if (!q && !title && !artist) return () => 0;
  const words = q.split(" ");
  return (s: Song) => {
    const c = creditOf(s);
    const t = normalize(shownTitle({ title: c.title, meta: s.meta })),
      p = normalize(c.artist);
    if (!p.includes(artist) || !t.includes(title)) return;
    const fields = nameRank(t, title) + nameRank(p, artist);
    const name = Math.max(nameRank(t, q), nameRank(p, q));
    if (!q || name) return fields + name;
    const core = p + " " + t;
    if (words.every((w) => core.includes(w)))
      return fields + (core.includes(q) ? 3 : 2);
    const other = metadataText(s);
    if (words.every((w) => core.includes(w) || other.includes(w)))
      return fields + 1;
  };
}
export function filterTracks(rows: Song[], a: Args, taste?: Taste) {
  const scoreFor = titleScore(a);
  const numbers = numericFilter(a);
  const tags = tagFilter(a, taste);
  const matches = [];
  for (const s of rows) {
    if (!numbers(s) || !tags(s)) continue;
    const score = scoreFor(s);
    if (score != null) matches.push({ s, score });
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
  mixes = new Handles("m");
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
