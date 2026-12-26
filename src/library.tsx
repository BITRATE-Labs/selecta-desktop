import { createPortal } from "react-dom";
import { reviews } from "./grid-review";
import {
  memo,
  useCallback,
  useContext,
  useSyncExternalStore,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type CSSProperties,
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
import { type Layout, columns, type Column } from "./layout";
import { Icon } from "./icons";
import { Pop } from "./widgets";
import {
  matchesAudio,
  qualities,
  type AudioQuality,
  dateFields,
  periods,
  dateRange,
  matchesDate,
  type DateField,
  type Period,
} from "./audio-filter";
import { paneOrder } from "./pane-order";
import { OpenBeatport, syncedPlaylist } from "./beatport";
import { on } from "./flags";
import { placeCard } from "./deck-hints";
import { useMusicPriority } from "./music-folders";
import type { Folds, WalkSources } from "./source-window";
import { forget } from "./source-sections";
import { exactId, selectedEpoch } from "./rekordbox";
import { doubles } from "./demo-library";
import { CrateRows, type ColumnSizes, type Sort, type Point } from "./crate";
import { useSongOrder } from "./use-song-order";
import { readingOrder } from "./read-ahead";
import { back, fit, press as descend, turn, type Level } from "./browse-focus";
import {
  Columns,
  ListEdit,
  SourceTree,
  TrackOptions,
  defaultFields,
  type EditList,
  libraryIndex,
} from "./library-parts";
import { MasterFilterContext, MixContext, PlayedContext } from "./mix-context";
import { DiscoveryBar } from "./discovery-bar";
import {
  discoverySources,
  scopedSongs,
  historyFilter,
  keyMode,
  type KeyMode as RankingMode,
  requiresDeck,
  type HistoryFilter,
} from "./discovery";
import { recordingHistory, subscribeSets } from "./set-history";
import { recommend, genres, matchesGenre } from "./mix-marks";
import { addTracks } from "./track-selection";
import { displayKey } from "./music";
import { followMasterKey, type KeyMode } from "./master-filters";
import { KeyPicker } from "./key-picker";
import { roomBrowser } from "./shared-browser";
import { computerRow, useComputers, useComputerSource } from "./computers";
import { computerSource } from "./computer-rows";
import { ComputerBar } from "./my-computers";
import { useLab } from "./labs";
import { DropPreview } from "./drop-preview";
import { useSharedContents, useSharedCrates } from "./sharing";
import { queueKey } from "./smart-load";
export const splits = ["one", "splitX", "splitY", "quad"] as const;
const paneIndices = [0, 1, 2, 3] as const;
type Split = (typeof splits)[number];
export const splitNames = {
  one: "One pane",
  splitX: "Side by side",
  splitY: "Top and bottom",
  quad: "Four panes",
};
const paneCount = { one: 1, splitX: 2, splitY: 2, quad: 4 };
import { browserMusic } from "./browser-music";
const storage = "selecta-desktop.browser.2";

type Shelf = {
  source: string;
  search: string;
  key: string;
  followKey?: boolean;
  keyMode?: KeyMode;
  followTempo?: boolean;
  tempo: string;
  pct: string;
  selected: string;
  occurrence?: number;
  sort: Sort;
  fields: Column[];
  numbers: boolean;
  sideHidden: boolean;
  sideWidth: number;
  sizes: ColumnSizes;
  localOnly: boolean;
  gridReview?: boolean;
  discover?: boolean;
  setFilter?: HistoryFilter;
  recommendationScope?: string;
  rankingMode?: RankingMode;
  genre: string;
  energy: number;
  quality: AudioQuality;
  dateField: DateField;
  period: Period;
  /** Branches of the tree the DJ opened or closed. */
  folds: Record<string, boolean>;
  /** Saved by a new profile only: linked libraries start closed. */
  calm: boolean;
  /** Which source's playlists show. Empty for all of them. */
  playlistSource: string;
};
const empty = (): Shelf => ({
  search: "",
  source: "all",
  key: "",
  tempo: "",
  pct: "6",
  selected: "",
  sort: { by: "title", desc: false },
  fields: defaultFields,
  numbers: true,
  sideHidden: false,
  sideWidth: 0,
  sizes: {},
  localOnly: false,
  genre: "",
  energy: 0,
  quality: "any",
  dateField: "added",
  period: "any",
  folds: {},
  calm: false,
  playlistSource: "",
});
type State = {
  mode: Split;
  active: number;
  panes: Shelf[];
  col: number;
  row: number;
};
function read(): State {
  const fresh: State = {
    mode: "splitX",
    active: 0,
    panes: paneIndices.map((i) =>
      i === 1
        ? { ...empty(), source: doubles, sort: { by: "order", desc: false } }
        : empty(),
    ),
    col: 0.5,
    row: 0.5,
  };
  try {
    const saved = localStorage.getItem(storage);
    if (saved === null) for (const pane of fresh.panes) pane.calm = true;
    const raw = JSON.parse(saved || "null");
    if (
      !raw ||
      !splits.includes(raw.mode) ||
      !Array.isArray(raw.panes) ||
      raw.panes.length !== 4
    )
      return fresh;
    const v = raw as State;
    if (
      !Number.isInteger(v.active) ||
      v.active < 0 ||
      v.active >= paneCount[v.mode] ||
      !(v.col >= 0.2 && v.col <= 0.8 && v.row >= 0.2 && v.row <= 0.8)
    )
      return fresh;
    const panes = v.panes.map((p) => {
      if (
        !Array.isArray(p.fields) ||
        !p.fields.every((c) => columns.includes(c)) ||
        ![...columns, "order", "title"].includes(p.sort.by)
      )
        return empty();
      const d = { ...empty(), ...p };
      d.sideHidden = p.sideHidden === true;
      d.followKey = p.followKey === true;
      d.followTempo = p.followTempo === true;
      d.keyMode = p.keyMode === 1 || p.keyMode === 2 ? p.keyMode : 0;
      d.localOnly = p.localOnly === true;
      d.gridReview = p.gridReview === true;
      d.discover = p.discover === true;
      d.rankingMode = keyMode(p.rankingMode);
      d.recommendationScope =
        typeof p.recommendationScope === "string" ? p.recommendationScope : "";
      if (typeof d.genre !== "string") d.genre = "";
      if (![0, 1, 2, 3, 4, 5].includes(d.energy)) d.energy = 0;
      if (!Object.hasOwn(qualities, d.quality)) d.quality = "any";
      if (!Object.hasOwn(dateFields, d.dateField)) d.dateField = "added";
      if (!Object.hasOwn(periods, d.period)) d.period = "any";
      d.calm = p.calm === true;
      d.playlistSource = forget(p.playlistSource);
      d.folds = Object.fromEntries(
        Object.entries(p.folds ?? {}).filter(
          ([, on]) => typeof on === "boolean",
        ),
      );
      d.sizes = {};
      for (const field of ["title" as const, ...columns]) {
        const size = p.sizes?.[field];
        if (typeof size === "number" && size >= 36 && size <= 1600)
          d.sizes[field] = size;
      }
      return [d.search, d.tempo, d.pct, d.source, d.key, d.selected].every(
        (x) => typeof x === "string",
      ) && Number.isFinite(d.sideWidth)
        ? d
        : empty();
    });
    return { ...v, panes };
  } catch {
    return fresh;
  }
}
const tolerances = ["0", "1", "2", "3", "4", "5", "6"];
const hasTempo = (tempo: string) => Number(tempo) >= 30 && Number(tempo) <= 360;
const percent = (value: string) =>
  value !== "" && Number(value) >= 0 && Number(value) <= 100
    ? String(Number(value))
    : "6";
function MasterFilter({
  field,
  following,
  camelot,
  update,
  expanded = false,
}: {
  field: "key" | "tempo";
  following: boolean;
  camelot: boolean;
  update: (patch: Partial<Shelf>) => void;
  expanded?: boolean;
}) {
  const value = useContext(MasterFilterContext)[field];
  const key = field === "key";
  const name = key ? "key" : "BPM";
  const display = key ? displayKey(value, camelot) : value;
  const label = "Follow master " + name;
  return (
    <button
      type="button"
      className="bare masterFilter"
      aria-label={label}
      aria-pressed={following}
      disabled={!value && !following}
      data-hint={
        value ? label + " · " + display : "Master " + name + " unavailable"
      }
      onClick={() =>
        update(
          key
            ? { followKey: !following, key: "" }
            : { followTempo: !following, tempo: "" },
        )
      }
    >
      <Icon name={key ? "song" : "clock"} size={15} />
      {expanded && (display ? (key ? display : display + " BPM") : name)}
    </button>
  );
}
function Tolerance({
  tempo,
  pct,
  choose,
  custom,
}: {
  tempo: string;
  pct: string;
  choose: (value: string) => void;
  custom: () => void;
}) {
  const current = percent(pct);
  const spread = (Number(tempo) * Number(current)) / 100;
  const label = (n: string) => (n === "0" ? "Exact" : "±" + n + "%");
  const title =
    (Number(tempo) - spread).toFixed(1) +
    " to " +
    (Number(tempo) + spread).toFixed(1) +
    " BPM";
  return (
    <div className="bpmReveal">
      <select
        aria-label="BPM tolerance"
        value={current}
        data-hint={title}
        onChange={(e) =>
          e.target.value === "custom" ? custom() : choose(e.target.value)
        }
      >
        {tolerances.map((t) => (
          <option value={t} key={t}>
            {label(t)}
          </option>
        ))}
        {!tolerances.includes(current) && (
          <option value={current} hidden>
            {label(current)}
          </option>
        )}
        <option value="custom">Custom…</option>
      </select>
    </div>
  );
}
const keysIn = (songs: Song[], camelot: boolean) =>
  Array.from(
    new Set(
      [...new Set(songs.map((t) => t.key))]
        .map((k) => displayKey(k, camelot))
        .filter(Boolean),
    ),
  ).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

type PanelProps = {
  checking: boolean;
  locked: boolean;
  practiceControls?: ReactNode;
  preview: boolean;
  local: boolean;
  hovered?: Song;
  lib: Library;
  pane: Shelf;
  number: number;
  active: boolean;
  change: (i: number, patch: Partial<Shelf>) => void;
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
  keys: string[];
  xml: () => void;
  music: () => void;
  bind: (n: number, a: PaneApi | null) => void;
  // What the controller is driving in this pane; unset while the mouse is.
  focus?: Level;
};
type PaneApi = {
  focus: () => void;
  move: (by: number) => void;
  track: () => Song | undefined;
  encoder: (by: number, tree: boolean) => void;
  press: () => Song | undefined;
  /** Opens the source or folder the knob is on, if it is one. */
  expand: () => boolean;
  /** Goes from one source back to all of them. False if all show. */
  leave: () => boolean;
  /** Shows a playlist, as a click in the tree does. */
  open: (source: string) => void;
};
const WindowPane = memo(function WindowPane({
  checking,
  locked,
  practiceControls,
  lib,
  pane: savedPane,
  preview,
  local,
  hovered,
  number,
  active,
  change,
  activate,
  loaded,
  can,
  put,
  dense,
  showFilters,
  camelot,
  catalog,
  room,
  keys: localKeys,
  xml,
  music,
  bind,
  focus,
}: PanelProps) {
  const masterValues = useContext(MasterFilterContext);
  const p = {
    ...savedPane,
    key: savedPane.followKey
      ? followMasterKey(masterValues.key, savedPane.keyMode)
      : savedPane.key,
    tempo: savedPane.followTempo ? masterValues.tempo : savedPane.tempo,
  };
  const search = useRef<HTMLInputElement>(null);
  const update = useCallback(
    (v: Partial<Shelf>) => change(number, v),
    [number, change],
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
      source: p.playlistSource,
      choose: (playlistSource) => update({ playlistSource }),
    }),
    [p.folds, p.calm, p.playlistSource, update],
  );
  const sort = useCallback((sort: Sort) => update({ sort }), [update]);
  const [columnsAt, pickColumns] = useState<Point>();
  const [actions, more] = useState<{
    id: string;
    source: string;
    at: Point;
    occurrence?: number;
    bulk?: Song[];
  }>();
  const [job, edit] = useState<EditList>();
  const closeJob = () => edit(undefined);
  const reveal = useCallback(
    (t: Song, at: Point, occurrence?: number, bulk?: Song[]) =>
      more({ id: t.id, source: p.source, at, occurrence, bulk }),
    [p.source],
  );
  const pick = useCallback(
    (source: string) =>
      update({
        source,
        selected: "",
        sort: {
          by:
            source === "recommended" ||
            source.startsWith("mine-") ||
            catalog.byList.has(source) ||
            room.sources.has(source)
              ? "order"
              : "title",
          desc: false,
        },
      }),
    [catalog, room, update],
  );
  const openBeatport = useContext(OpenBeatport);
  const sets = lib.catalog?.beatport?.sets;
  const cached = sets?.[p.source];
  const prior = useRef(cached);
  useLayoutEffect(() => {
    if (sets && prior.current?.key === p.source && !cached) {
      const replacement = syncedPlaylist(prior.current, sets);
      if (replacement) update({ source: replacement });
    }
    prior.current = cached;
  }, [cached, p.source, sets, update]);
  const remote = room.sources.get(p.source);
  useSharedContents(remote);
  const machine = useComputerSource(p.source, catalog.items);
  const listed = remote ?? machine;
  const keys = useMemo(
    () => (listed ? keysIn(listed.tracks, camelot) : localKeys),
    [listed, camelot, localKeys],
  );
  const validSource =
    !!machine ||
    p.source.startsWith("room:") ||
    catalog.byList.has(p.source) ||
    (p.source === "other-copies" && catalog.hasCopies) ||
    ["all", "local", "recommended"].includes(p.source) ||
    (p.source === "beatport" && !!lib.beatport?.tracks.length) ||
    (p.source === "demo" && lib.demos.length > 0) ||
    catalog.hasSource(p.source) ||
    catalog.tree.has(p.source);
  // The former starter playlist in the second pane becomes the first
  // nonempty personal playlist. Saved choices stay as the DJ left them.
  const source = validSource
    ? p.source
    : p.source === doubles && lib.discovery?.personal
      ? (lib.catalog?.linked?.lists.find((l) => l.ids.length)?.key ?? "all")
      : "all";
  const playlist = catalog.byList.get(source);
  const queueHead =
    playlist?.key === queueKey ? catalog.items.get(playlist.ids[0]) : undefined;
  const syncButton =
    playlist?.warning &&
    source.startsWith("bp-rekordbox-") &&
    openBeatport &&
    on("beatport_signin") ? (
      <button
        className="bare"
        data-id="sync-beatport-playlists"
        data-hint="Read playlists from your Beatport account. Audio downloads are separate."
        onClick={() => openBeatport({ syncPlaylists: true })}
      >
        <Icon name="reset" size={14} /> Sync from Beatport
      </button>
    ) : null;
  const mix = useContext(MixContext);
  const [addingPlaying, setAddingPlaying] = useState(false);
  const playingTracks = useMemo(() => {
    if (!playlist || !(playlist.key.startsWith("mine-") || playlist.overlay))
      return [];
    const seen = new Set(
      playlist.ids.map((id) => lib.catalog?.native_ids?.[id]?.id ?? id),
    );
    const tracks: Song[] = [];
    for (const id of mix.playing) {
      const song = catalog.items.get(id);
      if (!song || song.remote || song.unavailable || seen.has(id)) continue;
      seen.add(id);
      tracks.push(song);
    }
    return tracks;
  }, [catalog, playlist, mix.playing, lib.catalog]);
  const played = useContext(PlayedContext);
  const recorded = useSyncExternalStore(subscribeSets, recordingHistory);
  const discoverLab = useLab("discover");
  const showModes = discoverLab && source === "recommended";
  const discover = showModes && !!p.discover;
  const setFilter =
    source === "recommended" ? historyFilter(p.setFilter) : "all";
  const scopes = useMemo(
    () => (showModes ? discoverySources(catalog) : []),
    [catalog, showModes],
  );
  const scopeKey = showModes ? (p.recommendationScope ?? "") : "";
  const scope = scopes.find((s) => s.key === scopeKey);
  const missingScope = !!scopeKey && !scope;
  const {
    rows: sourceRows,
    reasons,
    badges,
    dropMatches,
  } = useMemo(
    () =>
      source === "recommended"
        ? recommend(
            missingScope ? [] : scopedSongs(catalog, scope),
            mix.ids,
            mix.key,
            mix.tempo,
            mix.artist,
            mix.groups,
            (t) => displayKey(t.key),
            mix.delays,
            undefined,
            played,
            mix.genre,
            recorded.pairs,
            {
              discover,
              keyMode: p.rankingMode,
              history: recorded,
              filter: setFilter,
              drops: mix.drops,
            },
          )
        : {
            rows: listed?.tracks ?? catalog.pick(source),
            reasons: undefined,
            badges: undefined,
            dropMatches: undefined,
          },
    [
      catalog,
      source,
      mix,
      played,
      recorded,
      listed,
      scope,
      missingScope,
      setFilter,
      p.rankingMode,
      discover,
    ],
  );
  const { ordered, sorting } = useSongOrder(
    sourceRows,
    source,
    p.sort,
    camelot,
    listed?.items ?? catalog.items,
    listed ? undefined : lib.catalog?.native_ids,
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
  const rows = useMemo(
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
  const track =
    actions &&
    actions.source === p.source &&
    (!actions.source.startsWith("room:") || remote)
      ? (listed?.items ?? catalog.items).get(actions.id)
      : undefined;
  const selected = lib.catalog?.native_ids?.[p.selected]?.id ?? p.selected;
  const index = useMemo(() => {
    if (!selected) return 0;
    if (p.occurrence != null && rows[p.occurrence]?.id === selected)
      return p.occurrence;
    return Math.max(
      0,
      rows.findIndex((r) => r.id === selected),
    );
  }, [selected, rows, p.occurrence]);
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
      !local || !active || sorting || remote
        ? []
        : readingOrder(
            rows,
            rows[index]?.id === selected ? index : -1,
            loaded,
            hovered,
          ),
    [local, active, sorting, rows, index, selected, loaded, hovered, remote],
  );
  useReadAhead(local && active, lib, reading);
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
    bind(number, {
      focus: () => {
        search.current?.focus();
        search.current?.select();
      },
      move,
      track: () => rows[cursor],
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
      press: () => (pendingFolder ? undefined : rows[cursor]),
      expand: () => !!walk.current?.expand(pendingFolder || source),
      leave: () => !!walk.current?.leave(),
      open: (source) => {
        update({ search: "" });
        pick(source);
        walk.current?.reveal(source);
      },
    });
    return () => bind(number, null);
  }, [index, rows, select, bind, number, pick, source, update]);
  const filterId = "filter-pane-" + number;
  const dropPreview = useLab("dropPreview");
  const [previewSlot, setPreviewSlot] = useState<HTMLSpanElement | null>(null);
  const filterButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [showOptions, show] = useState(false);
  const styles = useMemo(() => {
    if (!showOptions) return [];
    const labels = new Map<string, string>();
    for (const song of sourceRows)
      for (const name of genres(song.meta?.Genre))
        labels.set(name.toLowerCase(), name);
    if (p.genre) labels.set(p.genre.toLowerCase(), p.genre);
    return [...labels.values()].sort((a, b) => a.localeCompare(b));
  }, [showOptions, sourceRows, p.genre]);
  const settings = () => panel.current?.showPopover();
  useLayoutEffect(() => {
    if (!showOptions) return;
    const card = panel.current!,
      anchor = filterButton.current!;
    const place = () => placeCard(card, anchor);
    place();
    const observer = new ResizeObserver(place);
    observer.observe(card);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [showOptions]);
  const enabled = !!(
    setFilter !== "all" ||
    p.followKey ||
    p.followTempo ||
    p.key ||
    p.tempo ||
    p.gridReview ||
    p.localOnly ||
    p.genre ||
    p.energy ||
    p.period !== "any" ||
    p.quality !== "any"
  );
  const clearFilters = () =>
    update({
      ...(source === "recommended" ? { setFilter: "all" as const } : {}),
      tempo: "",
      key: "",
      followKey: false,
      followTempo: false,
      pct: "6",
      localOnly: false,
      gridReview: false,
      genre: "",
      energy: 0,
      quality: "any",
      period: "any",
      dateField: "added",
    });
  const [treePixels, setTreePixels] = useState(145);
  useLayoutEffect(() => {
    const left = tree.current?.querySelector(".sourceGrip");
    if (!left || !tree.current) return;
    const body = tree.current;
    const measure = () =>
      setTreePixels(
        Math.round(
          left.getBoundingClientRect().left - body.getBoundingClientRect().left,
        ),
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    if (left.previousElementSibling)
      observer.observe(left.previousElementSibling);
    return () => observer.disconnect();
  }, [locked]);
  const width = (w: number) =>
    update({ sideWidth: Math.min(350, Math.max(85, Math.round(w))) });
  const master = (field: "key" | "tempo", expanded = false) => (
    <MasterFilter
      field={field}
      following={!!(field === "key" ? p.followKey : p.followTempo)}
      camelot={camelot}
      update={update}
      expanded={expanded}
    />
  );
  return (
    <article
      className={
        "shelf " +
        (active ? "current" : "") +
        (focus === "panes" ? " controllerPane" : "")
      }
      aria-busy={sorting}
      data-pane={number}
      data-point={"library-" + number}
      data-room-source={remote?.source}
      aria-label={"Library pane " + (number + 1)}
      onPointerDownCapture={() => activate(number)}
      onFocusCapture={() => activate(number)}
      onClickCapture={() => activate(number)}
      onKeyDownCapture={() => activate(number)}
      onChangeCapture={() => activate(number)}
    >
      <div className="filters" data-point={"filters-" + number}>
        <button
          className="shelfNo"
          aria-label={"Search pane " + (number + 1)}
          data-hint={"Search pane " + (number + 1) + " · Alt + " + (number + 1)}
          aria-pressed={active}
          onClick={() => {
            activate(number);
            search.current?.focus();
            search.current?.select();
          }}
        >
          {number + 1}
        </button>
        <button
          className="bare sideToggle"
          aria-expanded={!p.sideHidden}
          aria-controls={"sources-" + number}
          data-id={"toggle-playlists-" + number}
          data-agent={"library." + (number + 1) + ".toggle-playlists"}
          aria-label={
            (p.sideHidden ? "Show" : "Hide") +
            " playlists in pane " +
            (number + 1)
          }
          data-hint={p.sideHidden ? "Show playlists" : "Hide playlists"}
          onClick={() => update({ sideHidden: !p.sideHidden })}
        >
          <Icon name="sidebar" size={16} />
        </button>
        {playlist && (playlist.key.startsWith("mine-") || playlist.overlay) && (
          <button
            type="button"
            className="bare"
            data-id="add-playing"
            aria-label="Add playing tracks to this playlist"
            data-hint={
              "Add playing tracks to " + playlist.name + " · Skip duplicates"
            }
            disabled={addingPlaying || !playingTracks.length}
            onClick={() => {
              setAddingPlaying(true);
              void addTracks(playlist, playingTracks, "skip")
                .catch(complain)
                .finally(() => setAddingPlaying(false));
            }}
          >
            <Icon name="addPlaying" size={17} />
          </button>
        )}
        <div className="search">
          <Icon name="search" size={15} />
          <input
            ref={search}
            placeholder="Title, artist or comment"
            aria-label="Search"
            value={p.search}
            onChange={(e) => update({ search: e.target.value })}
          />
          {p.search ? (
            <button
              className="bare"
              aria-label="Clear search"
              data-hint="Clear search"
              onClick={() => update({ search: "" })}
            >
              <Icon name="close" size={13} />
            </button>
          ) : (
            <kbd aria-hidden={!active}>F</kbd>
          )}
        </div>
        <button
          className={"bare filtersButton " + (enabled ? "chosen" : "")}
          aria-label="Filter this pane"
          data-hint="Filter tracks"
          ref={filterButton}
          aria-haspopup="dialog"
          aria-expanded={showOptions}
          popoverTarget={filterId}
          data-id={"filters-" + number}
          data-agent={"library." + (number + 1) + ".filters"}
        >
          <Icon name="filter" size={15} /> <span>Filters</span>
        </button>
        <button
          className="bare clearFilters"
          aria-label="Clear filters"
          data-id={"clear-filters-" + number}
          data-agent={"library." + (number + 1) + ".clear-filters"}
          data-hint="Clear filters and keep search"
          disabled={!enabled && p.pct === "6"}
          onClick={clearFilters}
        >
          <Icon name="clearFilter" size={16} />
        </button>
        {showFilters && (
          <div className="quick">
            {master("key")}
            <KeyPicker
              label="Key"
              value={p.key}
              mode={p.keyMode}
              following={p.followKey}
              setMode={(keyMode) => update({ keyMode })}
              keys={keys}
              camelot={camelot}
              change={(key) => update({ key, followKey: false })}
            />
            {master("tempo")}
            <div className="bpmFilter">
              <input
                type="number"
                aria-label="Target BPM"
                placeholder="BPM"
                step="any"
                min={30}
                max={360}
                value={p.tempo}
                onChange={(e) =>
                  update({ tempo: e.target.value, followTempo: false })
                }
              />
              {hasTempo(p.tempo) && (
                <Tolerance
                  tempo={p.tempo}
                  pct={p.pct}
                  choose={(pct) => update({ pct })}
                  custom={settings}
                />
              )}
            </div>
          </div>
        )}
        {!!playlist?.ids.length && syncButton}
        {playlist?.key === queueKey && (
          <button
            data-id={"load-queue-" + number}
            disabled={!queueHead || !!queueHead.unavailable}
            data-hint={
              queueHead?.unavailable ||
              (queueHead
                ? "Load " + queueHead.title
                : playlist.ids.length
                  ? "First track unavailable"
                  : "Queue empty")
            }
            onClick={() => queueHead && put(undefined, queueHead, "queue")}
          >
            Load next
          </button>
        )}
        <span
          className="rowCount"
          data-hint={sorting ? "Sorting tracks…" : "Matches"}
        >
          {checking && rows.length > 0 && (
            <span
              className="libraryBusy"
              role="status"
              aria-label="Loading tracks"
            />
          )}
          {rows.length}
        </span>
        {dropPreview && !remote && (
          <span className="previewSlot" ref={setPreviewSlot} />
        )}
      </div>
      {dropPreview && !remote && previewSlot && (
        <DropPreview
          active={active}
          song={rows[index]}
          put={put}
          slot={previewSlot}
        />
      )}
      <div
        id={filterId}
        ref={panel}
        popover="auto"
        role="dialog"
        aria-label={"Filter tracks in pane " + (number + 1)}
        className="filterCard"
        onToggle={(e) => show(e.currentTarget.matches(":popover-open"))}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter" && e.target instanceof HTMLInputElement)
            panel.current?.hidePopover();
        }}
      >
        {showOptions && (
          <>
            <div className="filterCaption">
              <strong>
                <Icon name="filter" size={14} /> Filters
              </strong>
              <span>
                {rows.length} {rows.length === 1 ? "track" : "tracks"}
              </span>
            </div>
            <div className="masterShortcuts">
              <span>Use master</span>
              {master("key", true)}
              {master("tempo", true)}
            </div>
            <div className="filterFields">
              <div className="paneKeyField">
                Key
                <KeyPicker
                  label="Pane key"
                  value={p.key}
                  mode={p.keyMode}
                  following={p.followKey}
                  setMode={(keyMode) => update({ keyMode })}
                  keys={keys}
                  camelot={camelot}
                  change={(key) => update({ key, followKey: false })}
                />
              </div>
              <label>
                BPM
                <input
                  type="number"
                  aria-label="Pane BPM"
                  step="any"
                  value={p.tempo}
                  onChange={(e) =>
                    update({ tempo: e.target.value, followTempo: false })
                  }
                  placeholder="Any"
                  min={30}
                  max={360}
                />
              </label>
              {hasTempo(p.tempo) && (
                <label className="paneTolerance">
                  ± %
                  <input
                    type="number"
                    aria-label="Pane tolerance"
                    step="any"
                    onBlur={(e) => update({ pct: percent(e.target.value) })}
                    value={p.pct}
                    onChange={(e) => update({ pct: e.target.value })}
                    min={0}
                    max={100}
                  />
                </label>
              )}
            </div>
            <div className="audioFilters">
              <label>
                <input
                  type="checkbox"
                  checked={!!p.gridReview}
                  onChange={(e) => update({ gridReview: e.target.checked })}
                />{" "}
                Needs grid review
              </label>
            </div>
            <div className="audioFilters">
              <label>
                <input
                  type="checkbox"
                  checked={p.localOnly}
                  onChange={(e) => update({ localOnly: e.target.checked })}
                />{" "}
                Local audio only
              </label>
              <select
                aria-label="Track quality"
                value={p.quality}
                onChange={(e) =>
                  update({ quality: e.target.value as AudioQuality })
                }
              >
                {Object.entries(qualities).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <div className="audioFilters">
              <select
                aria-label="Filter by date"
                value={p.dateField}
                onChange={(e) =>
                  update({ dateField: e.target.value as DateField })
                }
              >
                {Object.entries(dateFields).map(([field, label]) => (
                  <option key={field} value={field}>
                    {label}
                  </option>
                ))}
              </select>
              <select
                aria-label="Date range"
                value={p.period}
                onChange={(e) => update({ period: e.target.value as Period })}
              >
                <option value="any">Any time</option>
                {(["7", "30", "90", "365"] as const).map((n) => (
                  <option key={n} value={n}>
                    {periods[n]}
                  </option>
                ))}
              </select>
            </div>
            <div className="audioFilters">
              {styles.length > 0 && (
                <select
                  aria-label="Genre"
                  value={p.genre}
                  onChange={(e) => update({ genre: e.target.value })}
                >
                  <option value="">All genres</option>
                  {styles.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              )}
              <select
                aria-label="Energy"
                value={p.energy}
                onChange={(e) => update({ energy: Number(e.target.value) })}
              >
                <option value={0}>Any energy</option>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    Energy {n} / 5
                  </option>
                ))}
              </select>
            </div>
            <div className="filterButtons">
              <button onClick={clearFilters}>Clear filters</button>
              <span className="grow" />
              <button
                data-id="applyFilters"
                className="primary"
                onClick={() => panel.current?.hidePopover()}
              >
                Done
              </button>
            </div>
          </>
        )}
      </div>
      {source === "recommended" && (
        <DiscoveryBar
          showModes={showModes}
          mode={p.rankingMode ?? "normal"}
          setMode={(value) =>
            update({
              rankingMode: value,
              sort: { by: "order", desc: false },
              selected: "",
              occurrence: undefined,
            })
          }
          filter={setFilter}
          hasDeck={mix.ids.length > 0}
          setFilter={(value) =>
            update({
              setFilter: value,
              sort: { by: "order", desc: false },
              selected: "",
              occurrence: undefined,
            })
          }
          discover={discover}
          scopes={scopes}
          scopeKey={scopeKey}
          change={(discover, recommendationScope) =>
            update({
              discover,
              recommendationScope,
              sort: { by: "order", desc: false },
              selected: "",
              occurrence: undefined,
            })
          }
        />
      )}
      {machine && <ComputerBar library={machine} />}
      <div
        className={
          "paneBody" +
          (p.sideHidden ? " sideHidden" : "") +
          (focus === "playlists"
            ? " controllerTree"
            : focus === "tracks"
              ? " controllerTracks"
              : "")
        }
        ref={tree}
        style={
          {
            "--side":
              p.sideWidth === 0
                ? "clamp(10.5rem,21cqw,14.5rem)"
                : p.sideWidth + "px",
          } as CSSProperties
        }
      >
        <SourceTree
          id={"sources-" + number}
          hidden={p.sideHidden}
          hasCopies={catalog.hasCopies}
          room={room.sources}
          byList={catalog.byList}
          walk={walk}
          lib={lib}
          controls={practiceControls}
          practice={catalog.practice}
          folders={catalog.tree.folders}
          folds={folds}
          source={source}
          select={pick}
          edit={edit}
          xml={xml}
        />
        {locked ? (
          <div className="fixedSource" aria-hidden />
        ) : (
          <div
            inert={p.sideHidden}
            className="sourceGrip"
            role="separator"
            aria-label="Playlist width"
            aria-orientation="vertical"
            aria-valuenow={treePixels}
            aria-valuemin={85}
            aria-valuemax={350}
            tabIndex={0}
            onPointerDown={(e) => {
              if (e.button === 0)
                e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (
                e.currentTarget.hasPointerCapture(e.pointerId) &&
                tree.current
              )
                width(e.clientX - tree.current.getBoundingClientRect().left);
            }}
            onDoubleClick={() => update({ sideWidth: 0 })}
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                e.stopPropagation();
                e.preventDefault();
                width(treePixels + (e.key === "ArrowLeft" ? -10 : 10));
              }
            }}
          />
        )}
        <CrateRows
          pane={number}
          reasons={showModes ? undefined : reasons}
          badges={badges}
          dropMatches={dropMatches}
          source={source}
          sizes={p.sizes}
          resize={locked ? undefined : (sizes) => update({ sizes })}
          numbers={p.numbers}
          playlist={playlist}
          sorting={sorting}
          emptyMessage={
            checking || sorting ? (
              <div className="emptyLibrary" role="status">
                <span className="libraryBusy" aria-hidden="true" />
                {checking ? "Loading tracks…" : "Sorting tracks…"}
              </div>
            ) : missingScope ? (
              <p>Source unavailable. Choose another playlist or folder.</p>
            ) : requiresDeck(setFilter) && !mix.ids.length ? (
              <p>Load a track to compare pairings, or clear Set history.</p>
            ) : setFilter !== "all" && !sourceRows.length ? (
              <p>
                No matches in saved set history. Try another history filter.
              </p>
            ) : remote ? (
              <div className="emptyLibrary" role="status">
                {remote.loading
                  ? "Loading shared tracks…"
                  : remote.tracks.length
                    ? "No shared tracks match these filters."
                    : "This shared playlist is empty."}
              </div>
            ) : machine ? (
              <div className="emptyLibrary" role="status">
                {machine.list?.problem
                  ? machine.list.problem.replace(/^Error: /, "")
                  : machine.list && !machine.list.reading
                    ? machine.tracks.length
                      ? "No tracks match these filters."
                      : "That library has no tracks to show."
                    : "Reading the list…"}
              </div>
            ) : source.startsWith("room:") ? (
              <div className="emptyLibrary" role="status">
                This playlist is no longer shared.{" "}
                <button className="bare" onClick={() => pick("all")}>
                  Show all tracks
                </button>
              </div>
            ) : playlist?.warning && !playlist.ids.length ? (
              <div className="emptyLibrary" role="status">
                {playlist.warning}
                {syncButton}
                {!syncButton &&
                  source.startsWith("bp-rekordbox-") &&
                  " Open it in Rekordbox to fill the cache."}
              </div>
            ) : lib.songs.length === 0 && browserMusic.selectaFiles ? (
              <div className="emptyLibrary">
                <button onClick={browserMusic.selectaFiles}>
                  Add music files
                </button>
                {browserMusic.selectaVault && (
                  <button onClick={browserMusic.selectaVault}>
                    Open Vault
                  </button>
                )}
              </div>
            ) : lib.songs.length === 0 && lib.discovery?.personal ? (
              <div className="emptyLibrary" role="status">
                <button className="bare" onClick={music}>
                  <Icon name="folder" /> Add music folder
                </button>
                <button className="bare" onClick={xml}>
                  Rekordbox…
                </button>
              </div>
            ) : undefined
          }
          rows={rows}
          index={index}
          select={select}
          open={(song, shift) =>
            put(undefined, song, shift ? "shift" : "double")
          }
          loaded={loaded}
          dense={dense}
          sort={p.sort}
          setSort={sort}
          options={pickColumns}
          show={p.fields}
          camelot={camelot}
          actions={reveal}
        />
      </div>
      {columnsAt && (
        <Columns
          at={columnsAt}
          fields={p.fields}
          numbers={p.numbers}
          choose={(fields, numbers) =>
            update({
              fields,
              numbers,
              ...(p.sort.by !== "order" &&
              p.sort.by !== "title" &&
              !fields.includes(p.sort.by)
                ? { sort: { by: "title", desc: false } }
                : {}),
            })
          }
          ordered={!!remote || catalog.byList.has(source)}
          resetSort={() => sort({ by: "order", desc: false })}
          close={() => pickColumns(undefined)}
        />
      )}
      {track && actions && (
        <TrackOptions
          room={room.sources}
          playlist={catalog.byList.get(source)}
          at={actions.at}
          occurrence={actions.occurrence}
          bulk={actions.bulk}
          song={track}
          close={() => more(undefined)}
          lib={lib}
          source={source}
          can={can}
          put={put}
          rename={(id) => {
            more(undefined);
            edit({ action: "create", id });
          }}
        />
      )}
      {job && (
        <ListEdit
          job={job}
          lists={lib.catalog?.playlists}
          close={closeJob}
          created={(source) =>
            update({
              source,
              selected: "",
              occurrence: undefined,
              sort: { by: "order", desc: false },
            })
          }
        />
      )}
    </article>
  );
});

