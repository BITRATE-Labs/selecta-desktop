import { useState } from "react";
import { linkedCues } from "./linked-cues";
import { clock, type Deck, type Marks, type Song } from "./api";
import { gridHint } from "./room-cues";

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
) {
  if (usingDraft) return linkedCues(song, raw, "suggested");
  if (savedGrid) return linkedCues(song, raw, "current");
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
  const canAlign = alignToGrid(song, raw, usingDraft, savedGrid);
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
  return { marks, adjusted, usingDraft, restoring, canAlign, original, align };
}

export function GridSource({ song, d }: { song: Song; d: Deck }) {
  const draft = song.analysis;
  const { id } = song;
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
      {/^[0-9a-f]{64}$/i.test(id) && (
        <code data-hint={"Audio ID · " + id}>Audio ID {id.slice(0, 12)}</code>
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
      {" "}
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
