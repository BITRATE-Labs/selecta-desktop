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
      return d.length ? control("nudge", -0.04) : undefined;
    case "deckNudgeAhead":
      return d.length ? control("nudge", 0.04) : undefined;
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

export function globalShortcut(
  e: KeyboardEvent,
  s: Snapshot,
  holding: boolean,
  settings: boolean,
  performance: boolean,
  map: Keymap = defaults,
) {
  const id = hit(map, combo(e))?.id;
  if (!id || e.defaultPrevented) return;
  if (editing(e.target) && !(e.ctrlKey || e.altKey || e.metaKey)) return;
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
  if (!s.review && id === "search") return "quick-find";
  if (
    id === "clip" &&
    s.record?.[2] &&
    !performance &&
    !s.record[3] &&
    !e.repeat &&
    !editing(e.target)
  )
    return "clip";
  if (
    !s.review &&
    id.startsWith("pane") &&
    !document.querySelector(".menuList,.tempoMenu")
  )
    return Number(id.slice(4)) - 1;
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
  const deckKey = id.startsWith("deck");
  const upper = deckKey && (e.ctrlKey || e.metaKey) && e.altKey;
  const i = shortcutSide(id.endsWith("Right"), deckKey && e.shiftKey, upper);
  if (deckKey && !shown.includes(i)) return;
  return { id, i, deckKey };
}
