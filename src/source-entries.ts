import { useMemo, useState } from "react";
import { useHidden } from "./use-hidden";
import { historyGroup, useHistoryLists } from "./history-library";
import type { Library, Role } from "./api";
import {
  links,
  providerNames,
  providers,
  type LinkedLibrary,
  type Playlist,
} from "./music";
import type { Folder } from "./folder-tree";
import { ownGroups, type PlaylistGroup } from "./library-notes";
import { beatportFolder, playlistRows } from "./playlist-tree";
import { listIndex, rankTree } from "./quick-search";
import { roomLists, type ElsewhereList } from "./shared-browser";
import { isComputer } from "./computer-rows";
import { useFriendVault } from "./friend-client";
import { friendSource, libraries } from "./friend-library";
import type { Friend } from "./friend-vault";
import {
  arrivals,
  flat,
  listSources,
  personKey,
  type Source,
} from "./source-sections";

export type Entry =
  | { kind: "history"; key: string; name: string; depth: number }
  | { kind: "room"; key: string; crate: ElsewhereList; depth: number }
  // All tracks of a library.
  | {
      kind: "beatport" | "collection" | "external";
      key: string;
      name: string;
      depth: 0;
    }
  // One of the DJ's folders. Without open it has nothing inside.
  | {
      kind: "folder";
      key: string;
      name: string;
      depth: number;
      open?: boolean;
      place?: string;
    }
  | { kind: "missing"; key: string; depth: 0 }
  | { kind: "friend"; key: string; friend: Friend; depth: 0 }
  | {
      kind: "list" | "demo" | "bpSet";
      key: string;
      list: Playlist;
      depth: number;
    }
  | {
      kind: "branch";
      group?: PlaylistGroup;
      key: string;
      name: string;
      depth: number;
      open: boolean;
    }
  // The heading of a source.
  | { kind: "section"; key: string; source: Source; depth: 0; open: boolean }
  | {
      kind: "setup" | "local" | "hidden";
      key: string;
      depth: 0;
    };
const lists = ["room", "list", "demo", "bpSet", "history", "friend"];
export const section = "section:";
export const groupKey = (key: string) => "group:" + key;
const noFolds: ReadonlyMap<string, boolean> = new Map();

type IsOpen = (key: string, normal: boolean) => boolean;
function myEntries(
  natives: Playlist[] | undefined,
  groups: PlaylistGroup[] | undefined,
  practice: Playlist[],
  showPractice: boolean,
  isOpen: IsOpen,
): Entry[] {
  const own: Entry[] = [];
  for (const { group, lists } of ownGroups(natives ?? [], groups)) {
    if (group) {
      const key = groupKey(group.key),
        open = isOpen(key, true);
      own.push({
        kind: "branch",
        key,
        group,
        name: group.name,
        depth: 0,
        open,
      });
      if (!open) continue;
    }
    for (const list of lists)
      own.push({ kind: "list", key: list.key, list, depth: group ? 1 : 0 });
  }
  if (!practice.length) return own;
  const key = "practice";
  const open = isOpen(key, showPractice);
  own.push({ kind: "branch", key, name: "Practice sets", depth: 0, open });
  if (open)
    for (const list of practice)
      own.push({ kind: "demo", key: list.key, list, depth: 1 });
  return own;
}

function beatportEntries(
  beatport: Library["beatport"],
  calm: boolean,
  isOpen: IsOpen,
): Entry[] {
  const shelf: Entry[] = [
    { kind: "beatport", key: "beatport", name: "Beatport", depth: 0 },
  ];
  // Playlists Rekordbox has never cached stay closed so they do not bury
  // the rest.
  const groups = ["", "From Rekordbox", "Not cached yet"]
    .map((name) => ({
      name,
      lists: (beatport?.lists ?? []).filter((l) => beatportFolder(l) === name),
    }))
    .filter((g) => g.lists.length);
  for (const { name, lists } of groups) {
    const key = "bp-group-" + name;
    const bare = !name || groups.length === 1;
    const open = bare || isOpen(key, !calm && name === "From Rekordbox");
    if (!bare)
      shelf.push({
        kind: "branch",
        key,
        name: `${name} (${lists.length.toLocaleString()})`,
        depth: 0,
        open,
      });
    if (open)
      for (const list of lists)
        shelf.push({
          kind: "bpSet",
          key: list.key,
          list,
          depth: bare ? 0 : 1,
        });
  }
  return shelf;
}

