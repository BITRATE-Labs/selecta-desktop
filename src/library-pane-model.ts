import { useFriendSource } from "./friend-library";
import { useColumns } from "./use-columns";
import { useFavorites, useHidden } from "./use-hidden";
import { firstVisible } from "./queue-pick";
import { masterAdditions } from "./master-playlist";
import { reviews } from "./grid-review";
import {
  useCallback,
  useContext,
  useSyncExternalStore,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  type Song,
  type Library,
  type Side,
  type DeckSlots,
  filterTracks,
  send,
  complain,
} from "./api";
import { matchesAudio, dateRange, matchesDate } from "./audio-filter";
import { OpenBeatport, useFollowPlaylist, useReadFirst } from "./beatport";
import { useMusicPriority } from "./music-folders";
import type { Folds, WalkSources } from "./source-window";
import { historyKey, useHistorySource } from "./history-library";
import { useMixSource } from "./mix-list";
import { exactId, selectedEpoch } from "./rekordbox";
import { doubles } from "./demo-library";
import type { Sort, Point } from "./crate";
import { orderSubset, useSongOrder } from "./use-song-order";
import { readingOrder } from "./read-ahead";
import type { Level } from "./browse-focus";
import { type EditList, libraryIndex } from "./library-parts";
import {
  MasterFilterContext,
  MixContext,
  PlaylistPlayback,
} from "./mix-context";
import type { RecommendationPin } from "./recommendation-target";
import { discoverySources, historyFilter } from "./discovery";
import { recordingHistory, subscribeSets } from "./set-history";
import { matchesGenre } from "./mix-marks";
import { usePlaylistRanking } from "./use-playlist-ranking";
import { follow, isEmpty, staying, useHeld } from "./held-ranking";
import { useDeckMatches } from "./deck-matches";
import { followMasterKey } from "./master-filters";
import { fileOf, roomBrowser, type ElsewhereList } from "./shared-browser";
import { useVaultSource } from "./vault-browser";
import { useComputerSource, useComputers } from "./computers";
import { computerParts } from "./computer-rows";
import { listedCount, useMissing, withoutMissing } from "./missing-tracks";
import { useRoomAudio, useSharedContents } from "./sharing";
import { queueKey } from "./smart-load";
import { controllerLoads, rowAfter, type Taken } from "./select-next";
import { getChoices } from "./control-choices";
import { browserMusic } from "./browser-music";
import { setSetting, useSetting } from "./settings-store";
import { reset } from "./reset-setting";
import {
  type Shelf,
  clearBrowseFilters,
  keysIn,
  hasTempo,
  percent,
} from "./library-state";

export type PanelProps = {
  checking: boolean;
  locked: boolean;
  practiceControls?: ReactNode;
  preview: boolean;
  local: boolean;
  hovered?: Song;
  lib: Library;
  pane: Shelf;
  number: number;
  /** Across both columns. */
  wide: boolean;
  active: boolean;
  change: (i: number, patch: Partial<Shelf>, own?: boolean) => void;
  activate: (n: number) => void;
  loaded: DeckSlots<string>;
  can: DeckSlots<boolean>;
  put: (
    i: Side | undefined,
    t: Song,
    gesture?: "double" | "shift" | "queue",
  ) => void;
  dense: boolean;
  showFilters: boolean;
  camelot: boolean;
  catalog: ReturnType<typeof libraryIndex>;
  room: ReturnType<typeof roomBrowser>;
  /** Those of the room and of the DJ's other computers. */
  elsewhere: Map<string, ElsewhereList>;
  keys: string[];
  xml: () => void;
  libraries: () => void;
  music: () => void;
  bind: (n: number, a: PaneApi | null) => void;
  // What the controller is driving in this pane; unset while the mouse is.
  focus?: Level;
};
export type PaneApi = {
  focus: () => void;
  move: (by: number) => void;
  track: () => Song | undefined;
  encoder: (by: number, tree: boolean) => void;
  hasSources: () => boolean;
  source: (by: number, enter?: boolean) => void;
  press: (side: Side) => Song | undefined;
  /** Selects the row after a loaded one. */
  passed: (row: Taken) => void;
  /** Opens or closes the source or folder the knob is on, if it is one. */
  expand: () => boolean;
  /** Shows a playlist, as a click in the tree does. */
  open: (source: string) => void;
};

