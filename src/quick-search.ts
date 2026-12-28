// What Ctrl+K lists. No DOM, so node tests import it.
import type { Library, Song } from "./api";
import { practiceLists } from "./demo-library";
import { ownGroups } from "./library-notes";
import { links, providerNames, type Playlist } from "./music";
import type { Found } from "./settings";
import { search, sections, type Setting } from "./settings-registry";
import type { Action } from "./menu-actions";
import { isComputer } from "./computer-rows";
import { roomSource, type ElsewhereList } from "./shared-browser";

export const filters = [
  ["all", "All"],
  ["tracks", "Tracks"],
  ["playlists", "Playlists"],
  ["actions", "Actions"],
  ["settings", "Settings"],
] as const;
export type Filter = (typeof filters)[number][0];
export function stepFilter(from: Filter, by: 1 | -1): Filter {
  const at = filters.findIndex(([key]) => key === from);
  return filters[(at + by + filters.length) % filters.length][0];
}

export type FoundList = {
  key: string;
  name: string;
  /** Where it is in the library tree. */
  place: string;
  // Lowercase text to match, made once per library.
  text: string;
  words: string;
  all: string;
};
const wordsIn = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .join(" ");
/** Every playlist in the library tree, in the tree's order. */
export function listIndex(
  lib: Library,
  elsewhere: ElsewhereList[],
): FoundList[] {
  const out: FoundList[] = [];
  const add = (key: string, name: string, source: string, folder: string[]) =>
    out.push({
      key,
      name,
      place: [source, ...folder].join(" › "),
      text: name.toLowerCase(),
      words: " " + wordsIn(name),
      all: [name, ...folder].join(" ").toLowerCase(),
    });
  const each = (lists: Playlist[] | undefined, source: string) =>
    lists?.forEach((l) => add(l.key, l.name, source, l.folder));
  for (const crate of elsewhere)
    add(
      roomSource(crate),
      crate.title,
      isComputer(crate.owner) ? "My computers" : "Shared in room",
      [crate.name, ...(crate.folder ?? [])],
    );
  for (const { group, lists } of ownGroups(
    lib.catalog?.playlists ?? [],
    lib.catalog?.folders,
  ))
    for (const l of lists)
      add(l.key, l.name, "Your playlists", group ? [group.name] : l.folder);
  each(practiceLists(lib), "Practice sets");
  each(lib.beatport?.lists, "Beatport");
  for (const { key, link } of links(lib.catalog))
    each(link.lists, key === "xml" ? "Rekordbox" : providerNames[key]);
  return out;
}

/** Sorts by rank and keeps the given order within one. Below 0 is no match. */
function ranked<T>(rows: readonly T[], rank: (row: T) => number) {
  const groups: T[][] = [];
  for (const row of rows) {
    const n = rank(row);
    if (n >= 0) (groups[n] ??= []).push(row);
  }
  return groups.flat();
}
const typedWords = (q: string) => q.toLowerCase().split(/\s+/).filter(Boolean);
/** Whether a list has every word, in its name, its folders or its DJ. */
export function matchList(q: string) {
  const typed = typedWords(q);
  return ({ all }: Pick<FoundList, "all">) =>
    typed.every((w) => all.includes(w));
}
export function rankLists(rows: readonly FoundList[], q: string) {
  const typed = typedWords(q);
  const text = typed.join(" ");
  if (!text) return rows;
  const matches = matchList(q);
  return ranked(rows, (l) => {
    if (!matches(l)) return -1;
    if (l.text === text) return 0;
    if (l.text.startsWith(text)) return 1;
    if (typed.every((w) => l.words.includes(" " + w))) return 2;
    return typed.every((w) => l.text.includes(w)) ? 3 : 4;
  });
}
/** What the library tree's search shows: exact names, then names that start
 * so, then the rest. Each group keeps the given order. */
export function rankTree<T extends { list: Pick<FoundList, "text" | "all"> }>(
  rows: readonly T[],
  q: string,
) {
  const text = typedWords(q).join(" ");
  const matches = matchList(q);
  return ranked(rows, ({ list }) => {
    if (!matches(list)) return -1;
    if (list.text === text) return 0;
    return list.text.startsWith(text) ? 1 : 2;
  });
}
export function rankSettings<T extends Setting>(rows: readonly T[], q: string) {
  const typed = typedWords(q);
  const text = typed.join(" ");
  if (!text) return rows;
  return ranked(search(q, rows), ({ label }) => {
    const name = label.toLowerCase();
    if (name.startsWith(text)) return 0;
    return typed.every((w) => name.includes(w)) ? 1 : 2;
  });
}

/** Settings tabs are destinations, not rows to highlight or controls to toggle. */
const tabs = sections.map(([tab, label]) => ({
  key: tab === "general" ? "settings" : "tab-" + tab,
  tab,
  label,
  words: tab + " settings preferences",
}));
type Destination = Found | (typeof tabs)[number];

export function rankActions<T extends { label: string; words: string }>(
  rows: readonly T[],
  q: string,
) {
  const typed = typedWords(wordsIn(q));
  if (!typed.length) return q.trim() ? [] : rows;
  return ranked(rows, (row) => {
    const label = wordsIn(row.label);
    const words = " " + label + " " + wordsIn(row.words);
    if (!typed.every((word) => words.includes(" " + word))) return -1;
    return label.startsWith(typed.join(" ")) ? 0 : 1;
  });
}

export const settingDestinations = (
  rows: readonly Found[],
  q: string,
): Destination[] => [...rankActions(tabs, q), ...rankSettings(rows, q)];

export type Hit =
  | { kind: "track"; id: string; song: Song }
  | { kind: "list"; id: string; list: FoundList }
  | { kind: "action"; id: string; action: Action }
  | { kind: "setting"; id: string; setting: Destination };
const most = 100;
/** The rows of one filter, from everything each group matched. */
export function results(
  filter: Filter,
  q: string,
  tracks: readonly Song[],
  lists: readonly FoundList[],
  settings: readonly Destination[],
  actions: readonly Action[] = [],
): Hit[] {
  // One letter matches too much to be worth a place beside the tracks.
  const text = q.trim();
  const others =
    filter === "all" && (text.length > 1 || (!!text && !tracks.length));
  const mixed = others && lists.length + settings.length + actions.length > 0;
  const take = <T>(rows: readonly T[], own: Filter) =>
    rows.slice(0, filter === own ? most : mixed ? 5 : 0);
  return [
    ...take(tracks, filter === "all" && !mixed ? "all" : "tracks").map(
      (song): Hit => ({ kind: "track", id: "track:" + song.id, song }),
    ),
    ...take(lists, "playlists").map((list): Hit => ({
      kind: "list",
      id: "list:" + list.key,
      list,
    })),
    ...take(actions, "actions").map((action): Hit => ({
      kind: "action",
      id: "action:" + action.id,
      action,
    })),
    ...take(settings, "settings").map((setting): Hit => ({
      kind: "setting",
      id: "setting:" + setting.key,
      setting,
    })),
  ];
}
