import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import type { Library, Role } from "./api";
import {
  links,
  providerNames,
  providers,
  type LinkedLibrary,
  type Playlist,
} from "./music";
import type { Folder } from "./folder-tree";
import { useTextScale } from "./display";

import {
  beatportFolder,
  parentFolders,
  playlistRows,
  searchFrom,
} from "./playlist-tree";
import { listIndex, rankTree } from "./quick-search";
import { roomLists, type RoomSource } from "./shared-browser";
import { useComputers, type Computer } from "./computers";
import { computerSource } from "./computer-rows";
import {
  arrivals,
  beside,
  everything,
  flat,
  listSources,
  personKey,
  short,
  whoLeft,
  type Source,
} from "./source-sections";
type Entry =
  | { kind: "room"; key: string; crate: RoomSource; depth: number }
  | { kind: "computer"; key: string; computer: Computer; depth: 0 }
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
  | {
      kind: "list" | "demo" | "bpSet";
      key: string;
      list: Playlist;
      depth: number;
    }
  | {
      kind: "branch";
      key: string;
      name: string;
      depth: number;
      open: boolean;
    }
  // One source among all of them.
  | { kind: "section"; key: string; source: Source; depth: 0 }
  // The person whose source this was is no longer there.
  | { kind: "left"; key: string; name: string; depth: 0 }
  | {
      kind: "setup" | "heading" | "local";
      key: string;
      depth: 0;
    };