function usePaneSettings({
  pane: savedPane,
  number,
  change,
  catalog,
  room,
}: PanelProps) {
  const masterValues = useContext(MasterFilterContext);
  const paneKey = String(savedPane.identity);
  const [editing, editTolerance] = useState<string>();
  const pct = useSetting("browse.pct", paneKey);
  const paneColumns = useSetting("browse.columns", paneKey) as Shelf["columns"];
  const p = {
    ...savedPane,
    columns: paneColumns,
    pct: editing ?? pct,
    sideHidden: useSetting("browse.sideHidden", paneKey),
    key: savedPane.followKey
      ? followMasterKey(masterValues.key, savedPane.keyMode)
      : savedPane.key,
    tempo: savedPane.followTempo ? masterValues.tempo : savedPane.tempo,
  };
  const search = useRef<HTMLInputElement>(null);
  const update = useCallback(
    (v: Partial<Shelf>) => {
      if ("columns" in v) {
        if (v.columns) setSetting("browse.columns", v.columns, paneKey);
        else reset(["browse.columns@" + paneKey]);
      }
      if (v.sideHidden !== undefined)
        setSetting("browse.sideHidden", v.sideHidden, paneKey);
      if (v.pct !== undefined) {
        editTolerance(undefined);
        setSetting("browse.pct", v.pct, paneKey);
      }
      change(number, v);
    },
    [number, change, paneKey],
  );
  const select = useCallback(
    (selected: string, occurrence: number) => update({ selected, occurrence }),
    [update],
  );
  const folds = useMemo<Folds>(
    () => ({
      saved: p.folds,
      calm: p.calm,
      save: (change) => update({ folds: change(p.folds) }),
    }),
    [p.folds, p.calm, update],
  );
  const sort = useCallback((sort: Sort) => update({ sort }), [update]);
  const [columnsAt, pickColumns] = useState<Point>();
  const [actions, more] = useState<{
    id: string;
    row?: string;
    source: string;
    at: Point;
    occurrence?: number;
    bulk?: Song[];
  }>();
  const [job, edit] = useState<EditList>();
  const closeJob = () => edit(undefined);
  const reveal = useCallback(
    (t: Song, at: Point, occurrence?: number, bulk?: Song[]) =>
      more({
        id: t.id,
        row: t.room_row ?? t.listRow?.row,
        source: p.source,
        at,
        occurrence,
        bulk,
      }),
    [p.source],
  );
  const pick = useCallback(
    (source: string) =>
      update({
        ...(["hidden", "favorites", "mixes"].includes(source) && {
          ...clearBrowseFilters,
          search: "",
        }),
        source,
        selected: "",
        occurrence: undefined,
        sort: {
          by:
            source === "recommended" ||
            source === "mixes" ||
            source.startsWith("mine-") ||
            historyKey(source) ||
            catalog.byList.has(source) ||
            room.sources.has(source) ||
            computerParts(source)?.key
              ? "order"
              : "title",
          desc: false,
        },
      }),
    [catalog, room, update],
  );

  return {
    p,
    editTolerance,
    commitTolerance() {
      if (editing !== undefined) update({ pct: percent(editing) });
    },
    search,
    update,
    select,
    folds,
    sort,
    columnsAt,
    pickColumns,
    actions,
    more,
    job,
    edit,
    closeJob,
    reveal,
    pick,
  };
}
type PaneSettings = ReturnType<typeof usePaneSettings>;

type Sources = Pick<PanelProps, "lib" | "catalog">;
function hasSource({ lib, catalog }: Sources, p: Shelf, computer: boolean) {
  return (
    computer ||
    p.source.startsWith("room:") ||
    historyKey(p.source) ||
    catalog.byList.has(p.source) ||
    ["all", "local", "recommended", "favorites", "mixes", "hidden"].includes(
      p.source,
    ) ||
    (p.source === "beatport" && !!lib.beatport?.tracks.length) ||
    (p.source === "demo" && lib.demos.length > 0) ||
    catalog.hasSource(p.source) ||
    catalog.tree.has(p.source)
  );
}

