import { useSyncExternalStore } from "react";
import {
  defaults,
  lockedTarget,
  policyFor,
  controlKey,
  type ControlChoices,
} from "./pickup-rules";
import type { Snapshot } from "./api";
const key = "selecta-control-choices-v1";
const listeners = new Set<() => void>();
function read(): ControlChoices {
  try {
    const p = JSON.parse(localStorage.getItem(key) ?? "{}");
    return {
      ...defaults,
      ...p,
      live: localStorage.getItem("selecta-live-load") !== "0",
    };
  } catch {
    return defaults;
  }
}
let choices = read();
export const getChoices = () => choices;
export function changeChoices(part: Partial<ControlChoices>) {
  choices = { ...choices, ...part };
  try {
    localStorage.setItem(key, JSON.stringify(choices));
    localStorage.setItem("selecta-live-load", choices.live ? "1" : "0");
  } catch {
    /* Use for the current session. */
  }
  listeners.forEach((fn) => fn());
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export const useChoices = () => useSyncExternalStore(subscribe, getChoices);
let mapped: readonly string[] = [];
export function targets(s: Snapshot | undefined) {
  return s?.midi_targets ?? Object.keys(s?.midi_positions ?? {});
}
export function setMapped(s: Snapshot | undefined) {
  mapped = targets(s);
}
export function isLocked(key: string) {
  return lockedTarget(policyFor(choices, key), mapped, key);
}
export function blocked(cmd: string, params: Record<string, unknown>) {
  if (!mapped.length) return false;
  if (cmd === "phones")
    return (
      ["level", "blend"].includes(String(params.op)) &&
      isLocked(params.op === "blend" ? "mix.blend" : "mix.phones")
    );
  if (cmd !== "control") return false;
  const c = params.change as { op: string; side: number } | undefined;
  return !!c && isLocked(controlKey(c.side, c.op));
}
