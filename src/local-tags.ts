import type { Song } from "./api";
import { manualCredit } from "./display-credits.ts";
export type LocalTags = {
  title?: string;
  artist?: string;
  key?: string;
  genre?: string;
  energy?: number;
};
const storageKey = "selecta-track-tags-v1";
type Store = Pick<Storage, "getItem" | "setItem">;
export function tagKey(song: Song) {
  return song.nativeRow ? JSON.stringify([song.nativeRow, song.path]) : song.id;
}
function valid(value: unknown): value is LocalTags {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.entries(value).every(([k, v]) =>
      k === "key"
        ? typeof v === "string" && /^(?:[1-9]|1[0-2])[AB]$/.test(v)
        : k === "energy"
          ? Number.isInteger(v) && v >= 1 && v <= 5
          : ["title", "artist", "genre"].includes(k) &&
            typeof v === "string" &&
            !!v.trim() &&
            v.length <= 1024,
    )
  );
}
export function readTags(store: Store): Map<string, LocalTags> {
  const rows: unknown = JSON.parse(store.getItem(storageKey) ?? "[]");
  if (
    !Array.isArray(rows) ||
    !rows.every(
      (row) =>
        Array.isArray(row) &&
        row.length === 2 &&
        typeof row[0] === "string" &&
        valid(row[1]),
    )
  )
    throw Error("Invalid saved track tags");
  return new Map(rows);
}
type Bindings = Record<string, { id: string }>;
// Collection IDs can be reused. Only project a local edit through a current
// binding when the file location still agrees with the reviewed row.
export function linkedTags(
  tags: Map<string, LocalTags>,
  bindings: Bindings | undefined,
  songs: Map<string, Song>,
) {
  if (!bindings || !tags.size) return tags;
  const linked = new Map(tags);
  for (const [key, value] of tags) {
    if (!key.startsWith("[")) continue;
    let row: unknown;
    try {
      row = JSON.parse(key);
    } catch {
      continue;
    }
    if (!Array.isArray(row) || row.length !== 2 || !row[1]) continue;
    const id = bindings[row[0]]?.id;
    if (id && !linked.has(id) && songs.get(id)?.path === row[1])
      linked.set(id, value);
  }
  return linked;
}
export function saveTags(
  store: Store,
  song: Song,
  patch?: LocalTags,
  bindings?: Bindings,
) {
  return saveTagEdits(store, [{ song, patch }], bindings);
}

type TagEdit = { song: Song; patch?: LocalTags };

// A batch may include hundreds of tracks. Visit the collection bindings once,
// then clear aliases in edit order so the last explicit edit still wins.
function editedAliases(edits: TagEdit[], bindings?: Bindings) {
  if (!bindings) return;
  const aliases = new Map<string, string[]>();
  for (const { song } of edits) if (!song.nativeRow) aliases.set(song.id, []);
  if (!aliases.size) return;
  for (const [alias, entry] of Object.entries(bindings))
    aliases.get(entry.id)?.push(alias);
  return aliases;
}

// Validate a batch and write once. A bad edit cannot leave a half-tagged crate.
export function saveTagEdits(
  store: Store,
  edits: TagEdit[],
  bindings?: Bindings,
) {
  const next = readTags(store);
  const aliases = editedAliases(edits, bindings);
  for (const { song, patch } of edits) {
    if (song.remote || !song.id || (patch && !valid(patch)))
      throw Error("Invalid track tags");
    if (!song.nativeRow)
      for (const alias of aliases?.get(song.id) ?? [])
        next.delete(JSON.stringify([alias, song.path]));
    if (patch && Object.keys(patch).length) next.set(tagKey(song), patch);
    else next.delete(tagKey(song));
  }
  store.setItem(storageKey, JSON.stringify([...next]));
  return next;
}
export function applyTags(
  song: Song,
  tags: ReadonlyMap<string, LocalTags>,
): Song {
  if (song.remote || !tags.size) return song;
  const edit = tags.get(tagKey(song));
  if (!edit) return song;
  const result = {
    ...song,
    title: edit.title ?? song.title,
    key: edit.key ?? song.key,
    artist: edit.artist ?? song.artist,
    energy: edit.energy ?? song.energy,
    meta: edit.genre ? { ...song.meta, Genre: edit.genre } : song.meta,
  };
  return edit.title != null || edit.artist != null
    ? manualCredit(result)
    : result;
}