export function resolveSource(props: Sources, p: Shelf, computer: boolean) {
  const { lib } = props;
  // The former starter playlist in the second pane becomes the first
  // nonempty personal playlist. Saved choices stay as the DJ left them.
  return hasSource(props, p, computer)
    ? p.source
    : p.source === doubles && lib.discovery?.personal
      ? (lib.catalog?.linked?.lists.find((l) => l.ids.length)?.key ?? "all")
      : "all";
}

function usePersonalTracks(
  { lib, room }: PanelProps,
  list: ReturnType<typeof useHidden> | undefined,
) {
  const { lists } = useComputers();
  return useMemo(() => {
    if (!list) return;
    // Recover from the original recordings and already-open sources. Never
    // fetch somebody else's library just to show this list.
    return list.recover([
      lib.songs,
      lib.beatport?.tracks ?? [],
      ...Array.from(room.sources.values(), (s) => s.tracks),
      ...Object.values(lists).map((list) => list.songs),
    ]);
  }, [lib, room.sources, lists, list]);
}

function usePersonalSource(props: PanelProps, source: string) {
  const hidden = useHidden(props.lib);
  const favorites = useFavorites(props.lib);
  const chosen =
    source === "hidden"
      ? hidden
      : source === "favorites"
        ? favorites
        : undefined;
  const personal = usePersonalTracks(props, chosen);
  return {
    hidden,
    favorites,
    personal,
    recovery: source === "hidden" ? personal : undefined,
  };
}

function usePaneSource(props: PanelProps, { p, update }: PaneSettings) {
  const { lib, room, catalog, keys: localKeys, camelot } = props;
  const openBeatport = useContext(OpenBeatport);
  const sets = lib.catalog?.beatport?.sets;
  const follow = useCallback((source: string) => update({ source }), [update]);
  useFollowPlaylist(p.source, sets, follow);
  const remote = room.sources.get(p.source);
  useSharedContents(remote);
  const machine = useComputerSource(p.source, catalog.items);
  const vault = useVaultSource(
    p.source === "vault" && !browserMusic.selectaFiles,
    catalog.items,
  );
  const { hidden, favorites, personal, recovery } = usePersonalSource(
    props,
    p.source,
  );
  const history = useHistorySource(p.source, catalog.items);
  const mixes = useMixSource(p.source, catalog.items);
  const friend = useFriendSource(p.source);
  const listed =
    remote ?? machine ?? vault ?? friend ?? personal ?? history ?? mixes;
  const keys = useMemo(
    () => (listed ? keysIn(listed.tracks, camelot) : localKeys),
    [listed, camelot, localKeys],
  );

  const source = resolveSource(
    props,
    p,
    !!(machine || vault || (friend && !friend.gone)),
  );
  const playlist = catalog.byList.get(source);
  // Playlist notes live on the desktop shelf. Queue, practice and service
  // playlists have no entry there, even when they expose positions for drag.
  const playlistNotes =
    !browserMusic.selectaFiles &&
    !!playlist?.rows &&
    playlist.key !== queueKey &&
    playlist.overlay?.source !== null;
  useReadFirst(playlist);
  const queueHead =
    playlist?.key === queueKey
      ? catalog.items.get(playlist.ids[firstVisible(playlist.ids, hidden)])
      : undefined;

  return {
    source,
    remote,
    hidden,
    favorites,
    recovery,
    listed,
    vault,
    machine,
    friend,
    keys,
    playlist,
    playlistNotes,
    queueHead,
    openBeatport,
  };
}
type PaneSource = ReturnType<typeof usePaneSource>;

function useRecommendationScope(
  showModes: boolean,
  catalog: PanelProps["catalog"],
  selected: PaneSettings["p"]["recommendationScope"],
) {
  const scopes = useMemo(
    () => (showModes ? discoverySources(catalog) : []),
    [catalog, showModes],
  );
  const scopeKey = showModes ? (selected ?? "") : "";
  const scope = scopes.find((s) => s.key === scopeKey);
  const missingScope = !!scopeKey && !scope;
  return { scopes, scopeKey, scope, missingScope };
}

