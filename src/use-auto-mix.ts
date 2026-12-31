import { getChoices, targets } from "./control-choices";
import { canAutomate, controlKey } from "./pickup-rules";
import { useRef, useState, useLayoutEffect, useMemo } from "react";
import {
  bpm,
  complain,
  external,
  send,
  songMap,
  type Library,
  type Snapshot,
  type Side,
  type Song,
} from "./api";
import { firstFreeDeck, load } from "./panels";
import { playFromFriend } from "./friend-client";
import { advanceMix, startMix } from "./auto-mix";
import { queueKey } from "./smart-load";
import { useHidden } from "./use-hidden";
import {
  queueAdvanced,
  queuePick,
  samePick,
  takePick,
  type QueuePick,
} from "./queue-pick";

type Mix = ReturnType<typeof startMix> & { pick: QueuePick };
type Run = {
  mix?: Mix;
  recycle?: { side: Side; rev: number };
  busy?: boolean;
  pending?: { from: number; to: number; until: number };
  deadline?: number;
  consumed?: QueuePick;
  /** The next track, from a friend's Vault, once it is here. */
  friend?: { pick: QueuePick; song: Song };
};

function incomingDeck(s: Snapshot, visible: Side[], recycle: Run["recycle"]) {
  const board = s.view.board;
  const target = recycle ? recycle.side : firstFreeDeck(s, visible);
  if (target === undefined || external(s.audio, target) || s.checking?.[target])
    throw Error("Free a deck first.");
  const d = board.decks[target];
  if (
    recycle &&
    (d.rev !== recycle.rev ||
      d.playing ||
      d.fader !== 0 ||
      (s.plan ?? board).decks[target].rev !== d.rev)
  )
    throw Error("Deck changed.");
  if (d.assign && Math.abs(board.cross) > 0.05)
    throw Error("Center the crossfader first.");
  return target;
}

function waitingForQueue(
  r: Run,
  list: QueuePick["list"] | undefined,
  now: number,
) {
  if (r.deadline && now > r.deadline)
    throw Error("Timed out waiting for the deck or queue.");
  if (!r.consumed) return false;
  if (!queueAdvanced(r.consumed, list)) return true;
  r.consumed = undefined;
  r.deadline = undefined;
  return false;
}

function readyToFade(s: Snapshot, r: Run, m: Mix, now: number) {
  const board = s.view.board;
  const a = board.decks[m.source],
    b = board.decks[m.target];
  if (
    external(s.audio, m.source) ||
    external(s.audio, m.target) ||
    ((a.assign || b.assign) && Math.abs(board.cross) > 0.05)
  )
    throw Error("Check the mixer routing.");
  if (!r.pending) return true;
  if (
    Math.abs(a.fader - r.pending.from) > 0.001 ||
    Math.abs(b.fader - r.pending.to) > 0.001
  ) {
    if (now > r.pending.until) throw Error("Fader moved.");
    return false;
  }
  r.pending = undefined;
  return true;
}

export function useAutoMix(
  s: Snapshot | undefined,
  lib: Library,
  visible: Side[],
) {
  const run = useRef<Run | undefined>(undefined);
  const [on, set] = useState(false);
  const list = lib.catalog?.playlists?.find((p) => p.key === queueKey);
  const hidden = useHidden(lib);
  const queue = useMemo(() => queuePick(list, hidden), [list, hidden]);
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
    const checkFaders = (m: Mix) => {
      const allowed = (side: number) =>
        canAutomate(getChoices(), targets(s), controlKey(side, "fader"));
      if (!allowed(m.source) || !allowed(m.target))
        throw Error("Controller settings prevent automatic fades.");
    };
    const preload = (pick: QueuePick) => {
      if (!s.deck_settings.smart_load && pick.more)
        throw Error("Turn on Smart Load to reuse decks.");
      const song = songMap(lib.songs).get(pick.id);
      if (!song || song.unavailable || song.remote)
        throw Error("First track unavailable.");
      const target = incomingDeck(s, visible, r.recycle);
      const friend = r.friend?.pick.id === pick.id ? r.friend.song : undefined;
      if (song.friendPlay && !friend) {
        // The next pass loads it like a track that was here all along.
        dispatch(
          playFromFriend(song, target).then((song) => {
            r.friend = { pick, song };
          }),
        );
        return;
      }
      const ready = friend ?? song;
      r.friend = undefined;
      r.mix = { ...startMix(decks, target, ready.id), pick };
      checkFaders(r.mix);
      r.deadline = now + 30000;
      dispatch(load(target, ready, s, !r.recycle, !!r.recycle));
    };
    const advance = (m: Mix) => {
      if (!samePick(m.pick, queue)) throw Error("Queue changed.");
      checkFaders(m);
      if (!readyToFade(s, r, m, now)) return;
      const a = decks[m.source];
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
      const action = advanceMix(m, decks, m.id, speed);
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
            send("mix_pair", {
              action: "fade",
              decks: [m.source, m.target].map((side) => [
                side,
                decks[side].id,
                decks[side].rev,
              ]),
              before: [a.fader, decks[m.target].fader],
              levels: [action.from, action.level],
            }),
          );
          break;
        case "done":
          if (a.playing) {
            dispatch(change(m.source, "pause"));
            return;
          }
          r.consumed = queue;
          r.deadline = now + 5000;
          r.recycle = { side: m.source, rev: m.rev };
          r.mix = undefined;
          dispatch(send("playlist", takePick(queue)));
          break;
      }
    };
    try {
      if (waitingForQueue(r, list, now)) return;
      if (r.mix) advance(r.mix);
      else if (queue) preload(queue);
      else stop();
    } catch (e) {
      stop(e);
    }
  }, [s, list, queue, lib, on, visible]);
  return {
    on,
    queue,
    visible: on || (!!queue && s?.room?.role === "solo"),
    toggle: () => {
      if (run.current) stop();
      else {
        run.current = {};
        set(true);
      }
    },
  };
}
