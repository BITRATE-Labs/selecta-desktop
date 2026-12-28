import type { PadBank } from "./music.ts";

export const padNames: Record<PadBank, string> = {
  jump: "Beat jump",
  hot: "Hot cue",
  loop: "Loop",
  fx: "Pad FX 1",
  fx2: "Pad FX 2",
  keyboard: "Keyboard",
  key: "Key shift",
  sampler: "Sampler",
};

const modes = Object.keys(padNames) as PadBank[];

export function isPadTabs(value: unknown): value is PadBank[] {
  return (
    Array.isArray(value) &&
    value.length <= modes.length &&
    value.every((v) => typeof v === "string" && Object.hasOwn(padNames, v)) &&
    new Set(value).size === value.length
  );
}

export function moreBanks(tabs: readonly PadBank[]) {
  return modes.filter((mode) => !tabs.includes(mode));
}

// A MIDI change and a menu selection use the same current bank. Neither
// changes the user's saved tabs or the tabs of the other decks.
export function visibleBanks(tabs: readonly PadBank[], active: PadBank) {
  return tabs.includes(active) ? tabs : [...tabs, active];
}

// The active mode already has a grid next to Play. Only pinned modes
// with a shortcut action can fill the remaining space, in tab order.
export function extraBanks(tabs: readonly PadBank[], active?: PadBank) {
  return tabs
    .filter(
      (bank) =>
        bank === "jump" || bank === "hot" || bank === "loop" || bank === "key",
    )
    .filter((bank) => bank !== active);
}

export function moveBank(tabs: readonly PadBank[], from: number, to: number) {
  const next = [...tabs];
  if (from >= 0 && from < tabs.length && to >= 0 && to < tabs.length) {
    next.splice(to, 0, ...next.splice(from, 1));
  }
  return next;
}
