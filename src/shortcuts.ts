import { useSyncExternalStore } from "react";
import {
  bindings,
  display,
  hit,
  type CommandId,
  type Keymap,
} from "./keyboard-bindings";
import { getSetting, subscribeSettings } from "./settings-store";

export const mac = !!globalThis.navigator?.platform?.startsWith("Mac");

// A settings update (including one from a different window) invalidates the
// lookup synchronously. Keep a stable snapshot for unrelated preferences.
let current = bindings(getSetting);
subscribeSettings(() => {
  if (
    current.list.some(
      (b) =>
        getSetting(b.setting) !== b.key ||
        (b.styleSetting && getSetting(b.styleSetting) !== b.style),
    )
  )
    current = bindings(getSetting);
});
export const getKeymap = () => current;
export const useKeymap = () =>
  useSyncExternalStore(subscribeSettings, getKeymap, getKeymap);

export function labelFor(id: CommandId, map: Keymap = current, prefix = "") {
  const b = map.byId[id];
  if (!b?.key || hit(map, prefix + b.key) !== b) return "";
  return display(prefix + b.key, mac);
}
export function deckKey(
  i: number,
  command:
    | "Play"
    | "Cue"
    | "Phones"
    | "Back"
    | "Ahead"
    | "Loop"
    | "Fader"
    | "NudgeBack"
    | "NudgeAhead",
  map: Keymap = current,
) {
  const id = `deck${command}${i % 2 ? "Right" : "Left"}` as const;
  const prefix = (i >= 4 ? "Ctrl+Alt+" : "") + (i & 2 ? "Shift+" : "");
  return labelFor(id, map, prefix).replace("Shift+", "⇧ ");
}
export const keys = {
  get settings() {
    return labelFor("settings");
  },
  get search() {
    return labelFor("search");
  },
  get findTrack() {
    return labelFor("findTrack");
  },
  get help() {
    return labelFor("help");
  },
  get clip() {
    return labelFor("clip");
  },
  pane(i: number) {
    return labelFor(("pane" + (i + 1)) as CommandId);
  },
  load(i: number) {
    return labelFor(("load" + (i + 1)) as CommandId);
  },
};
export const withKey = (label: string, key: string) =>
  key ? label + " · " + key : label;
/** For screen readers. */
export const ariaKeys = (keys?: string) =>
  keys?.replace("Ctrl", "Control").replace("Cmd", "Meta") || undefined;

// Capture is exclusive. Stopping an old picker must never disarm a newer one.
const pickListeners = new Set<() => void>();
type Picker = (e: KeyboardEvent | MouseEvent) => void;
let picker: Picker | undefined;
export const picking = () => !!picker;
export function onPickingChange(fn: () => void) {
  pickListeners.add(fn);
  return () => void pickListeners.delete(fn);
}
export function captureShortcut(read: Picker) {
  picker = read;
  pickListeners.forEach((fn) => fn());
  return () => {
    if (picker !== read) return;
    picker = undefined;
    pickListeners.forEach((fn) => fn());
  };
}
function capture(e: KeyboardEvent | MouseEvent) {
  if (!picker || ("button" in e && (e.button === 0 || e.button === 2))) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if ("button" in e) consumeNavigation(e);
  if (!("repeat" in e && e.repeat)) picker(e);
}
// Back and Forward navigate on release, after the picker has closed.
// Consume only the side press we used. Leave normal browsing alone.
const claimed = new Set<number>();
export function consumeNavigation(e: MouseEvent) {
  if (e.button === 3 || e.button === 4) claimed.add(e.button);
}
function releaseNavigation(e: MouseEvent) {
  if (!claimed.has(e.button)) return;
  e.preventDefault();
  if (e.type === "auxclick") claimed.delete(e.button);
}
if (typeof window !== "undefined") {
  window.addEventListener("mousedown", (e) => claimed.delete(e.button), true);
  window.addEventListener("mouseup", releaseNavigation, true);
  window.addEventListener("auxclick", releaseNavigation, true);
  window.addEventListener("blur", () => claimed.clear());
  window.addEventListener("keydown", capture, true);
  window.addEventListener("mousedown", capture, true);
}
