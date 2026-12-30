import type { ColorFx } from "./desk-snapshot.ts";

export const HZ = 48000;
export function clock(frame: number, precise = false) {
  const millis = (Math.max(frame, 0) * 1000) / HZ;
  const total = precise ? Math.round(millis) : Math.floor(millis);
  const m = Math.floor(total / 60000);
  const ms = total % 60000;
  return (
    String(m).padStart(2, "0") +
    ":" +
    String(Math.floor(ms / 1000)).padStart(2, "0") +
    (precise ? "." + String(ms % 1000).padStart(3, "0") : "")
  );
}
export function recordingClock(frame: number, precise = false) {
  const stamp = clock(frame, precise);
  const mins = Number(stamp.slice(0, stamp.indexOf(":")));
  return mins < 60
    ? stamp
    : Math.floor(mins / 60) +
        ":" +
        String(mins % 60).padStart(2, "0") +
        stamp.slice(stamp.indexOf(":"));
}
export const db = (v: number) =>
  v > 0 ? (20 * Math.log10(v)).toFixed(1) + " dB" : "−∞ dB";

export const beatNames = [
  "Low Cut Echo",
  "Echo",
  "MT Delay",
  "Spiral",
  "Reverb",
  "Trans",
  "Enigma Jet",
  "Flanger",
  "Phaser",
  "Stretch",
  "Slip Roll",
  "Roll",
  "Mobius Saw",
  "Mobius Tri",
];
export const lengths = ["1/16", "1/8", "1/4", "1/2", "1", "2", "4", "8", "16"];

export const BASS = 8;
/** The same four places everywhere. Inst holds the bass too (4) until the two
 * are split (16). */
export const parts = (split: boolean) =>
  [
    { bit: 1, name: "Drums", short: "Drums", icon: "drums" },
    { bit: 2, name: "Vocal", short: "Vocal", icon: "vocal" },
    { bit: split ? 16 : 4, name: "Instruments", short: "Inst", icon: "song" },
    { bit: BASS, name: "Bass", short: "Bass", icon: "bass" },
  ] as const;
export function partNames(mask: number) {
  return mask === 7
    ? "All parts"
    : mask === 0
      ? "None"
      : parts(mask > 7)
          .filter((p) => mask & p.bit)
          .map((p) => p.name)
          .join(" + ");
}

export const knobs: Record<ColorFx, [string, string]> = {
  off: ["Bypass", "Bypass"],
  filter: ["Low pass", "High pass"],
  space: ["Dark room", "Bright room"],
  dub_echo: ["Dark dotted echo", "Bright ½-beat echo"],
  crush: ["Reduce bits", "Reduce sample rate"],
  pitch: ["Pitch down", "Pitch up"],
  noise: ["Dark noise", "Bright noise"],
};
