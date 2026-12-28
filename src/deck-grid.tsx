import { useMemo, useSyncExternalStore, useEffect } from "react";
import { HZ } from "./api";
import type { DeckState } from "./deck-state";
import { gridReview, reviews } from "./grid-review";

function localGridSong(state: DeckState) {
  const {
    props: { s, song },
    d,
    readOnly,
    transfer,
  } = state;
  const room = s.room;
  return !readOnly &&
    !s.review &&
    song?.id === d.id &&
    !song.remote &&
    !song.unavailable &&
    !("roomGrid" in song) &&
    (!transfer || transfer.cue_source === room?.role) &&
    song.analysis &&
    (d.has_grid || song.onGrid || song.tagged)
    ? song
    : undefined;
}

// The Grid button can show a difference without covering the waveform or
// intercepting a turn of the controller's library selector.
export function useGridReview(state: DeckState) {
  const { d } = state;
  const localGrid = localGridSong(state);
  const { grid, bpm: gridTempo } = d.marks;
  const comparison = useMemo(
    () => localGrid && gridReview(localGrid, { grid, bpm: gridTempo }, HZ),
    [localGrid, grid, gridTempo],
  );
  useSyncExternalStore(reviews.subscribe, reviews.snapshot);
  const pendingGrid =
    comparison && !reviews.kept(d.id, comparison) ? comparison : undefined;
  useEffect(() => {
    if (!localGrid) return;
    if (!comparison) reviews.clear(d.id);
    else reviews.record(d.id, comparison);
  }, [comparison, localGrid, d.id]);
  return pendingGrid;
}
