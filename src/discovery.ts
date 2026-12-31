import type { Deck, Song } from "./api";
import { dropPairs, type DropOffset } from "./drop-timing.ts";
import type { Playlist } from "./music";
import type { ListeningHistory } from "./set-history";
import { dateRange, matchesDate } from "./audio-filter.ts";

type Catalog = {
  byList: ReadonlyMap<string, Playlist>;
  folders: string[];
  pick: (source: string) => Song[];
};
export type Scope = {
  key: string;
  name: string;
  group: "Playlist folders" | "Playlists" | "Music folders";
  sources: string[];
};

// Keep playlist ancestry separate from file system paths, even if a crate
// and a directory happen to share a name.
export function discoverySources(catalog: Catalog): Scope[] {
  const parents = new Map<string, Scope>();
  const lists: Scope[] = [];
  for (const { key, folder = [], name } of catalog.byList.values()) {
    for (let i = 1; i <= folder.length; i++) {
      const path = folder.slice(0, i);
      const id = "group:" + JSON.stringify(path);
      let scope = parents.get(id);
      if (!scope) {
        scope = {
          key: id,
          name: path.join(" / "),
          group: "Playlist folders",
          sources: [],
        };
        parents.set(id, scope);
      }
      scope.sources.push(key);
    }
    lists.push({
      key: "list:" + key,
      name: [...folder, name].join(" / "),
      group: "Playlists",
      sources: [key],
    });
  }
  return [
    ...lists,
    ...parents.values(),
    ...catalog.folders.map((name): Scope => ({
      key: "dir:" + name,
      name,
      group: "Music folders",
      sources: [name],
    })),
  ];
}

export function scopedSongs(catalog: Catalog, scope?: Scope) {
  if (!scope) return catalog.pick("all");
  const songs = new Map<string, Song>();
  for (const key of scope.sources) {
    for (const song of catalog.pick(key)) songs.set(song.id, song);
  }
  return [...songs.values()];
}

export const badgeDetails = {
  delayed: "Matching bass delay",
  debut: "Never played live",
  livePair: "Played together live",
  practicedPair: "Practiced together only",
  marked: "Marked mix",
  favorite: "Favorite mix",
  release: "New release",
  added: "Recently added",
  practice: "Played in practice, never live",
} as const;
export type Badge = keyof typeof badgeDetails;
export const historyFilters = {
  all: "Set history",
  unplayed: "Never played live",
  newPair: "Never paired live",
  practicedPair: "Practiced together only",
  livePair: "Played together live",
} as const;
export type HistoryFilter = keyof typeof historyFilters;
export function historyFilter(value: unknown): HistoryFilter {
  return typeof value === "string" && Object.hasOwn(historyFilters, value)
    ? (value as HistoryFilter)
    : "all";
}
export function requiresDeck(filter: HistoryFilter) {
  return filter !== "all" && filter !== "unplayed";
}
export function pairingHistory(history: ListeningHistory, loaded: Set<string>) {
  const live = new Map<string, number>();
  const practice = new Set<string>();
  for (const id of loaded) {
    for (const [partner, count] of history.livePairs?.get(id) ?? [])
      live.set(partner, Math.max(count, live.get(partner) ?? 0));
    for (const partner of history.practicePairs?.get(id)?.keys() ?? [])
      practice.add(partner);
  }
  return {
    live,
    practice,
    allows(id: string, filter: HistoryFilter) {
      switch (filter) {
        case "unplayed":
          return !history.performed.has(id);
        case "newPair":
          return loaded.size > 0 && !live.has(id);
        case "practicedPair":
          return practice.has(id) && !live.has(id);
        case "livePair":
          return live.has(id);
        default:
          return true;
      }
    },
  };
}
export const keyModes = {
  normal: "As tagged",
  paired: "A + B equal",
  A: "Prefer A",
  B: "Prefer B",
};
export type KeyMode = keyof typeof keyModes;
export function keyMode(value: unknown): KeyMode {
  return typeof value === "string" && Object.hasOwn(keyModes, value)
    ? (value as KeyMode)
    : "normal";
}
export type Discovery = {
  styles?: readonly string[];
  energy?: number;
  hidden?: (id: string) => boolean;
  keyMode?: KeyMode;
  discover: boolean;
  drops?: UpcomingDrop[];
  /** Keep other decks out of the results without using them as partners. */
  exclude?: string[];
  filter?: HistoryFilter;
  history: ListeningHistory;
  now?: Date;
};
type UpcomingDrop = { id: string; deck: number; start: number; beats: number };
export type DropMatch = {
  deck: number;
  source: number;
  candidate?: number;
  beats: number;
  history: "live" | "practice" | "new" | "unknown";
};
export function upcomingDrops(
  decks: Deck[],
  songs: (Song | undefined)[],
  side?: number,
) {
  const playing =
    side === undefined && decks.some((d) => d.length && d.playing);
  return decks.flatMap((d, i) => {
    if (side !== undefined && i !== side) return [];
    const song = songs[i];
    if (!d.length || (playing && !d.playing) || !song || song.id !== d.id)
      return [];
    return dropPairs(song, d.marks.bpm)
      .filter((p) => p.start >= d.pos && p.bass < d.length)
      .map(({ start, beats }) => ({ id: d.id, deck: i + 1, start, beats }));
  });
}

