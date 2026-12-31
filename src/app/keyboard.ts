import { useAudienceKey } from "./audience-key";
import { useRef, useEffect } from "react";
import { type Side, type Snapshot, act, send, complain } from "../api";
import { type BrowserApi } from "../library";

import type { RefObject } from "react";
import type { Panel, ShowPanel } from "./panels";
import { pressPlay } from "../play-press";
import { deckAction, deskShortcut, globalShortcut } from "./shortcut";

import { baseCode, type CommandId } from "../keyboard-bindings";
import { getKeymap, useKeymap, picking } from "../shortcuts";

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
  id: CommandId,
  shown: Side[],
  browser: BrowserApi | null,
  commands: Commands,
) {
  if (document.querySelector(".cloudLibrary") && id !== "help") return false;
  if (id.startsWith("load")) {
    const side = (Number(id.slice(4)) - 1) as Side;
    if (!shown.includes(side)) return false;
    commands.load(side);
  } else if (id === "findTrack") commands.search();
  else if (id === "previousTrack" || id === "nextTrack")
    browser?.move(id === "nextTrack" ? 1 : -1);
  else if (id === "help") commands.show("help");
  else return false;
  return true;
}

function switchController(e: KeyboardEvent, s: Snapshot, id: CommandId) {
  if (
    s.midi_sides &&
    !s.controller_aside &&
    (id === "selectLeft" || id === "selectRight") &&
    !(e.target instanceof HTMLElement && e.target.isContentEditable)
  ) {
    e.preventDefault();
    void send("midi_decks", {
      action: "next",
      side: id === "selectLeft" ? 0 : 1,
    }).catch(complain);
    return true;
  }
  return false;
}

function deskKey(
  e: KeyboardEvent,
  s: Snapshot,
  shown: Side[],
  held: Held,
  browser: BrowserApi | null,
  commands: Commands,
) {
  const key = deskShortcut(e, shown, getKeymap());
  if (!key) return;
  const { i, id, deckKey } = key;
  if (switchController(e, s, id)) return;
  const d = s.view.board.decks[i];
  const action = deckAction(id, d, s.view.board.cross);
  if (!action) {
    // A nudge on an empty deck is still a handled shortcut.
    if (!deckKey && !libraryKey(id, shown, browser, commands)) return;
  } else if (action.op === "control") {
    const { change, value } = action;
    if (change === "play" || change === "pause")
      pressPlay(s, i, commands.quantize(i));
    else {
      if (change === "cue_on") held.set(e.code || baseCode(e), i);
      act(
        i,
        d,
        change,
        value,
        commands.quantize(i) && change === "toggle_fader",
      );
    }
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
  useKeymap();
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
  useAudienceKey(s, !!(modal || menu || settings || (canSimplify && simple)));
  shortcuts.current = {
    down(e) {
      if (
        e.defaultPrevented ||
        picking() ||
        (canSimplify && simple) ||
        (modal &&
          (modal !== "selecta" ||
            !document.querySelector(".cloudLibrary") ||
            document.querySelector("dialog[open]"))) ||
        menu ||
        !s
      )
        return;
      const key = globalShortcut(
        e,
        s,
        !!held.current.size,
        settings,
        performance,
        getKeymap(),
      );
      if (key !== undefined)
        globalKey(
          e,
          key,
          modal === "selecta" ? null : browser.current,
          commands,
        );
      else if (!s.review)
        deskKey(e, s, shown, held.current, browser.current, commands);
    },
    up(e) {
      const k = e.code || baseCode(e),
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
      held.current.forEach((_, key) =>
        up(new KeyboardEvent("keyup", { code: key })),
      );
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
