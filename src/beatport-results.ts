import { useCallback, useEffect, useMemo, useRef } from "react";
import { songMap, type Library, type Song } from "./api";
import {
  info,
  isReady,
  needsReview,
  type Page,
  type SourceTrack,
  type EntryPoint,
  type Sync,
} from "./beatport";
import { localOptions } from "./beatport-matches";
import { perPage, showRows, type Shown } from "./beatport-view";
import { useMusicPriority } from "./music-folders";
import { useHidden } from "./use-hidden";

export type Tab = "local" | "search" | "lists" | "queue" | "account";
export type Filter =
  "All" | "Need a file" | "Possible copies" | "Review" | "On disk";

export type PageRequest = { view: number; at?: number };

export function findSource(lib: Library, source?: string) {
  return [
    ...(lib.beatport?.lists ?? []),
    ...(lib.catalog?.linked?.lists ?? []),
    ...(lib.catalog?.playlists ?? []),
  ].find((s) => s.key === source);
}

type Query = {
  lib: Library;
  initial: EntryPoint;
  activeSource: ReturnType<typeof findSource>;
  recovery?: SourceTrack;
  tab: Tab;
  catalog?: Page<SourceTrack>;
  q: string;
  filter: Filter;
};

function fileGroup(
  song: Song | undefined,
  possible: boolean,
): Exclude<Filter, "All"> {
  if (isReady(song)) return "On disk";
  if (needsReview(song)) return "Review";
  return possible ? "Possible copies" : "Need a file";
}

// The filter counts describe matches before applying the selected file group.
export function useTrackResults({
  lib,
  initial,
  activeSource,
  recovery,
  tab,
  catalog,
  q,
  filter,
}: Query) {
  const hidden = useHidden(lib);
  const allowed = useCallback(
    (track: Pick<SourceTrack, "id">) => !hidden.hasId("bp:" + track.id),
    [hidden],
  );
  const remote = useMemo(
    () => catalog?.rows.filter(allowed) ?? [],
    [catalog, allowed],
  );
  const tracks = useMemo(() => {
    if (activeSource) {
      const byId = songMap(lib.songs);
      return activeSource.ids.flatMap((key) => {
        const t = byId.get(key);
        // Details open the provider's chosen copy, which may differ from this row.
        if (!t?.beatport || hidden.has(t) || !allowed(t.beatport)) return [];
        return [info(t)];
      });
    }
    const mapped = hidden.visible(lib.beatport?.tracks ?? []).map(info);
    const compare = new Intl.Collator(undefined, {
      numeric: true,
      sensitivity: "base",
    }).compare;
    mapped.sort(
      (a, b) =>
        compare(a.title, b.title) ||
        compare(a.artist, b.artist) ||
        compare(a.id, b.id),
    );
    const extra = recovery ?? initial.item;
    if (extra && allowed(extra) && !lib.beatport?.byId.has(extra.id))
      mapped.unshift(extra);
    return mapped;
  }, [lib, activeSource, initial.item, recovery, hidden, allowed]);
  const optionsFor = useMemo(
    () =>
      localOptions(hidden.visible(lib.songs), lib.catalog?.beatport?.pinned),
    [lib.songs, lib.catalog?.beatport?.pinned, hidden],
  );
  const possible = useMemo(() => {
    const ids = new Set<string>();
    // Search results may not have been saved in a local playlist yet.
    const visibleTracks = tab === "local" ? tracks : remote;
    for (const track of visibleTracks) {
      const file = lib.beatport?.byId.get(track.id);
      if (!isReady(file) && !needsReview(file) && optionsFor(track).length)
        ids.add(track.id);
    }
    return ids;
  }, [tracks, lib.beatport, optionsFor, tab, remote]);
  const local = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const number = /^#([1-9]\d{0,9})$/.exec(needle)?.[1];
    const counts: Record<Filter, number> = {
      All: 0,
      "Need a file": 0,
      "Possible copies": 0,
      Review: 0,
      "On disk": 0,
    };
    const rows: SourceTrack[] = [];
    for (const t of tracks) {
      if (
        number
          ? t.id !== number
          : needle &&
            !(t.artist + " " + t.title + " " + t.id)
              .toLowerCase()
              .includes(needle)
      )
        continue;
      const s = lib.beatport?.byId.get(t.id);
      const kind = fileGroup(s, possible.has(t.id));
      counts.All++;
      counts[kind]++;
      if (filter === "All" || kind === filter) rows.push(t);
    }
    return { rows, counts };
  }, [lib.beatport, tracks, q, filter, possible]);
  const rows = tab === "local" ? local.rows : remote;
  const missing = useMemo(
    () => [
      ...new Set(
        rows
          .filter((t) => {
            const file = lib.beatport?.byId.get(t.id);
            return !isReady(file) && !needsReview(file) && !possible.has(t.id);
          })
          .map((t) => t.id),
      ),
    ],
    [rows, lib.beatport, possible],
  );

  return { tracks, local, rows, optionsFor, possible, missing, allowed };
}