export type BrowserApi = Omit<PaneApi, "encoder" | "expand" | "leave"> & {
  encoder: (by: number) => void;
  folders: () => void;
  roomDrop: (token: string) => Song | undefined;
  observeFocus: (field: Element | null) => void;
  split: (n: Split) => void;
  searchPane: (n: number) => void;
  stepPane: (step: number) => void;
};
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
function usePreview(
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
type Props = {
  checking: boolean;
  preview: boolean;
  bridge: Ref<BrowserApi>;
  layoutSlot: HTMLElement | null;
  lib: Library;
  layout: Layout;
  ids: string;
  allowed: string;
  put: (
    i: Side | undefined,
    t: Song,
    gesture?: "double" | "shift" | "queue",
  ) => void;
  xml: () => void;
  music: () => void;
  shared: boolean;
  demo: () => void;
};
export const Browser = memo(function Browser({
  checking,
  preview,
  bridge,
  layoutSlot,
  lib,
  layout,
  ids,
  allowed,
  put,
  xml,
  music,
  shared,
  demo,
}: Props) {
  const [state, set] = useState(() => {
    const saved = read();
    return {
      ...saved,
      panes: saved.panes.map((p, identity) => ({ ...p, identity })),
    };
  });
  const [arrange, arrangePanes] = useState<{ to: Split; picks: number[] }>();
  const grid = useRef<HTMLDivElement>(null),
    apis = useRef<(PaneApi | null)[]>([]);
  const active = useRef(state.active);
  // The ref answers a burst of controller input before React commits.
  const [level, showLevel] = useState<Level>();
  const levelRef = useRef<Level>(undefined);
  const go = useCallback((l: Level | undefined) => {
    levelRef.current = l;
    showLevel(l);
  }, []);
  const [hover, point] = useState("");
  const local = !shared && layout.readAhead;
  const [held, hoverLocal] = useState("");
  useEffect(() => {
    if (!local) return;
    const timer = window.setTimeout(() => hoverLocal(hover), hover ? 250 : 140);
    return () => window.clearTimeout(timer);
  }, [hover, local]);
  useEffect(() => {
    point("");
    hoverLocal("");
  }, [shared]);
  useLayoutEffect(() => {
    active.current = state.active;
  }, [state.active]);
  const bind = useCallback((n: number, api: PaneApi | null) => {
    apis.current[n] = api;
  }, []);
  const loaded = useMemo(() => ids.split("|") as DeckSlots<string>, [ids]);
  const can = useMemo(
    () => [...allowed].map((c) => c === "1") as DeckSlots<boolean>,
    [allowed],
  );
  const crates = useSharedCrates();
  const room = useMemo(() => roomBrowser(crates), [crates]);
  const catalog = useMemo(() => libraryIndex(lib), [lib]);
  const { computers } = useComputers();
  const byId = catalog.items;
  const keys = useMemo(
    () => keysIn(lib.songs, layout.camelot),
    [lib, layout.camelot],
  );
  useEffect(() => {
    const save = () => {
      try {
        // A role can identify a different person in the next room.
        const panes = state.panes.map((pane) => ({
          ...pane,
          playlistSource: forget(pane.playlistSource),
          folds: Object.fromEntries(
            Object.entries(pane.folds).filter(([k]) => !k.includes("room-dj:")),
          ),
          ...(pane.source.startsWith("room:")
            ? { source: "all", selected: "", occurrence: undefined }
            : {}),
        }));
        localStorage.setItem(storage, JSON.stringify({ ...state, panes }));
      } catch {
        /* Browsing remains available in memory. */
      }
    };
    const id = setTimeout(save, 90);
    window.addEventListener("pagehide", save);
    return () => {
      clearTimeout(id);
      window.removeEventListener("pagehide", save);
    };
  }, [state]);
  const resize = useCallback(
    (mode: Split) => {
      arrangePanes(undefined);
      set((old) => ({
        ...old,
        mode,
        active: Math.min(paneCount[mode] - 1, old.active),
      }));
      if (levelRef.current) go(fit(levelRef.current, paneCount[mode]));
    },
    [go],
  );
  // The event's pane wins immediately, including keyboard-initiated clicks in a
  // background WebView where focusing a field need not produce focusin.
  const activate = useCallback((i: number) => {
    active.current = i;
    set((old) => (old.active === i ? old : { ...old, active: i }));
  }, []);
  // A background WebView can change its active element without a focusin.
  // Observe the transition from the existing snapshot poll, independently of
  // renders. A memoized browser can be idle for the entire focus interval.
  const lastFocus = useRef<Element | null>(null);
  const leaveField = () => {
    const field = document.activeElement;
    if (field instanceof HTMLElement && field.closest("[data-pane]"))
      field.blur();
  };
  useImperativeHandle(
    bridge,
    () => ({
      roomDrop: (token) => room.drops.get(token) ?? computerRow(token),
      observeFocus: (field) => {
        if (field === lastFocus.current) return;
        lastFocus.current = field;
        const n = field?.closest<HTMLElement>("[data-pane]")?.dataset.pane;
        if (n != null && Number(n) !== active.current) activate(Number(n));
      },
      focus: () => apis.current[active.current]?.focus(),
      move: (v) => apis.current[active.current]?.move(v),
      track: () => apis.current[active.current]?.track(),
      folders: () => {
        const l = levelRef.current ?? "tracks";
        // Out of one source first, then up.
        if (l === "playlists" && apis.current[active.current]?.leave()) return;
        go(back(l, paneCount[state.mode]));
      },
      encoder: (by) => {
        const l = levelRef.current ?? "tracks";
        go(l);
        if (l !== "panes")
          apis.current[active.current]?.encoder(by, l === "playlists");
        else {
          leaveField();
          activate(turn(active.current, by, paneCount[state.mode]));
        }
      },
      press: () => {
        const l = levelRef.current ?? "tracks";
        // A source or a folder opens. On a playlist, on to its tracks.
        if (l === "playlists" && apis.current[active.current]?.expand()) return;
        go(descend(l));
        return l === "tracks"
          ? apis.current[active.current]?.press()
          : undefined;
      },
      stepPane: (step) => {
        const size = paneCount[state.mode];
        leaveField();
        activate((active.current + size + step) % size);
      },
      searchPane: (n) => {
        if (!apis.current[n]) return;
        activate(n);
        apis.current[n]?.focus();
      },
      split: (n) => resize(n),
      open: (source) => {
        go(undefined);
        // The arrows and deck keys work on its tracks at once.
        if (document.activeElement instanceof HTMLElement)
          document.activeElement.blur();
        apis.current[active.current]?.open(source);
      },
    }),
    [resize, activate, go, state.mode, room],
  );
  const change = useCallback(
    (i: number, patch: Partial<Shelf>) =>
      set((old) => ({
        ...old,
        panes: old.panes.map((p, n) => (n === i ? { ...p, ...patch } : p)),
      })),
    [],
  );
  const { mode, col, row } = state;
  const count = paneCount[mode],
    tall = mode === "splitY" || mode === "quad",
    wide = mode === "splitX" || mode === "quad";
  function chooseSlot(index: number) {
    if (!arrange) return;
    const { to, picks } = arrange;
    if (picks.includes(index)) {
      arrangePanes({ to, picks: picks.filter((n) => n !== index) });
      return;
    }
    const selected = [...picks, index];
    const size = paneCount[to];
    if (selected.length < Math.min(count, size)) {
      arrangePanes({ to, picks: selected });
      return;
    }
    const order = paneOrder(count, size, selected);
    set((old) => {
      const next = order.indexOf(old.active);
      return {
        ...old,
        mode: to,
        active: next < size ? next : 0,
        panes: order.map((i) => old.panes[i]),
      };
    });
    arrangePanes(undefined);
    go(undefined);
  }
  const growing = arrange && paneCount[arrange.to] > count;
  const gridMode = growing ? arrange.to : mode;
  function paneLabel(i: number) {
    const pane = state.panes[i];
    const name =
      room.sources.get(pane.source)?.title ??
      computers.find((c) => computerSource(c.id) === pane.source)?.name ??
      catalog.byList.get(pane.source)?.name ??
      (pane.source === "other-copies"
        ? "Other copies"
        : pane.source === "recommended"
          ? "Recommended"
          : pane.source === "all"
            ? "All tracks"
            : pane.source === "local"
              ? "Local"
              : pane.source === "demo"
                ? "Practice"
                : pane.source === "beatport"
                  ? "Beatport"
                  : pane.source);
    return [
      name,
      pane.search,
      pane.followKey ? "Master key" : pane.key,
      pane.followTempo ? "Master BPM" : pane.tempo && pane.tempo + " BPM",
      pane.localOnly && "Local",
      pane.gridReview && "Needs grid review",
      pane.period !== "any" &&
        dateFields[pane.dateField] + " · " + periods[pane.period],
      pane.quality !== "any" && qualities[pane.quality],
    ]
      .filter(Boolean)
      .join(" · ");
  }
  function adjust(i: number, value: number) {
    if (!grid.current) return;
    const min = Math.min(
      0.45,
      Math.max(
        0.2,
        i < 0 ? 99 / grid.current.clientHeight : 320 / grid.current.clientWidth,
      ),
    );
    set((v) => ({
      ...v,
      [i < 0 ? "row" : "col"]: Math.min(1 - min, Math.max(min, value)),
    }));
  }
  const grip = (i: number) => {
    if (layout.locked) return null;
    const horiz = i < 0,
      at = horiz ? row : col;
    return (
      <div
        key={i}
        className={"grip " + (horiz ? "rowGrip" : "columnGrip")}
        style={horiz ? { top: 100 * at + "%" } : { left: 100 * at + "%" }}
        role="separator"
        aria-label={horiz ? "Library row height" : "Pane split " + (i + 1)}
        aria-valuenow={Math.round(100 * at)}
        aria-orientation={horiz ? "horizontal" : "vertical"}
        tabIndex={0}
        onPointerDown={(e) => {
          if (e.button === 0) e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId) || !grid.current)
            return;
          const r = grid.current.getBoundingClientRect();
          adjust(
            i,
            horiz
              ? (e.clientY - r.top) / r.height
              : (e.clientX - r.left) / r.width,
          );
        }}
        onKeyDown={(e) => {
          if (e.key.startsWith("Arrow")) {
            e.preventDefault();
            e.stopPropagation();
            adjust(
              i,
              at + (["ArrowUp", "ArrowLeft"].includes(e.key) ? -0.03 : 0.03),
            );
          }
        }}
        onDoubleClick={() => adjust(i, 0.5)}
      />
    );
  };
  usePreview(
    "hover",
    preview,
    byId.get(lib.catalog?.native_ids?.[hover]?.id ?? hover),
    550,
  );

  const twoRows = tall && !!layoutSlot;
  useLayoutEffect(() => {
    const main = grid.current?.closest("main");
    if (!main || !twoRows) return;
    main.dataset.paneRows = "2";
    return () => {
      delete main.dataset.paneRows;
    };
  }, [twoRows]);
  const sections = (cut: number) => cut + "fr " + (1 - cut) + "fr";
  const style: CSSProperties = {
    gridTemplateColumns: wide ? sections(col) : "1fr",
    gridTemplateRows: tall ? sections(row) : "1fr",
  };
  return (
    <section className="crate" aria-label="Library">
      {layoutSlot &&
        createPortal(
          <div className="browserTools">
            <div className="paneCounts" role="group" aria-label="Visible panes">
              {splits.map((n) => (
                <button
                  key={n}
                  data-id={"panes-" + n}
                  aria-pressed={mode === n}
                  aria-label={splitNames[n]}
                  data-hint={splitNames[n] + " · Shift-click to arrange panes"}
                  onClick={(e) => {
                    if (e.shiftKey && (count > 1 || n !== "one"))
                      arrangePanes({ to: n, picks: [] });
                    else resize(n);
                  }}
                >
                  <Icon name={n} size={17} />
                </button>
              ))}
            </div>
          </div>,
          layoutSlot,
        )}
      <div
        className="paneGrid"
        ref={grid}
        style={style}
        onPointerOver={
          preview || local
            ? (event) =>
                point(
                  (event.target as HTMLElement).closest("[data-room-source]")
                    ? ""
                    : ((event.target as HTMLElement).closest<HTMLElement>(
                        "[data-track]",
                      )?.dataset.track ?? ""),
                )
            : undefined
        }
        onPointerLeave={() => point("")}
        onScrollCapture={() => point("")}
        onPointerDownCapture={() => {
          point("");
          go(undefined);
        }}
      >
        {paneIndices.slice(0, count).map((n) => (
          <WindowPane
            checking={checking}
            locked={layout.locked}
            practiceControls={
              !shared ? (
                <>
                  {lib.demos.length >= 2 && (
                    <button
                      className="bare pairDemo"
                      data-id={n === 0 ? "demo" : undefined}
                      aria-label="Load demo pair"
                      disabled={!can[0] || !can[1]}
                      onClick={demo}
                    >
                      <Icon name="loadPair" size={15} />
                    </button>
                  )}
                </>
              ) : null
            }
            preview={preview}
            local={local}
            hovered={
              local && n === state.active
                ? byId.get(lib.catalog?.native_ids?.[held]?.id ?? held)
                : undefined
            }
            key={state.panes[n].identity}
            lib={lib}
            pane={state.panes[n]}
            number={n}
            active={n === state.active}
            activate={activate}
            change={change}
            loaded={loaded}
            can={can}
            put={put}
            room={room}
            catalog={catalog}
            keys={keys}
            xml={xml}
            music={music}
            camelot={layout.camelot}
            dense={layout.dense}
            showFilters={layout.filters}
            bind={bind}
            focus={n === state.active ? level : undefined}
          />
        ))}
        {wide && grip(0)}
        {tall && grip(-1)}
      </div>
      {arrange && (
        <Pop title="Arrange panes" close={() => arrangePanes(undefined)}>
          <div className="arrangePanes">
            <p aria-live="polite">
              {growing
                ? "Place pane " +
                  (arrange.picks.length + 1) +
                  " · " +
                  paneLabel(arrange.picks.length)
                : "Choose pane " +
                  (arrange.picks.length + 1) +
                  " of " +
                  paneCount[arrange.to] +
                  " · " +
                  splitNames[arrange.to]}
            </p>
            <div className={"paneMap " + gridMode}>
              {paneIndices.slice(0, paneCount[gridMode]).map((i) => {
                const rank = arrange.picks.indexOf(i);
                return (
                  <button
                    key={i}
                    data-id={"arrange-" + i}
                    aria-pressed={rank >= 0}
                    onClick={() => chooseSlot(i)}
                  >
                    <b>
                      {growing
                        ? rank < 0
                          ? "Place here"
                          : "Pane " + (rank + 1)
                        : "Pane " + (i + 1)}
                    </b>
                    {(!growing || rank >= 0) && (
                      <span>{paneLabel(growing ? rank : i)}</span>
                    )}
                    {!growing && rank >= 0 && <strong>{rank + 1}</strong>}
                  </button>
                );
              })}
            </div>
          </div>
        </Pop>
      )}
    </section>
  );
});