// A playlist supplies the reference tracks. The optional Discover source
// filter still applies only to recommendations for a deck or the master.
function useRecommendationTarget(
  { lib, catalog, checking }: PanelProps,
  { p, update }: PaneSettings,
  { source, hidden }: PaneSource,
  filter: ReturnType<typeof historyFilter>,
) {
  const [focus, pin] = useState<RecommendationPin | string>();
  const pinned = typeof focus === "string" ? undefined : focus;
  const key =
    source === "recommended" && typeof focus === "string" ? focus : undefined;
  const seed = key === undefined ? undefined : catalog.byList.get(key);
  useReadFirst(seed);
  const mix = useContext(MixContext);
  const byRecording =
    source === "recommended" && catalog.copyGroups.size
      ? catalog.recordingId
      : undefined;
  const groups = useMemo(
    () =>
      byRecording
        ? mix.groups.map((g) => g.map((p) => ({ ...p, id: byRecording(p.id) })))
        : mix.groups,
    [byRecording, mix.groups],
  );
  const recorded = useSyncExternalStore(subscribeSets, () =>
    recordingHistory(byRecording),
  );
  const bindings = lib.catalog?.native_ids;
  const beatport = lib.beatport?.byId;
  const keyMode = p.rankingMode;
  const playlist = useMemo(
    () => (seed ? catalog.pick(seed.key) : []),
    [seed, catalog],
  );
  // Playhead movement and master changes do not invalidate a playlist ranking.
  const asked = useMemo(() => {
    if (key === undefined) return;
    return {
      question: [key, filter, keyMode, checking],
      rows: catalog.pick("all"),
      playlist,
      options: {
        hidden,
        bindings,
        beatport,
        groups,
        history: recorded,
        filter,
        keyMode,
      },
    };
  }, [
    key,
    playlist,
    catalog,
    hidden,
    bindings,
    beatport,
    groups,
    recorded,
    filter,
    keyMode,
    checking,
  ]);
  const [request, askAgain] = useHeld(asked);
  const ranking = usePlaylistRanking(request);
  const suggestions = useMemo(() => {
    if (!ranking) return;
    const members = new Set(
      hidden.visible(playlist).map((s) => s.recordingId ?? s.id),
    );
    return {
      ...follow(
        ranking,
        hidden.visible(catalog.pick("all")),
        (id) => catalog.recordingId(bindings?.[id]?.id ?? id),
        (s) => members.has(s.recordingId ?? s.id),
      ),
      seedCount: members.size,
    };
  }, [ranking, playlist, hidden, catalog, bindings]);
  if (suggestions && !suggestions.pending && isEmpty(suggestions)) askAgain();
  const recommendFor = useCallback(
    (playlist?: string) => {
      pin(playlist);
      update({
        ...(source !== "recommended" && {
          ...clearBrowseFilters,
          search: "",
          setFilter: "all" as const,
        }),
        source: "recommended",
        selected: "",
        occurrence: undefined,
        sort: { by: "order", desc: false },
      });
    },
    [source, update],
  );
  return {
    mix,
    recorded,
    groups,
    pinned,
    pin,
    playlistKey: key,
    suggestions,
    seed,
    recommendFor,
  };
}

function showUnavailable(
  source: string,
  catalog: PanelProps["catalog"],
  recovery: PaneSource["recovery"],
) {
  // The tree's own lists of unavailable tracks always show them.
  return (
    !!recovery ||
    historyKey(source) ||
    (catalog.hasSource(source) && source.endsWith("missing"))
  );
}

