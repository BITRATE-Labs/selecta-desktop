import { compareGrids, gridDifference } from "./editor-time";
import { gridKey, gridReview, reviews } from "./grid-review";
import type { TrackFields } from "./track-editor";
import { useState, useSyncExternalStore } from "react";
import { linkedCues, projectCues } from "./linked-cues";
import { clock, HZ, type Deck, type Marks, type Song } from "./api";
import { gridHint } from "./room-cues";
import { Pop } from "./pop";

function sameGrid(
  marks: Marks,
  reference?: Pick<Marks, "bpm" | "grid"> | null,
) {
  return (
    !!reference && marks.bpm === reference.bpm && marks.grid === reference.grid
  );
}

function alignToGrid(
  song: Song,
  raw: Marks,
  usingDraft: boolean,
  savedGrid: boolean,
  length: number,
) {
  if (usingDraft) return linkedCues(song, raw, "suggested");
  if (savedGrid) return linkedCues(song, raw, "current");
  const moved = projectCues(song.source?.cue_grid, raw, length);
  if (moved) return linkedCues(song, raw, moved);
}

export function linkedDraft(
  song: Song,
  d: Deck,
  raw: Marks,
  beforePreview: boolean,
  sourcePreview: boolean,
  timing: "align" | "original" | "keep" | undefined,
  editedCue: boolean,
) {
  const draft = song.analysis;
  const sourceGrid = song.mine?.source_grid;
  const hasGrid = d.has_grid || !!song.onGrid;
  const usingDraft = beforePreview && sameGrid(raw, draft);
  const restoring = sourcePreview && sameGrid(raw, sourceGrid);
  const savedGrid = hasGrid && sameGrid(raw, d.marks);
  const canAlign = alignToGrid(song, raw, usingDraft, savedGrid, d.length);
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
        cue: !editedCue ? adjusted.marks.cue : raw.cue,
      }
    : raw;
  const ask = !!canAlign && !usingDraft && !savedGrid && !restoring && !timing;
  return {
    marks,
    adjusted,
    usingDraft,
    restoring,
    canAlign,
    original,
    align,
    ask,
  };
}

export function CueReview({
  cues,
  cancel,
  confirm,
}: {
  cues: NonNullable<ReturnType<typeof linkedDraft>["canAlign"]>;
  cancel: () => void;
  confirm: (mode: "align" | "keep") => void;
}) {
  const { count, halfBeat } = cues;
  return (
    <Pop title="Align Rekordbox cues?" close={cancel}>
      <div className="reviewCueTimes">
        <p>
          {count === 1 ? "One cue can move" : count + " cues can move"} with the
          new grid.
          {!!halfBeat && (
            <>
              {" "}
              {halfBeat === 1 ? "One is" : halfBeat + " are"} about half a beat
              off.
            </>
          )}{" "}
          Manually edited and off-beat cues stay where they are.
        </p>
        <div>
          <button
            type="button"
            className="bare"
            data-id="cue-back"
            onClick={cancel}
          >
            Back
          </button>
          <button
            type="button"
            data-id="cue-keep"
            onClick={() => confirm("keep")}
          >
            Keep times and save
          </button>
          <button
            type="button"
            className="primary"
            data-id="cue-align-save"
            onClick={() => confirm("align")}
          >
            Align and save
          </button>
        </div>
      </div>
    </Pop>
  );
}

export function GridSource({ song, d }: { song: Song; d: Deck }) {
  const draft = song.analysis;
  const hasGrid = d.has_grid || !!song.onGrid;
  return (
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
    </div>
  );
}

export function useLinkedTiming() {
  const [choice, chooseTiming] = useState<"align" | "original" | "keep">();
  return { choice, chooseTiming };
}

export function LinkedTiming({
  links,
  busy,
  chooseTiming,
}: {
  links: ReturnType<typeof linkedDraft>;
  busy: boolean;
  chooseTiming: ReturnType<typeof useLinkedTiming>["chooseTiming"];
}) {
  const { adjusted, canAlign, original, align } = links;
  return (
    <>
      {(canAlign || original) && (
        <div
          className="gridMarkerChoice"
          role="group"
          aria-label="Rekordbox cue timing"
        >
          <strong>Rekordbox cues</strong>
          {!!canAlign?.halfBeat && !adjusted && (
            <span className="cueOffset" data-id="cue-offset">
              {canAlign.halfBeat}{" "}
              {canAlign.halfBeat === 1 ? "cue is" : "cues are"} about half a
              beat off this grid
            </span>
          )}
          <button
            type="button"
            aria-pressed={!adjusted && !links.ask}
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
    </>
  );
}

export function OriginalGrid({
  song,
  active,
  busy,
  toggleSource,
}: {
  song: Song;
  active: boolean;
  busy: boolean;
  toggleSource: () => void;
}) {
  const sourceGrid = song.mine?.source_grid;
  if (!sourceGrid) return null;
  return (
    <div className="gridDraft">
      <strong>{active ? "Previewing original" : "Original timing"}</strong>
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
        {active ? "Undo preview" : "Preview original"}
      </button>
    </div>
  );
}

export function useGridReview(
  song: Song,
  d: Deck,
  fields: TrackFields["fields"],
  marks: Marks,
  beforePreview: TrackFields["beforePreview"],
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

export function ReviewGrid({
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
  if (!suggestion || edit.original) return null;
  return (
    <div className="gridDraft">
      {beforePreview && <strong>Previewing Selecta grid</strong>}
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
