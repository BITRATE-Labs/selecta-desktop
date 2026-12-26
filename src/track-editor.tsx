import { CueList } from "./cue-editor";
import { useMarkerAudition } from "./marker-audition";
import { GridPhrases } from "./grid-phrases";
import {
  type MarkerDraft,
  previewMarkers,
  gridMarkerDraft,
  trackOverrides,
} from "./anatomy-edits";
import { gridReview, reviews } from "./grid-review";
import { useState, useEffect } from "react";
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
  cueShift,
  downbeatShift,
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
  { id: "grid", name: "Downbeat reference", icon: "grid" },
  { id: "cue", name: "Start cue", icon: "mark" },
] as const;
type Position = (typeof positions)[number]["id"];

const groups = [
  {
    id: "bar_offset",
    label: "16 beats",
    unit: "4-beat bars",
    anchor: "the downbeat reference",
  },
  {
    id: "phrase_offset",
    label: "64 beats",
    unit: "16-beat groups",
    anchor: "the first 16-beat group",
  },
] as const;

const seconds = (at: number) => (at / HZ).toFixed(6);

type TrackEditorProps = EditorProps & {
  updated: () => void;
  initialTab: "grid" | "saved" | "anatomy";
  snapshot: Snapshot;
};

export function Edit(props: TrackEditorProps) {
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
  afterSave,
  phrases,
}: TrackEditorProps & {
  initialAt?: number;
  afterSave: (at: number, tab: "saved" | "anatomy") => void;
}) {
  const [tab, switchTab] = useState(initialTab);
  const [initial] = useState(() => ({
    title: song.title,
    artist: song.artist,
    key: song.key,
    bpm: String(d.marks.bpm),
    grid: seconds(d.marks.grid),
    gridSet: false,
    cue: seconds(d.marks.cue),
    bar_offset: d.marks.bar_offset ?? 0,
    phrase_offset: d.marks.phrase_offset ?? 0,
  }));
  const [fields, update] = useState(initial);
  const [shift, setShift] = useState<{
    origin: Parameters<typeof shiftGrid>[0];
    ms: number;
    wraps: number;
  }>();
  const [beforePreview, backup] = useState<typeof fields>();
  const draft = song.analysis;
  const imported = gridReview(song, d.marks, HZ);
  const [exact, expand] = useState(false);
  const [resnap, setResnap] = useState(false);
  const [history, setHistory] = useState<MarkerDraft[]>([]);
  const [selection, select] = useState<number>();
  const pending = history.at(-1);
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
    move: (at: number, center?: number) => {
      audition.cancel();
      location.move(at, center);
    },
    follow: () => {
      audition.cancel();
      location.follow();
    },
  };
  const bpm = Number(fields.bpm);
  const validTempo = bpm >= 30 && bpm <= 360;
  // A precision field is a formatted projection. Preserve the exact original
  // frame when untouched, or an offset edit could also pin an imported cue.
  const frame = (id: Position) =>
    fields[id] === initial[id]
      ? d.marks[id]
      : Math.round(Number(fields[id]) * HZ);
  const validFrame = (id: Position) =>
    fields[id] !== "" && Number(fields[id]) >= 0 && frame(id) < d.length;
  const preview = (id: Position) => (validFrame(id) ? frame(id) : d.marks[id]);
  const marks: Marks = {
    bpm: validTempo ? bpm : d.marks.bpm,
    bar_offset: fields.bar_offset,
    phrase_offset: fields.phrase_offset,
    grid: preview("grid"),
    cue: preview("cue"),
    drop: d.marks.drop,
  };
  const basis = beforePreview && draft ? draft : d.marks;
  const difference =
    draft && (d.has_grid || song.onGrid || fields.gridSet || imported)
      ? gridDifference(
          beforePreview
            ? {
                ...beforePreview,
                bpm: Number(beforePreview.bpm),
                grid: Math.round(Number(beforePreview.grid) * HZ),
              }
            : marks,
          draft,
          HZ,
        )
      : undefined;
  const markers = beforePreview && draft ? draft.phrases : song.phrases;
  const beat = (60 * HZ) / marks.bpm;
  const delta =
    basis.bpm === marks.bpm ? cueShift(basis, marks, beat) : undefined;
  const changesGrid =
    validTempo &&
    validFrame("grid") &&
    (marks.grid !== d.marks.grid || marks.bpm !== d.marks.bpm);
  const edits =
    pending?.edits ??
    trackOverrides(song, d.marks.drop, (60 * HZ) / d.marks.bpm);
  const draftMarkers = gridMarkerDraft(edits, marks.grid, beat, d.length);
  const offer = changesGrid && draftMarkers.count > 0;
  const applySnap = offer && resnap && !draftMarkers.blocked;
  const selected = applySnap ? draftMarkers.edits : edits;
  const primary = pending
    ? pending.primary
    : (song.mine?.primary_drop ??
      (song.mine?.phrases == null && d.marks.drop > 0 ? d.marks.drop : null));
  const primaryIndex = edits.findIndex(
    (e) => e.replacement?.kind === "drop" && e.replacement.at === primary,
  );
  const movedPrimary = selected[primaryIndex]?.replacement?.at ?? primary;
  const anchor = pending ? pending.anchor : (song.mine?.phrase_anchor ?? null);
  const anchorIndex = edits.findIndex((e) => e.replacement?.at === anchor);
  const movedAnchor = selected[anchorIndex]?.replacement?.at ?? anchor;
  const markerFields = {
    phrases: selected,
    primary_drop: movedPrimary,
    phrase_anchor: movedAnchor,
  };
  const request =
    pending || applySnap || (anchor != null && changesGrid)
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
              "Track unavailable. Undo the marker change or reopen the editor.",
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
      (!pending && !changesGrid && !beforePreview && delta === 0
        ? markers
        : previewMarkers(markers, selected, delta, d.length)),
  };
  function change<K extends keyof typeof fields>(
    key: K,
    value: (typeof fields)[K],
  ) {
    if (
      key === "grid" ||
      key === "bpm" ||
      key === "bar_offset" ||
      key === "phrase_offset"
    )
      setShift(undefined);
    update((current) => ({
      ...current,
      [key]: value,
      gridSet: current.gridSet || key === "grid",
    }));
    warn("");
  }
  function nudge(ms: number) {
    const origin = shift?.origin ?? {
      grid: marks.grid,
      bar_offset: fields.bar_offset,
      phrase_offset: fields.phrase_offset,
    };
    const total = (shift?.ms ?? 0) + ms;
    const moved = shiftGrid(
      origin,
      (total * HZ) / 1000,
      (HZ * 60) / bpm,
      d.length,
    );
    if (!moved)
      return warn("This clip is too short to move the downbeat past its edge.");
    setShift(total ? { origin, ms: total, wraps: moved.wraps } : undefined);
    update({
      ...fields,
      grid: seconds(moved.grid),
      bar_offset: moved.bar_offset,
      phrase_offset: moved.phrase_offset,
    });
    warn("");
  }
  function relabel(target: { by: -1 | 1 } | { at: number }) {
    const moved = downbeatShift(
      {
        grid: marks.grid,
        bar_offset: fields.bar_offset,
        phrase_offset: fields.phrase_offset,
      },
      (HZ * 60) / bpm,
      d.length,
      target,
    );
    if (!moved) return warn("This track is too short for that downbeat.");
    setShift(undefined);
    update({
      ...fields,
      grid: seconds(moved.grid),
      gridSet: true,
      bar_offset: moved.bar_offset,
      phrase_offset: moved.phrase_offset,
    });
    warn("");
  }
  async function save(next?: "saved" | "anatomy") {
    const at = cursor.at;
    if (busy || awaiting) return;
    if (!validTempo) {
      expand(false);
      return warn("Choose a tempo from 30 to 360 BPM.");
    }
    const outside = positions.find(({ id }) => !validFrame(id));
    if (outside || !fields.title.trim()) {
      expand(true);
      return warn(
        outside
          ? "Place " + outside.name + " inside this track."
          : "Enter a title.",
      );
    }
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
        ...((applySnap || pending) && markerFields),
        gridSet: fields.gridSet || !!beforePreview,
      });
      if (
        beforePreview ||
        fields.gridSet ||
        marks.bpm !== d.marks.bpm ||
        marks.grid !== d.marks.grid ||
        marks.bar_offset !== (d.marks.bar_offset ?? 0) ||
        marks.phrase_offset !== (d.marks.phrase_offset ?? 0)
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
  const dirty = fields !== initial || !!beforePreview || !!pending;
  const grid = tab === "grid";
  return (
    <div className="editorWorkspace">
      <EditorWave
        i={i}
        d={d}
        song={grid ? shown : song}
        marks={grid ? marks : d.marks}
        cursor={cursor}
        previewAt={audition.position}
        selectMarker={grid ? select : undefined}
        selectedMarker={grid ? selection : undefined}
        anatomy={tab === "anatomy" ? song.phrases : undefined}
        phrases={phrases || !!difference?.includes("-beat groups")}
      />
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
        {(["saved", "anatomy"] as const).map((key) => (
          <button
            type="button"
            className="bare"
            key={key}
            data-id={key === "saved" ? "points" + i : "phrase-markers"}
            // While dirty this saves to the library, so agents need Full.
            data-agent={
              dirty
                ? undefined
                : "deck." + (i + 1) + (key === "saved" ? ".cues" : ".phrases")
            }
            disabled={busy || awaiting}
            aria-pressed={tab === key}
            onClick={() => (dirty ? void save(key) : switchTab(key))}
          >
            {dirty ? "Save & open " : ""}
            {key === "saved"
              ? dirty
                ? "cues"
                : "Cues & loops"
              : dirty
                ? "markers"
                : "Phrase markers"}
          </button>
        ))}
        <div className="editorAudition">
          {audition.route}
          {audition.previewButton}
        </div>
      </div>
      {!grid ? (
        <CueList
          i={i}
          d={d}
          song={song}
          close={close}
          cursor={cursor}
          editing={tab === "anatomy"}
          listenButton={audition.listenButton}
          onChanged={updated}
        />
      ) : (
        <form
          className="editorGrid"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {!exact &&
            shown.phrases &&
            !song.phraseReadOnly &&
            !("roomGrid" in song) && (
              <GridPhrases
                rows={shown.phrases}
                edits={selected}
                anchor={movedAnchor}
                primary={movedPrimary}
                at={cursor.at}
                beat={beat}
                length={d.length}
                move={cursor.move}
                selection={selection}
                select={select}
                busy={busy}
                change={(next) => {
                  setHistory([...history.slice(-29), next]);
                  setResnap(false);
                  warn("");
                }}
                undo={
                  pending
                    ? () => {
                        setHistory(history.slice(0, -1));
                        select(undefined);
                        setResnap(false);
                      }
                    : undefined
                }
              />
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
          {draft && !exact && (
            <div
              className="gridDraft"
              data-difference={difference ? true : undefined}
            >
              <span className="phraseDiamond" aria-hidden="true" />
              <strong>
                {beforePreview ? "Previewing Selecta grid" : "Selecta grid"}
              </strong>
              {difference ? (
                <span>
                  {fields === initial && imported
                    ? imported.detail
                    : difference}
                </span>
              ) : (
                <>
                  <span>{draft.bpm} BPM</span>
                  <span>Downbeat reference {clock(draft.grid, true)}</span>
                </>
              )}
              {imported &&
                fields === initial &&
                !pending &&
                !reviews.kept(song.id, imported) && (
                  <button
                    type="button"
                    disabled={busy}
                    // Saves the choice and closes the review.
                    data-agent-confirm
                    onClick={() => {
                      reviews.keep(song.id, imported);
                      close();
                    }}
                  >
                    {d.has_grid || song.onGrid
                      ? "Keep imported grid"
                      : "Keep BPM"}
                  </button>
                )}
              {!draft.recommended && <small>Check the grid by ear</small>}
              <button
                type="button"
                data-id="grid-preview"
                disabled={busy}
                onClick={() => {
                  setResnap(false);
                  const source = beforePreview ?? {
                    ...draft,
                    bpm: String(draft.bpm),
                    grid: seconds(draft.grid),
                  };
                  update({
                    ...fields,
                    bpm: source.bpm,
                    grid: source.grid,
                    bar_offset: source.bar_offset,
                    phrase_offset: source.phrase_offset,
                  });
                  setShift(undefined);
                  backup(beforePreview ? undefined : fields);
                  warn("");
                }}
              >
                {beforePreview ? "Undo preview" : "Preview grid & markers"}
              </button>
            </div>
          )}
          <div className="editorControls" hidden={exact}>
            <div className="editorTargets">
              {positions.map(({ id, name, icon }) => {
                const at = cursor.at;
                return (
                  <div className={"editorTarget " + id} key={id}>
                    <button
                      type="button"
                      className="bare editorFind"
                      data-id={"find-" + id}
                      onClick={() => cursor.move(marks[id])}
                    >
                      <Icon name={icon} size={17} />
                      <strong>{name}</strong>
                      <time>{clock(marks[id], true)}</time>
                    </button>
                    {id === "grid" && (
                      <div
                        className="gridNudges"
                        role="group"
                        aria-label="Move beatgrid"
                      >
                        {([-1, 1] as const).map((dir) => {
                          const way = dir < 0 ? "earlier" : "later";
                          return (
                            <button
                              key={dir}
                              type="button"
                              data-id={"grid-" + way}
                              disabled={
                                busy || !validTempo || !validFrame("grid")
                              }
                              aria-label={"Move grid 5 ms " + way}
                              data-hint={
                                "Move grid " + way + " · Hold Shift for 1 ms"
                              }
                              onClick={(e) => nudge(dir * (e.shiftKey ? 1 : 5))}
                            >
                              {dir < 0 ? "−" : "+"}5 ms
                            </button>
                          );
                        })}
                      </div>
                    )}
                    <button
                      type="button"
                      data-id={"pin-" + id}
                      data-hint={
                        id === "grid"
                          ? "Choose any downbeat. The grid extends in both directions."
                          : undefined
                      }
                      aria-label={"Set " + name.toLowerCase() + " here"}
                      onClick={() => {
                        change(id, seconds(at));
                        cursor.move(at);
                      }}
                    >
                      Set here
                    </button>
                  </div>
                );
              })}
            </div>
            <div className="editorTempo">
              <div className="tempoScale">
                <label htmlFor="editor-tempo">Tempo</label>
                <input
                  id="editor-tempo"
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
              <fieldset
                className="downbeatTools"
                disabled={busy || !validTempo || !validFrame("grid")}
              >
                <legend>Downbeat</legend>
                <button
                  type="button"
                  aria-label="Shift downbeats one beat earlier"
                  onClick={() => relabel({ by: -1 })}
                >
                  −1 beat
                </button>
                <button
                  type="button"
                  aria-label="Shift downbeats one beat later"
                  onClick={() => relabel({ by: 1 })}
                >
                  +1 beat
                </button>
                <button
                  type="button"
                  data-hint="Make the nearest beat the start of a bar without changing beat timing"
                  onClick={() => relabel({ at: cursor.at })}
                >
                  Make this beat 1
                </button>
              </fieldset>
              {/* Offsets are kept while phrase lineup is off. */}
              {(phrases ? groups : []).map(({ id, label, unit, anchor }) => (
                <div key={id} className={"editorOffset " + id}>
                  <strong>{label}</strong>
                  <div
                    role="group"
                    aria-label={label + " · " + unit + " after " + anchor}
                  >
                    {[0, 1, 2, 3].map((n) => {
                      const title =
                        label +
                        " · " +
                        (n
                          ? n +
                            " " +
                            (n === 1 ? unit.slice(0, -1) : unit) +
                            " after "
                          : "start at ") +
                        anchor;
                      return (
                        <button
                          type="button"
                          key={n}
                          name={id}
                          value={n}
                          data-id={id + "-" + n}
                          aria-label={title}
                          aria-pressed={n === fields[id]}
                          onClick={() => change(id, n)}
                        >
                          {n ? "+" + n : "0"}
                        </button>
                      );
                    })}
                  </div>
                  <span>{unit}</span>
                </div>
              ))}
            </div>
          </div>
          {!exact && (
            <div className="gridShift" role="status">
              {delta == null && markers?.length ? (
                <span>Detected markers will update when you save.</span>
              ) : shift ? (
                <>
                  Grid {Math.abs(shift.ms)} ms{" "}
                  {shift.ms < 0 ? "earlier" : "later"}.
                  {shift.wraps !== 0
                    ? " Using the nearest in-track downbeat to keep phrases aligned."
                    : " Hold Shift for 1 ms steps."}
                </>
              ) : (
                <span>Hold Shift for 1 ms grid adjustments.</span>
              )}
            </div>
          )}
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
            <small>SHA-256 · {song.id}</small>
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
              disabled={(fields === initial && !pending) || busy}
              onClick={() => {
                setResnap(false);
                setHistory([]);
                select(undefined);
                update(initial);
                setShift(undefined);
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
              data-hint="Audio files stay untouched"
            >
              Save grid & cues
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
