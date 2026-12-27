import {
  useMemo,
  useSyncExternalStore,
  useEffect,
  useLayoutEffect,
  useState,
  useRef,
} from "react";
import { send, complain, HZ } from "./api";
import type { DeckState } from "./deck-state";
import { gridHint } from "./room-cues";
import {
  suggestedMarks,
  gridBrowse,
  gridReview,
  gridChoices,
  reviews,
  type GridChoice,
} from "./grid-review";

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

// Keep the comparison and the controller selection alive even while the
// notice is deferred. The Grid button can still show a pending comparison.
export function useGridReview(state: DeckState) {
  const {
    props: { i, song, edit },
    d,
    name,
  } = state;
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
  const showGridReview = pendingGrid && !reviews.deferred(d.id, pendingGrid);
  const [applyingGrid, setApplyingGrid] = useState(false);
  const gridNotice = useRef<HTMLDivElement>(null);
  const [gridChoice, highlightGrid] = useState<GridChoice>(gridChoices[0]);
  const noticeKey = showGridReview ? pendingGrid.key : undefined;
  useLayoutEffect(() => {
    const node = gridNotice.current;
    if (!node || !noticeKey) return;
    return gridBrowse.register(
      i,
      d.id,
      () =>
        node.isConnected &&
        node.getClientRects().length > 0 &&
        !node.closest("[inert]"),
      (choice) =>
        node
          .querySelector<HTMLButtonElement>(`button[data-choice="${choice}"]`)
          ?.click(),
      highlightGrid,
    );
  }, [i, d.id, noticeKey]);
  const notice = showGridReview ? (
    <div
      ref={gridNotice}
      className="gridNotice"
      data-choice={gridChoice}
      role="group"
      aria-label={"Beatgrid review on deck " + name}
    >
      <span
        data-hint={
          (pendingGrid.source ?? gridHint(localGrid)) +
          " · " +
          pendingGrid.detail
        }
      >
        {pendingGrid.source ? "Tag " : ""}
        {pendingGrid.label}
      </span>
      <button
        className="bare"
        data-choice="accept"
        data-id={"accept-grid-" + i}
        disabled={applyingGrid}
        data-hint={"Use Selecta’s grid · " + pendingGrid.detail}
        onClick={() => {
          if (!localGrid?.analysis || applyingGrid) return;
          setApplyingGrid(true);
          const id = d.id;
          void send("edit", {
            side: i,
            id,
            rev: d.rev,
            marks: suggestedMarks(d.marks, localGrid.analysis),
            gridSet: true,
          })
            .then(() => reviews.clear(id))
            .catch(complain)
            .finally(() => setApplyingGrid(false));
        }}
      >
        Use Selecta
      </button>
      <button
        className="bare"
        data-choice="compare"
        data-id={"compare-grid-" + i}
        onClick={edit}
        data-hint={"Compare grids · Selecta: " + pendingGrid.detail}
      >
        Compare
      </button>
      <button
        className="bare"
        data-choice="later"
        onClick={() => reviews.defer(d.id, pendingGrid)}
      >
        Later
      </button>
      <button
        className="bare"
        data-choice="keep"
        onClick={() => reviews.keep(d.id, pendingGrid)}
      >
        {d.has_grid || song?.onGrid ? "Keep grid" : "Keep BPM"}
      </button>
    </div>
  ) : null;
  return { pendingGrid, notice };
}
