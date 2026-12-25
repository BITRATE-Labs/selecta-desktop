import {
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import type { Library } from "./api";
import { links, providers, type Provider, type Playlist } from "./music";
import { useTextScale } from "./display";

import { beatportFolder, parentFolders, playlistRows } from "./playlist-tree";
import type { RoomSource } from "./shared-browser";
import { useComputers, type Computer } from "./computers";
import { computerSource } from "./computer-rows";
type Entry =
  | { kind: "room"; key: string; crate: RoomSource; depth: number }
  | { kind: "computer"; key: string; computer: Computer; depth: 0 }
  | { kind: "external"; key: Provider; depth: 0 }
  | {
      kind: "list" | "demo" | "bpSet";
      key: string;
      list: Playlist;
      depth: number;
    }
  | { kind: "branch"; key: string; name: string; depth: number; open: boolean }
  | {
      kind:
        | "beatport"
        | "collection"
        | "missing"
        | "setup"
        | "heading"
        | "local"
        | "folder";
      key: string;
      depth: 0;
    };
export type WalkSources = {
  step: (from: string, by: number) => string | undefined;
  /** Opens the folders around a playlist and scrolls to it. */
  reveal: (key: string) => void;
};

// The browser controller advances through the same logical rows as the
// keyboard, independent of the small number of mounted buttons.
export function useSources(
  lib: Library,
  practice: Playlist[],
  source: string,
  folders: string[],
  walk: Ref<WalkSources>,
  find: string,
  search: (find: null) => void,
  room: Map<string, RoomSource>,
) {
  const [wanted, want] = useState<string>();
  const viewport = useRef<HTMLElement>(null),
    header = useRef<HTMLDivElement>(null);
  const [offset, scroll] = useState(0),
    [height, resize] = useState(320);
  const [folds, fold] = useState<Map<string, boolean>>(() => new Map());
  const row = Math.ceil(22 * (1 + (useTextScale() - 1) * 0.88));
  const toggle = (key: string, open: boolean) =>
    fold((last) => new Map(last).set(key, !open));
  const connected = lib.catalog?.linked,
    natives = lib.catalog?.playlists,
    others = lib.catalog?.collections;

  const found = !!(
    lib.discovery?.installed ||
    lib.discovery?.files.length ||
    lib.discovery?.database
  );
  const showPractice =
    source.startsWith("practice-") || (!natives?.length && !connected);
  const { computers } = useComputers();
  const entries = useMemo(() => {
    const out: Entry[] = [];
    const query = find.trim().toLowerCase();
    for (const computer of computers)
      if (!computer.serves && computer.name.toLowerCase().includes(query))
        out.push({
          kind: "computer",
          key: computerSource(computer.id),
          computer,
          depth: 0,
        });
    if (room.size) {
      const open = folds.get("room") ?? true;
      if (!query)
        out.push({
          kind: "branch",
          key: "room",
          name: "Shared in room",
          depth: 0,
          open,
        });
      if (open || query)
        for (const crate of room.values()) {
          if (
            !query ||
            [crate.name, crate.title].some((v) =>
              v.toLowerCase().includes(query),
            )
          )
            out.push({
              kind: "room",
              key: crate.source,
              crate,
              depth: query ? 0 : 1,
            });
        }
    }
    if (query) {
      function matches(lists: Playlist[], kind: "list" | "demo" | "bpSet") {
        for (const list of lists)
          if (
            [list.name, ...list.folder].some((label) =>
              label.toLowerCase().includes(query),
            )
          )
            out.push({ kind, key: list.key, list, depth: 0 });
      }
      matches(natives ?? [], "list");
      matches(practice, "demo");
      matches(lib.beatport?.lists ?? [], "bpSet");
      matches(connected?.lists ?? [], "list");
      for (const key of providers)
        matches(others?.[key]?.link.lists ?? [], "list");
      return out;
    }
    for (const list of natives ?? [])
      out.push({ kind: "list", key: list.key, list, depth: 0 });
    if (practice.length) {
      const key = "practice";
      const open = folds.get(key) ?? showPractice;
      out.push({ kind: "branch", key, name: "Practice sets", depth: 0, open });
      if (open)
        for (const list of practice)
          out.push({ kind: "demo", key: list.key, list, depth: 1 });
    }

    if (
      lib.beatport &&
      (lib.beatport.tracks.length || lib.discovery?.personal)
    ) {
      out.push({ kind: "beatport", key: "beatport", depth: 0 });
      // Rekordbox's cached playlists fold like its own folders. Those it
      // has never cached stay closed so they do not bury the rest.
      const lists = lib.beatport.lists;
      for (const name of ["", "From Rekordbox", "Not cached yet"]) {
        const group = lists.filter((l) => beatportFolder(l) === name);
        if (!group.length) continue;
        const key = "bp-group-" + name;
        const open = !name || (folds.get(key) ?? name === "From Rekordbox");
        if (name)
          out.push({
            kind: "branch",
            key,
            name: `${name} (${group.length.toLocaleString()})`,
            depth: 1,
            open,
          });
        if (open)
          for (const list of group)
            out.push({
              kind: "bpSet",
              key: list.key,
              list,
              depth: name ? 2 : 1,
            });
      }
    }
    if (connected) {
      out.push({ kind: "collection", key: "xml", depth: 0 });
      if (connected.missing)
        out.push({ kind: "missing", key: "missing", depth: 0 });
      for (const row of playlistRows(connected.lists, connected.outline, folds))
        out.push(row);
    } else if (found) out.push({ kind: "setup", key: "setup", depth: 0 });
    for (const key of providers) {
      const linked = others?.[key]?.link;
      if (!linked) continue;
      out.push({ kind: "external", key, depth: 0 });
      if (linked.missing)
        out.push({ kind: "missing", key: key + "-missing", depth: 0 });
      for (const row of playlistRows(linked.lists, linked.outline, folds))
        out.push(row);
    }
    out.push(
      { kind: "heading", key: "paths", depth: 0 },
      { kind: "local", key: "local", depth: 0 },
    );
    for (const path of folders)
      out.push({ kind: "folder", key: path, depth: 0 });
    return out;
  }, [
    find,
    computers,
    room,
    natives,
    connected,
    others,
    practice,
    showPractice,
    folds,
    found,
    folders,
    lib.beatport,
    lib.discovery?.personal,
  ]);
  const demo = !!lib.demos.length;
  const stops = useMemo(() => {
    const out = [{ key: "all", index: -2 }];
    if (demo) out.push({ key: "demo", index: -1 });
    entries.forEach(({ kind, key }, index) => {
      if (kind !== "branch" && kind !== "heading" && kind !== "setup")
        out.push({ key, index });
    });
    return out;
  }, [entries, demo]);
  const onScroll = useCallback(() => {
    const el = viewport.current;
    if (!el) return;
    resize(el.clientHeight);
    scroll(
      Math.floor((el.scrollTop - (header.current?.offsetHeight ?? 0)) / row),
    );
  }, [row]);
  useLayoutEffect(() => {
    const view = viewport.current!,
      head = header.current!;
    const observer = new ResizeObserver(onScroll);
    observer.observe(view);
    observer.observe(head);
    onScroll();
    return () => observer.disconnect();
  }, [onScroll]);
  const bring = useCallback(
    (index: number) => {
      const el = viewport.current;
      if (!el) return;
      const y =
        index < 0 ? 0 : (header.current?.offsetHeight ?? 0) + index * row;
      if (y < el.scrollTop) el.scrollTop = y;
      if (y + row > el.scrollTop + el.clientHeight)
        el.scrollTop = y + row - el.clientHeight;
      onScroll();
    },
    [row, onScroll],
  );
  useImperativeHandle(
    walk,
    () => ({
      step: (from, by) => {
        const pos = stops.findIndex((s) => s.key === from);
        const next = stops[Math.max(0, Math.min(stops.length - 1, pos + by))];
        if (!viewport.current || !next) return;
        bring(next.index);
        return next.key;
      },
      reveal: (key) => {
        const parents = links(lib.catalog).flatMap(({ link }) =>
          parentFolders(link.lists, link.outline, key),
        );
        if (room.has(key)) parents.push("room");
        if (practice.some((l) => l.key === key)) parents.push("practice");
        const set = lib.beatport?.lists.find((l) => l.key === key);
        if (set) parents.push("bp-group-" + beatportFolder(set));
        fold((last) => {
          const next = new Map(last);
          for (const parent of parents) next.set(parent, true);
          return next;
        });
        search(null);
        want(key);
      },
    }),
    [stops, bring, lib, room, practice, search],
  );
  // After the folders above it have opened.
  useLayoutEffect(() => {
    if (!wanted) return;
    want(undefined);
    const at = entries.findIndex((entry) => entry.key === wanted);
    if (at >= 0) bring(at);
  }, [wanted, entries, bring]);
  const count = Math.ceil(height / row) + 16;
  const start = Math.max(0, Math.min(entries.length - count, offset - 8));
  return {
    viewport,
    header,
    row,
    start,
    entries: entries.slice(start, start + count),
    total: entries.length,
    onScroll,
    toggle,
  };
}
