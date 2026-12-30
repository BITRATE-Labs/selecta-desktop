import { useSyncExternalStore } from "react";
import {
  liveLoadMode,
  lockedTarget,
  policyFor,
  controlKey,
  type ControlChoices,
} from "./pickup-rules.ts";
import type { Snapshot, Side } from "./api";
import {
  getSetting,
  setSettings,
  subscribeSettings,
} from "./settings-store.ts";
import { choiceKeys, same } from "./settings-values.ts";

function read() {
  return Object.fromEntries(
    Object.entries(choiceKeys).map(([key, name]) => [key, getSetting(name)]),
  ) as ControlChoices;
}
let choices = read();
subscribeSettings(() => {
  const next = read();
  if (!same(choices, next)) choices = next;
});
export const getChoices = () => choices;
export function changeChoices(part: Partial<ControlChoices>) {
  setSettings(
    Object.fromEntries(
      Object.entries(part).map(([k, v]) => [
        choiceKeys[k as keyof ControlChoices],
        v,
      ]),
    ),
  );
}
export const useChoices = () =>
  useSyncExternalStore(subscribeSettings, getChoices, getChoices);
let mapped: readonly string[] = [];
export function targets(s: Snapshot | undefined) {
  // Out of the mix, the controller can't be the only way to move a control.
  if (s?.controller_aside) return [];
  return s?.midi_targets ?? Object.keys(s?.midi_positions ?? {});
}
export function snapStart(s: Snapshot | undefined, i: Side, autoMix: boolean) {
  const mode =
    !s || s.review || autoMix || s.view.board.decks[i].playing
      ? "paused"
      : liveLoadMode(getChoices(), targets(s), i);
  return { live: mode !== "paused", muted: mode === "muted" };
}
let solo = false;
export function setMapped(s: Snapshot | undefined) {
  mapped = targets(s);
  solo = !!s?.deck_settings?.solo_fader && !s.review && s.room?.role === "solo";
}
export function softwareFader() {
  return solo && !mapped.some((key) => /^[a-h]\.fader$/.test(key));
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
  if (cmd === "mix_pair") {
    const key = params.action === "bass" ? "low" : "fader";
    return (
      Array.isArray(params.decks) &&
      params.decks.some(
        (edit) => Array.isArray(edit) && isLocked(controlKey(edit[0], key)),
      )
    );
  }
  if (cmd !== "control") return false;
  const c = params.change as { op: string; side: number } | undefined;
  return !!c && isLocked(controlKey(c.side, c.op));
}
