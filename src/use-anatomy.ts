import { useMemo } from "react";
import { HZ, type Deck, type Song } from "./api";
import { trackOverrides } from "./anatomy-edits";

export function useAnatomy(
  song: Song | undefined,
  deck: Pick<Deck, "id" | "marks" | "length" | "has_grid">,
  enabled: boolean,
) {
  const { drop, bpm } = deck.marks;
  return useMemo(
    () => ({
      rows: enabled ? (song?.phrases ?? []) : [],
      edits: enabled ? trackOverrides(song, drop, (60 * HZ) / bpm) : [],
    }),
    [enabled, song, drop, bpm],
  );
}
