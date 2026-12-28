import { MarkerList, type MarkerFilter, useMarkerSession } from "./marker-list";
import { useMarkerAudition } from "./marker-audition";
import {
  previewMarkers,
  gridMarkerDraft,
  trackOverrides,
} from "./anatomy-edits";
import { gridKey, gridReview, reviews } from "./grid-review";
import { useState, useEffect, useSyncExternalStore } from "react";
import { useTrackInfo, type TagSource } from "./tag-review";
import { linkedCues } from "./linked-cues";
import { gridHint } from "./room-cues";
import {
  clock,
  HZ,
  send,
  type Marks,
  type PhraseMarker,
  type Snapshot,
} from "./api";
import { Icon } from "./icons";
import {
  scaleTempo,
  compareGrids,
  cueShift,
  gridDifference,
  shiftGrid,
} from "./editor-time";
import {
  EditorWave,
  EditorWindow,
  useCursor,
  type EditorProps,
} from "./editor-wave";

const positions = [
  { id: "grid", name: "Downbeat reference" },
  { id: "cue", name: "Start cue" },
] as const;
type Position = (typeof positions)[number]["id"];

const seconds = (at: number) => (at / HZ).toFixed(6);

type GridFields = {
  bpm: string;
  grid: string;
  gridSet: boolean;
  // Counted from where the 5 ms steps began, so crossing an edge comes back.
  shift?: { origin: number; ms: number };
};
type Fields = GridFields & { cue: string };

type TrackEditorProps = EditorProps & {
  updated: () => void;
  initialTab: "info" | "grid" | "saved" | "anatomy";
  tags: TagSource;
  snapshot: Snapshot;
};

export function Edit(props: TrackEditorProps) {
  const session = useMarkerSession();
  // Rebase drafts only after an explicit Save & open. The dialog stays open.
  const [page, reset] = useState<{
    tab: TrackEditorProps["initialTab"];
    at?: number;
    revision: number;
  }>({ tab: props.initialTab, revision: 0 });
  return (
    <EditorWindow
      title="Edit track"
      i={props.i}
      library={props.library}
      song={props.song}
      close={props.close}
    >
      <EditorWorkspace
        {...props}
        session={session}
        key={page.revision}
        initialTab={page.tab}
        initialAt={page.at}
        afterSave={(at, tab) => reset({ at, tab, revision: page.revision + 1 })}
      />
    </EditorWindow>
  );
}

