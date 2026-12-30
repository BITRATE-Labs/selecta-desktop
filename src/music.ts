import type { Song, Side } from "./api";
import { onPad } from "./markers.ts";
import type { Cue } from "./library-catalog.ts";
export * from "./library-catalog.ts";

export type PadBank =
  "jump" | "hot" | "loop" | "fx" | "fx2" | "keyboard" | "key" | "sampler";
export const padEffects = [
  "Gate",
  "Duck",
  "Chop",
  "Trem",
  "Pan",
  "Switch",
  "Spark",
  "Drive",
  "Half",
  "Rise",
  "Fall",
  "Pulse",
  "Spin",
  "Side",
  "Ring",
  "Fold",
];
export const keyboardNotes = [
  -4, -3, -2, -1, 0, 1, 2, 3, -12, -9, -7, -5, 4, 5, 7, 12,
];
export const alternateJumps = [-2, 2, -8, 8, -32, 32, -128, 128];
export const standardJumps = [-1, 1, -4, 4, -16, 16, -64, 64];
export function hotCue(track: Song | undefined, slot: number): Cue | undefined {
  // Return the actual catalog entry to callers that compare cue identities.
  const hit = onPad(track, slot);
  if (!hit) return;
  const from = hit.imported ? track?.source : track?.mine;
  return from?.cues.find((c) => c.key === hit.key && c.slot === slot);
}

// Pitch classes are indexed from C. The lookup represents music theory data only.
const wheelMinor = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];
const wheelMajor = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];
const minor = [
  "Cm",
  "C♯m",
  "Dm",
  "E♭m",
  "Em",
  "Fm",
  "F♯m",
  "Gm",
  "G♯m",
  "Am",
  "B♭m",
  "Bm",
];
const major = ["C", "D♭", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];
// Each pair shares a tonic. A single key (including the master shortcut)
// remains an exact match, even when the library uses standard notation.
export const keyPairs = wheelMinor
  .map((number, pitch) => ({
    number,
    pair: number + "A/" + wheelMajor[pitch] + "B",
  }))
  .sort((a, b) => a.number - b.number)
  .map((x) => x.pair);
export function filterKeys(key: string) {
  return key
    ? (keyPairs.includes(key) ? key.split("/") : [key]).map((k) =>
        displayKey(k).toLowerCase(),
      )
    : null;
}
function parseKey(value: string) {
  const wheel = value.match(/^0?([1-9]|1[0-2])([aAbB])$/);
  if (wheel) {
    const isMinor = wheel[2].toUpperCase() === "A";
    const pitch = (isMinor ? wheelMinor : wheelMajor).indexOf(+wheel[1]);
    return { pitch, isMinor };
  }
  const note = value.match(
    /^([A-Ga-g])([#b]?)(m|M|min|maj|minor|major|Min|Maj|Minor|Major|MIN|MAJ)?$/,
  );
  if (!note) return;
  const isMinor = note[3] !== "M" && /^(m|min|minor)$/i.test(note[3] || "");
  const natural = [9, 11, 0, 2, 4, 5, 7][
    note[1].toUpperCase().charCodeAt(0) - 65
  ];
  const pitch =
    (natural + (note[2] === "#" ? 1 : note[2] === "b" ? -1 : 0) + 12) % 12;
  return { pitch, isMinor };
}

export function displayKey(raw: string, camelot = true, shift = 0) {
  if (camelot && shift === 0 && /^(?:[1-9]|1[0-2])[AB]$/.test(raw)) return raw;
  const text = raw.trim();
  const value = text
    .replace(/\s+/g, "")
    .replaceAll("♭", "b")
    .replaceAll("♯", "#")
    // Open Key, as other DJ software tags it. 1m is A minor, or 8A.
    .replace(
      /^0?([1-9]|1[0-2])([md])$/,
      (_, n, mode) => ((+n + 6) % 12) + 1 + (mode === "m" ? "A" : "B"),
    );
  const key = parseKey(value);
  if (!key) return text;
  const { isMinor } = key;
  const pitch = (key.pitch + (shift % 12) + 12) % 12;
  return camelot
    ? String((isMinor ? wheelMinor : wheelMajor)[pitch]) + (isMinor ? "A" : "B")
    : (isMinor ? minor : major)[pitch];
}
/** Interpret the displayed key, including the live semitone shift. Unknown
 * metadata is left alone instead of guessing a key or a mode. */
export function keyHint(
  raw: string,
  camelot = /^0?(?:[1-9]|1[0-2])[AB]$/i.test(raw.replace(/\s+/g, "")),
  shift = 0,
) {
  const wheel = displayKey(raw, true, shift);
  if (!/^(?:[1-9]|1[0-2])[AB]$/.test(wheel)) return {};
  const note = displayKey(wheel, false);
  const label = note.endsWith("m")
    ? note.slice(0, -1) + " minor"
    : note + " major";
  return {
    "data-key-hint": true,
    "data-hint": camelot ? label : wheel + " · Camelot",
    "aria-description": camelot ? label : "Camelot " + wheel,
  };
}
export function tempo(value: number | undefined) {
  return value === undefined ? "–" : String(Number(value.toFixed(2)));
}
export function beatsText(bars: number) {
  const ticks = Math.ceil(Math.max(0, Math.abs(bars) * 4 - 0.0001));
  const whole = Math.floor(ticks / 4),
    remaining = ticks % 4;
  return [
    whole ? whole + (whole === 1 ? " bar" : " bars") : "",
    remaining || !whole
      ? remaining + (remaining === 1 ? " beat" : " beats")
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
export function phaseAt(pos: number, grid: number, bpm: number) {
  const ticks = Math.floor(((pos - grid + 0.51) * bpm) / (48000 * 60));
  return {
    bar: Math.floor(ticks / 4) + 1,
    beat: ((((ticks % 4) + 4) % 4) + 1) as number,
  };
}
export function padPayload(
  i: Side,
  d: { id: string; rev: number },
  bank: PadBank,
  slot: number,
  page = 0,
) {
  return {
    side: i,
    id: d.id,
    rev: d.rev,
    bank,
    slot,
    ...(page ? { page } : {}),
  };
}