const lists = ["room", "computer", "list", "demo", "bpSet"];
const section = "section:";
const noFolds: ReadonlyMap<string, boolean> = new Map();
/** What the DJ opened or closed in one pane, kept with that pane. */
export type Folds = {
  saved: Record<string, boolean>;
  /** Linked libraries stay closed until the DJ opens them. */
  calm: boolean;
  save: (
    change: (last: Record<string, boolean>) => Record<string, boolean>,
  ) => void;
  /** The source in view. Empty for all of them. */
  source: string;
  choose: (source: string) => void;
};
export type WalkSources = {
  /** Enters a source, or opens or closes a folder. False if it is neither. */
  expand: (key: string) => boolean;
  /** Goes back to all sources. False if they show already. */
  leave: () => boolean;
  /** Moves the knob. Returns the list to show, if it is on one. */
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
  folders: Folder[],
  walk: Ref<WalkSources>,
  find: string,
  search: (find: null) => void,
  room: Map<string, RoomSource>,
  { saved, calm, save, source: picked, choose: pickSource }: Folds,
) {
  const [wanted, want] = useState<string>();
  const viewport = useRef<HTMLElement>(null),
    header = useRef<HTMLDivElement>(null),
    bar = useRef<HTMLDivElement>(null);
  const [offset, scroll] = useState(0),
    [height, resize] = useState(320);
  const folds = useMemo(() => new Map(Object.entries(saved)), [saved]);
  const row = Math.ceil(22 * (1 + (useTextScale() - 1) * 0.88));
  const query = find.trim().toLowerCase();
  const searching = !!query;
  const index = useMemo(
    () => (searching ? listIndex(lib, [...room.values()]) : []),
    [searching, lib, room],
  );
  const total = links(lib.catalog).reduce(
    (n, { link }) => n + link.lists.length,
    room.size +
      practice.length +
      (lib.catalog?.playlists?.length ?? 0) +
      (lib.beatport?.lists.length ?? 0),
  );
  const connected = lib.catalog?.linked,
    natives = lib.catalog?.playlists,
    others = lib.catalog?.collections;

  const installed = !!(
    lib.discovery?.installed ||
    lib.discovery?.files.length ||
    lib.discovery?.database
  );
  const showPractice =
    source.startsWith("practice-") || (!natives?.length && !connected);
  const { computers: known } = useComputers();
  const computers = useMemo(() => known.filter((c) => !c.serves), [known]);
  const crowd = useMemo(() => {
    const out = new Map<
      string,
      { owner: Role; name: string; crates: RoomSource[] }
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
  const people = arrivals(came, [...crowd.keys()]);
  if (people !== came) setCame(people);
  // Everything the DJ can choose between.
  const sources = useMemo(() => {
    const linked = links(lib.catalog).map(({ key, link }) => ({
      key,
      name: key === "xml" ? "Rekordbox" : providerNames[key],
      count: link.lists.length,
    }));
    const { beatport, discovery } = lib;
    return listSources({
      own: (natives?.length ?? 0) + practice.length,
      people: people.flatMap((key) => {
        const p = crowd.get(key);
        return p ? [{ ...p, count: p.crates.length }] : [];
      }),
      links: linked,
      beatport:
        beatport && (beatport.tracks.length || discovery?.personal)
          ? beatport.lists.length
          : undefined,
      computers: computers.length,
      folders: folders.length > 0,
    });
  }, [lib, natives, practice, people, crowd, computers, folders]);
  // One source needs no row.
  const several = sources.length > 1;
  const current =
    several && sources.some((s) => s.key === picked) ? picked : "";
  const [lastLeft, setLeft] = useState("");
  // They may be back, after a lost connection for one.
  const left = sources.some((s) => s.owner && s.name === lastLeft)
    ? ""
    : lastLeft;
  // The source or folder the knob is on. It has no tracks to show. The ref is
  // for a turn and a press that come before the next drawing.
  const [aimed, setAimed] = useState("");
  const aiming = useRef("");
  const aim = useCallback((key: string) => {
    aiming.current = key;
    setAimed(key);
  }, []);
  // Scrolled down, the row is at the top. A short source keeps it there, so
  // that no button moves away from the pointer.
  const [least, keep] = useState(0);
  const chooseSource = useCallback(
    (key: string) => {
      const el = viewport.current;
      keep(
        el?.scrollTop ? el.clientHeight - (bar.current?.offsetHeight ?? 0) : 0,
      );
      setLeft("");
      aim("");
      pickSource(key);
    },
    [pickSource, aim],
  );
  const gone = whoLeft(picked, sources);
  useEffect(() => {
    if (gone === undefined) return;
    chooseSource("");
    setLeft(gone);
  }, [gone, chooseSource]);
  /** The source a list or folder is in. Empty if it has none. */
  const home = useCallback(
    (key: string) => {
      const crate = room.get(key);
      const inside = (f: Folder) => (key + "\\").startsWith(f.key + "\\");
      const at = crate
        ? personKey(crate)
        : key.startsWith("mine-") || practice.some((l) => l.key === key)
          ? "you"
          : lib.beatport?.lists.some((l) => l.key === key)
            ? "beatport"
            : key === "local" || folders.some(inside)
              ? "paths"
              : (links(lib.catalog).find((l) =>
                  l.link.lists.some((l) => l.key === key),
                )?.key ??
                (computers.some((c) => computerSource(c.id) === key)
                  ? "computers"
                  : key));
      return sources.some((s) => s.key === at) ? at : "";
    },
    [room, sources, practice, lib, folders, computers],
  );
  // A playlist opened from elsewhere, or just made, brings its source along.
  const was = useRef(source);
  useEffect(() => {
    if (was.current === source) return;
    was.current = source;
    setLeft("");
    const at = home(source);
    if (current && !searching && at && at !== current) chooseSource(at);
  }, [source, current, searching, home, chooseSource]);
  // The rows of each source, flat from the left edge.
  const parts = useMemo(() => {
    const parts = new Map<string, Entry[]>();
    const isOpen = (key: string, normal: boolean) =>
      searching || (folds.get(key) ?? normal);
    const folded = searching ? noFolds : folds;
    const own: Entry[] = (natives ?? []).map((list) => ({
      kind: "list",
      key: list.key,
      list,
      depth: 0,
    }));
    if (practice.length) {
      const key = "practice";
      const open = isOpen(key, showPractice);
      own.push({ kind: "branch", key, name: "Practice sets", depth: 0, open });
      if (open)
        for (const list of practice)
          own.push({ kind: "demo", key: list.key, list, depth: 1 });
    }
    parts.set("you", own);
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
    const shelf: Entry[] = [
      { kind: "beatport", key: "beatport", name: "Beatport", depth: 0 },
    ];
    // Playlists Rekordbox has never cached stay closed so they do not bury
    // the rest.
    const groups = ["", "From Rekordbox", "Not cached yet"]
      .map((name) => ({
        name,
        lists: (lib.beatport?.lists ?? []).filter(
          (l) => beatportFolder(l) === name,
        ),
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
    parts.set("beatport", shelf);
    parts.set(
      "computers",
      computers.map((computer) => ({
        kind: "computer",
        key: computerSource(computer.id),
        computer,
        depth: 0,
      })),
    );
    const paths: Entry[] = [{ kind: "local", key: "local", depth: 0 }];
    const add = (rows: Folder[], depth: number) => {
      for (const { key, name, place, folders } of rows) {
        const open = folders.length ? isOpen(key, false) : undefined;
        paths.push({ kind: "folder", key, name, place, depth, open });
        if (open) add(folders, depth + 1);
      }
    };
    add(folders, 0);
    parts.set("paths", paths);
    return parts;
  }, [
    searching,
    computers,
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
  ]);
  // What a search found, with the source of each list.
  const found = useMemo(() => {
    if (!query) return;
    const texts = new Map(index.map((l) => [l.key, l]));
    // The source in view comes first.
    const here = (s: Source) => +(s.key === current);
    const rows = sources
      .toSorted((a, b) => here(b) - here(a))
      .flatMap((source) =>
        (parts.get(source.key) ?? []).flatMap((entry) => {
          if (!lists.includes(entry.kind)) return [];
          const name =
            entry.kind === "computer" ? entry.computer.name.toLowerCase() : "";
          const list = texts.get(entry.key) ?? { text: name, all: name };
          return [{ entry, source, list }];
        }),
      );
    return rankTree(rows, query);
  }, [query, index, sources, parts, current]);
  const { entries, previews, whose } = useMemo(() => {
    const previews = new Map<string, string>();
    const whose = new Map<string, { source: Source; name: string }>();
    const entries: Entry[] = [];
    const out = { entries, previews, whose };
    if (found) {
      for (const { entry, source, list } of found) {
        const owner = source.key === "you" ? "Mine" : source.name;
        // The folder it was found by, if its own name does not say.
        const missing = query
          .split(/\s+/)
          .filter((w) => !list.text.includes(w));
        const folder =
          "place" in list &&
          list.place
            .split(" › ")
            .slice(1)
            .findLast((f) => missing.some((w) => f.toLowerCase().includes(w)));
        const name =
          folder && folder !== owner ? owner + " · " + folder : owner;
        whose.set(entry.key, { source, name });
        entries.push({ ...entry, depth: 0 });
      }
      return out;
    }
    if (current) {
      entries.push(...(parts.get(current) ?? []));
      return out;
    }
    if (left) entries.push({ kind: "left", key: "left", name: left, depth: 0 });
    // Alone, the DJ's own playlists are all here, as many as fit.
    const alone = !sources.some((s) => s.owner);
    for (const source of sources) {
      const rows = parts.get(source.key) ?? [];
      if (!several || (alone && source.key === "you")) {
        if (source.key !== "paths") entries.push(...rows);
        continue;
      }
      const key = section + source.key;
      entries.push({ kind: "section", key, source, depth: 0 });
      for (const entry of short(rows)) {
        previews.set(entry.key, source.key);
        entries.push(entry);
      }
    }
    if (installed && !connected)
      entries.push({ kind: "setup", key: "setup", depth: 0 });
    if (!several || !folders.length)
      entries.push(
        { kind: "heading", key: "paths", depth: 0 },
        ...(parts.get("paths") ?? []),
      );
    return out;
  }, [
    found,
    query,
    parts,
    sources,
    several,
    current,
    left,
    installed,
    connected,
    folders,
  ]);
  const toggle = useCallback(
    (key: string, open: boolean) => {
      // From the view of everything, a folder opens in its own source.
      const preview = previews.get(key);
      if (preview) {
        const knob = aiming.current;
        chooseSource(preview);
        aim(knob);
        want(key);
      }
      save((last) => ({ ...last, [key]: !!preview || !open }));
    },
    [previews, chooseSource, aim, save],
  );
  const demo = !!lib.demos.length;
  const stops = useMemo(() => {
    const out = [{ key: "all", index: -2 }];
    if (demo) out.push({ key: "demo", index: -1 });
    entries.forEach(({ kind, key }, index) => {
      if (!["heading", "setup", "left"].includes(kind))
        out.push({ key, index });
    });
    return out;
  }, [entries, demo]);
  // Where the tree was before a search. Fewer rows move it on their own.
  const place = useRef(0);
  const onScroll = useCallback(() => {
    const el = viewport.current;
    if (!el) return;
    resize(el.clientHeight);
    // The search bar stays in view, over the rows scrolled under it.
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
      const covered = bar.current?.offsetHeight ?? 0;
      const y =
        index < 0 ? 0 : (header.current?.offsetHeight ?? 0) + index * row;
      if (y < el.scrollTop) el.scrollTop = y;
      if (y + covered + row > el.scrollTop + el.clientHeight)
        el.scrollTop = y + covered + row - el.clientHeight;
      onScroll();
    },
    [row, onScroll],
  );
  const reveal = useCallback(
    (key: string) => {
      const parents = links(lib.catalog).flatMap((library) =>
        library.link.lists.some((l) => l.key === key)
          ? parentFolders(library.link.lists, library.link.outline, key)
          : [],
      );
      const crate = room.get(key);
      if (crate) {
        const own = roomLists(crowd.get(personKey(crate))?.crates ?? []);
        parents.push(...parentFolders(own, undefined, key, personKey(crate)));
      }
      if (practice.some((l) => l.key === key)) parents.push("practice");
      const set = lib.beatport?.lists.find((l) => l.key === key);
      if (set) parents.push("bp-group-" + beatportFolder(set));
      if (parents.length)
        save((last) => ({
          ...last,
          ...Object.fromEntries(parents.map((parent) => [parent, true])),
        }));
      search(null);
      chooseSource(home(key));
      want(key);
    },
    [lib, room, crowd, practice, search, save, home, chooseSource],
  );
  const expand = useCallback(
    (from: string) => {
      const key = aiming.current || from;
      if (key.startsWith(section)) {
        chooseSource(key.slice(section.length));
        // The next turn goes to the first row.
        aim(key);
        return true;
      }
      const row = entries.find((e) => e.key === key);
      if (row?.kind !== "branch" && !(row?.kind === "folder" && !row.open))
        return false;
      if (row.open === undefined) return false;
      toggle(key, row.open);
      return true;
    },
    [entries, toggle, chooseSource, aim],
  );
  useImperativeHandle(
    walk,
    () => ({
      step: (from, by) => {
        const pos = stops.findIndex((s) => s.key === (aiming.current || from));
        // From elsewhere, down goes to the first row under the switch.
        const first = stops.findIndex((s) => s.index >= 0);
        const to = pos >= 0 ? pos + by : by > 0 ? first + by - 1 : 0;
        const next = stops[Math.max(0, Math.min(stops.length - 1, to))];
        if (!viewport.current || !next) return;
        const { kind } = entries[next.index] ?? {};
        const passing = kind === "section" || kind === "branch";
        aim(passing ? next.key : "");
        bring(next.index);
        return passing ? undefined : next.key;
      },
      reveal,
      expand,
      leave: () => {
        if (!current) return false;
        const key = section + current;
        chooseSource("");
        // The DJ's own playlists have no name row while nobody shares.
        if (current !== "you" || sources.some((s) => s.owner)) {
          aim(key);
          want(key);
        }
        return true;
      },
    }),
    [
      stops,
      entries,
      bring,
      reveal,
      expand,
      current,
      sources,
      chooseSource,
      aim,
    ],
  );
  // A search starts at the top. Clearing it returns to where the tree was.
  useLayoutEffect(() => {
    viewport.current!.scrollTop = query ? 0 : place.current;
    onScroll();
  }, [query, onScroll]);
  // Another source starts at its top, with the switch still in view.
  useLayoutEffect(() => {
    const el = viewport.current!;
    el.scrollTop = Math.min(el.scrollTop, header.current!.offsetHeight);
  }, [current]);
  // After the folders above it have opened.
  useLayoutEffect(() => {
    if (!wanted) return;
    want(undefined);
    const at = entries.findIndex((entry) => entry.key === wanted);
    if (at >= 0) bring(at);
  }, [wanted, entries, bring]);
  // The first list is marked until an arrow key moves on. If the current one
  // goes away, none is, so Enter can't open another by mistake.
  const [chosen, choose] = useState({ query, key: "" });
  const hits = query ? entries.length : 0;
  const at =
    chosen.query === query && chosen.key
      ? entries.findIndex((e) => e.key === chosen.key)
      : 0;
  const mark = (by: number) => {
    const next = Math.max(0, Math.min(hits - 1, at + by));
    if (!hits) return;
    choose({ query, key: entries[next].key });
    bring(next);
  };
  const count = Math.ceil(height / row) + 16;
  const start = Math.max(0, Math.min(entries.length - count, offset - 8));
  return {
    viewport,
    header,
    row,
    start,
    entries: entries.slice(start, start + count),
    total: entries.length,
    least,
    onScroll: () => {
      if (!query) place.current = viewport.current!.scrollTop;
      onScroll();
    },
    toggle,
    reveal,
    bar,
    /** Enough lists to keep the search field on screen. */
    many: total >= searchFrom,
    hits,
    marked: query ? entries[at]?.key : undefined,
    mark,
    /** Whose each list is that a search found. */
    whose,
    aimed,
    /** The mouse takes over from the knob. */
    letGo: () => aim(""),
    left,
    sources: several ? [everything, ...sources] : [],
    chosen: current,
    chooseSource: (key: string) => {
      // Of a list being searched for, only the source is wanted now.
      if (query) search(null);
      place.current = 0;
      chooseSource(key);
    },
    stepSource: (by: number) => {
      if (several)
        chooseSource(beside(["", ...sources.map((s) => s.key)], current, by));
    },
  };
}
