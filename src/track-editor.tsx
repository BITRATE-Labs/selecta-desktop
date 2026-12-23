import { gridReview, reviews } from "./grid-review";
import { useState } from "react";
import { keyHint } from "./music";
import { clock, HZ, send, type Marks } from "./api";
import { Icon } from "./icons";
import {
  cueShift,
  gridDifference,
  nearestBeat,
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
  { id: "drop", name: "Drop", icon: "drop" },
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

export function Edit({
  i,
  song,
  d,
  close,
  updated,
  phrases,
}: EditorProps & { updated: () => void }) {
  const [initial] = useState(() => ({
    title: song.title,
    artist: song.artist,
    key: song.key,
    bpm: String(d.marks.bpm),
    grid: seconds(d.marks.grid),
    gridSet: false,
    cue: seconds(d.marks.cue),
    drop: seconds(d.marks.drop),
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
  const [snap, toggle] = useState(true);
  const [busy, saving] = useState(false);
  const [error, warn] = useState("");
  const cursor = useCursor(d);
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
    drop: preview("drop"),
  };
  const basis = beforePreview && draft ? draft : d.marks;
  const difference =
    draft && (d.has_grid || song.onGrid || fields.gridSet)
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
  const cues = beforePreview && draft ? draft.cues : song.suggestions;
  const delta =
    basis.bpm === marks.bpm
      ? cueShift(basis, marks, (HZ * 60) / marks.bpm)
      : undefined;
  const shown = {
    ...song,
    suggestions:
      delta == null
        ? []
        : !delta
          ? cues
          : cues
              ?.map((c) => ({
                ...c,
                at: c.at + delta,
                bass_at: c.bass_at == null ? undefined : c.bass_at + delta,
              }))
              .filter((c) => c.at >= 0 && c.at < d.length),
  };
  const snapped = snap
    ? nearestBeat(cursor.at, marks.grid, (HZ * 60) / marks.bpm, d.length)
    : cursor.at;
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
  async function save() {
    if (busy) return;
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
        title,
        artist,
        key,
        marks,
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
      updated();
      close();
    } catch (e) {
      warn(String(e));
      saving(false);
    }
  }
  return (
    <EditorWindow title="Grid & cues" i={i} song={song} close={close}>
      <form
        className="editorGrid"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <EditorWave
          i={i}
          d={d}
          song={shown}
          marks={marks}
          cursor={cursor}
          snap={snap}
          toggle={() => toggle(!snap)}
          phrases={phrases || !!difference?.includes("-beat groups")}
        />
        {draft && !exact && (
          <div
            className="gridDraft"
            data-difference={difference ? true : undefined}
          >
            <span className="autoDiamond" aria-hidden="true" />
            <strong>
              {beforePreview ? "Previewing Selecta grid" : "Selecta grid"}
            </strong>
            {difference ? (
              <span>{difference}</span>
            ) : (
              <>
                <span>{draft.bpm} BPM</span>
                <span>Downbeat reference {clock(draft.grid, true)}</span>
              </>
            )}
            {imported &&
              fields === initial &&
              !reviews.kept(song.id, imported) && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    reviews.keep(song.id, imported);
                    close();
                  }}
                >
                  Keep imported grid
                </button>
              )}
            {!draft.recommended && <small>Check the grid by ear</small>}
            <button
              type="button"
              data-id="grid-preview"
              disabled={busy}
              onClick={() => {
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
              {beforePreview ? "Undo preview" : "Preview grid & auto cues"}
            </button>
          </div>
        )}
        <div className="editorControls" hidden={exact}>
          <div className="editorTargets">
            {positions.map(({ id, name, icon }) => {
              const at = id === "grid" ? cursor.at : snapped;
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
            <div>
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
            </div>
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
            {delta == null && cues?.length ? (
              <span>Save the grid to recalculate auto cues.</span>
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
            disabled={fields === initial || busy}
            onClick={() => {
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
            disabled={busy}
            data-hint="Audio files stay untouched"
          >
            Save grid & cues
          </button>
        </div>
      </form>
    </EditorWindow>
  );
}
