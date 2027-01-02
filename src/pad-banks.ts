import type { PadBank } from "./music.ts";
import { defaultValue } from "./settings-values.ts";

/** The memory cues share the row, but they are not a mode of the pads. The
 * controller and the desk never hear of this tab. */
export type PadTab = PadBank | "memory";

export const padNames: Record<PadTab, string> = {
  jump: "Beat jump",
  hot: "Hot cue",
  memory: "Memory cue",
  loop: "Loop",
  fx: "Pad FX 1",
  fx2: "Pad FX 2",
  keyboard: "Keyboard",
  key: "Key shift",
  sampler: "Sampler",
};

const modes = Object.keys(padNames) as PadTab[];

export function isPadTabs(value: unknown): value is PadTab[] {
  return (
    Array.isArray(value) &&
    value.length <= modes.length &&
    value.every((v) => typeof v === "string" && Object.hasOwn(padNames, v)) &&
    new Set(value).size === value.length
  );
}

export function moreBanks(tabs: readonly PadTab[]) {
  return modes.filter((mode) => !tabs.includes(mode));
}

// A MIDI change and a menu selection use the same current bank. Neither
// changes the user's saved tabs or the tabs of the other decks.
export function visibleBanks(tabs: readonly PadTab[], active: PadTab) {
  return tabs.includes(active) ? tabs : [...tabs, active];
}

// The active mode already has a grid next to Play. Only pinned modes
// with a shortcut action can fill the remaining space, in tab order.
// Until a DJ arranges the tabs, the memory cues come last, so that they
// take no place from the jump, hot cue and loop pads.
export function extraBanks(tabs: readonly PadTab[], active?: PadTab) {
  const order =
    String(tabs) === String(defaultValue("decks.padTabs"))
      ? [...tabs.filter((bank) => bank !== "memory"), "memory" as const]
      : tabs;
  return order
    .filter(
      (bank) =>
        bank === "jump" ||
        bank === "hot" ||
        bank === "memory" ||
        bank === "loop" ||
        bank === "key",
    )
    .filter((bank) => bank !== active);
}

export function moveBank(tabs: readonly PadTab[], from: number, to: number) {
  const next = [...tabs];
  if (from >= 0 && from < tabs.length && to >= 0 && to < tabs.length) {
    next.splice(to, 0, ...next.splice(from, 1));
  }
  return next;
}
