import { getChoices, targets } from "./control-choices";
import { canAutomate, controlKey } from "./pickup-rules";
import { useRef, useState, useLayoutEffect } from "react";
import {
  bpm,
  complain,
  external,
  send,
  songMap,
  type Library,
  type Snapshot,
  type Side,
} from "./api";
import { firstFreeDeck, load } from "./panels";
import { advanceMix, startMix } from "./auto-mix";
import { queueKey } from "./smart-load";

type Run = {
  mix?: ReturnType<typeof startMix>;
  recycle?: { side: Side; rev: number };
  busy?: boolean;
  pending?: { from: number; to: number; until: number };
  deadline?: number;
  consumed?: string[];
};
export function useAutoMix(
  s: Snapshot | undefined,
  lib: Library,
  visible: Side[],
) {
  const run = useRef<Run | undefined>(undefined);
  const [on, set] = useState(false);
  const ids = lib.catalog?.playlists?.find((p) => p.key === queueKey)?.ids;
  function stop(error?: unknown) {
    run.current = undefined;
    set(false);
    if (error)
      complain(
        "Auto Mix stopped. " +
          (error instanceof Error ? error.message : String(error)),
      );
  }
  useLayoutEffect(() => {
    const r = run.current;
    if (!r || !s) return;
    if (s.review || s.room?.role !== "solo" || !s.room.online) {
      stop();
      return;
    }
    if (r.busy) return;
    const board = s.view.board,
      decks = board.decks,
      now = performance.now();
    function dispatch(p: Promise<unknown>) {
      r!.busy = true;
      void p.then(
        () => {
          r!.busy = false;
        },
        (e) => {
          if (run.current === r) stop(e);
        },
      );
    }
    const allowed = (side: number) =>
      canAutomate(getChoices(), targets(s), controlKey(side, "fader"));
    try {
      if (r.deadline && now > r.deadline)
        throw Error("Timed out waiting for the deck or queue.");
      if (r.consumed) {
        if (
          ids === r.consumed ||
          (ids?.length === r.consumed.length &&
            ids.every((id, i) => id === r.consumed![i]))
        )
          return;
        if (
          ids?.length !== r.consumed.length - 1 ||
          ids.some((id, i) => id !== r.consumed![i + 1])
        )
          throw Error("Queue changed.");
        r.consumed = undefined;
        r.deadline = undefined;
      }
      const id = ids?.[0];
      if (!r.mix) {
        if (!id) {
          stop();
          return;
        }
        if (!s.deck_settings.smart_load && ids && ids.length > 1)
          throw Error("Turn on Smart Load to reuse decks.");
        const song = songMap(lib.songs).get(id);
        if (!song || song.unavailable || song.remote)
          throw Error("First track unavailable.");
        const target = r.recycle?.side ?? firstFreeDeck(s, visible);
        if (
          target === undefined ||
          external(s.audio, target) ||
          s.checking?.[target]
        )
          throw Error("Free a deck first.");
        const d = decks[target];
        if (
          r.recycle &&
          (d.rev !== r.recycle.rev ||
            d.playing ||
            d.fader !== 0 ||
            (s.plan?.decks[target].rev ?? d.rev) !== d.rev)
        )
          throw Error("Deck changed.");
        if (d.assign && Math.abs(board.cross) > 0.05)
          throw Error("Center the crossfader first.");
        r.mix = startMix(decks, target, id);
        if (!allowed(target) || !allowed(r.mix.source))
          throw Error("Controller settings prevent automatic fades.");
        r.deadline = now + 30000;
        dispatch(load(target, song, s, !r.recycle, !!r.recycle));
        return;
      }
      const m = r.mix,
        a = decks[m.source],
        b = decks[m.target];
      if (
        external(s.audio, m.source) ||
        external(s.audio, m.target) ||
        ((a.assign || b.assign) && Math.abs(board.cross) > 0.05)
      )
        throw Error("Check the mixer routing.");
      if (!allowed(m.source) || !allowed(m.target))
        throw Error("Controller settings prevent automatic fades.");
      if (r.pending) {
        if (
          Math.abs(a.fader - r.pending.from) > 0.001 ||
          Math.abs(b.fader - r.pending.to) > 0.001
        ) {
          if (now > r.pending.until) throw Error("Fader moved.");
          return;
        }
        r.pending = undefined;
      }
      const change = (side: Side, op: string, value = 0) =>
        send("control", {
          change: {
            side,
            op,
            value,
            id: decks[side].id,
            rev: decks[side].rev,
            next_beat: false,
          },
        });
      const speed =
        a.marks.bpm > 0
          ? bpm(board, m.source) / a.marks.bpm
          : 1 + a.pitch / 100;
      const action = advanceMix(m, decks, id, speed);
      switch (action.op) {
        case "wait":
          if (m.stage === "ready") r.deadline = undefined;
          break;
        case "mute":
          r.pending = { from: a.fader, to: 0, until: now + 1000 };
          dispatch(change(m.target, "fader", 0));
          break;
        case "play":
          r.deadline = now + 3000;
          dispatch(change(m.target, "play"));
          break;
        case "fade":
          r.deadline = undefined;
          r.pending = {
            from: action.from,
            to: action.level,
            until: now + 1000,
          };
          dispatch(
            change(m.target, "fader", action.level).then(() =>
              run.current === r
                ? change(m.source, "fader", action.from)
                : undefined,
            ),
          );
          break;
        case "done":
          if (a.playing) {
            dispatch(change(m.source, "pause"));
            return;
          }
          r.consumed = ids;
          r.deadline = now + 5000;
          r.recycle = { side: m.source, rev: m.rev };
          r.mix = undefined;
          dispatch(
            send("playlist", {
              action: "remove_at",
              key: queueKey,
              index: 0,
              id: m.id,
            }),
          );
          break;
      }
    } catch (e) {
      stop(e);
    }
  }, [s, ids, lib, on, visible]);
  return {
    on,
    visible: on || (!!ids?.length && s?.room?.role === "solo"),
    toggle: () => {
      if (run.current) stop();
      else {
        run.current = {};
        set(true);
      }
    },
  };
}
