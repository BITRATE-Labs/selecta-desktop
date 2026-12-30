import { useCallback, useEffect, useRef, useState } from "react";
import {
  type Side,
  type Snapshot,
  type Song,
  complain,
  external,
  mayUse,
} from "../api";
import { canRequestLoad } from "../deck-load";
import { onMaster } from "../silence-rule";

export type Replacement = {
  side: Side;
  song: Song;
  before: number;
  id: string;
  invite?: string;
  align: boolean;
  midi: boolean;
};
export type AskReplace = (track?: Replacement) => void;
type Navigation = NonNullable<Snapshot["navigation"]>[number];
type Accept = (state: Snapshot, request: Replacement, mute: boolean) => void;
type Choice = "load" | "mute" | "cancel";
const choices: Choice[] = ["load", "mute", "cancel"];

// Both the sounding board and any queued changes must be off Master.
// A quiet break and headphone cue are not reasons to skip confirmation.
export function inMix(s: Snapshot, side: Side) {
  const line = (i: Side) => external(s.audio, i);
  const board = s.view.board;
  return (
    onMaster(board, side, line, 0) ||
    (!!s.plan && onMaster(s.plan, side, line, 0))
  );
}

export function stale(s: Snapshot | undefined, request: Replacement) {
  const d = s && (s.plan ?? s.view.board).decks[request.side];
  return (
    !s ||
    !!s.review ||
    !d?.playing ||
    d.id !== request.id ||
    d.rev !== request.before ||
    s.room?.invite !== request.invite ||
    !canRequestLoad(d, s) ||
    !mayUse(d, s) ||
    !!s.checking?.[request.side] ||
    external(s.audio, request.side)
  );
}

type Pending = { track: Replacement; choice: Choice };

export function useReplacement() {
  // A turn and a press can arrive together, before React has painted.
  const active = useRef<Pending | undefined>(undefined);
  const [menu, show] = useState<Pending>();
  const update = useCallback((next?: Pending) => {
    active.current = next;
    show(next);
  }, []);
  const askReplace: AskReplace = useCallback(
    (track) => {
      update(track && { track, choice: "cancel" });
    },
    [update],
  );
  const askAfterFetch: AskReplace = useCallback(
    (track) => {
      if (active.current) {
        complain(
          "Finish the current load before replacing another playing track.",
        );
        return;
      }
      askReplace(track);
    },
    [askReplace],
  );
  useEffect(() => {
    if (!menu) return;
    const cancel = () => {
      if (active.current === menu) update();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    };
    window.addEventListener("keydown", escape, true);
    const timer = window.setTimeout(cancel, 10000);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", escape, true);
    };
  }, [menu, update]);

  function answer(
    s: Snapshot | undefined,
    track: Replacement,
    choice: Choice,
    accept: Accept,
  ) {
    if (active.current?.track !== track) return;
    update();
    if (s && choice !== "cancel" && !stale(s, track))
      accept(s, track, choice === "mute");
  }

  function navigate(
    { op, side, value }: Navigation,
    s: Snapshot,
    accept: Accept,
  ) {
    const current = active.current;
    if (!current) return false;
    const { track, choice } = current;
    if (op === "browse") {
      const index =
        (choices.indexOf(choice) + Math.trunc(value)) % choices.length;
      update({ track, choice: choices.at(index)! });
    } else if (op === "backview") update();
    else if (
      op === "browsepress" ||
      op === "browsepush" ||
      (op === "load" && side === track.side)
    ) {
      answer(s, track, choice, accept);
    } else return false;
    return true;
  }

  return {
    replace: menu?.track,
    choice: menu?.choice,
    askReplace,
    askAfterFetch,
    answer,
    navigate,
  };
}
