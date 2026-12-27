import { shortcutSide } from "../deck-order.ts";
import type { Deck, Side, Snapshot } from "../api";

type DeckAction =
  { op: "phones" | "bass" } | { op: "control"; change: string; value: number };

const control = (change: string, value = 0): DeckAction => ({
  op: "control",
  change,
  value,
});

// The shortcut side is selected before dispatch, even when a key controls the mixer.
export function deckAction(
  k: string,
  d: Deck,
  cross: number,
): DeckAction | undefined {
  if (["a", "l"].includes(k)) return control(d.playing ? "pause" : "play");
  if (["s", "k"].includes(k)) return control("cue_on");
  if (["d", "j"].includes(k)) return { op: "phones" };
  if (["q", "o"].includes(k)) return control("toggle_loop", 4);
  if (["e", "u"].includes(k)) return control("jump", -8);
  if (["w", "i"].includes(k)) return control("jump", 8);
  return mixerAction(k, d, cross);
}

function mixerAction(
  k: string,
  d: Deck,
  cross: number,
): DeckAction | undefined {
  if (["c", "v", "b", "n"].includes(k))
    return d.length
      ? control("nudge", k === "c" || k === "b" ? -0.04 : 0.04)
      : undefined;
  if (["z", "m"].includes(k)) return control("toggle_fader");
  if (["[", "]"].includes(k))
    return control("cross", cross + (k === "]" ? 0.1 : -0.1));
  if (k === "x") return { op: "bass" };
}

function clipShortcut(e: KeyboardEvent, s: Snapshot, performance: boolean) {
  return (
    !!s.record?.[2] &&
    !performance &&
    !s.record[3] &&
    e.ctrlKey &&
    e.shiftKey &&
    e.code === "KeyC" &&
    !e.altKey &&
    !e.repeat &&
    !document.querySelector("dialog[open]") &&
    !(
      e.target instanceof HTMLElement &&
      e.target.matches("input,textarea,[contenteditable]")
    )
  );
}

function settingsShortcut(
  e: KeyboardEvent,
  holding: boolean,
  settings: boolean,
) {
  // Settings itself may be open, but nothing on top of it.
  return (
    !holding &&
    (e.ctrlKey || e.metaKey) &&
    !e.altKey &&
    e.key === "," &&
    document.querySelectorAll("dialog[open]").length === (settings ? 1 : 0)
  );
}

function findShortcut(e: KeyboardEvent) {
  return (
    (e.ctrlKey || e.metaKey) &&
    !e.altKey &&
    !e.shiftKey &&
    e.code === "KeyK" &&
    !document.querySelector("dialog[open]")
  );
}

export function globalShortcut(
  e: KeyboardEvent,
  s: Snapshot,
  holding: boolean,
  settings: boolean,
  performance: boolean,
) {
  if (settingsShortcut(e, holding, settings)) return "settings";
  if (!s.review && findShortcut(e)) return "quick-find";
  if (clipShortcut(e, s, performance)) return "clip";
  if (
    !s.review &&
    e.altKey &&
    !e.ctrlKey &&
    !e.metaKey &&
    /^[1-4]$/.test(e.key) &&
    !document.querySelector("dialog[open],.menuList,.tempoMenu")
  )
    return +e.key - 1;
}

function inputConsumes(t: EventTarget | null, k: string) {
  if (!(t instanceof HTMLElement && t.matches("input,select,textarea")))
    return false;
  const search = t.getAttribute("aria-label") === "Search";
  if (k === "escape" || (search && k === "enter")) {
    t.blur();
    return true;
  }
  if (search) return !["arrowdown", "arrowup"].includes(k);
  return !(
    t instanceof HTMLInputElement &&
    ["range", "checkbox"].includes(t.type) &&
    !k.startsWith("arrow")
  );
}

export function deskShortcut(e: KeyboardEvent, shown: Side[]) {
  const deckKey = /^[alskdjqoeuwicvbnzm]$/i.test(e.key);
  const upper =
    deckKey && e.ctrlKey && e.altKey && !e.getModifierState("AltGraph");
  if (
    e.metaKey ||
    (!upper && (e.altKey || e.ctrlKey)) ||
    e.repeat ||
    document.querySelector("dialog[open],.menuList,.tempoMenu")
  )
    return;
  const k = e.key.toLowerCase();
  if (inputConsumes(e.target, k)) return;
  const i = shortcutSide(k, e.shiftKey, upper);
  if (deckKey && !shown.includes(i)) return;
  return { k, i, deckKey };
}
