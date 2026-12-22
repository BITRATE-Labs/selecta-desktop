export type Policy = "assist" | "manual" | "hardware";
export type ControlChoices = {
  policy: Policy;
  custom: Record<string, Policy>;
  ghosts: boolean;
  mute: boolean;
  live: boolean;
};
export const defaults: ControlChoices = {
  policy: "assist",
  custom: {},
  ghosts: true,
  mute: false,
  live: true,
};
export function mismatch(
  position: { value: number; waiting?: boolean } | undefined,
  live: number,
  parked = false,
) {
  if (
    parked ||
    !position ||
    !Number.isFinite(position.value) ||
    Math.abs(position.value - live) < 1 / 127
  )
    return;
  return Math.min(1, Math.max(0, position.value));
}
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
  return "abcd"[side] + "." + (op === "reset_pitch" ? "pitch" : op);
}
