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
import { flushSync } from "react-dom";
import type { Library } from "./api";
import { links, type Playlist } from "./music";
import type { Folder } from "./folder-tree";
import { useTextScale } from "./display";
import { beatportFolder, parentFolders, searchFrom } from "./playlist-tree";
import { roomLists, type ElsewhereList } from "./shared-browser";
import { turn } from "./browse-focus";
import { beside, personKey } from "./source-sections";
import {
  useSourceEntries,
  groupKey,
  section,
  type Entry,
} from "./source-entries";

/** Rows drawn before and after the ones in view. */
const spare = 8;
const heightOf = (element: HTMLElement | null) => element?.offsetHeight ?? 0;
/** What the DJ opened or closed in one pane, kept with that pane. */
export type Folds = {
  saved: Record<string, boolean>;
  /** Linked libraries stay closed until the DJ opens them. */
  calm: boolean;
  save: (
    change: (last: Record<string, boolean>) => Record<string, boolean>,
  ) => void;
};
export type WalkSources = {
  hasSources: boolean;
  /** Moves the source cursor without unfolding a source until pressed. */
  source: (from: string, by: number, enter: boolean) => void;
  /** Opens or closes a source or a folder. False if it is neither. */
  expand: (key: string) => boolean;
  /** Moves the knob. Returns the list to show, if it is on one. */
  step: (from: string, by: number) => string | undefined;
  /** Opens the folders around a playlist and scrolls to it. */
  reveal: (key: string) => void;
};

