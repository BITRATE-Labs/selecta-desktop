import { choiceKeys, defaultValue } from "./settings-values.ts";
import type { Deck, MidiPosition } from "./api";

/** Tempo reset is on: the deck plays at its own tempo. A synced one does not. */
export const tempoLocked = (d: Deck, side: number) =>
  !!d.tempo_lock && !(d.sync && d.leader !== side);
export function pickupHint(
  key: string | undefined,
  behavior: MidiPosition["pickup"],
  ghost: number,
  value: number,
) {
  if (behavior === "zero") return "Catch · Bring the fader to zero first";
  if (behavior === "instant")
    return "Instant · The next movement sets the live value";
  const increase = ghost < value;
  if (key === "mix.cross")
    return increase ? "Catch · Slide right" : "Catch · Slide left";
  if (key?.endsWith(".pitch"))
    return increase
      ? "Catch · Slide the tempo fader down"
      : "Catch · Slide the tempo fader up";
  if (key?.endsWith(".fader"))
    return increase
      ? "Catch · Raise the channel fader"
      : "Catch · Lower the channel fader";
  return increase ? "Catch · Turn clockwise" : "Catch · Turn counterclockwise";
}

export type Policy = "assist" | "manual" | "hardware";
export const startPoints = {
  beginning: "Beginning of track",
  cue: "Usual cue",
  memory: "First memory cue",
  two: "Two full phrases before first drop",
  one: "One full phrase before first drop",
  drop: "First drop",
};
export type ControlChoices = {
  policy: Policy;
  custom: Record<string, Policy>;
  ghosts: boolean;
  selectNext: boolean;
  mute: boolean;
  live: boolean;
  firstAtZero: boolean;
  leadIn: boolean;
  assisted: boolean;
  start: keyof typeof startPoints;
};
export const defaults = Object.fromEntries(
  Object.entries(choiceKeys).map(([k, name]) => [k, defaultValue(name)]),
) as ControlChoices;
export function mismatch(
  position: { value: number; waiting?: boolean; moving?: boolean } | undefined,
  live: number,
  parked = false,
) {
  if (
    parked ||
    !position ||
    // The board is still catching up with this control's own moves.
    position.moving ||
    !Number.isFinite(position.value) ||
    Math.abs(position.value - live) < 1 / 127
  )
    return;
  return Math.min(1, Math.max(0, position.value));
}
/** Every DJ in a room hears these, so with other DJs there they always use
 * Catch. The desktop's copy is `shared` in src-tauri/src/midi/pickup.rs. */
export const heardByRoom = (key: string) =>
  /^(mix\.(cross|master)|[a-h]\.(fader|trim|high|mid|low|color))$/.test(key);
export function policyFor(p: ControlChoices, key: string) {
  return p.custom[key] ?? p.policy;
}
export function lockedTarget(
  policy: Policy,
  targets: readonly string[],
  key: string,
) {
  return policy === "hardware" && targets.includes(key);
}
export function liveLoadMode(
  p: ControlChoices,
  targets: readonly string[],
  side: number,
) {
  if (!p.live || !canAutomate(p, targets, controlKey(side, "pitch")))
    return "paused";
  if (!p.mute) return "current";
  return canAutomate(p, targets, controlKey(side, "fader"))
    ? "muted"
    : "paused";
}
export function canAutomate(
  p: ControlChoices,
  targets: readonly string[],
  key: string,
) {
  return !targets.includes(key) || policyFor(p, key) === "assist";
}
export function controlKey(side: number, op: string) {
  if (
    [
      "master",
      "cross",
      "blend",
      "phones",
      "booth",
      "miclow",
      "michigh",
      "miclevel",
    ].includes(op)
  )
    return "mix." + op;
  if (op === "beat_depth" || op === "sample_level")
    return "mix." + op.replace("_", "");
  return "abcdefgh"[side] + "." + (op === "reset_pitch" ? "pitch" : op);
}
