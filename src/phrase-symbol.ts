import type { PhraseMarker } from "./api";
import type { sections } from "./anatomy";
import { isDrop } from "./drop-timing.ts";

// A section may contain ordinary phrase markers, or several drop markers.
// Derive its edges from the same intervals used for playback and preparation.
export function phrasePhase(
  row: PhraseMarker,
  parts?: ReturnType<typeof sections>,
) {
  const part = parts?.find(
    (p) => p.name === "Drop" && p.start <= row.at && row.at <= p.end,
  );
  if (!part) return isDrop(row) ? "start" : "rest";
  if (row.at === part.start) return "start";
  if (row.at === part.end) return "end";
  return "inside";
}

export type Phase = ReturnType<typeof phrasePhase>;
export const boundaryName = (phase?: Phase) =>
  phase === "start" ? "Drop starts" : phase === "end" ? "Drop ends" : "";

// A drop reads as one span. Only its boundaries turn inwards.
export const phraseSymbols = {
  start: { role: "drop", turn: 1 },
  inside: { role: "inside", turn: 0 },
  end: { role: "end", turn: -1 },
  rest: { role: "phrase", turn: 0 },
  bass: { role: "bass", turn: 0 },
} as const;