function EditorWorkspace({
  i,
  library,
  tags,
  song,
  d,
  close,
  updated,
  initialTab,
  initialAt,
  snapshot,
  session,
  afterSave,
}: TrackEditorProps & {
  session: ReturnType<typeof useMarkerSession>;
  initialAt?: number;
  afterSave: (at: number, tab: "saved" | "anatomy") => void;
}) {
  const [tab, switchTab] = useState(initialTab);
  const info = useTrackInfo({
    ...tags,
    song,
    original: tags.originals.get(tags.bindings?.[song.id]?.id ?? song.id),
    next: close,
  });
  const [initial] = useState<Fields>(() => ({
    bpm: d.no_tempo ? "" : String(d.marks.bpm),
    grid: seconds(d.marks.grid),
    gridSet: false,
    cue: seconds(d.marks.cue),
  }));
  const [fields, update] = useState(initial);
  const [beforePreview, backup] = useState<GridFields & { resnap: boolean }>();
  const sourceGrid = song.mine?.source_grid;
  const [sourcePreview, previewSource] = useState<Fields>();
  const draft = song.analysis;
  const hasGrid = d.has_grid || !!song.onGrid;
  useSyncExternalStore(reviews.subscribe, reviews.snapshot);
  const suggestion =
    draft &&
    (!hasGrid || compareGrids(d.marks, draft, HZ)) &&
    !reviews.kept(song.id, { key: gridKey(draft) })
      ? draft
      : undefined;
  const [exact, expand] = useState(false);
  const [resnap, setResnap] = useState(false);
  const [timing, chooseTiming] = useState<"align" | "original" | "keep">();
  const { selection, select } = session;
  const [filter, filterBy] = useState<MarkerFilter>(
    initialTab === "anatomy" ? "Phrases" : "All",
  );
  const [busy, saving] = useState(false);
  const [error, warn] = useState("");
  const location = useCursor(d, initialAt, library);
  const audition = useMarkerAudition(
    i,
    snapshot,
    d.marks.bpm,
    location.move,
    location.at,
    library ? d : undefined,
  );
  const cursor = {
    ...location,
    move: (at: number, end?: number | null) => {
      audition.cancel();
      location.move(at, end);
    },
    follow: () => {
      audition.cancel();
      location.follow();
    },
  };
  const bpm = Number(fields.bpm);
  const validTempo = bpm >= 30 && bpm <= 360;
  // A precision field is a formatted projection. Preserve the exact original
  // frame when untouched, or another edit could also pin an imported cue.
  const previewGrid = sourcePreview
    ? sourceGrid
    : beforePreview
      ? draft
      : undefined;
  const frame = (id: Position) => {
    // A linked downbeat can fall between frames. Rounding it would turn a
    // restore into a manual edit and discard the grid's origin.
    if (
      id === "grid" &&
      previewGrid &&
      fields.grid === seconds(previewGrid.grid)
    )
      return previewGrid.grid;
    return fields[id] === initial[id]
      ? d.marks[id]
      : Math.round(Number(fields[id]) * HZ);
  };
  const validFrame = (id: Position) =>
    fields[id] !== "" && Number(fields[id]) >= 0 && frame(id) < d.length;
  const preview = (id: Position) => (validFrame(id) ? frame(id) : d.marks[id]);
  const raw: Marks = {
    bpm: validTempo ? bpm : d.marks.bpm,
    grid: preview("grid"),
    cue: preview("cue"),
    drop: d.marks.drop,
  };
  const usingDraft = !!(
    beforePreview &&
    draft &&
    raw.bpm === draft.bpm &&
    raw.grid === draft.grid
  );
  const restoring = !!(
    sourcePreview &&
    sourceGrid &&
    raw.bpm === sourceGrid.bpm &&
    raw.grid === sourceGrid.grid
  );
  const savedGrid =
    hasGrid && raw.bpm === d.marks.bpm && raw.grid === d.marks.grid;
  const canAlign =
    usingDraft || savedGrid
      ? linkedCues(song, raw, usingDraft ? "suggested" : "current")
      : undefined;
  const original = song.mine?.linked_grid && linkedCues(song, raw, "original");
  const align = timing === "align" || (!timing && usingDraft);
  const adjusted = align
    ? canAlign
    : timing === "original"
      ? original
      : undefined;
  const marks = adjusted
    ? {
        ...adjusted.marks,
        cue: fields.cue === initial.cue ? adjusted.marks.cue : raw.cue,
      }
    : raw;
  const basis = beforePreview && draft ? draft : d.marks;
  const own = beforePreview
    ? {
        ...beforePreview,
        bpm: Number(beforePreview.bpm),
        grid: Math.round(Number(beforePreview.grid) * HZ),
      }
    : marks;
  const difference =
    gridReview(song, own, HZ)?.detail ??
    (draft && (hasGrid || fields.gridSet)
      ? gridDifference(own, draft, HZ)
      : undefined);
  const markers = beforePreview && draft ? draft.phrases : song.phrases;
  const beat = (60 * HZ) / marks.bpm;
  const delta =
    basis.bpm === marks.bpm
      ? cueShift(basis.grid, marks.grid, beat)
      : undefined;
  const changesGrid =
    validTempo &&
    validFrame("grid") &&
    (marks.grid !== d.marks.grid || marks.bpm !== d.marks.bpm);
  const edits = trackOverrides(song, d.marks.drop, (60 * HZ) / d.marks.bpm);
  const draftMarkers = gridMarkerDraft(edits, marks.grid, beat, d.length);
  const offer = changesGrid && draftMarkers.count > 0;
  const applySnap = offer && resnap && !draftMarkers.blocked;
  const selected = applySnap ? draftMarkers.edits : edits;
  const primary =
    song.mine?.primary_drop ??
    (song.mine?.phrases == null && d.marks.drop > 0 ? d.marks.drop : null);
  const primaryIndex = edits.findIndex(
    (e) => e.replacement?.kind === "drop" && e.replacement.at === primary,
  );
  const movedPrimary = selected[primaryIndex]?.replacement?.at ?? primary;
  const anchor = song.mine?.phrase_anchor ?? null;
  const anchorIndex = edits.findIndex((e) => e.replacement?.at === anchor);
  const movedAnchor = selected[anchorIndex]?.replacement?.at ?? anchor;
  const markerFields = {
    phrases: selected,
    primary_drop: movedPrimary,
    phrase_anchor: movedAnchor,
  };
  const request =
    applySnap || (anchor != null && changesGrid)
      ? JSON.stringify({ marks, ...markerFields })
      : "";
  const [resolved, setResolved] = useState<{
    request: string;
    rows?: PhraseMarker[];
    error?: string;
  }>();
  const result =
    request && resolved?.request === request ? resolved : undefined;
  const awaiting = !!request && !result?.rows;
  const { id, rev } = d;
  useEffect(() => {
    if (!request) return;
    let active = true;
    const timer = setTimeout(() => {
      void send<{ phrases: PhraseMarker[] } | null>("analysis", {
        ...(library ? { library } : { side: i }),
        id,
        rev,
        phrase_preview: JSON.parse(request),
      })
        .then((response) => {
          if (!response)
            throw Error(
              "Track unavailable. Reset the grid or reopen the editor.",
            );
          if (active) setResolved({ request, rows: response.phrases });
        })
        .catch((e) => {
          if (active) setResolved({ request, error: String(e) });
        });
    }, 80);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [request, i, id, rev, library]);
  const shown = {
    ...(adjusted?.song ?? song),
    phrases:
      result?.rows ??
      (!changesGrid && !beforePreview && delta === 0
        ? markers
        : previewMarkers(markers, selected, delta, d.length)),
  };
  function change<K extends keyof typeof fields>(
    key: K,
    value: (typeof fields)[K],
  ) {
    update((current) => ({
      ...current,
      [key]: value,
      gridSet: current.gridSet || key === "grid",
      ...((key === "grid" || key === "bpm") && { shift: undefined }),
    }));
    warn("");
  }
  function nudge(ms: number) {
    const origin = fields.shift?.origin ?? marks.grid;
    const total = (fields.shift?.ms ?? 0) + ms;
    const moved = shiftGrid(origin, (total * HZ) / 1000, beat, d.length);
    if (moved == null)
      return warn("This clip is too short to move the downbeat past its edge.");
    update({
      ...fields,
      grid: seconds(moved),
      shift: total ? { origin, ms: total } : undefined,
    });
    warn("");
  }
  function setDownbeat() {
    const { at } = cursor;
    update({
      ...fields,
      grid: seconds(at),
      gridSet: true,
      shift: undefined,
    });
    warn("");
    cursor.move(at);
  }
  function togglePreview() {
    chooseTiming(undefined);
    if (beforePreview) {
      const { resnap, ...own } = beforePreview;
      update({ ...fields, ...own });
      setResnap(resnap);
      backup(undefined);
    } else if (draft) {
      const { bpm, grid, gridSet, shift } = fields;
      backup({
        bpm,
        grid,
        gridSet,
        shift,
        resnap,
      });
      setResnap(false);
      update({
        ...fields,
        bpm: String(draft.bpm),
        grid: seconds(draft.grid),
        shift: undefined,
      });
    }
    warn("");
  }
  function toggleSource() {
    if (!sourceGrid) return;
    if (sourcePreview) {
      update(sourcePreview);
      previewSource(undefined);
      chooseTiming(undefined);
    } else {
      previewSource(fields);
      chooseTiming("original");
      update({
        ...fields,
        bpm: String(sourceGrid.bpm),
        grid: seconds(sourceGrid.grid),
        gridSet: sourceGrid.has_grid,
        shift: undefined,
      });
    }
    warn("");
  }
  function saveWarning() {
    // Names and cues can be saved before anyone knows the tempo.
    if (!validTempo && (fields.bpm !== initial.bpm || fields.gridSet))
      return "Choose a tempo from 30 to 360 BPM.";
    const outside = positions.find(({ id }) => !validFrame(id));
    if (outside) {
      expand(true);
      switchTab("grid");
      return "Place " + outside.name + " inside this track.";
    }
    if (info.dirty && !info.valid) {
      switchTab("info");
      return "Check the track title, artist and genres.";
    }
  }
  async function save(next?: "saved" | "anatomy") {
    const at = cursor.at;
    if (busy || info.busy || awaiting) return;
    const warning = saveWarning();
    if (warning) return warn(warning);
    saving(true);
    try {
      if (gridDirty)
        await send("edit", {
          ...(library ? { library, from: d.marks } : { side: i }),
          id,
          rev: d.rev,
          marks,
          ...(usingDraft && { selectaGrid: true }),
          ...(restoring && {
            restoreGrid: true,
            sourceHasGrid: sourceGrid?.has_grid,
          }),
          ...(adjusted && { alignLinked: align }),
          ...(applySnap && markerFields),
          gridSet: fields.gridSet || !!beforePreview,
          tempoSet: fields.bpm !== initial.bpm,
        });
      if (
        beforePreview ||
        fields.gridSet ||
        marks.bpm !== d.marks.bpm ||
        marks.grid !== d.marks.grid
      )
        reviews.clear(song.id);
      if (restoring && draft) reviews.keep(song.id, { key: gridKey(draft) });
      if (info.dirty) info.persist();
      if (gridDirty) await updated();
      if (next) afterSave(at, next);
      else close();
    } catch (e) {
      warn(String(e));
      saving(false);
    }
  }
  const gridDirty =
    JSON.stringify(fields) !== JSON.stringify(initial) ||
    !!beforePreview ||
    !!adjusted;
  const dirty = gridDirty || info.dirty;
  const grid = tab === "grid";
  const details = tab === "info";
  // The other pages keep the room of these controls, so the tabs stay put.
  const gridOnly = grid ? undefined : { visibility: "hidden" as const };
  const nudgeButton = (dir: -1 | 1) => {
    const way = dir < 0 ? "earlier" : "later";
    return (
      <button
        type="button"
        data-id={"grid-" + way}
        disabled={busy || !validTempo || !validFrame("grid")}
        aria-label={"Move grid 5 ms " + way}
        data-hint={"Move grid 5 ms " + way + " · Shift for 1 ms"}
        onClick={(e) => nudge(dir * (e.shiftKey ? 1 : 5))}
      >
        {dir < 0 ? "−" : "+"}5
      </button>
    );
  };
  return (
    <div className="editorWorkspace">
      <EditorWave
        i={i}
        library={library}
        d={d}
        song={adjusted?.song ?? song}
        anatomy={grid || details ? shown.phrases : song.phrases}
        marks={grid || details ? marks : d.marks}
        beats={!d.no_tempo || ((grid || details) && validTempo)}
        cursor={cursor}
        previewAt={audition.position}
        selectMarker={(key) => {
          select(key);
          if (!dirty) {
            filterBy("All");
            switchTab("saved");
          }
        }}
        selectedMarker={selection}
      >
        <div style={gridOnly}>
          <button
            type="button"
            data-id="pin-grid"
            disabled={busy}
            onClick={setDownbeat}
          >
            <Icon name="grid" />
            Downbeat here
          </button>
          {nudgeButton(-1)}
          <span className="gridShift" role="status">
            {fields.shift?.ms ?? 0} ms
          </span>
          {nudgeButton(1)}
        </div>
        <div className="tempoScale" style={gridOnly}>
          <input
            form="editor-form"
            name="bpm"
            type="number"
            step="any"
            min="30"
            max="360"
            required
            aria-label="Tempo in BPM"
            value={fields.bpm}
            onChange={(e) => change("bpm", e.target.value)}
          />
          <span>BPM</span>
          {([0.5, 2] as const).map((factor) => {
            const next = scaleTempo(bpm, factor);
            return (
              <button
                key={factor}
                type="button"
                aria-label={factor === 2 ? "Double BPM" : "Halve BPM"}
                data-hint={
                  next === undefined
                    ? "Tempo must stay between 30 and 360 BPM"
                    : next + " BPM"
                }
                disabled={busy || next === undefined}
                onClick={() => change("bpm", String(next))}
              >
                {factor === 2 ? "×2" : "½"}
              </button>
            );
          })}
        </div>
      </EditorWave>
      <div className="cueTabs" role="group" aria-label="Track editor">
        {info.available && !song.remote && (
          <button
            type="button"
            className="bare"
            data-id="editor-info"
            aria-pressed={details}
            onClick={() => switchTab("info")}
          >
            Track info
          </button>
        )}
        <button
          type="button"
          className="bare"
          data-id="editor-grid"
          aria-pressed={grid}
          onClick={() => switchTab("grid")}
        >
          Beatgrid
        </button>
        <button
          type="button"
          className="bare"
          data-id={"points" + i}
          data-agent={
            dirty || library ? undefined : "deck." + (i + 1) + ".cues"
          }
          disabled={busy || info.busy || awaiting}
          aria-pressed={!grid && !details}
          onClick={() => (dirty ? void save("saved") : switchTab("saved"))}
        >
          {dirty ? "Save & open markers" : "Markers"}
        </button>
        <div className="editorAudition">
          {audition.route}
          {audition.previewButton}
        </div>
      </div>
      {details ? (
        info.form({
          submit: () => void save(),
          busy: busy || awaiting,
          gridDirty,
          error,
        })
      ) : !grid ? (
        <MarkerList
          i={i}
          library={library}
          d={d}
          song={song}
          close={close}
          cursor={cursor}
          samples={snapshot.room?.group?.samples ?? snapshot.samples ?? []}
          {...session}
          filter={filter}
          filterBy={filterBy}
          listenButton={audition.listenButton}
          onChanged={updated}
        />
      ) : (
        <form
          className="editorGrid"
          id="editor-form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="gridSource" data-id="grid-source">
            <span>
              {gridHint(song, hasGrid)}
              {!d.no_tempo && (
                <>
                  {" "}
                  · <strong>{d.marks.bpm} BPM</strong>
                </>
              )}
            </span>
            {draft && (
              <span>
                Selecta estimate · <strong>{draft.bpm} BPM</strong>
              </span>
            )}
            {/^[0-9a-f]{64}$/i.test(id) && (
              <code data-hint={"Audio ID · " + id}>
                Audio ID {id.slice(0, 12)}
              </code>
            )}
          </div>
          {sourceGrid && !beforePreview && !exact && (
            <div className="gridDraft">
              <strong>
                {sourcePreview ? "Previewing original" : "Original timing"}
              </strong>
              <span>
                {sourceGrid.bpm} BPM
                {sourceGrid.has_grid
                  ? " · Downbeat " + clock(sourceGrid.grid, true)
                  : " · Tempo only"}
              </span>
              <button
                type="button"
                data-id="preview-source-grid"
                disabled={busy}
                onClick={toggleSource}
              >
                {sourcePreview ? "Undo preview" : "Preview original"}
              </button>
            </div>
          )}
          {suggestion && !sourcePreview && !exact && (
            <div className="gridDraft">
              <span className="phraseDiamond" aria-hidden="true" />
              <strong>
                {beforePreview ? "Previewing Selecta grid" : "Selecta grid"}
              </strong>
              <span>
                {difference ??
                  suggestion.bpm +
                    " BPM · Downbeat " +
                    clock(suggestion.grid, true)}
              </span>
              <button
                type="button"
                data-id="grid-keep"
                disabled={busy}
                // Saves the choice.
                data-agent-confirm
                onClick={() => {
                  if (beforePreview) togglePreview();
                  reviews.keep(song.id, { key: gridKey(suggestion) });
                }}
              >
                {hasGrid ? "Keep grid" : "Keep BPM"}
              </button>
              <button
                type="button"
                data-id="grid-preview"
                disabled={busy}
                onClick={togglePreview}
              >
                {beforePreview ? "Undo preview" : "Preview grid & markers"}
              </button>
            </div>
          )}
          {(canAlign || original) && (
            <div
              className="gridMarkerChoice"
              role="group"
              aria-label="Rekordbox cue timing"
            >
              <strong>Rekordbox cues</strong>
              <button
                type="button"
                aria-pressed={!adjusted}
                disabled={busy}
                onClick={() => chooseTiming("keep")}
              >
                Keep saved times
              </button>
              {canAlign && (
                <button
                  type="button"
                  data-id="align-linked"
                  disabled={busy}
                  aria-pressed={!!adjusted && align}
                  data-hint="Only cues and complete loops that were on Rekordbox beats move. Off-beat and manually edited cues stay put."
                  onClick={() => chooseTiming("align")}
                >
                  Align {canAlign.count} to grid
                </button>
              )}
              {original && (
                <button
                  type="button"
                  data-id="restore-linked"
                  disabled={busy}
                  aria-pressed={!!adjusted && !align}
                  onClick={() => chooseTiming("original")}
                >
                  Restore Rekordbox times
                </button>
              )}
            </div>
          )}
          {awaiting &&
            (result?.error ? (
              <div role="alert" className="bad">
                {result.error}
              </div>
            ) : (
              <small role="status">Updating phrase markers…</small>
            ))}
          {offer && (
            <div
              className="gridMarkerChoice"
              role="group"
              aria-label="Confirmed phrase markers"
            >
              <strong>
                {draftMarkers.count}{" "}
                {draftMarkers.count === 1 ? "marker" : "markers"}{" "}
                {applySnap ? "snapped to the new grid" : "off the new grid"}
              </strong>
              <button
                type="button"
                disabled={busy}
                aria-pressed={!applySnap}
                onClick={() => setResnap(false)}
              >
                Keep audio positions
              </button>
              <button
                type="button"
                disabled={busy || draftMarkers.blocked}
                aria-pressed={applySnap}
                onClick={() => setResnap(true)}
              >
                Snap to new grid
              </button>
              {draftMarkers.blocked && (
                <small>
                  Snapping would overlap markers or move a bass hit past the
                  end.
                </small>
              )}
            </div>
          )}
          <div className="editorControls" hidden={exact}>
            <div className="editorTarget">
              <button
                type="button"
                className="bare editorFind"
                data-id="find-cue"
                onClick={() => cursor.move(marks.cue)}
              >
                <Icon name="mark" size={17} />
                <strong>Start cue</strong>
                <time>{clock(marks.cue, true)}</time>
              </button>
              <button
                type="button"
                data-id="pin-cue"
                aria-label="Set start cue here"
                onClick={() => {
                  change("cue", seconds(cursor.at));
                  cursor.move(cursor.at);
                }}
              >
                Set here
              </button>
            </div>
          </div>
          <div className="editorPrecision" hidden={!exact} id="editor-fields">
            <div>
              {positions.map(({ id, name }) => (
                <label key={id}>
                  {name} · seconds
                  <input
                    name={id}
                    type="number"
                    min="0"
                    max={(d.length - 1) / HZ}
                    step="any"
                    required
                    value={fields[id]}
                    onChange={(e) => change(id, e.target.value)}
                  />
                </label>
              ))}
            </div>
          </div>
          {error && (
            <div role="alert" className="bad">
              {error}
            </div>
          )}
          <div className="editorActions">
            <button
              type="button"
              className="bare"
              data-id="editor-fields"
              aria-controls="editor-fields"
              aria-expanded={exact}
              onClick={() => expand(!exact)}
            >
              <Icon name={exact ? "back" : "settings"} />
              {exact ? "Back to grid" : "Exact times"}
            </button>
            <span className="grow" />
            <button
              type="button"
              className="bare"
              disabled={!dirty || busy}
              onClick={() => {
                setResnap(false);
                chooseTiming(undefined);
                select(undefined);
                update(initial);
                info.reset();
                backup(undefined);
                warn("");
                cursor.follow();
              }}
            >
              <Icon name="reset" />
              Reset
            </button>
            <button
              className="primary"
              data-id="saveEdit"
              disabled={busy || info.busy || awaiting}
            >
              {info.dirty ? "Save info & grid" : "Save grid & cues"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
