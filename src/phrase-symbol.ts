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
  start: { ink: "#e2baff", direction: 1 },
  inside: { ink: "#c6cede", direction: 0 },
  end: { ink: "#e2baff", direction: -1 },
  rest: { ink: "#aee6f0", direction: 0 },
  bass: { ink: "#64ffcd", direction: 0 },
} as const;

export function markerPixel(px: number, scale = 1) {
  return Math.round(px * scale) / scale;
}

export function phraseBar(
  phase: Phase,
  px: number,
  width: number,
  overview: boolean,
  scale = 1,
) {
  const { direction } = phraseSymbols[phase];
  const thickness = direction ? (overview ? 2 : 3) : 1;
  const left = Math.min(
    width - thickness,
    Math.max(0, markerPixel(px, scale) - (thickness >> 1)),
  );
  const arm = direction * (overview ? 6 : 9);
  return { left, thickness, arm };
}