// A long jump changes the rendered slice just once. Only animate the
// final few rows, which are already present in the virtual window.
function jumpRows(el: HTMLElement, body: HTMLElement, row: number, to: number) {
  const from = el.scrollTop;
  el.scrollTop = to;
  for (const animation of body.getAnimations()) animation.cancel();
  const delta = el.scrollTop - from;
  if (!delta || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const y = Math.sign(delta) * Math.min(spare * row, Math.abs(delta));
  body.animate(
    { transform: [`translateY(${y}px)`, "none"] },
    { duration: 160, easing: "ease-out" },
  );
}

function followHeading(
  el: HTMLElement,
  index: number,
  heads: readonly { at: number }[],
  header: HTMLElement | null,
  row: number,
) {
  const first = heads.findLast((h) => h.at <= index)?.at;
  if (first) {
    const at = heightOf(header) + first * row;
    if (el.scrollTop < at) el.scrollTop = at;
  }
}
function useMarkedSource(
  query: string,
  entries: Entry[],
  bring: (index: number) => void,
) {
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
  return { hits, marked: query ? entries[at]?.key : undefined, mark };
}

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
  room: Map<string, ElsewhereList>,
  { saved, calm, save }: Folds,
) {
  const [wanted, want] = useState<string>();
  const viewport = useRef<HTMLElement>(null),
    body = useRef<HTMLDivElement>(null),
    topButton = useRef<HTMLButtonElement>(null),
    bottomButton = useRef<HTMLButtonElement>(null),
    header = useRef<HTMLDivElement>(null),
    bar = useRef<HTMLDivElement>(null);
  const [offset, scroll] = useState(0),
    [height, resize] = useState(320);
  const folds = useMemo(() => new Map(Object.entries(saved)), [saved]);
  const row = Math.ceil(22 * (1 + (useTextScale() - 1) * 0.88));
  const { query, entries, sources, crowd, natives, whose, total } =
    useSourceEntries(lib, practice, source, folders, find, room, folds, calm);
  // The source or folder the knob is on. It has no tracks to show. The ref is
  // for a turn and a press that come before the next drawing.
  const [aimed, setAimed] = useState("");
  const aiming = useRef("");
  const aim = useCallback((key: string) => {
    aiming.current = key;
    setAimed(key);
  }, []);
  // The one whose rows are under the bar, or the first.
  const heads = useMemo(
    () =>
      entries.flatMap((e, at) => (e.kind === "section" ? { ...e, at } : [])),
    [entries],
  );
  const head = heads.findLast((h) => h.at <= offset) ?? heads[0];
  const current = head?.source.key ?? "";
  const demo = !!lib.demos.length;
  const stops = useMemo(() => {
    const out = [{ key: "all", index: -2 }];
    if (demo) out.push({ key: "demo", index: -1 });
    entries.forEach(({ kind, key }, index) => {
      if (kind !== "setup") out.push({ key, index });
    });
    return out;
  }, [entries, demo]);
  // Where the tree was before a search. Fewer rows move it on their own.
  const place = useRef(0);
  const [edges, showEdges] = useState<"short" | "start" | "middle" | "end">(
    "short",
  );
  const length = useRef(entries.length);
  const lastPosition = useRef(0);
  const onScroll = useCallback(() => {
    const el = viewport.current;
    if (!el) return;
    // The bar stays in view, over the rows scrolled under it.
    const covered = heightOf(bar.current);
    const top = heightOf(topButton.current);
    const bottom = heightOf(bottomButton.current);
    const height = el.clientHeight - covered - bottom;
    // The last source has extra space for pinning its heading. Stop at
    // the last actual playlist, before that empty tail.
    const end = heightOf(header.current) + length.current * row - height;
    lastPosition.current = Math.max(0, end);
    const short =
      end <= top + bottom + 1 || height + top + bottom < row * 2 + 40;
    showEdges(
      short
        ? "short"
        : el.scrollTop <= 1
          ? "start"
          : el.scrollTop >= end - 1
            ? "end"
            : "middle",
    );
    if (el.style.getPropertyValue("--bar") !== covered + "px")
      el.style.setProperty("--bar", covered + "px");
    resize(height);
    // One pixel for a screen that rounds.
    scroll(Math.floor((el.scrollTop + 1 - heightOf(header.current)) / row));
  }, [row]);
  useLayoutEffect(() => {
    length.current = entries.length;
    onScroll();
  }, [entries.length, onScroll]);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(onScroll);
    for (const { current } of [viewport, header, bar, body])
      observer.observe(current!);
    onScroll();
    return () => observer.disconnect();
  }, [onScroll]);
  const bring = useCallback(
    (index: number, follow = false) => {
      const el = viewport.current;
      if (!el) return;
      const covered = heightOf(bar.current);
      const y = index < 0 ? 0 : heightOf(header.current) + index * row;
      // The heading of its source covers one row more.
      const top = y - (entries[index]?.kind === "section" || query ? 0 : row);
      // A row can be in view below a different source's pinned heading.
      if (follow && !query)
        followHeading(el, index, heads, header.current, row);
      if (top < el.scrollTop) el.scrollTop = top;
      const free = el.clientHeight - heightOf(bottomButton.current);
      if (y + covered + row > el.scrollTop + free)
        el.scrollTop = y + covered + row - free;
      onScroll();
    },
    [row, onScroll, entries, query, heads],
  );
  const toggle = useCallback(
    (key: string, open: boolean) => {
      // A heading in view may be far below its place.
      bring(entries.findIndex((e) => e.key === key));
      save((last) => ({ ...last, [key]: !open }));
    },
    [entries, bring, save],
  );
  const chooseSource = useCallback(
    (key: string, open = true) => {
      // Of a list being searched for, only the source is wanted now.
      if (query) search(null);
      // The knob goes on from here.
      aim(section + key);
      if (open && folds.get(section + key) === false)
        save((last) => ({ ...last, [section + key]: true }));
      want(section + key);
    },
    [query, search, aim, folds, save],
  );
  const reveal = useCallback(
    (key: string) => {
      const parents = links(lib.catalog).flatMap((library) =>
        library.link.lists.some((l) => l.key === key)
          ? [
              section + library.key,
              ...parentFolders(library.link.lists, library.link.outline, key),
            ]
          : [],
      );
      const crate = room.get(key);
      if (crate) {
        const own = roomLists(crowd.get(personKey(crate))?.crates ?? []);
        const from = personKey(crate);
        parents.push(section + from);
        parents.push(...parentFolders(own, undefined, key, from));
      }
      const own = natives?.find((l) => l.key === key);
      if (own) {
        parents.push(section + "you");
        if (own.group) parents.push(groupKey(own.group));
      }
      if (practice.some((l) => l.key === key))
        parents.push(section + "you", "practice");
      const set = lib.beatport?.lists.find((l) => l.key === key);
      if (set)
        parents.push(section + "beatport", "bp-group-" + beatportFolder(set));
      if (parents.length)
        save((last) => ({
          ...last,
          ...Object.fromEntries(parents.map((parent) => [parent, true])),
        }));
      search(null);
      aim("");
      want(key);
    },
    [lib, room, crowd, natives, practice, search, save, aim],
  );
  const expand = useCallback(
    (from: string) => {
      const key = aiming.current || from;
      const row = entries.find((e) => e.key === key);
      if (!row || !("open" in row) || row.open === undefined) return false;
      // An open one of the DJ's folders has tracks to show.
      if (row.kind === "folder" && row.open) return false;
      toggle(key, row.open);
      return true;
    },
    [entries, toggle],
  );
  useImperativeHandle(
    walk,
    () => ({
      hasSources: sources.length > 1,
      source: (from, by, enter) => {
        if (sources.length < 2) return;
        const key = aiming.current || from;
        const at = entries.findIndex((e) => e.key === key);
        const owner =
          heads.findLast((h) => h.at <= at)?.source ?? whose.get(key)?.source;
        const fromKey = key.startsWith(section)
          ? key.slice(section.length)
          : (owner?.key ?? current);
        const start = sources.findIndex((s) => s.key === fromKey);
        const next = sources[turn(Math.max(0, start), by, sources.length)].key;
        // A turn can share the press's controller packet. It needs the rows
        // inside the newly opened source before advancing the playlist cursor.
        if (enter && (query || folds.get(section + next) === false))
          flushSync(() => chooseSource(next));
        else chooseSource(next, enter);
      },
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
        bring(next.index, true);
        return passing ? undefined : next.key;
      },
      reveal,
      expand,
    }),
    [
      sources,
      folds,
      query,
      heads,
      whose,
      current,
      chooseSource,
      stops,
      entries,
      bring,
      reveal,
      expand,
      aim,
    ],
  );
  // A search starts at the top. Clearing it returns to where the tree was.
  useLayoutEffect(() => {
    viewport.current!.scrollTop = query ? 0 : place.current;
    onScroll();
  }, [query, onScroll]);
  // Who comes or goes above the source in view moves nothing in it.
  const last = useRef<typeof head>(undefined);
  useLayoutEffect(() => {
    const was = last.current;
    const now = heads.find((h) => h.key === was?.key);
    const el = viewport.current!;
    if (was && now && now.at !== was.at && el.scrollTop) {
      el.scrollTop += (now.at - was.at) * row;
      onScroll();
    }
  }, [heads, row, onScroll]);
  useLayoutEffect(() => {
    if (head) last.current = head;
  }, [head]);
  // A row picked directly is already in reach, even when the previous
  // source is still pinned above it. Only follow external selections.
  const picked = useRef("");
  useEffect(() => {
    if (source !== picked.current) want(source);
    picked.current = "";
  }, [source]);
  // After the folders above it have opened.
  useLayoutEffect(() => {
    if (!wanted) return;
    want(undefined);
    const at = entries.findIndex((entry) => entry.key === wanted);
    if (at < 0) return;
    if (entries[at].kind !== "section") return bring(at, true);
    const el = viewport.current!;
    jumpRows(
      el,
      body.current!,
      row,
      at && header.current!.offsetHeight + at * row,
    );
    onScroll();
  }, [wanted, entries, bring, row, onScroll]);
  const { hits, marked, mark } = useMarkedSource(query, entries, bring);
  const count = Math.ceil(height / row) + 2 * spare;
  const start = Math.max(0, Math.min(entries.length - count, offset - spare));
  const drawn = entries.slice(start, start + count);
  // The heading in view may be the only row drawn of those before the start.
  const above = head && head.at < start;
  return {
    viewport,
    body,
    edges,
    topButton,
    bottomButton,
    jumpTo: (end: boolean) => {
      const el = viewport.current!;
      aim("");
      jumpRows(el, body.current!, row, end ? lastPosition.current : 0);
      if (!query) place.current = el.scrollTop;
      onScroll();
    },
    header,
    row,
    entries: above ? [head, ...drawn] : drawn,
    /** The row after the ones that are not drawn, and their height. */
    first: drawn[0],
    skipped: (start - (above ? 1 : 0)) * row,
    total: entries.length,
    // The last source can be scrolled up to the bar like the others.
    least: heads.length > 1 ? heads.at(-1)!.at * row + height : 0,
    onScroll: () => {
      if (!query) place.current = viewport.current!.scrollTop;
      onScroll();
    },
    toggle,
    bar,
    /** Enough lists to keep the search field on screen. */
    many: total >= searchFrom,
    hits,
    marked,
    mark,
    /** Whose each list is that a search found. */
    whose,
    aimed,
    /** The mouse takes over from the knob. */
    letGo: () => aim(""),
    pickRow: (key: string) => {
      picked.current = query || key === source ? "" : key;
    },
    sources,
    current,
    chooseSource,
    stepSource: (by: number) =>
      chooseSource(
        beside(
          sources.map((s) => s.key),
          current,
          by,
        ),
      ),
  };
}