function folderEntries(folders: Folder[], isOpen: IsOpen): Entry[] {
  const paths: Entry[] = [{ kind: "local", key: "local", depth: 0 }];
  const add = (rows: Folder[], depth: number) => {
    for (const { key, name, place, folders } of rows) {
      const open = folders.length ? isOpen(key, false) : undefined;
      paths.push({ kind: "folder", key, name, place, depth, open });
      if (open) add(folders, depth + 1);
    }
  };
  add(folders, 0);
  return paths;
}

function searchOwner(
  source: Source,
  list: { text: string; place?: string },
  query: string,
) {
  const owner = source.key === "you" ? "Mine" : source.name;
  // The folder it was found by, if its own name does not say.
  const missing = query.split(/\s+/).filter((w) => !list.text.includes(w));
  const folder = list.place
    ?.split(" › ")
    .slice(1)
    .findLast((f) => missing.some((w) => f.toLowerCase().includes(w)));
  return folder && folder !== owner ? owner + " · " + folder : owner;
}

function listCount(
  lib: Library,
  practice: Playlist[],
  room: Map<string, ElsewhereList>,
) {
  return links(lib.catalog).reduce(
    (n, { link }) => n + link.lists.length,
    room.size +
      practice.length +
      (lib.catalog?.playlists?.length ?? 0) +
      (lib.beatport?.lists.length ?? 0),
  );
}

function rekordboxInstalled(lib: Library) {
  return !!(
    lib.discovery?.installed ||
    lib.discovery?.files.length ||
    lib.discovery?.database
  );
}

