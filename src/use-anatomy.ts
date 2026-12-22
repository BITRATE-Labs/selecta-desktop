import { useMemo, useSyncExternalStore } from "react";
import { HZ, type Deck, type Song } from "./api";
import { anatomy } from "./anatomy";
import { editsFor, subscribeEdits } from "./anatomy-edits";

export function useAnatomy(
  song: Song | undefined,
  deck: Deck,
  enabled: boolean,
) {
  const {
    id,
    length,
    has_grid,
    marks: { bpm, grid, cue, drop, bar_offset, phrase_offset },
  } = deck;
  const edits = useSyncExternalStore(subscribeEdits, () =>
    editsFor(enabled && length ? song?.id || id : ""),
  );
  const rows = useMemo(() => {
    if (!enabled || !length) return [];
    return anatomy(
      song,
      {
        id,
        length,
        has_grid,
        marks: { bpm, grid, cue, drop, bar_offset, phrase_offset },
      },
      HZ,
    );
    // anatomy reads the current edits from the same store.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    enabled,
    song,
    id,
    length,
    has_grid,
    bpm,
    grid,
    cue,
    drop,
    bar_offset,
    phrase_offset,
    edits,
  ]);
  return { rows, edits };
}
