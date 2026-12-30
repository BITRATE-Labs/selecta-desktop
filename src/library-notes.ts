import type { Deck, Song } from "./api";
import { songMap, type Library } from "./library-data.ts";
import type { Playlist } from "./music";

/** The underlying position is for edits and numbering. The row key survives
 * moves, including two copies of the same track trading places. */
export type ListRow = {
  key: string;
  row: string;
  index: number;
  note?: string;
};

function occurrence(list: Playlist, index: number): ListRow | undefined {
  const row = list.rows?.[index];
  if (row) return { key: list.key, row, index, note: list.notes?.[row] };
}

export function fromList(song: Song, list: Playlist, index: number): Song {
  const listRow = occurrence(list, index);
  return listRow ? { ...song, listRow } : song;
}

export function playlistTracks(
  list: Playlist,
  items: ReadonlyMap<string, Song>,
) {
  const out: Song[] = [];
  list.ids.forEach((id, i) => {
    const song = items.get(id);
    if (song) out.push(fromList(song, list, i));
  });
  return out;
}

// Older libraries can contain player data or a store receipt. Match only
// the entire imported field, never a DJ's note or a longer comment.
const receipt = /^purchased\s+at\s+(?:www\.)?beatport(?:\.com)?\.?$/i;
const timing = /^(?:[\da-f]{8}\s+){3}[\da-f]{16}(?:\s+[\da-f]{8}){8}$/i;
const level = /^[\da-f]{8}(?:\s+[\da-f]{8}){9}$/i;
export function importedComment(song: Song) {
  const value = song.meta?.Comments;
  if (!value) return "";
  const text = value.trim();
  return receipt.test(text) ||
    (text.length >= 89 && (timing.test(text) || level.test(text)))
    ? ""
    : value;
}

export function noteText(song: Song, playlist: boolean) {
  const track = song.notes?.track;
  return playlist
    ? song.listRow?.note || track || ""
    : track || importedComment(song);
}

/** Store only an address. Reloading even the same file loses the old context. */
export function rememberRow(song: Song, id: string, before: number) {
  if (!song.listRow) return;
  const { key, row } = song.listRow;
  return { key, row, id, rev: before + 1 };
}
export type LoadedRow = ReturnType<typeof rememberRow>;
// Deck snapshots refresh every frame, but a playlist changes only when the
// library is replaced. Find the occurrence once per load and list.
const deckRows = new WeakMap<
  NonNullable<LoadedRow>,
  { list: Playlist; index: number }
>();

export function atDeck(
  saved: LoadedRow,
  deck: Pick<Deck, "id" | "rev">,
  list?: Playlist,
) {
  if (
    !saved ||
    saved.id !== deck.id ||
    saved.rev !== deck.rev ||
    saved.key !== list?.key
  )
    return;
  let slot = deckRows.get(saved);
  if (slot?.list !== list) {
    slot = { list, index: list.rows?.indexOf(saved.row) ?? -1 };
    deckRows.set(saved, slot);
  }
  return occurrence(list, slot.index);
}

export function restoreRows(list: Playlist, removed: [number, string][]) {
  const { key, ids: before, rows: keys, notes } = list;
  const rows = removed.map(([i]) => i);
  return {
    action: "restore",
    key,
    before,
    rows,
    keys,
    notes:
      keys &&
      notes &&
      Object.fromEntries(
        rows.flatMap((i) => {
          const row = keys[i];
          return notes[row] ? [[row, notes[row]]] : [];
        }),
      ),
  };
}

/** A local row edit keeps the notes of surviving occurrences only. */
export function placedRows(
  list: Playlist,
  change: Pick<Playlist, "key" | "name" | "ids" | "rows">,
): Playlist {
  if (list.key !== change.key) return list;
  if (!list.notes) return { ...list, ...change };
  const kept = new Set(change.rows);
  const notes = Object.fromEntries(
    Object.entries(list.notes).filter(([key]) => kept.has(key)),
  );
  return { ...list, ...change, notes };
}

export type PlaylistGroup = { key: string; name: string };

export type Placement = {
  generation: number;
  placement: Parameters<typeof placedRows>[1];
  created?: boolean;
};

/** Apply a single committed change. A skipped generation or missing song
 * requires the full collection, as does removing a remote reference. */
export function updatedPlaylists(base: Library, change: Placement) {
  if (
    !base.catalog ||
    base.generation === undefined ||
    change.generation !== base.generation + 1
  )
    return;
  const lists = base.catalog.playlists;
  const { placement, created } = change;
  const prior = lists.find((list) => list.key === placement.key);
  if (created ? !!prior : !prior) return;
  const songs = songMap(base.songs);
  if (
    prior?.ids.some((id) => songs.get(id)?.unavailable) ||
    placement.ids.some((id) => !songs.has(id))
  )
    return;
  // New local playlists are prepended at the root by the shelf.
  if (created) return [{ ...placement, folder: [] }, ...lists];
  return lists.map((list) => placedRows(list, placement));
}

/** A deleted folder releases its playlists to the top level. */
export function ownGroups(lists: Playlist[], folders: PlaylistGroup[] = []) {
  const loose: Playlist[] = [];
  const groups = folders
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map((group) => ({ group, lists: [] as Playlist[] }));
  const byKey = new Map(groups.map(({ group, lists }) => [group.key, lists]));
  for (const list of lists) (byKey.get(list.group ?? "") ?? loose).push(list);
  return [...groups, { group: undefined, lists: loose }];
}
