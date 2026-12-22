import { getChoices, targets } from "./control-choices";
import { liveLoadMode } from "./pickup-rules";
import { useLayoutEffect, useRef } from "react";
import {
  bpm,
  complain,
  external,
  HZ,
  issue,
  mayUse,
  type Side,
  type Snapshot,
  type Song,
} from "./api";
import { dropLeader, choosePhrase, preparedPosition } from "./drop-align";
import { startChoice, type StartChoice } from "./start-choice";
import { savedMixes } from "./mix-context";
import { rowSource } from "./rekordbox";

type Request = {
  mute: boolean;
  groups: ReturnType<typeof savedMixes>;
  before: number;
  id: string;
  invite?: string;
  leader?: Side;
  choice: StartChoice;
  sources: { id: string; rev: number; starts: number; playing: boolean }[];
  expires: number;
  ready?: number;
  syncSent?: boolean;
};
export function useDropAlign(
  s: Snapshot | undefined,
  songs: (Song | undefined)[],
  auto: boolean,
) {
  const requests = useRef(new Map<Side, Request>());
  useLayoutEffect(() => {
    if (!s || s.review || auto || !s.room?.online) {
      requests.current.clear();
      return;
    }
    const now = performance.now(),
      board = s.view.board;
    for (const [side, r] of requests.current) {
      const b = board.decks[side],
        planned = s.plan?.decks[side] ?? b;
      const cancel = () => requests.current.delete(side);
      const choice = startChoice();
      const unchanged = (i: Side) => {
        const d = board.decks[i],
          old = r.sources[i],
          next = s.plan?.decks[i] ?? d;
        return (
          old?.playing &&
          d.playing &&
          d.id === old.id &&
          d.rev === old.rev &&
          d.starts === old.starts &&
          !external(s.audio, i) &&
          next.id === d.id &&
          next.rev === d.rev &&
          next.playing
        );
      };
      if (
        choice.mode !== r.choice.mode ||
        choice.start !== r.choice.start ||
        (r.leader != null &&
          (liveLoadMode(getChoices(), targets(s), side) !==
            (r.mute ? "muted" : "current") ||
            !unchanged(r.leader) ||
            dropLeader(board, side) !== r.leader)) ||
        now > r.expires ||
        s.room.invite !== r.invite ||
        external(s.audio, side)
      ) {
        cancel();
        continue;
      }
      if (b.rev === r.before || !b.length || !r.id) continue;
      if (
        b.id !== r.id ||
        planned.id !== b.id ||
        planned.rev !== b.rev ||
        planned.playing ||
        planned.holding ||
        planned.pos !== b.pos ||
        planned.offered ||
        !mayUse(planned, s) ||
        b.playing ||
        (r.mute && (b.fader !== 0 || planned.fader !== 0)) ||
        b.starts ||
        b.holding ||
        b.pos !== b.marks.cue ||
        !mayUse(b, s) ||
        b.offered ||
        b.jog?.touch ||
        b.jog?.frames ||
        b.loop_out > b.loop_in
      ) {
        cancel();
        continue;
      }
      r.ready ??= now;
      const incoming = songs[side];
      const target = { side, id: b.id, rev: b.rev };
      const waiting = now - r.ready < 1200;
      const preparePaused = () => {
        cancel();
        const value = preparedPosition(b, incoming, choice.start, HZ);
        if (value != null && value >= 0 && value < b.length && value !== b.pos)
          void issue("control", { change: { ...target, op: "seek", value } });
      };
      if (r.leader == null) {
        if (
          waiting &&
          !incoming?.suggestions &&
          ["one", "two", "drop"].includes(choice.start)
        )
          continue;
        preparePaused();
        continue;
      }
      const a = board.decks[r.leader],
        source = songs[r.leader];
      if (
        waiting &&
        (!incoming?.suggestions ||
          board.decks.some((d, i) => d.playing && !songs[i]?.suggestions))
      )
        continue;
      const pair = choosePhrase(
        board.decks,
        songs,
        side,
        r.leader,
        bpm(board, r.leader),
        HZ,
        r.groups,
        choice.start,
        unchanged,
      );
      if (!pair) {
        if (
          now - r.ready < 2000 &&
          (!incoming?.suggestions || !source?.suggestions)
        )
          continue;
        preparePaused();
        complain(
          "Deck " + (side + 1) + " paused. No matching phrase in range.",
        );
        continue;
      }
      if (!b.sync || b.leader !== r.leader) {
        if (!r.syncSent) {
          r.syncSent = true;
          void issue("control", {
            change: {
              ...target,
              op: "sync",
              value: 2 + r.leader,
              source_rev: a.rev,
            },
          });
        }
        continue;
      }
      cancel();
      if (!planned.sync || planned.leader !== r.leader) continue;
      const reference = board.decks[pair.side];
      void issue("control", {
        change: {
          ...target,
          op: "align_point",
          value: pair.targetAt,
          align: {
            leader: pair.side,
            id: reference.id,
            rev: reference.rev,
            at: pair.at,
          },
        },
      });
    }
  }, [s, songs, auto]);
  return requests;
}

export function armDrop(
  requests: Map<Side, Request>,
  side: Side,
  song: Song,
  s: Snapshot,
) {
  requests.delete(side);
  const mode = liveLoadMode(getChoices(), targets(s), side);
  const board = s.view.board,
    choice = startChoice(),
    leader = choice.mode === "auto" ? dropLeader(board, side) : undefined;
  if (
    choice.mode === "classic" ||
    (choice.mode === "auto" && mode === "paused") ||
    (leader == null && choice.start === "cue") ||
    (s.room?.group && (song.privateTrack || song.privateList))
  )
    return;

  const pending: Request = {
    mute: leader != null && mode === "muted",
    groups: savedMixes(),
    id: rowSource(song.id) ? "" : song.id,
    before: board.decks[side].rev,
    invite: s.room?.invite,
    leader,
    choice,
    sources: board.decks.map(({ id, rev, starts, playing }) => ({
      id,
      rev,
      starts,
      playing,
    })),
    expires: performance.now() + 12000,
  };
  requests.set(side, pending);
  return pending;
}