// History records track pairs, not individual drops. Compare only with the
// deck carrying this delay, even when another deck has played the track live.
export function matchDrops(drops: UpcomingDrop[], history: ListeningHistory) {
  const byBeat = new Map<number, UpcomingDrop[]>();
  for (const drop of drops) {
    const list = byBeat.get(drop.beats) ?? [];
    if (!list.some((d) => d.id === drop.id)) list.push(drop);
    byBeat.set(drop.beats, list);
  }
  const preference = { practice: 3, new: 2, unknown: 1, live: 0 };
  return (id: string, offsets: DropOffset[]) => {
    let best: DropMatch | undefined;
    for (const p of offsets) {
      for (const d of byBeat.get(p.beats) ?? []) {
        const state = history.livePairs?.get(d.id)?.has(id)
          ? "live"
          : history.practicePairs?.get(d.id)?.has(id)
            ? "practice"
            : history.performed.size
              ? "new"
              : "unknown";
        if (!best || preference[state] > preference[best.history])
          best = {
            deck: d.deck,
            source: d.start,
            candidate: p.start,
            beats: p.beats,
            history: state,
          };
      }
    }
    return best;
  };
}
export function novelty({ history, now = new Date() }: Discovery) {
  const week = dateRange("7", now);
  const month = dateRange("30", now);
  return (song: Song, marked: boolean, known: boolean) => {
    const id = song.recordingId ?? song.id;
    const live = history.performed.has(id);
    const practice = !live && history.practiced.has(id);
    const released = matchesDate(song, "released", week);
    const added = matchesDate(song, "added", month);
    const badge = discoveryBadge(marked, released, added, practice);
    // A single recent purchase of a recent release should not count twice.
    const bonus =
      (released ? 24 : added ? 16 : 0) +
      (live ? 0 : 16) +
      (practice ? 10 : 0) +
      (known ? 0 : 12);
    return { badge, bonus };
  };
}

function discoveryBadge(
  marked: boolean,
  released: boolean,
  added: boolean,
  practice: boolean,
): Badge | undefined {
  if (marked) return "marked";
  if (released) return "release";
  if (added) return "added";
  if (practice) return "practice";
}

// Keep a proven option within reach when scanning new music on a live deck.
export function alternate(rows: { s: Song; score: number; fresh: number }[]) {
  const fresh = rows
    .filter((r) => r.fresh > 0)
    .sort((a, b) => b.fresh - a.fresh);
  const picks: Song[] = [];
  const seen = new Set<string>();
  let f = 0,
    r = 0;
  while (r < rows.length || f < fresh.length) {
    while (f < fresh.length && seen.has(fresh[f].s.id)) f++;
    while (r < rows.length && seen.has(rows[r].s.id)) r++;
    const next =
      f < fresh.length && picks.length % 3 !== 2 ? fresh[f++] : rows[r++];
    if (!next) break;
    seen.add(next.s.id);
    picks.push(next.s);
  }
  return picks;
}