type PageInput = {
  tab: Tab;
  rows: SourceTrack[];
  allowed: (track: SourceTrack) => boolean;
  selection?: string;
  page: PageRequest;
  occurrence: number;
  sync?: Sync;
  folders: boolean;
};

// A sync can keep the old page in place unless it would retain a hidden row.
function keepPage(
  { sync, rows, allowed }: PageInput,
  held?: Shown<SourceTrack>,
) {
  return (
    !!sync?.running && (!held || held.from === rows || held.rows.every(allowed))
  );
}

function useHeldPage(input: PageInput) {
  const { tab, rows, selection, page } = input;
  const chosenIndex = selection
    ? rows.findIndex((t) => t.id === selection)
    : -1;
  const rowArea = useRef<HTMLDivElement>(null);
  const held = useRef<Shown<SourceTrack>>(undefined);
  if (tab === "local")
    held.current = showRows(held.current, rows, {
      view: page.view,
      hold: keepPage(input, held.current),
      first: () =>
        page.at ?? Math.floor(Math.max(0, chosenIndex) / perPage) * perPage,
      // When new rows come in, a row in sight stays in its place: the one with
      // the keyboard focus, else the selected one, else the first.
      keep: () => {
        const area = rowArea.current;
        if (!area) return undefined;
        const box = area.getBoundingClientRect();
        const lines = [...area.children];
        const inSight = (line: Element) => {
          const { top, bottom } = line.getBoundingClientRect();
          return bottom > box.top && top < box.bottom;
        };
        const at = [
          lines.findIndex((line) => line === document.activeElement),
          selection
            ? lines.findIndex((line) => line.matches('[aria-pressed="true"]'))
            : -1,
        ].find((i) => i >= 0 && inSight(lines[i]));
        return at ?? (area.scrollTop ? lines.findIndex(inSight) : undefined);
      },
    });
  const here = tab === "local" ? held.current : undefined;
  const start = here?.start ?? 0;
  const shown = here?.rows ?? rows;

  return { chosenIndex, rowArea, here, start, shown };
}

function selectedRow(
  { rows, selection, occurrence }: PageInput,
  shown: SourceTrack[],
  chosenIndex: number,
) {
  // The selected track can be on another page once more rows came in. Its
  // details stay open.
  const elsewhere = rows[chosenIndex];
  const found =
    selection && shown[occurrence]?.id === selection
      ? occurrence
      : shown.findIndex((t) => t.id === selection);
  const marked = found < 0 && !elsewhere ? 0 : found;
  const selected = shown[marked] ?? elsewhere;

  return { marked, selected };
}

function rowKeys(shown: SourceTrack[]) {
  // By track, so that a row survives when others come in around it. A
  // playlist can hold a track twice.
  const repeats = new Map<string, number>();
  return shown.map((t) => {
    const n = (repeats.get(t.id) ?? 0) + 1;
    repeats.set(t.id, n);
    return t.id + "-" + n;
  });
}

export function useVisiblePage(input: PageInput) {
  const { tab, rows, page, selection, folders } = input;
  const { chosenIndex, rowArea, here, start, shown } = useHeldPage(input);
  const { marked, selected } = selectedRow(input, shown, chosenIndex);
  const keys = rowKeys(shown);
  const fresh = !here || here.from === rows;
  useMusicPriority(
    fresh ? rows : shown,
    marked < 0 ? chosenIndex : fresh ? start + marked : marked,
    !folders,
    true,
  );
  // Only to a row the DJ or another view chose. The first row of a page is
  // marked by itself.
  const chosen =
    selection && selected?.id === selection ? selection : undefined;
  useEffect(() => {
    if (!chosen || document.activeElement?.closest(".bpDetail")) return;
    const current = rowArea.current?.querySelector<HTMLElement>(
      '[aria-pressed="true"]',
    );
    if (current) current.scrollIntoView({ block: "nearest" });
  }, [tab, page.view, chosen, rowArea]);

  return { here, start, shown, marked, selected, keys, rowArea };
}
