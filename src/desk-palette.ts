import { contrast, isHex, swatchInk, type Hex } from "./color-value.ts";

export const tones = ["light", "dark"] as const;
export type Tone = (typeof tones)[number];
export const parts = ["background", "text", "accent"] as const;
export type Colors = Record<(typeof parts)[number], Hex>;
export type Palettes = Partial<Record<Tone, Partial<Colors>>>;

function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
export function validColors(value: unknown): value is Palettes {
  return (
    record(value) &&
    Object.entries(value).every(
      ([key, group]) =>
        tones.some((t) => t === key) &&
        record(group) &&
        Object.entries(group).every(
          ([name, hex]) => parts.some((p) => p === name) && isHex(hex),
        ),
    )
  );
}

export const defaultColors: Record<Tone, Colors> = {
  dark: { background: "#090b0f", text: "#e5ebf3", accent: "#78eade" },
  light: { background: "#f7f9fc", text: "#142232", accent: "#00726d" },
};
export function resolveTheme(mode: string, light: boolean): Tone {
  return mode === "light" || (mode === "system" && light) ? "light" : "dark";
}

function blend(a: Hex, b: Hex, amount: number): Hex {
  const channel = (i: number) => {
    const v = Number.parseInt(a.slice(i, i + 2), 16);
    const u = Number.parseInt(b.slice(i, i + 2), 16);
    return Math.round(v + (u - v) * amount)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(1)}${channel(3)}${channel(5)}`;
}

// Always leave enough contrast to find the controls that undo an edit.
export function readable(fg: Hex, bg: Hex, ratio: number) {
  if (contrast(fg, bg) >= ratio) return fg;
  const ink = swatchInk(bg);
  for (let i = 1; i < 10; i++) {
    const next = blend(fg, ink, i / 10);
    if (contrast(next, bg) >= ratio) return next;
  }
  return ink;
}

const signals = {
  rose: "#ff7182",
  amber: "#ffbd55",
  green: "#61efab",
  sky: "#77bbff",
  violet: "#c9a8ff",
} as const;
export function palette(colors: Colors): Record<string, Hex> {
  const { background, accent } = colors;
  const text = readable(colors.text, background, 7);
  const tint = (n: number) => blend(background, text, n);
  const panel = tint(0.072);
  const link = (color: Hex) => readable(color, panel, 4.8);
  const result: Record<string, Hex> = {
    base: background,
    under: tint(0.035),
    panel,
    field: tint(0.104),
    button: tint(0.145),
    hover: tint(0.2),
    line: tint(0.22),
    edge: tint(0.38),
    ink: text,
    copy: readable(tint(0.87), panel, 5),
    quiet: readable(tint(0.69), panel, 4.5),
    accent,
    onAccent: swatchInk(accent),
    link: link(accent),
    tint: blend(panel, accent, 0.19),
    warn: blend(panel, signals.rose, 0.18),
  };
  for (const [key, hex] of Object.entries(signals)) result[key] = link(hex);
  return result;
}
