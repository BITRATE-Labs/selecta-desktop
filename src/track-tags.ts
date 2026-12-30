import { tagKey } from "./local-tags.ts";
import type { Library, Song } from "./library-data";

export type TrackTag = {
  id: string;
  name: string;
  color: string;
  parent?: string;
};
export type TagLibrary = {
  revision: number;
  definitions: TrackTag[];
  assigned: Record<string, string[]>;
};
export const emptyTags: TagLibrary = {
  revision: 0,
  definitions: [],
  assigned: {},
};
export const tagOption = (id: string) => "tag:" + id;
export const isTagOption = (value: string) => value.startsWith("tag:");

export function genres(value = "") {
  return value
    .split(/[,;|]/)
    .map((t) => t.trim())
    .filter(Boolean);
}
// Exact style names only. Treat common spellings of the umbrella genre alike.
export function styleKey(name: string) {
  const lower = name.trim().toLowerCase();
  return /^(?:d\s*(?:&|n)\s*b|drum\s*(?:and|&|'?n'?)\s*bass)$/.test(lower)
    ? "dnb"
    : lower;
}

function lineage(tag: TrackTag, byId: Map<string, TrackTag>) {
  const chain = new Set<TrackTag>();
  for (
    let node: TrackTag | undefined = tag;
    node && !chain.has(node);
    node = node.parent ? byId.get(node.parent) : undefined
  )
    chain.add(node);
  return Array.from(chain).reverse();
}
export function groupTags(tags: TrackTag[]) {
  const byId = new Map(tags.map((t) => [t.id, t]));
  return tags
    .map((tag) => {
      const chain = lineage(tag, byId);
      return {
        tag,
        path: chain.map((t) => t.name).join(" / "),
        depth: chain.length - 1,
      };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}
export function validParents(tags: TrackTag[], id: string) {
  const byId = new Map(tags.map((t) => [t.id, t]));
  return tags.filter((tag) => !lineage(tag, byId).some((t) => t.id === id));
}
export function withoutTag(tags: TrackTag[], id: string) {
  const parent = tags.find((t) => t.id === id)?.parent;
  return tags
    .filter((t) => t.id !== id)
    .map((t) => (t.parent === id ? { ...t, parent } : t));
}
export const swatches = [
  "#49dacd",
  "#80e38f",
  "#ffd265",
  "#ff995f",
  "#ff7781",
  "#fa8fc4",
  "#bb9bff",
  "#79b7ff",
];
export const starterStyles = [
  "DnB",
  "Jump-Up",
  "Neuro",
  "Dancefloor",
  "Jungle",
  "Liquid",
  "Color DnB",
];
// Build a draft only. The ordinary tag editor owns Save, Cancel and revision checks.
export function sourceTagDraft(tags: TrackTag[], name?: string) {
  if (!name) return { labels: tags, choices: {} as Membership };
  const labels = [...tags];
  const ensure = (label: string, color: string, parent?: string) => {
    let tag = labels.find((t) => styleKey(t.name) === styleKey(label));
    if (!tag) {
      tag = { id: crypto.randomUUID(), name: label, color, parent };
      labels.push(tag);
    }
    return tag;
  };
  const tag =
    labels.find((t) => styleKey(t.name) === styleKey(name)) ??
    ensure(name, swatches[7], ensure("Source", swatches[0]).id);
  return { labels, choices: { [tag.id]: true } as Membership };
}
export function addDrumAndBass(tags: TrackTag[]) {
  const result = tags.slice();
  let parent: string | undefined;
  starterStyles.forEach((name, i) => {
    let tag = result.find((t) => styleKey(t.name) === styleKey(name));
    if (!tag) {
      tag = { id: crypto.randomUUID(), name, color: swatches[i], parent };
      result.push(tag);
    }
    if (!i) parent = tag.id;
  });
  return result;
}

// Before a file is resolved only the exact collection row and path are
// known. A reused row at another location must never carry an old tag.
function aliases(lib: Library) {
  const map = new Map<string, string[]>();
  const bindings = lib.catalog?.native_ids;
  if (!bindings) return map;
  const paths = new Map(lib.songs.map((s) => [s.id, s.path]));
  for (const key of Object.keys(lib.catalog?.track_tags?.assigned ?? {})) {
    if (!key.startsWith("[")) continue;
    try {
      const [row, path] = JSON.parse(key);
      const id = bindings[row]?.id;
      if (id && path && paths.get(id) === path) {
        const list = map.get(id) ?? [];
        list.push(key);
        map.set(id, list);
      }
    } catch {
      /* Ignore an unreadable saved reference. */
    }
  }
  return map;
}
export function taggable(song: Song) {
  return (
    !song.remote &&
    !song.away &&
    !song.unavailable &&
    (!!song.nativeRow || /^[\da-f]{64}$/i.test(song.id))
  );
}
export function tagTargets(songs: Song[], lib: Library) {
  const linked = aliases(lib);
  const keys = new Set(
    songs
      .filter((song) => !song.remote && !song.away && !song.unavailable)
      .map(tagKey),
  );
  return [...keys].map((key) => ({ key, aliases: linked.get(key) ?? [] }));
}
// Attach only personal display data. No write to file tags or room metadata.
function assignedTags(
  keys: string[],
  assigned: TagLibrary["assigned"],
  byId: ReadonlyMap<string, TrackTag>,
) {
  const direct = new Set<TrackTag>();
  for (const k of keys)
    for (const id of assigned[k] ?? []) {
      const tag = byId.get(id);
      if (tag) direct.add(tag);
    }
  return direct;
}

export function withTrackTags(lib: Library): Library {
  const state = lib.catalog?.track_tags;
  if (!state?.definitions.length) return lib;
  const linked = aliases(lib);
  const byId = new Map(state.definitions.map((t) => [t.id, t]));
  const byName = new Map(state.definitions.map((t) => [styleKey(t.name), t]));
  const chains = new Map(
    state.definitions.map((t) => [t.id, lineage(t, byId)]),
  );
  return {
    ...lib,
    songs: lib.songs.map((song) => {
      const key = tagKey(song);
      const ids = state.assigned[key];
      const old = linked.get(key);
      const genre = song.meta?.Genre;
      if (!ids && !old && !genre) return song;
      const direct = assignedTags(
        old ? [key, ...old] : [key],
        state.assigned,
        byId,
      );
      const matched = new Set<TrackTag>();
      const include = (t: TrackTag) =>
        chains.get(t.id)?.forEach((v) => matched.add(v));
      direct.forEach(include);
      if (genre)
        for (const name of genres(genre)) {
          const tag = byName.get(styleKey(name));
          if (tag) include(tag);
        }
      return matched.size
        ? {
            ...song,
            tags: direct.size ? [...direct] : undefined,
            tagGroups: [...matched],
          }
        : song;
    }),
  };
}
export function tagState(rows: Song[], id: string): boolean | "mixed" {
  let count = 0;
  for (const row of rows) if (row.tags?.some((tag) => tag.id === id)) count++;
  return count === 0 ? false : count === rows.length ? true : "mixed";
}
export type Membership = Partial<Record<string, boolean>>;
export function tagChanges(
  rows: Song[],
  tags: TrackTag[],
  choices: Membership,
) {
  const add: string[] = [],
    remove: string[] = [];
  for (const { id } of tags) {
    if (typeof choices[id] !== "boolean" || choices[id] === tagState(rows, id))
      continue;
    (choices[id] ? add : remove).push(id);
  }
  return { add, remove };
}
