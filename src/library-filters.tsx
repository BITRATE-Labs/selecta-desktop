import { ariaKeys, keys, withKey } from "./shortcuts";
import { RecommendationFilters } from "./discovery-bar";
import { contribute } from "./library-parts";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { complain, show } from "./api";
import { Icon } from "./icons";
import {
  qualities,
  type AudioQuality,
  dateFields,
  periods,
  type DateField,
  type Period,
} from "./audio-filter";
import { placeCard } from "./deck-hints";
import { MasterFilterContext } from "./mix-context";
import { genres } from "./mix-marks";
import { OpenTrackTags } from "./track-tag-editor";
import { groupTags, isTagOption, tagOption } from "./track-tags";
import { addTracks } from "./track-selection";
import { displayKey } from "./music";
import { KeyPicker } from "./key-picker";
import { showMissing } from "./missing-tracks";
import { DropPreview } from "./drop-preview";
import { queueKey } from "./smart-load";
import type { PaneView } from "./library-pane-model";
import {
  clearBrowseFilters,
  hasTempo,
  percent,
  type Shelf,
} from "./library-state";

const tolerances = ["0", "1", "2", "3", "4", "5", "6"];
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

function browseFiltersActive(p: PaneView["settings"]["p"]) {
  return !!(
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
}
function filtersActive({
  settings: { p },
  source: { source },
  tracks: { setFilter, missingShown, playlistKey, scopeKey },
}: PaneView) {
  return !!(
    playlistKey ||
    scopeKey ||
    setFilter !== "all" ||
    (source === "recommended" && (p.rankingMode ?? "normal") !== "normal") ||
    missingShown ||
    browseFiltersActive(p)
  );
}

function useFilterControls(view: PaneView) {
  const { number, camelot } = view.props;
  const editTags = useContext(OpenTrackTags);
  const definitions = view.props.lib.catalog?.track_tags?.definitions;
  const { p, update } = view.settings;
  const { source } = view.source;
  const { sourceRows } = view.tracks;
  const filterId = "filter-pane-" + number;
  const [previewSlot, setPreviewSlot] = useState<HTMLSpanElement | null>(null);
  const filterButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [showOptions, show] = useState(false);
  const personal = useMemo(
    () => (definitions ? groupTags(definitions) : []),
    [definitions],
  );
  useEffect(() => {
    if (
      definitions &&
      isTagOption(p.genre) &&
      !definitions.some((t) => tagOption(t.id) === p.genre)
    )
      update({ genre: "" });
  }, [definitions, p.genre, update]);
  const styles = useMemo(() => {
    if (!showOptions) return [];
    const labels = new Map<string, string>();
    for (const song of sourceRows)
      for (const name of genres(song.meta?.Genre))
        labels.set(name.toLowerCase(), name);
    if (p.genre && !isTagOption(p.genre))
      labels.set(p.genre.toLowerCase(), p.genre);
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
  const enabled = filtersActive(view) || p.pct !== "6";
  const canClear = enabled || !!p.search;
  const clearFilters = () => {
    showMissing(false);
    if (view.tracks.playlistKey) view.tracks.pin(undefined);
    update({
      search: "",
      selected: "",
      occurrence: undefined,
      ...(source === "recommended"
        ? {
            setFilter: "all" as const,
            rankingMode: "normal" as const,
            recommendationScope: "",
          }
        : {}),
      ...clearBrowseFilters,
      pct: "6",
    });
    // Start again at the top, after the list has kept its place.
    requestAnimationFrame(() =>
      document.getElementById("tracks-" + number)?.scrollTo(0, 0),
    );
  };
  const master = (field: "key" | "tempo", expanded = false) => (
    <MasterFilter
      field={field}
      following={!!(field === "key" ? p.followKey : p.followTempo)}
      camelot={camelot}
      update={update}
      expanded={expanded}
    />
  );

  return {
    filterId,
    previewSlot,
    setPreviewSlot,
    filterButton,
    panel,
    showOptions,
    show,
    styles,
    personal,
    editTags,
    settings,
    enabled,
    canClear,
    clearFilters,
    master,
  };
}
type FilterControls = ReturnType<typeof useFilterControls>;

function addPlaying(view: PaneView) {
  const { playlist, remote } = view.source;
  const { addingPlaying, playingTracks, setAddingPlaying } = view.tracks;
  if (!playingTracks) return null;
  const { tracks, done } = playingTracks;
  const name = playlist?.name ?? "the shared playlist";
  const label = done
    ? "Playing tracks are in " + name
    : tracks.length
      ? "Add tracks on Master to " + name
      : "No track to add on Master";
  return (
    <button
      type="button"
      className="bare"
      data-id="add-playing"
      aria-label={label}
      data-hint={label}
      data-done={done || undefined}
      disabled={addingPlaying || !(done || tracks.length)}
      onClick={() => {
        if (done) return show("Already in " + name);
        setAddingPlaying(true);
        const add = remote
          ? contribute(remote, tracks)
          : addTracks(playlist!, tracks, "skip");
        void add.catch(complain).finally(() => setAddingPlaying(false));
      }}
    >
      <Icon name={done ? "addedPlaying" : "addPlaying"} size={17} />
    </button>
  );
}

function suggestTracks({
  source: { playlist },
  tracks: { recommendFor },
}: PaneView) {
  if (!playlist?.ids.length) return null;
  const label = "Recommend tracks for " + playlist.name;
  return (
    <button
      className="bare"
      type="button"
      data-id="recommend-playlist"
      data-hint={label}
      aria-label={label}
      onClick={() => recommendFor(playlist.key)}
    >
      <Icon name="smartSnap" size={16} />
    </button>
  );
}

function searchField(view: PaneView) {
  const { active, number, activate } = view.props;
  const { search, p, update } = view.settings;
  return (
    <>
      <button
        className="shelfNo"
        aria-label={"Search pane " + (number + 1)}
        data-hint={withKey("Search pane " + (number + 1), keys.pane(number))}
        aria-keyshortcuts={ariaKeys(keys.pane(number))}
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
      {addPlaying(view)}
      {suggestTracks(view)}
      <div className="search">
        <Icon name="search" size={15} />
        <input
          ref={search}
          placeholder="Title, artist or note"
          aria-label="Search"
          aria-keyshortcuts={active ? ariaKeys(keys.findTrack) : undefined}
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
          keys.findTrack && <kbd aria-hidden={!active}>{keys.findTrack}</kbd>
        )}
      </div>
    </>
  );
}

function keyFilter(view: PaneView, label: string) {
  const { p, update } = view.settings;
  const { keys } = view.source;
  const { camelot } = view.props;
  return (
    <KeyPicker
      label={label}
      value={p.key}
      mode={p.keyMode}
      following={p.followKey}
      setMode={(keyMode) => update({ keyMode })}
      keys={keys}
      camelot={camelot}
      change={(key) => update({ key, followKey: false })}
    />
  );
}

function quickFilters(view: PaneView, controls: FilterControls) {
  const { showFilters, number } = view.props;
  const { p, update } = view.settings;
  const {
    filterButton,
    enabled,
    showOptions,
    filterId,
    clearFilters,
    master,
    settings,
  } = controls;
  return (
    <>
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
        <Icon name="filter" size={16} /> <span>Filters</span>
      </button>
      <button
        className="bare clearFilters"
        aria-label="Clear filters"
        data-id={"clear-filters-" + number}
        data-agent={"library." + (number + 1) + ".clear-filters"}
        data-hint="Clear filters"
        disabled={!controls.canClear}
        onClick={clearFilters}
      >
        <Icon name="clearFilter" size={16} />
      </button>
      {showFilters && (
        <div className="quick">
          {master("key")}
          {keyFilter(view, "Key")}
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
    </>
  );
}

function playlistControls(view: PaneView, syncButton: ReactNode) {
  const { number, put } = view.props;
  const { playlist, queueHead } = view.source;
  return (
    <>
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
                ? "No tracks to load"
                : "Queue empty")
          }
          onClick={() => queueHead && put(undefined, queueHead, "queue")}
        >
          Load next
        </button>
      )}
    </>
  );
}

