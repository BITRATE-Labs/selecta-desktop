import { useMemo, useRef } from "react";
import { songLayout } from "./library-catalog.ts";
import { songMap, type Library } from "./library-data.ts";

/** Plain library data and maps, by content. A shown credit has a symbol key. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => sameValue(v, b[i]))
    );
  if (a instanceof Map || b instanceof Map)
    return (
      a instanceof Map &&
      b instanceof Map &&
      a.size === b.size &&
      Array.from(a).every(([k, v]) => b.has(k) && sameValue(v, b.get(k)))
    );
  return sameFields(a, b);
}
function sameFields<T extends object>(a: T, b: T) {
  const keys = Reflect.ownKeys(b) as (keyof T)[];
  return (
    keys.length === Reflect.ownKeys(a).length &&
    keys.every((k) => Object.hasOwn(a, k) && sameValue(a[k], b[k]))
  );
}

function keepRows<T>(old: T[], next: T[], find: (row: T) => T | undefined) {
  const rows = next.map((row) => {
    const was = find(row);
    return was && sameValue(was, row) ? was : row;
  });
  return rows.length === old.length && rows.every((row, i) => row === old[i])
    ? old
    : rows;
}

function keepFields<T extends object>(old: T, next: T): T {
  const result = { ...next };
  for (const key of Object.keys(next) as (keyof T)[])
    if (sameValue(old[key], next[key])) result[key] = old[key];
  return result;
}

/** A library that is read or put together again is nearly always the one the
 * window already has. Keep each part that came out the same, so that lists,
 * rankings and background checks only notice what did change. Another edition
 * with the same contents is the same library. */
export function keepLibrary(old: Library, next: Library): Library {
  if (old === next) return old;
  const known = songMap(old.songs);
  const songs = keepRows(old.songs, next.songs, (s) => known.get(s.id));
  songLayout(songs, next.songs);
  let { catalog } = next;
  if (old.catalog && catalog && old.catalog !== catalog) {
    const lists = new Map(old.catalog.playlists.map((l) => [l.key, l]));
    const playlists = keepRows(old.catalog.playlists, catalog.playlists, (l) =>
      lists.get(l.key),
    );
    catalog = keepFields(old.catalog, { ...catalog, playlists });
  }
  const result = keepFields(old, { ...next, songs, catalog });
  // Before the first read there is no edition at all.
  const { generation = result.generation } = old;
  return sameFields(old, { ...result, generation }) ? old : result;
}

export function useSameLibrary(lib: Library) {
  const last = useRef(lib);
  return useMemo(() => (last.current = keepLibrary(last.current, lib)), [lib]);
}
