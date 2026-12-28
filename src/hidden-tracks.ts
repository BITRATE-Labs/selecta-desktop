import { songMap, type Library, type Song } from "./library-data.ts";
import { tagKey } from "./local-tags.ts";
import { computerOrigin } from "./computer-rows.ts";
import { fileOf } from "./shared-browser.ts";

function remoteFile(id: string) {
  const row = computerOrigin(id);
  return row && /^(?:[0-9a-f]{64}$|ref:)/.test(row.key) ? row.key : id;
}

// A reference and the file explicitly bound to it share one choice. A
// matching title or a similar recording is insufficient.
function file(lib: Library, id: string) {
  const key = fileOf(remoteFile(id));
  const provider = /^(?:bp:|ref:beatport:)(\d+)$/.exec(key)?.[1];
  if (provider) return lib.beatport?.byId.get(provider)?.id ?? "bp:" + provider;
  return lib.catalog?.native_ids?.[key]?.id ?? key;
}

function current(lib: Library, key: string) {
  let id = file(lib, key);
  const replacements = lib.catalog?.replaced;
  if (!replacements || !Object.hasOwn(replacements, id)) return id;
  const seen = new Set<string>();
  while (Object.hasOwn(replacements, id) && !seen.has(id)) {
    seen.add(id);
    id = replacements[id];
  }
  return id;
}

function linked(lib: Library, key: string, native: Set<string>) {
  if (!key.startsWith("[")) return current(lib, key);
  // A collection can reuse a row number for a different file.
  try {
    const [row, path] = JSON.parse(key);
    if (typeof row !== "string") return key;
    native.add(row);
    const id = current(lib, row);
    const song = songMap(lib.songs).get(id);
    if (song && path && song.path === path) return id;
  } catch {
    // Unreadable identities stay recoverable as unavailable rows.
  }
  return key;
}

const savedKey = (song: Song) => song.fileId ?? remoteFile(tagKey(song));

export function hiddenTracks(lib: Library, saved: ReadonlySet<string>) {
  const groups = new Map<string, string[]>();
  const native = new Set<string>();
  for (const key of saved) {
    const id = linked(lib, key, native);
    const group = groups.get(id);
    if (group) group.push(key);
    else groups.set(id, [key]);
  }
  const hasId = (id: string) =>
    !!groups.size && (groups.has(id) || groups.has(current(lib, id)));
  const has = (t: Song) =>
    hasId(t.fileId ?? t.id) ||
    (!!t.nativeRow && native.has(t.nativeRow) && saved.has(tagKey(t)));
  function keys(songs: Song[], hide: boolean) {
    const result = new Set<string>();
    for (const t of songs) {
      if (hide) {
        if (!has(t)) result.add(savedKey(t));
        continue;
      }
      const id = current(lib, t.fileId ?? t.id);
      for (const key of groups.get(id) ?? []) result.add(key);
      if (saved.has(tagKey(t))) result.add(tagKey(t));
    }
    return result;
  }
  function recover(sources: Iterable<Song[]>) {
    const remaining = new Map(groups);
    const tracks: Song[] = [];
    for (const rows of sources) {
      if (!remaining.size) break;
      for (const t of rows) {
        if (!has(t)) continue;
        const id = current(lib, t.fileId ?? t.id);
        if (remaining.delete(id) || remaining.delete(tagKey(t))) tracks.push(t);
        if (!remaining.size) break;
      }
    }
    return {
      tracks,
      items: songMap(tracks),
      absent: Array.from(remaining.values()).flat(),
    };
  }
  // Reuse the filtered collection across both panes and repeated rankings.
  // Playlist rows are occurrence-specific and may have changed in place.
  let collection: Song[] | undefined;
  function visible(rows: Song[]) {
    if (!groups.size) return rows;
    if (rows === lib.songs && collection) return collection;
    const filtered = rows.filter((song) => !has(song));
    const result = filtered.length === rows.length ? rows : filtered;
    if (rows === lib.songs) collection = result;
    return result;
  }
  return {
    size: groups.size,
    hasId,
    has,
    keys,
    recover,
    visible,
  };
}
