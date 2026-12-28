import { TrackDetails, useTrackInfo, type TagSource } from "./tag-review";
import {
  GridSource,
  OriginalGrid,
  LinkedTiming,
  linkedDraft,
  useLinkedTiming,
} from "./editor-linked";
import type { SourceTiming } from "./restore-import";
import { MarkerList, type MarkerFilter, useMarkerSession } from "./marker-list";
import { useMarkerAudition } from "./marker-audition";
import { withMemoryBeats } from "./memory-beats";
import {
  previewMarkers,
  gridMarkerDraft,
  trackOverrides,
} from "./anatomy-edits";
import { gridKey, gridReview, reviews } from "./grid-review";
import { useState, useEffect, useSyncExternalStore } from "react";
import {
  clock,
  HZ,
  send,
  type Deck,
  type Marks,
  type Side,
  type Song,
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

const seconds = (at: number) => String(Number((at / HZ).toFixed(6)));

type GridFields = {
  bpm: string;
  grid: string;
  gridSet: boolean;
  // Counted from where the 5 ms steps began, so crossing an edge comes back.
  shift?: { origin: number; ms: number };
};
type Fields = GridFields & { cue: string };

type TrackEditorProps = EditorProps & {
  tags: TagSource;
  initialTab?: "info" | "grid";
  updated: () => void;
  snapshot: Snapshot;
};

type BeforePreview = GridFields & { resnap: boolean };

// Convert editable seconds to frames once. The preview and save must use
// the same fallback for missing or invalid fields.
function readTiming(
  d: Deck,
  fields: Fields,
  initial: Fields,
  previewGrid?: { grid: number } | null,
) {
  const bpm = Number(fields.bpm);
  const validTempo = bpm >= 30 && bpm <= 360;
  // A precision field is a formatted projection. Preserve the exact original
  // frame when untouched, or another edit could also pin an imported cue.
  const frame = (id: Position) =>
    id === "grid" && previewGrid && fields.grid === seconds(previewGrid.grid)
      ? previewGrid.grid
      : fields[id] === initial[id]
        ? d.marks[id]
        : Math.round(Number(fields[id]) * HZ);
  const validFrame = (id: Position) =>
    fields[id] !== "" && Number(fields[id]) >= 0 && frame(id) < d.length;
  const preview = (id: Position) => (validFrame(id) ? frame(id) : d.marks[id]);
  const marks: Marks = {
    bpm: validTempo ? bpm : d.marks.bpm,
    grid: preview("grid"),
    cue: preview("cue"),
    drop: d.marks.drop,
  };
  const beat = (60 * HZ) / marks.bpm;
  const changesGrid =
    validTempo &&
    validFrame("grid") &&
    (marks.grid !== d.marks.grid || marks.bpm !== d.marks.bpm);
  function saveWarning() {
    // Names and cues can be saved before anyone knows the tempo.
    if (!validTempo && (fields.bpm !== initial.bpm || fields.gridSet))
      return "Choose a tempo from 30 to 360 BPM.";
    const outside = positions.find(({ id }) => !validFrame(id));
    if (outside) return "Place " + outside.name + " inside this track.";
  }
  return { marks, bpm, beat, validTempo, validFrame, changesGrid, saveWarning };
}

function useGridReview(
  song: Song,
  d: Deck,
  fields: Fields,
  marks: Marks,
  beforePreview?: BeforePreview,
) {
  const draft = song.analysis;
  const hasGrid = d.has_grid || !!song.onGrid;
  useSyncExternalStore(reviews.subscribe, reviews.snapshot);
  const suggestion =
    draft &&
    (!hasGrid || compareGrids(d.marks, draft, HZ)) &&
    !reviews.kept(song.id, { key: gridKey(draft) })
      ? draft
      : undefined;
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
  return { hasGrid, suggestion, difference };
}

function moveReferences(
  song: Song,
  d: Deck,
  edits: ReturnType<typeof trackOverrides>,
  selected: ReturnType<typeof trackOverrides>,
) {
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
  return { markerFields, anchor };
}
function planMarkers(
  song: Song,
  d: Deck,
  timing: ReturnType<typeof readTiming>,
  resnap: boolean,
) {
  const { marks, beat, changesGrid } = timing;

  const edits = trackOverrides(song, d.marks.drop, (60 * HZ) / d.marks.bpm);
  const draftMarkers = gridMarkerDraft(edits, marks.grid, beat, d.length);
  const offer = changesGrid && draftMarkers.count > 0;
  const applySnap = offer && resnap && !draftMarkers.blocked;
  const selected = applySnap ? draftMarkers.edits : edits;
  const { markerFields, anchor } = moveReferences(song, d, edits, selected);
  const request =
    applySnap || (anchor != null && changesGrid)
      ? JSON.stringify({ marks, ...markerFields })
      : "";
  return { request, selected, markerFields, offer, applySnap, draftMarkers };
}

// A slow response for an earlier position must never replace a later edit.
function usePreviewRows(i: Side, d: Deck, request: string, library: boolean) {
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
  return { result, awaiting };
}

function useGridPreview(
  song: Song,
  d: Deck,
  i: Side,
  timing: ReturnType<typeof readTiming>,
  plan: ReturnType<typeof planMarkers>,
  library: boolean,
  beforePreview?: BeforePreview,
) {
  const { marks, beat, changesGrid } = timing;
  const { selected, request } = plan;
  const { result, awaiting } = usePreviewRows(i, d, request, library);
  const draft = song.analysis;
  const basis = beforePreview && draft ? draft : d.marks;
  const markers = beforePreview && draft ? draft.phrases : song.phrases;
  const delta =
    basis.bpm === marks.bpm
      ? cueShift(basis.grid, marks.grid, beat)
      : undefined;
  const previewingGrid = changesGrid || !!beforePreview;
  const shown =
    result?.rows ??
    (!previewingGrid && delta === 0
      ? markers
      : previewMarkers(markers, selected, delta, d.length));
  const editorSong = previewingGrid
    ? withMemoryBeats(song, marks, d.length, HZ, shown ?? [])
    : song;
  return { shown, editorSong, previewingGrid, result, awaiting };
}

function useTrackFields(song: Song, d: Deck) {
  const [initial] = useState<Fields>(() => ({
    bpm: d.no_tempo ? "" : String(d.marks.bpm),
    grid: seconds(d.marks.grid),
    gridSet: false,
    cue: seconds(d.marks.cue),
  }));
  const [fields, update] = useState(initial);
  const [beforePreview, backup] = useState<BeforePreview>();
  const draft = song.analysis;
  const [resnap, setResnap] = useState(false);
  const [error, warn] = useState("");
  const [original, restore] = useState<{ fields: Fields; resnap: boolean }>();
  const { choice, chooseTiming } = useLinkedTiming();
  const sourceGrid = song.mine?.source_grid;
  const raw = readTiming(
    d,
    fields,
    initial,
    original ? sourceGrid : beforePreview ? draft : undefined,
  );
  const links = linkedDraft(
    song,
    d,
    raw.marks,
    !!beforePreview,
    !!original,
    choice,
    fields.cue !== initial.cue,
  );
  const timing = { ...raw, marks: links.marks };
  function toggleSource() {
    if (!sourceGrid) return;
    if (original) {
      update(original.fields);
      setResnap(original.resnap);
      restore(undefined);
      chooseTiming(undefined);
    } else {
      restore({ fields, resnap });
      setResnap(false);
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
  const { marks, beat } = timing;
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
  function setDownbeat(at: number) {
    update({
      ...fields,
      grid: seconds(at),
      gridSet: true,
      shift: undefined,
    });
    warn("");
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
  const dirty =
    JSON.stringify(fields) !== JSON.stringify(initial) ||
    !!beforePreview ||
    !!original ||
    !!links.adjusted;
  function previewSource({ bpm, grid, cue }: SourceTiming) {
    const base = beforePreview ?? fields;
    restore(undefined);
    chooseTiming(undefined);
    backup(undefined);
    setResnap(false);
    warn("");
    update({
      ...fields,
      bpm: bpm == null ? base.bpm : String(bpm),
      grid: grid == null ? base.grid : seconds(grid),
      gridSet: grid != null || base.gridSet,
      shift: grid == null ? base.shift : undefined,
      cue: cue == null ? fields.cue : seconds(cue),
    });
  }
  function reset() {
    restore(undefined);
    chooseTiming(undefined);
    setResnap(false);
    update(initial);
    backup(undefined);
    warn("");
  }
  return {
    fields,
    initial,
    beforePreview,
    dirty,
    resnap,
    setResnap,
    change,
    nudge,
    setDownbeat,
    togglePreview,
    error,
    warn,
    timing,
    previewSource,
    original,
    toggleSource,
    links,
    chooseTiming,
    reset,
  };
}

type TrackFields = ReturnType<typeof useTrackFields>;

function GridToolbar({
  edit,
  busy,
  pin,
}: {
  edit: TrackFields;
  busy: boolean;
  pin: () => void;
}) {
  const {
    fields,
    change,
    nudge,
    timing: { validTempo, validFrame, bpm },
  } = edit;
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
    <>
      <div>
        <button type="button" data-id="pin-grid" disabled={busy} onClick={pin}>
          <Icon name="grid" />
          Downbeat here
        </button>
        {nudgeButton(-1)}
        <span className="gridShift" role="status">
          {fields.shift?.ms ?? 0} ms
        </span>
        {nudgeButton(1)}
      </div>
      <div className="tempoScale">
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
    </>
  );
}
function ReviewGrid({
  edit,
  song,
  d,
  busy,
}: {
  edit: TrackFields;
  song: Song;
  d: Deck;
  busy: boolean;
}) {
  const {
    fields,
    beforePreview,
    togglePreview,
    timing: { marks },
  } = edit;
  const { suggestion, difference, hasGrid } = useGridReview(
    song,
    d,
    fields,
    marks,
    beforePreview,
  );
  if (!suggestion) return null;
  return (
    <div className="gridDraft">
      <span className="phraseDiamond" aria-hidden="true" />
      <strong>
        {beforePreview ? "Previewing Selecta grid" : "Selecta grid"}
      </strong>
      <span>
        {difference ??
          suggestion.bpm + " BPM · Downbeat " + clock(suggestion.grid, true)}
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
  );
}
function PreviewStatus({
  busy,
  preview,
  plan,
  setResnap,
}: {
  busy: boolean;
  preview: ReturnType<typeof useGridPreview>;
  plan: ReturnType<typeof planMarkers>;
  setResnap: (snap: boolean) => void;
}) {
  const { result, awaiting } = preview;
  const { offer, draftMarkers, applySnap } = plan;
  return (
    <>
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
              Snapping would overlap markers or move a bass hit past the end.
            </small>
          )}
        </div>
      )}
    </>
  );
}
export function Edit({
  i,
  song,
  d,
  close,
  updated,
  snapshot,
  library = false,
  tags,
  initialTab,
}: TrackEditorProps) {
  const [details, showInfo] = useState(initialTab === "info");
  const info = useTrackInfo({
    ...tags,
    song,
    original: tags.originals.get(tags.bindings?.[song.id]?.id ?? song.id),
    next: close,
  });
  const inInfo = details && info.available && !song.remote;
  const session = useMarkerSession();
  const { selection, select } = session;
  const [filter, filterBy] = useState<MarkerFilter>("All");
  const { busy, pending: saving } = session;
  const location = useCursor(d, undefined, library);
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
      return location.move(at, end);
    },
    follow: () => {
      audition.cancel();
      location.follow();
    },
  };
  const edit = useTrackFields(song, d);
  const {
    fields,
    initial,
    beforePreview,
    dirty: gridDirty,
    resnap,
    setResnap,
    change,
    error,
    warn,
    timing,
  } = edit;
  const { marks, beat, validTempo, saveWarning } = timing;
  const dirty = gridDirty || info.dirty;
  const { usingDraft, restoring, adjusted, align } = edit.links;
  const plan = planMarkers(song, d, timing, resnap);
  const { applySnap, markerFields } = plan;
  const preview = useGridPreview(
    adjusted?.song ?? song,
    d,
    i,
    timing,
    plan,
    library,
    beforePreview,
  );
  const { shown, editorSong, previewingGrid, awaiting } = preview;
  function saveGrid() {
    return send("edit", {
      ...(library ? { library, from: d.marks } : { side: i }),
      id: song.id,
      rev: d.rev,
      marks,
      ...(usingDraft && { selectaGrid: true }),
      ...(restoring && {
        restoreGrid: true,
        sourceHasGrid: song.mine?.source_grid?.has_grid,
      }),
      ...(adjusted && { alignLinked: align }),
      ...(applySnap && markerFields),
      gridSet: fields.gridSet || !!beforePreview,
      tempoSet: fields.bpm !== initial.bpm,
    });
  }
  function updateReview() {
    if (
      beforePreview ||
      fields.gridSet ||
      marks.bpm !== d.marks.bpm ||
      marks.grid !== d.marks.grid
    )
      reviews.clear(song.id);
    if (restoring && song.analysis)
      reviews.keep(song.id, { key: gridKey(song.analysis) });
  }

  async function save() {
    if (busy || info.busy || awaiting) return;
    if (info.dirty && !info.valid) {
      showInfo(true);
      return warn("Check the track title, artist and genres.");
    }
    const warning = saveWarning();
    if (warning) return warn(warning);
    saving(true);
    try {
      if (gridDirty || !info.dirty) await saveGrid();
      updateReview();
      if (info.dirty) info.persist();
      if (gridDirty) await updated();
      close();
    } catch (e) {
      warn(String(e));
      saving(false);
    }
  }
  function trackHeading() {
    return (
      <>
        {!inInfo && <TrackDetails edit={info} />}
        {info.available && !song.remote && (
          <>
            {inInfo && (
              <button
                type="button"
                data-id="editor-grid"
                onClick={() => showInfo(false)}
              >
                Grid & cues
              </button>
            )}
            <button
              type="button"
              data-id="editor-info"
              aria-pressed={!!inInfo}
              onClick={() => showInfo(!inInfo)}
            >
              {inInfo ? "Done editing info" : "Track info"}
            </button>
          </>
        )}
      </>
    );
  }
  function gridForm() {
    return (
      <form
        className="editorGrid"
        id="editor-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <GridSource song={song} d={d} />
        {!beforePreview && (
          <OriginalGrid
            song={song}
            active={!!edit.original}
            busy={busy}
            toggleSource={edit.toggleSource}
          />
        )}
        {!edit.original && (
          <ReviewGrid edit={edit} song={song} d={d} busy={busy} />
        )}
        <LinkedTiming
          links={edit.links}
          busy={busy}
          chooseTiming={edit.chooseTiming}
        />
        <PreviewStatus
          busy={busy}
          preview={preview}
          plan={plan}
          setResnap={setResnap}
        />
        <div className="editorControls">
          <div className="editorPrecision">
            {positions.map(({ id, name }) => (
              <div className="editorTarget" key={id}>
                <button
                  type="button"
                  className="bare editorFind"
                  data-id={"find-" + id}
                  data-hint={
                    "Show " +
                    name.toLowerCase() +
                    " · " +
                    clock(marks[id], true)
                  }
                  aria-label={"Find " + name.toLowerCase()}
                  onClick={() => cursor.move(marks[id])}
                >
                  <Icon name={id === "cue" ? "mark" : "grid"} size={16} />
                  {id === "cue" ? "Start cue" : "Downbeat"}
                </button>
                <label className="exactPosition">
                  <input
                    name={id}
                    aria-label={name + " in seconds"}
                    type="number"
                    min="0"
                    max={(d.length - 1) / HZ}
                    step="any"
                    required
                    value={fields[id]}
                    onChange={(e) => change(id, e.target.value)}
                  />
                  <span aria-hidden="true">s</span>
                </label>
                {id === "cue" && (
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
                )}
              </div>
            ))}
          </div>
          <div className="editorAudition">
            {audition.route}
            {audition.previewButton}
          </div>
        </div>
        {error && (
          <div role="alert" className="bad">
            {error}
          </div>
        )}
      </form>
    );
  }
  function markerPanel() {
    return (
      <MarkerList
        library={library}
        i={i}
        d={d}
        song={editorSong}
        close={dirty ? () => cursor.follow() : close}
        cursor={cursor}
        samples={snapshot.room?.group?.samples ?? snapshot.samples ?? []}
        {...session}
        filter={filter}
        filterBy={filterBy}
        previewSource={(source) => {
          edit.previewSource(source);
          select(undefined);
          const at = source.grid ?? source.cue;
          if (at != null) cursor.move(at);
        }}
        previewGrid={previewingGrid ? { rows: shown ?? [], beat } : undefined}
        listenButton={audition.listenButton}
        onChanged={updated}
      />
    );
  }
  function gridActions() {
    return (
      <div className="editorActions">
        <small className="grow editorHint">
          <kbd>Alt</kbd> + click for exact placement
        </small>
        <button
          type="button"
          className="bare"
          disabled={!dirty || busy}
          onClick={() => {
            edit.reset();
            info.reset();
            select(undefined);
            cursor.follow();
          }}
        >
          <Icon name="reset" />
          Reset
        </button>
        <button
          className="primary"
          form="editor-form"
          data-id="saveEdit"
          disabled={busy || awaiting}
        >
          Save grid & cues
        </button>
      </div>
    );
  }

  return (
    <EditorWindow
      title={inInfo ? "Track info" : "Grid & cues"}
      i={i}
      library={library}
      track={trackHeading()}
      close={close}
    >
      <div className="editorWorkspace">
        <EditorWave
          library={library}
          i={i}
          d={d}
          song={editorSong}
          anatomy={shown}
          marks={marks}
          beats={!d.no_tempo || validTempo}
          cursor={cursor}
          previewAt={audition.position}
          selectMarker={(key) => {
            select(key);
            filterBy("All");
          }}
          selectedMarker={selection}
        >
          <GridToolbar
            edit={edit}
            busy={busy}
            pin={() => {
              edit.setDownbeat(cursor.at);
              cursor.move(cursor.at);
            }}
          />
        </EditorWave>
        {inInfo ? (
          info.form({
            submit: () => void save(),
            busy: busy || awaiting,
            gridDirty,
            error,
          })
        ) : (
          <>
            {gridForm()}
            {markerPanel()}
            {gridActions()}
          </>
        )}
      </div>
    </EditorWindow>
  );
}
