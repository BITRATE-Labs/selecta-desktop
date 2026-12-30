import { colorValue, type Hex } from "./color-value.ts";
import { defaultColors, type Colors, type Tone } from "./desk-palette.ts";
import type { Layout } from "./layout";

export const hues = {
  Lagoon: "#39dce2",
  Tangerine: "#ff9853",
  Jade: "#61e3a2",
  Violet: "#bd9aff",
  Rose: "#ff738d",
  Gold: "#ffd265",
  Ice: "#77afff",
  Orchid: "#f093e8",
};
export const vocalHues = {
  Blue: "#469fff",
  Lagoon: hues.Lagoon,
  Jade: hues.Jade,
  Violet: hues.Violet,
  Pink: "#f5a3ed",
  Gold: hues.Gold,
  Tangerine: hues.Tangerine,
  Rose: hues.Rose,
};

export const letters = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;
// Local reading aids. A host's palette does not change another DJ's grid.
export const rulerHues = {
  White: "#ffffff",
  Gold: hues.Gold,
  Rose: hues.Rose,
  Lagoon: hues.Lagoon,
  Jade: hues.Jade,
  Violet: hues.Violet,
  Tangerine: hues.Tangerine,
  Ice: hues.Ice,
};
export function deckColor(view: Layout, i: number) {
  return colorValue(view[`color${letters[i]}`], hues);
}

type RGB = [number, number, number];
export function deckRgb(name: keyof typeof hues | Hex): RGB {
  return bytes(colorValue(name, hues));
}
export type RoomTheme = {
  light: boolean;
  colors: [RGB, RGB, RGB] | null;
  decks: RGB[];
  vocal: RGB;
};
export type Scheme = {
  tone: Tone;
  colors?: Colors;
  decks: Hex[];
  vocal: Hex;
};
export function bytes(hex: Hex): RGB {
  const channel = (i: number) => Number.parseInt(hex.slice(i, i + 2), 16);
  return [channel(1), channel(3), channel(5)];
}

export function encodeScheme({
  tone,
  colors,
  decks,
  vocal,
}: Scheme): RoomTheme {
  return {
    light: tone === "light",
    colors: colors
      ? [bytes(colors.background), bytes(colors.text), bytes(colors.accent)]
      : null,
    decks: decks.map(bytes),
    vocal: bytes(vocal),
  };
}

function isRGB(v: unknown): v is RGB {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    v.every((c) => Number.isInteger(c) && c >= 0 && c <= 255)
  );
}
export function hex(rgb: RGB): Hex {
  return `#${rgb.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

export function decodeScheme(theme?: RoomTheme | null): Scheme | undefined {
  if (!theme || typeof theme.light !== "boolean" || !isRGB(theme.vocal)) return;
  const { decks, colors } = theme;
  if (!Array.isArray(decks) || decks.length !== 8 || !decks.every(isRGB))
    return;
  if (
    colors !== null &&
    (!Array.isArray(colors) || colors.length !== 3 || !colors.every(isRGB))
  )
    return;
  return {
    tone: theme.light ? "light" : "dark",
    colors: colors
      ? {
          background: hex(colors[0]),
          text: hex(colors[1]),
          accent: hex(colors[2]),
        }
      : undefined,
    decks: decks.map(hex),
    vocal: hex(theme.vocal),
  };
}

export function themeSwatches(scheme: Scheme) {
  const { background, text, accent } =
    scheme.colors ?? defaultColors[scheme.tone];
  return [background, text, accent, ...scheme.decks.slice(0, 2)];
}
