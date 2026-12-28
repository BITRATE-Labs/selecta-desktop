import { shortcutSide } from "../deck-order.ts";
import type { Deck, Side, Snapshot } from "../api";
import {
  combo,
  defaults,
  hit,
  type CommandId,
  type Keymap,
} from "../keyboard-bindings.ts";

type DeckAction =
  { op: "phones" | "bass" } | { op: "control"; change: string; value: number };

const control = (change: string, value = 0): DeckAction => ({
  op: "control",
  change,
  value,
});

function nudge(d: Deck, amount: number) {
  return d.length ? control("nudge", amount) : undefined;
}

// Which deck is addressed is independent of which key triggers each command.
export function deckAction(
  id: CommandId,
  d: Deck,
  cross: number,
): DeckAction | undefined {
  switch (id.replace(/(Left|Right)$/, "")) {
    case "deckPlay":
      return control(d.playing ? "pause" : "play");
    case "deckCue":
      return control("cue_on");
    case "deckPhones":
      return { op: "phones" };
    case "deckLoop":
      return control("toggle_loop", 4);
    case "deckBack":
      return control("jump", -8);
    case "deckAhead":
      return control("jump", 8);
    case "deckNudgeBack":
      return nudge(d, -0.04);
    case "deckNudgeAhead":
      return nudge(d, 0.04);
    case "deckFader":
      return control("toggle_fader");
    case "cross":
      return control("cross", cross + (id === "crossRight" ? 0.1 : -0.1));
    case "bass":
      return { op: "bass" };
  }
}

export function editing(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.matches("input,textarea,select"))
  );
}

// Desktop reserves Find as a second route to search. Browser Find stays native.
export function searchChord(e: KeyboardEvent, includeFind: boolean) {
  if (e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey)
    return false;
  if (!e.ctrlKey && !e.metaKey) return false;
  return e.code === "KeyK" || (includeFind && e.key?.toLowerCase() === "f");
}

function shortcutCommand(e: KeyboardEvent, map: Keymap) {
  const find =
    "__TAURI_INTERNALS__" in globalThis &&
    searchChord(e, true) &&
    e.key?.toLowerCase() === "f";
  const id = find ? "search" : hit(map, combo(e))?.id;
  if (!id || e.defaultPrevented) return;
  if (editing(e.target) && !(e.ctrlKey || e.altKey || e.metaKey)) return;
  return id;
}

function canClip(s: Snapshot, performance: boolean, e: KeyboardEvent) {
  return (
    s.record?.[2] &&
    !performance &&
    !s.record[3] &&
    !e.repeat &&
    !editing(e.target)
  );
}

function visibleShortcut(id: CommandId, s: Snapshot, settings: boolean) {
  if (s.review || document.querySelector(".menuList,.tempoMenu")) return;
  if (!settings && id === "search") return "quick-find" as const;
  if (id.startsWith("pane")) return Number(id.slice(4)) - 1;
}

export function globalShortcut(
  e: KeyboardEvent,
  s: Snapshot,
  holding: boolean,
  settings: boolean,
  performance: boolean,
  map: Keymap = defaults,
) {
  const id = shortcutCommand(e, map);
  if (!id) return;
  if (id === "settings") {
    // Settings itself may be open, but nothing on top of it.
    if (
      !holding &&
      document.querySelectorAll("dialog[open]").length === (settings ? 1 : 0)
    )
      return "settings";
    return;
  }
  if (document.querySelector("dialog[open]")) return;
  if (id === "clip") return canClip(s, performance, e) ? "clip" : undefined;
  return visibleShortcut(id, s, settings);
}

function inputConsumes(t: EventTarget | null, k: string) {
  if (!(t instanceof HTMLElement && editing(t))) return false;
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

function deskCommand(e: KeyboardEvent, map: Keymap) {
  const action = hit(map, combo(e));
  if (
    !action ||
    action.group === "Voice" ||
    (action.group === "Application" && action.id !== "help") ||
    action.id.startsWith("pane")
  )
    return;
  const { id } = action;
  if (
    editing(e.target) &&
    e.target instanceof HTMLElement &&
    e.target.getAttribute("aria-label") === "Search" &&
    id !== "previousTrack" &&
    id !== "nextTrack"
  )
    return;
  return id;
}

export function deskShortcut(
  e: KeyboardEvent,
  shown: Side[],
  map: Keymap = defaults,
) {
  if (
    e.defaultPrevented ||
    e.repeat ||
    e.isComposing ||
    document.querySelector("dialog[open],.menuList,.tempoMenu")
  )
    return;
  if (inputConsumes(e.target, e.key.toLowerCase())) return;
  const id = deskCommand(e, map);
  if (!id) return;
  const deckKey = id.startsWith("deck");
  const upper = deckKey && (e.ctrlKey || e.metaKey) && e.altKey;
  const i = shortcutSide(id.endsWith("Right"), deckKey && e.shiftKey, upper);
  if (deckKey && !shown.includes(i)) return;
  return { id, i, deckKey };
}
