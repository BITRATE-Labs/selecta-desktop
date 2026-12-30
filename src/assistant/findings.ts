import type { Deck, PhraseMarker } from "../api";
import type { Exchange } from "./turn";
import { label } from "./input.ts";

// A review is evidence for one file, marker and grid. It belongs to the
// conversation that heard it. Never change a marker's actual origin.
export function reviewKey(deck: Deck, marker: PhraseMarker) {
  return JSON.stringify([
    deck.id,
    deck.length,
    deck.marks.bpm,
    deck.marks.grid,
    marker.at,
    marker.kind,
    marker.bass_at ?? null,
  ]);
}
export type Finding = {
  key: string;
  evidence: string;
  at: number;
  kind: string;
  track: string;
};
export function findings(rows: Exchange[]) {
  const result = new Map<string, string>();
  for (const row of rows) {
    for (const note of row.reviews ?? []) {
      if (row.feedback?.helpful === false) result.delete(note.key);
      else result.set(note.key, label(note.evidence, 500));
    }
  }
  return result;
}
export function validFindings(rows: unknown) {
  return (
    Array.isArray(rows) &&
    rows.length <= 192 &&
    rows.every(
      (r) =>
        r &&
        typeof r.key === "string" &&
        typeof r.evidence === "string" &&
        typeof r.kind === "string" &&
        typeof r.track === "string" &&
        Number.isFinite(r.at),
    )
  );
}
