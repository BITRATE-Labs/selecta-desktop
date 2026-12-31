import { songLayout } from "./library-catalog.ts";
import { songMap, type Library, type Song } from "./library-data.ts";
import { placedRows } from "./library-notes.ts";
import type { Catalog, Playlist } from "./music";

type Changed = {
  id: string;
  /** Missing for a row without a file here, such as one from a streaming service. */
  file?: Song | null;
  mine?: Catalog["local"][string] | null;
  notes?: Song["notes"] | null;
};
type ChangedList = Pick<Playlist, "key" | "name" | "ids" | "rows"> & {
  created?: boolean;
};
/** What the desk named since a step this window has. */
export type Answer = {
  generation: number;
  tracks: Changed[];
  lists: ChangedList[];
};

function part<T>(all: Record<string, T> | undefined, tracks: [string, T?][]) {
  const next = { ...all };
  for (const [id, value] of tracks)
    if (value == null) delete next[id];
    else next[id] = value;
  return next;
}

const sameMarks = (a: Song, b: Song) =>
  a.key === b.key &&
  (Object.keys(b.marks) as (keyof Song["marks"])[]).every(
    (k) => a.marks[k] === b.marks[k],
  );

/** The name stays as it is shown: the desk never names a step that changes it,
 * and Beatport can have filled in the artist. */
function changedSong(old: Song, { file, mine, notes }: Changed): Song {
  const next = { ...old, ...file, mine: mine ?? undefined };
  next.title = old.title;
  next.artist = old.artist;
  next.notes = notes ?? undefined;
  if (file) next.meta = { ...file.meta, ...old.source?.fields };
  return next;
}

function changedSongs(base: Library, tracks: Changed[]) {
  if (!tracks.length) return base;
  const known = songMap(base.songs);
  const rows = new Map<string, Song>();
  const { beatport } = base;
  const numbers = new Map(beatport?.byId);
  for (const change of tracks) {
    const old = known.get(change.id);
    if (!old) continue;
    const next = changedSong(old, change);
    const number = old.beatport?.id;
    if (number && beatport?.byId.get(number)?.id === old.id)
      numbers.set(number, next);
    // Its number waits for a choice, in a row made from this file's tempo.
    else if (number && !sameMarks(old, next)) return;
    rows.set(old.id, next);
  }
  const songs = base.songs.map((song) => rows.get(song.id) ?? song);
  songLayout(songs, base.songs);
  return {
    ...base,
    songs,
    beatport: beatport && {
      ...beatport,
      byId: numbers,
      tracks: [...numbers.values()],
    },
  };
}

/** A removed reference can leave the library, and a new one can join it. */
function changedLists(base: Library, changes: ChangedList[]) {
  let lists = base.catalog!.playlists;
  const songs = songMap(base.songs);
  for (const { created, ...change } of changes) {
    const prior = lists.find((list) => list.key === change.key);
    if (
      !!created === !!prior ||
      prior?.ids.some((id) => songs.get(id)?.unavailable) ||
      change.ids.some((id) => !songs.has(id))
    )
      return;
    // New local playlists are prepended at the root by the shelf.
    lists = created
      ? [{ ...change, folder: [] }, ...lists]
      : lists.map((list) => placedRows(list, change));
  }
  return lists;
}

/** The library with what changed since, or nothing if it must be read again. */
export function withAnswer(base: Library, answer: Answer): Library | undefined {
  const { catalog } = base;
  const playlists = catalog && changedLists(base, answer.lists);
  const next = playlists && changedSongs(base, answer.tracks);
  if (!next) return;
  const ids = answer.tracks;
  return {
    ...next,
    generation: answer.generation,
    catalog: {
      ...catalog,
      playlists,
      local: part(
        catalog.local,
        ids.map((t) => [t.id, t.mine ?? undefined]),
      ),
      notes: part(
        catalog.notes,
        ids.map((t) => [t.id, t.notes ?? undefined]),
      ),
    },
  };
}