export function useSourceEntries(
  lib: Library,
  practice: Playlist[],
  source: string,
  folders: Folder[],
  find: string,
  room: Map<string, ElsewhereList>,
  folds: ReadonlyMap<string, boolean>,
  calm: boolean,
) {
  const query = find.trim().toLowerCase();
  const searching = !!query;
  const showHidden = useHidden(lib).size > 0 || source === "hidden";
  const history = useHistoryLists(
    searching || !!folds.get(section + "history"),
  );
  const shared = useFriendVault().value?.friends;
  const friends = useMemo(() => libraries(shared), [shared]);
  const index = useMemo(
    () =>
      searching
        ? [
            ...listIndex(lib, [...room.values()]),
            ...friends.map(({ memberId, displayName: name }) => {
              const text = name.toLowerCase();
              const key = friendSource(memberId);
              return { key, name, text, words: " " + text, all: text };
            }),
            ...[...history.sets, ...history.sessions].map(({ key, name }) => {
              const text = name.toLowerCase();
              const place =
                historyGroup(key) === "history-sets" ? "Sets" : "Sessions";
              return {
                key,
                name,
                text,
                words: " " + text,
                place: "History › " + place,
                all: text + " " + place.toLowerCase(),
              };
            }),
          ]
        : [],
    [searching, lib, room, history, friends],
  );
  const total = listCount(lib, practice, room) + friends.length;
  const connected = lib.catalog?.linked,
    natives = lib.catalog?.playlists,
    others = lib.catalog?.collections;

  const installed = rekordboxInstalled(lib);
  const showPractice =
    source.startsWith("practice-") || (!natives?.length && !connected);
  const crowd = useMemo(() => {
    const out = new Map<
      string,
      { owner: string; name: string; crates: ElsewhereList[] }
    >();
    for (const crate of room.values()) {
      const key = personKey(crate);
      const known = out.get(key);
      if (known) known.crates.push(crate);
      else
        out.set(key, { owner: crate.owner, name: crate.name, crates: [crate] });
    }
    return out;
  }, [room]);
  const [came, setCame] = useState<string[]>([]);
  const people = arrivals(
    came,
    [...crowd.keys()].filter((key) => !isComputer(key)),
  );
  if (people !== came) setCame(people);
  // Everything the DJ can choose between.
  const sources = useMemo(() => {
    const linked = links(lib.catalog).map(({ key, link }) => ({
      key,
      name: key === "xml" ? "Rekordbox" : providerNames[key],
      count: link.lists.length,
    }));
    const { beatport, discovery } = lib;
    const list = listSources({
      own: (natives?.length ?? 0) + practice.length,
      people: people.flatMap((key) => {
        const p = crowd.get(key);
        return p
          ? [{ ...p, owner: p.owner as Role, count: p.crates.length }]
          : [];
      }),
      links: linked,
      beatport:
        beatport && (beatport.tracks.length || discovery?.personal)
          ? beatport.lists.length
          : undefined,
      computers: [...crowd].flatMap(([key, { name, crates }]) =>
        isComputer(key)
          ? [{ key, name, count: crates.length, offline: crates[0].offline }]
          : [],
      ),
      folders: folders.length > 0,
      friends: friends.length,
    });
    list.push({ key: "history", name: "History" });
    return list;
  }, [lib, natives, practice, people, crowd, folders, friends]);
  // The rows of each source, flat from the left edge.
  const parts = useMemo(() => {
    const parts = new Map<string, Entry[]>();
    const isOpen = (key: string, normal: boolean) =>
      searching || (folds.get(key) ?? normal);
    const folded = searching ? noFolds : folds;
    parts.set(
      "you",
      myEntries(natives, lib.catalog?.folders, practice, showPractice, isOpen),
    );
    for (const [key, { crates }] of crowd) {
      const shared = roomLists(crates);
      const rows = flat(
        (open) => playlistRows(shared, undefined, open, key),
        folded,
        (r) => r.kind === "list" && r.list.crate.key === "all",
      );
      parts.set(
        key,
        rows.map((r) =>
          r.kind === "branch"
            ? r
            : { kind: "room", key: r.key, crate: r.list.crate, depth: r.depth },
        ),
      );
    }
    function library(
      kind: "collection" | "external",
      key: string,
      name: string,
      { lists, outline, missing }: LinkedLibrary,
    ) {
      const rows: Entry[] = [{ kind, key, name, depth: 0 }];
      if (missing)
        rows.push({
          kind: "missing",
          key: key === "xml" ? "missing" : key + "-missing",
          depth: 0,
        });
      const open = searching || !calm;
      rows.push(
        ...flat(
          (folds) => playlistRows(lists, outline, folds, undefined, open),
          folded,
        ),
      );
      parts.set(key, rows);
    }
    if (connected) library("collection", "xml", "Rekordbox", connected);
    for (const key of providers) {
      const linked = others?.[key]?.link;
      if (linked) library("external", key, providerNames[key], linked);
    }
    parts.set("beatport", beatportEntries(lib.beatport, calm, isOpen));
    parts.set("paths", folderEntries(folders, isOpen));
    parts.set(
      "friends",
      friends.map((friend) => ({
        kind: "friend",
        key: friendSource(friend.memberId),
        friend,
        depth: 0,
      })),
    );
    const historyRows: Entry[] = [];
    for (const [name, rows] of [
      ["Sets", history.sets],
      ["Sessions", history.sessions],
    ] as const) {
      const key = "history-" + name.toLowerCase();
      const open = isOpen(key, true);
      historyRows.push({
        kind: "branch",
        key,
        name: name + " · " + rows.length,
        depth: 0,
        open,
      });
      if (open)
        for (const item of rows)
          historyRows.push({
            kind: "history",
            key: item.key,
            name: item.name,
            depth: 1,
          });
    }
    parts.set("history", historyRows);
    return parts;
  }, [
    friends,
    history,
    searching,
    crowd,
    natives,
    connected,
    others,
    practice,
    showPractice,
    folds,
    calm,
    folders,
    lib.beatport,
    lib.catalog?.folders,
  ]);
  // What a search found, with the source of each list.
  const found = useMemo(() => {
    if (!query) return;
    const texts = new Map(index.map((l) => [l.key, l]));
    const rows = sources.flatMap((source) =>
      (parts.get(source.key) ?? []).flatMap((entry) => {
        if (!lists.includes(entry.kind)) return [];
        const list = texts.get(entry.key) ?? { text: "", all: "" };
        return [{ entry, source, list }];
      }),
    );
    return rankTree(rows, query);
  }, [query, index, sources, parts]);
  const { entries, whose } = useMemo(() => {
    const whose = new Map<string, { source: Source; name: string }>();
    const entries: Entry[] = [];
    const out = { entries, whose };
    if (found) {
      for (const { entry, source, list } of found) {
        const name = searchOwner(source, list, query);
        whose.set(entry.key, { source, name });
        entries.push({ ...entry, depth: 0 });
      }
      return out;
    }
    for (const source of sources) {
      const key = section + source.key;
      const open = folds.get(key) ?? source.key !== "history";
      entries.push({ kind: "section", key, source, depth: 0, open });
      if (open) entries.push(...(parts.get(source.key) ?? []));
    }
    if (installed && !connected)
      entries.push({ kind: "setup", key: "setup", depth: 0 });
    if (showHidden) entries.push({ kind: "hidden", key: "hidden", depth: 0 });
    return out;
  }, [found, query, parts, sources, folds, installed, connected, showHidden]);
  return { query, entries, sources, crowd, natives, whose, total };
}