function usePaneTracks(
  props: PanelProps,
  settings: PaneSettings,
  origin: PaneSource,
) {
  const { lib, catalog, camelot, checking } = props;
  const { p } = settings;
  const { source, listed, playlist, remote, hidden, recovery } = origin;
  const setFilter =
    source === "recommended" ? historyFilter(p.setFilter) : "all";
  const {
    mix,
    recorded,
    groups,
    pinned,
    pin,
    suggestions,
    seed,
    playlistKey,
    recommendFor,
  } = useRecommendationTarget(props, settings, origin, setFilter);
  const target = pinned ?? mix.reference;
  const { ids } = mix;
  const [addingPlaying, setAddingPlaying] = useState(false);
  const playing = useContext(PlaylistPlayback);
  const playingTracks = useMemo(
    () =>
      masterAdditions(
        playing,
        catalog.items,
        lib.catalog?.native_ids,
        hidden,
        playlist,
        remote,
      ),
    [playing, catalog, lib.catalog?.native_ids, hidden, playlist, remote],
  );
  const showModes = source === "recommended" && !suggestions;
  const discover = showModes && !!p.discover;
  const { scopes, scopeKey, scope, missingScope } = useRecommendationScope(
    showModes,
    catalog,
    p.recommendationScope,
  );
  const matches = useDeckMatches({
    showing: showModes,
    checking,
    catalog,
    hidden,
    groups,
    recorded,
    ids,
    target,
    discover,
    filter: setFilter,
    keyMode: p.rankingMode,
    scope: missingScope ? null : scope,
  });
  const {
    rows: ranked,
    left,
    reasons,
    badges,
    dropMatches,
  } = useMemo(
    () =>
      suggestions ??
      matches ?? {
        rows:
          recovery?.tracks ??
          hidden.visible(listed?.tracks ?? catalog.pick(source)),
        left: undefined,
        reasons: undefined,
        badges: undefined,
        dropMatches: undefined,
      },
    [suggestions, matches, catalog, source, listed, hidden, recovery],
  );
  const sourceRows = useMemo(() => staying(ranked, left), [ranked, left]);
  const recommending = source === "recommended";
  const { ordered: sorted, sorting } = useSongOrder(
    ranked,
    source,
    recommending ? { by: "order", desc: false } : p.sort,
    camelot,
    listed?.items ?? catalog.items,
    listed ? undefined : lib.catalog?.native_ids,
  );
  const ordered = useRoomAudio(
    sorted,
    source === "favorites" || (!listed && !source.endsWith("missing")),
  );
  const reviewVersion = useSyncExternalStore(
    reviews.subscribe,
    reviews.snapshot,
  );
  const gridFilter = p.gridReview ? reviewVersion : undefined;
  const available = useMemo(() => {
    const range = dateRange(p.period);
    if (
      gridFilter == null &&
      !range &&
      !p.localOnly &&
      !p.genre &&
      !p.energy &&
      p.quality === "any"
    )
      return ordered;
    return ordered.filter(
      (song) =>
        (gridFilter == null || reviews.pending(song.id)) &&
        matchesAudio(song, p.localOnly, p.quality) &&
        matchesGenre(song, p.genre) &&
        (!p.energy || song.energy === p.energy) &&
        matchesDate(song, p.dateField, range),
    );
  }, [
    ordered,
    gridFilter,
    p.localOnly,
    p.quality,
    p.dateField,
    p.period,
    p.genre,
    p.energy,
  ]);
  const matching = useMemo(
    () =>
      filterTracks(
        available,
        p.search,
        p.key,
        hasTempo(p.tempo) ? p.tempo : "",
        percent(p.pct),
      ),
    [available, p.key, p.pct, p.search, p.tempo],
  );
  const missingShown = useMissing();
  const alwaysShowMissing = showUnavailable(source, catalog, recovery);
  const { rows: eligible, missing } = useMemo(
    () =>
      alwaysShowMissing
        ? { rows: matching, missing: [] }
        : withoutMissing(staying(matching, left), missingShown),
    [matching, left, missingShown, alwaysShowMissing],
  );
  // Search the entire pool, then sort only the best matches. Clicking a
  // column should not replace the recommendations with different songs.
  const rows = useMemo(
    () =>
      recommending
        ? orderSubset(eligible.slice(0, 50), p.sort, camelot)
        : eligible,
    [recommending, eligible, p.sort, camelot],
  );
  // The same list before anything left it, to keep the place of the others.
  const before = useMemo(() => {
    if (!recommending || p.sort.by === "order") return matching;
    const last = matching.indexOf(eligible[Math.min(eligible.length, 50) - 1]);
    return orderSubset(matching.slice(0, last + 1), p.sort, camelot);
  }, [recommending, matching, eligible, p.sort, camelot]);
  // Compare the rows actually being filtered, including during a sort.
  // Missing files have their own Show button. Count them only when shown.
  const narrowed = matching.length < ordered.length;
  const total = useMemo(() => {
    const rows = staying(ordered, left);
    return narrowed && !alwaysShowMissing && !missingShown
      ? listedCount(rows)
      : rows.length;
  }, [ordered, left, narrowed, alwaysShowMissing, missingShown]);

  return {
    target,
    pinned,
    pin,
    suggestions,
    seed,
    playlistKey,
    recommendFor,
    addingPlaying,
    setAddingPlaying,
    playingTracks,
    showModes,
    discover,
    setFilter,
    scopes,
    scopeKey,
    missingScope,
    sourceRows,
    reasons,
    badges,
    dropMatches,
    sorting,
    all: before,
    left,
    filteredOut: narrowed ? total - eligible.length : 0,
    missingShown,
    rows,
    missing,
  };
}
type PaneTracks = ReturnType<typeof usePaneTracks>;

