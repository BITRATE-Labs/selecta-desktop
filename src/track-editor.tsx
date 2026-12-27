import { MarkerList, type MarkerFilter, useMarkerSession } from "./marker-list";
import { useMarkerAudition } from "./marker-audition";
import {
  previewMarkers,
  gridMarkerDraft,
  trackOverrides,
} from "./anatomy-edits";
import { gridKey, gridReview, reviews } from "./grid-review";
import { useState, useEffect, useSyncExternalStore } from "react";
import { keyHint } from "./music";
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
type Fields = GridFields & Record<"title" | "artist" | "key" | "cue", string>;

type TrackEditorProps = EditorProps & {
  updated: () => void;
  initialTab: "grid" | "saved" | "anatomy";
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
      title="Grid & cues"
      i={props.i}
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
  const [initial] = useState<Fields>(() => ({
    title: song.title,
    artist: song.artist,
    key: song.key,
    bpm: d.no_tempo ? "" : String(d.marks.bpm),
    grid: seconds(d.marks.grid),
    gridSet: false,
    cue: seconds(d.marks.cue),
  }));
  const [fields, update] = useState(initial);
  const [beforePreview, backup] = useState<GridFields & { resnap: boolean }>();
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
  const { selection, select } = session;
  const [filter, filterBy] = useState<MarkerFilter>(
    initialTab === "anatomy" ? "Phrases" : "All",
  );
  const [busy, saving] = useState(false);
  const [error, warn] = useState("");
  const location = useCursor(d, initialAt);
  const audition = useMarkerAudition(
    i,
    snapshot,
    d.marks.bpm,
    location.move,
    location.at,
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
  const frame = (id: Position) =>
    fields[id] === initial[id]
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
        side: i,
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
  }, [request, i, id, rev]);
  const shown = {
    ...song,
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
  function saveWarning() {
    // Names and cues can be saved before anyone knows the tempo.
    if (!validTempo && (fields.bpm !== initial.bpm || fields.gridSet))
      return "Choose a tempo from 30 to 360 BPM.";
    const outside = positions.find(({ id }) => !validFrame(id));
    if (outside || !fields.title.trim()) {
      expand(true);
      return outside
        ? "Place " + outside.name + " inside this track."
        : "Enter a title.";
    }
  }
  async function save(next?: "saved" | "anatomy") {
    const at = cursor.at;
    if (busy || awaiting) return;
    const warning = saveWarning();
    if (warning) return warn(warning);
    saving(true);
    try {
      const { title, artist, key } = fields;
      await send("edit", {
        side: i,
        id: song.id,
        rev: d.rev,
        ...(title !== song.title && { title }),
        ...(artist !== song.artist && { artist }),
        ...(key !== song.key && { key }),
        marks,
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
      await updated();
      if (next) afterSave(at, next);
      else close();
    } catch (e) {
      warn(String(e));
      saving(false);
    }
  }
  const dirty =
    JSON.stringify(fields) !== JSON.stringify(initial) || !!beforePreview;
  const grid = tab === "grid";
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
        d={d}
        song={song}
        anatomy={grid ? shown.phrases : song.phrases}
        marks={grid ? marks : d.marks}
        beats={!d.no_tempo || (grid && validTempo)}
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
          data-agent={dirty ? undefined : "deck." + (i + 1) + ".cues"}
          disabled={busy || awaiting}
          aria-pressed={!grid}
          onClick={() => (dirty ? void save("saved") : switchTab("saved"))}
        >
          {dirty ? "Save & open markers" : "Markers"}
        </button>
        <div className="editorAudition">
          {audition.route}
          {audition.previewButton}
        </div>
      </div>
      {!grid ? (
        <MarkerList
          i={i}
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
          {suggestion && !exact && (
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
              {(["title", "artist", "key"] as const).map((id) => (
                <label key={id}>
                  {id[0].toUpperCase() + id.slice(1)}
                  <input
                    name={id}
                    {...(id === "key" ? keyHint(fields.key) : {})}
                    value={fields[id]}
                    required={id === "title"}
                    maxLength={180}
                    onChange={(e) => change(id, e.target.value)}
                  />
                </label>
              ))}
            </div>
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
              {exact ? "Back to grid" : "Track & exact times"}
            </button>
            <span className="grow" />
            <button
              type="button"
              className="bare"
              disabled={!dirty || busy}
              onClick={() => {
                setResnap(false);
                select(undefined);
                update(initial);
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
              disabled={busy || awaiting}
            >
              Save grid & cues
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
