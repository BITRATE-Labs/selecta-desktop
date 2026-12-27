import { useRef, useEffect } from "react";
import { type Side, type Snapshot, act } from "../api";
import { type BrowserApi } from "../library";

import type { RefObject } from "react";
import type { Panel, ShowPanel } from "./panels";
import { deckAction, deskShortcut, globalShortcut } from "./shortcut";

type Held = Map<string, Side>;
type Commands = {
  settings: () => void;
  show: ShowPanel;
  cue: (side: Side) => void;
  bass: () => void;
  quantize: (side: Side) => boolean;
  load: (side: Side) => void;
  search: () => void;
};

function libraryKey(
  k: string,
  shown: Side[],
  browser: BrowserApi | null,
  commands: Commands,
) {
  if (/^[1-8]$/.test(k)) {
    if (+k > shown.length) return false;
    commands.load((+k - 1) as Side);
  } else if (k === "f") commands.search();
  else if (k === "arrowup" || k === "arrowdown")
    browser?.move(k === "arrowdown" ? 1 : -1);
  else if (k === "?") commands.show("help");
  else return false;
  return true;
}

function deskKey(
  e: KeyboardEvent,
  s: Snapshot,
  shown: Side[],
  held: Held,
  browser: BrowserApi | null,
  commands: Commands,
) {
  const key = deskShortcut(e, shown);
  if (!key) return;
  const { i, k, deckKey } = key;
  const d = s.view.board.decks[i];
  const action = deckAction(k, d, s.view.board.cross);
  if (!action) {
    // A nudge on an empty deck is still a handled shortcut.
    if (!deckKey && !libraryKey(k, shown, browser, commands)) return;
  } else if (action.op === "control") {
    const { change, value } = action;
    if (change === "cue_on") held.set(k, i);
    act(
      i,
      d,
      change,
      value,
      commands.quantize(i) &&
        ["play", "pause", "toggle_fader"].includes(change),
    );
  } else if (action.op === "phones") commands.cue(i);
  else commands.bass();
  e.preventDefault();
}

function globalKey(
  e: KeyboardEvent,
  key: NonNullable<ReturnType<typeof globalShortcut>>,
  browser: BrowserApi | null,
  commands: Commands,
) {
  e.preventDefault();
  if (typeof key === "number") browser?.searchPane(key);
  else if (!e.repeat) {
    if (key === "settings") commands.settings();
    else commands.show(key);
  }
}

export function useKeyState() {
  const held = useRef(new Map<string, Side>());
  const shortcuts = useRef({
    down: (e: KeyboardEvent) => void e,
    up: (e: KeyboardEvent) => void e,
  });
  return { held, shortcuts };
}

export function useKeyboard(
  { held, shortcuts }: ReturnType<typeof useKeyState>,
  s: Snapshot | undefined,
  {
    modal,
    menu,
    canSimplify,
    simple,
    settings,
    performance,
  }: {
    modal: Panel;
    menu: boolean;
    canSimplify: boolean;
    simple: boolean;
    settings: boolean;
    performance: boolean;
  },
  shown: Side[],
  browser: RefObject<BrowserApi | null>,
  commands: Commands,
) {
  shortcuts.current = {
    down(e) {
      if ((canSimplify && simple) || modal || menu || !s) return;
      const key = globalShortcut(
        e,
        s,
        !!held.current.size,
        settings,
        performance,
      );
      if (key !== undefined) globalKey(e, key, browser.current, commands);
      else if (!s.review)
        deskKey(e, s, shown, held.current, browser.current, commands);
    },
    up(e) {
      const k = e.key.toLowerCase(),
        i = held.current.get(k);
      if (i == null) return;
      held.current.delete(k);
      if (s && !s.review) act(i, s.view.board.decks[i], "cue_off");
    },
  };
  useEffect(() => {
    const down = (e: KeyboardEvent) => shortcuts.current.down(e);
    const up = (e: KeyboardEvent) => shortcuts.current.up(e);
    const blur = () =>
      held.current.forEach((_, key) => up(new KeyboardEvent("keyup", { key })));
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [held, shortcuts]);
}