function menuVisible(
  { hidden, recovery }: PaneSource,
  track: Song,
  bulk?: Song[],
) {
  const matches = (t: Song) => hidden.has(t) === !!recovery;
  return matches(track) && (!bulk || bulk.every(matches));
}

function menuPosition(
  actions: PaneSettings["actions"],
  { playlist, remote }: PaneSource,
) {
  if (!actions?.row) return actions?.occurrence;
  if (!remote) return playlist?.rows?.indexOf(actions.row) ?? -1;
  return remote.tracks.findIndex(
    (t) => t.room_row === actions.row && t.id === fileOf(actions.id),
  );
}

function menuTrack(
  { catalog }: PanelProps,
  { actions, p }: PaneSettings,
  source: PaneSource,
) {
  const { remote, listed } = source;
  const actionRow = menuPosition(actions, source);
  const empty = { actionRow, track: undefined };
  if (!actions || actionRow === -1 || actions.source !== p.source) return empty;
  if (actions.source.startsWith("room:") && !remote) return empty;
  const track =
    remote && actionRow != null
      ? remote.tracks[actionRow]
      : (listed?.items ?? catalog.items).get(fileOf(actions.id));
  if (!track || !menuVisible(source, track, actions.bulk)) return empty;
  return { actionRow, track };
}

function useSelection(
  { lib, catalog, preview, active, local, loaded, hovered }: PanelProps,
  { p }: PaneSettings,
  { source, listed, remote, recovery }: PaneSource,
  { rows, all, left, missing, sorting }: PaneTracks,
) {
  const selected =
    lib.catalog?.native_ids?.[p.selected]?.id ?? fileOf(p.selected);
  const index = useMemo(() => {
    if (!selected) return 0;
    if (p.occurrence != null && rows[p.occurrence]?.id === selected)
      return p.occurrence;
    const at = rows.findIndex((r) => r.id === selected);
    if (at >= 0) return at;
    // Its file went missing, or a playlist or deck has it now. The row that
    // took its place is next.
    const gone = all.findIndex((r) => r.id === selected);
    if (gone < 0 || !(left?.has(selected) || missing.includes(all[gone])))
      return 0;
    const shown = new Map(rows.map((r, i) => [r, i]));
    const next = all.slice(gone).find((r) => shown.has(r));
    return next ? shown.get(next)! : Math.max(0, rows.length - 1);
  }, [selected, rows, all, left, missing, p.occurrence]);
  const next =
    preview &&
    active &&
    catalog.byList.has(source) &&
    selected &&
    rows[index]?.id === selected
      ? rows[index + 1]
      : undefined;
  usePreview("next", preview && active, next, 300);
  useMusicPriority(rows, index, active && !listed);
  const reading = useMemo(
    () =>
      !local || !active || sorting || remote || recovery
        ? []
        : readingOrder(
            rows,
            rows[index]?.id === selected ? index : -1,
            loaded,
            hovered,
          ),
    [
      local,
      active,
      sorting,
      rows,
      index,
      selected,
      loaded,
      hovered,
      remote,
      recovery,
    ],
  );
  useReadAhead(local && active, lib, reading);

  return index;
}

