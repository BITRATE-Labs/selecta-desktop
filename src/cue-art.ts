import { colorValue, swatchInk, type Hex } from "./color-value.ts";
// Shared 24-unit strokes for the controls and the offscreen waveform.
export const cuePaths = {
  mark: "M6 21V3M6 4H19L15 8L19 12H6",
  drop: "M5 3H19V14L12 21L5 14ZM9 11H15",
  vocal:
    "M9 5a3 3 0 0 1 6 0V11a3 3 0 0 1-6 0ZM5 10V11a7 7 0 0 0 14 0V10M12 18V22M9 22H15",
  drums:
    "M3 12V18C3 22 21 22 21 18V12M3 12C3 8 21 8 21 12C21 16 3 16 3 12ZM6 3L12 11M20 3L14 8M7 15V19M17 15V19",
  loop: "M17 3L21 7L17 11M21 7H7Q3 7 3 11V12M7 21L3 17L7 13M3 17H17Q21 17 21 13V12",
  leave:
    "M10.2 3H4a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h6.2M10 12h11.5M17 7.5l4.5 4.5-4.5 4.5",
  star: "M12 2L15 9L22 9L17 14L19 21L12 17L5 21L7 14L2 9L9 9Z",
  rise: "M3 18L10 11L14 15L21 6M14 6H21V13",
  note: "M4 3H20V15L14 21H4ZM8 8H16M8 12H14M14 21V15H20",
} as const;
export const cueColors = {
  red: "#ff586a",
  orange: "#ffab4f",
  gold: "#ffdb59",
  mint: "#49e5a8",
  sky: "#4bceff",
  violet: "#bb99ff",
  pink: "#ff88ca",
  light: "#f3f5ff",
} as const;
export type CueArt = {
  ink: keyof typeof cueColors | Hex;
  icon: keyof typeof cuePaths;
  /** Where the flag goes. Without it, wherever it hides nothing. */
  side?: "left" | "right";
  /** How much the marker matters. Without it, bold if it has a text. */
  weight?: (typeof cueWeights)[number];
};
export const cueWeights = ["thin", "bold", "top"] as const;
export const cueLabels: Record<CueArt["icon"], string> = {
  mark: "Flag",
  drop: "Drop",
  drums: "Drums",
  vocal: "Vocal",
  loop: "Loop",
  leave: "Mix out",
  star: "Favorite",
  rise: "Build",
  note: "Note",
};

export function cueColor(ink: CueArt["ink"]): Hex {
  return colorValue(ink, cueColors);
}

export function cueText(ink: CueArt["ink"]) {
  return ink.startsWith("#") ? swatchInk(cueColor(ink)) : "#0b1019";
}