function filterCard(view: PaneView, controls: FilterControls) {
  const { number } = view.props;
  const { editTolerance, commitTolerance, p, update } = view.settings;
  const { rows, missingShown } = view.tracks;
  const { filterId, panel, show, showOptions, master, styles, clearFilters } =
    controls;
  return (
    <div
      id={filterId}
      ref={panel}
      popover="auto"
      role="dialog"
      aria-label={"Filter tracks in pane " + (number + 1)}
      className="filterCard"
      onToggle={(e) => {
        const open = e.currentTarget.matches(":popover-open");
        // Enter can close the popover before the number field loses focus.
        if (!open) commitTolerance();
        show(open);
      }}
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
            {view.source.source !== "recommended" && (
              <span>
                {rows.length} {rows.length === 1 ? "track" : "tracks"}
              </span>
            )}
          </div>
          <div className="masterShortcuts">
            <span>Use master</span>
            {master("key", true)}
            {master("tempo", true)}
          </div>
          <div className="filterFields">
            <div className="paneKeyField">
              Key
              {keyFilter(view, "Pane key")}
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
                  onBlur={commitTolerance}
                  value={p.pct}
                  onChange={(e) => editTolerance(e.target.value)}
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
            <label>
              <input
                type="checkbox"
                checked={missingShown}
                onChange={(e) => showMissing(e.target.checked)}
              />{" "}
              Missing tracks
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
            {(styles.length > 0 || controls.personal.length > 0) && (
              <select
                aria-label="Genre"
                value={p.genre}
                onChange={(e) => update({ genre: e.target.value })}
              >
                <option value="">
                  {controls.personal.length
                    ? "All tags & genres"
                    : "All genres"}
                </option>
                {controls.personal.length > 0 && (
                  <optgroup label="Tags">
                    {controls.personal.map(({ tag, path }) => (
                      <option key={tag.id} value={tagOption(tag.id)}>
                        {path}
                      </option>
                    ))}
                  </optgroup>
                )}
                {!!styles.length && (
                  <optgroup label="Genres">
                    {styles.map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </optgroup>
                )}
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
          {view.source.source === "recommended" && (
            <RecommendationFilters view={view} />
          )}
          <div className="filterButtons">
            {controls.editTags && (
              <button
                type="button"
                className="bare"
                data-id="manage-tags"
                onClick={() => {
                  panel.current?.hidePopover();
                  controls.editTags?.([]);
                }}
              >
                <Icon name="tag" size={14} />
                Tags…
              </button>
            )}
            <button disabled={!controls.canClear} onClick={clearFilters}>
              Clear filters
            </button>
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
  );
}

function resetResults(view: PaneView, controls: FilterControls) {
  const { number } = view.props;
  const { filteredOut } = view.tracks;
  const clearSearch = !controls.enabled && !!view.settings.p.search;
  const recommended = view.source.source === "recommended";
  // Nothing to bring back: the bar still has the button.
  if (!controls.canClear || !(filteredOut || recommended)) return null;
  const countId = recommended ? undefined : "filtered-out-" + number;
  return (
    <div className="resetResults">
      <button
        className="bare"
        data-id={"reset-results-" + number}
        aria-describedby={countId}
        onClick={controls.clearFilters}
      >
        <Icon name={clearSearch ? "close" : "clearFilter"} size={15} />
        {clearSearch ? "Clear search" : "Clear filters"}
      </button>
      {countId && (
        <span id={countId}>{filteredOut.toLocaleString()} hidden</span>
      )}
    </div>
  );
}

export function usePaneFilters(view: PaneView, syncButton: ReactNode) {
  const controls = useFilterControls(view);
  const { checking, active, number, put } = view.props;
  const { remote, source } = view.source;
  const { sorting, rows } = view.tracks;
  const { index } = view;
  const { setPreviewSlot, previewSlot } = controls;
  const bar = (
    <>
      <div className="filters" data-point={"filters-" + number}>
        {searchField(view)}
        {quickFilters(view, controls)}
        {playlistControls(view, syncButton)}
        {source !== "recommended" && (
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
        )}
        {!remote && <span className="previewSlot" ref={setPreviewSlot} />}
      </div>
      {!remote && previewSlot && (
        <DropPreview
          active={active}
          song={rows[index]}
          put={put}
          slot={previewSlot}
        />
      )}
      {filterCard(view, controls)}
    </>
  );
  return { bar, reset: resetResults(view, controls) };
}