function usePaneControls(
  { lib, bind, change, number }: PanelProps,
  { p, update, search, pick, select }: PaneSettings,
  source: string,
  rows: Song[],
  index: number,
) {
  const tree = useRef<HTMLDivElement>(null);
  const walk = useRef<WalkSources>(null);
  useLayoutEffect(() => {
    let cursor = index,
      pendingFolder = "";
    function move(by: number) {
      cursor = Math.max(0, Math.min(rows.length - 1, cursor + by));
      const t = rows[cursor];
      if (t) select(t.id, cursor);
    }
    const file = (id: string) => lib.catalog?.native_ids?.[id]?.id ?? id;
    bind(number, {
      focus: () => {
        search.current?.focus();
        search.current?.select();
      },
      move,
      track: () => rows[cursor],
      hasSources: () => !p.sideHidden && !!walk.current?.hasSources,
      source: (by, enter = false) =>
        walk.current?.source(pendingFolder || source, by, enter),
      encoder: (by, tree) => {
        if (!tree) {
          move(by);
          return;
        }
        const next = walk.current?.step(pendingFolder || source, by);
        if (next) {
          // Back on the list in view, nothing is still to come.
          pendingFolder = next === source ? "" : next;
          pick(next);
        }
      },
      press: (side) => {
        controllerLoads.skip(side);
        if (pendingFolder) return;
        if (p.sort.by !== "order" || p.sort.desc || !getChoices().selectNext)
          return rows[cursor];
        return rows[controllerLoads.press(side, number, rows, cursor, file)];
      },
      passed: (row) => {
        const next = rowAfter(row, rows, file);
        if (next < 0) return;
        cursor = next;
        change(number, { selected: rows[next].id, occurrence: next }, true);
      },
      expand: () => !!walk.current?.expand(pendingFolder || source),
      open: (source) => {
        update({ search: "" });
        pick(source);
        walk.current?.reveal(source);
      },
    });
    return () => bind(number, null);
  }, [
    index,
    search,
    rows,
    select,
    bind,
    number,
    pick,
    source,
    update,
    change,
    p.sort,
    p.sideHidden,
    lib.catalog?.native_ids,
  ]);

  return { tree, walk };
}

export function usePane(props: PanelProps) {
  const settings = usePaneSettings(props);
  const source = usePaneSource(props, settings);
  const tracks = usePaneTracks(props, settings, source);
  const menu = menuTrack(props, settings, source);
  const index = useSelection(props, settings, source, tracks);
  const { tree, walk } = usePaneControls(
    props,
    settings,
    source.source,
    tracks.rows,
    index,
  );
  const columns = useColumns(
    settings.p,
    tree,
    source.playlistNotes,
    source.source === "mixes",
  );
  return { props, settings, source, tracks, menu, index, tree, walk, columns };
}
export type PaneView = ReturnType<typeof usePane>;

let requestNumber = Date.now() * 1000;
function queueRead(request: { keys: string[]; epochs: number[] }) {
  void send("prepare_local", {
    ...request,
    epoch: request.epochs[0] ?? 0,
    serial: ++requestNumber,
  }).catch(() => {
    // Background reads are optional. The real load reports file errors.
  });
}
function useReadAhead(active: boolean, lib: Library, ids: string[]) {
  const signature = JSON.stringify({
    keys: ids,
    epochs: ids.map((id) => selectedEpoch(lib, id) ?? 0),
  });
  useEffect(() => {
    if (!active) return;
    return () => queueRead({ keys: [], epochs: [] });
  }, [active]);
  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(
      () => queueRead(JSON.parse(signature)),
      135,
    );
    return () => window.clearTimeout(timer);
  }, [active, signature]);
}
export function usePreview(
  reason: "next" | "hover",
  active: boolean,
  song: Song | undefined,
  delay: number,
) {
  const id =
    song && !song.privateList && !song.privateTrack && !song.unavailable
      ? song.id
      : null;
  useEffect(() => {
    if (!active || !id) return;
    let shared = false;
    const timer = setTimeout(() => {
      shared = true;
      void exactId(id)
        .then((real) => {
          if (shared) return send("preview", { id: real, reason });
        })
        .catch(complain);
    }, delay);
    return () => {
      clearTimeout(timer);
      const requested = shared;
      shared = false;
      if (requested)
        void send("preview", { id: null, reason }).catch(() => {
          /* left the room */
        });
    };
  }, [active, id, reason, delay]);
}
