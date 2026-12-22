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
import { dropLeader, planDrop } from "./drop-align";
import { savedMixes } from "./mix-context";
import { rowSource } from "./rekordbox";

type Request = {
  mute: boolean;
  groups: ReturnType<typeof savedMixes>;
  before: number;
  id: string;
  invite?: string;
  leader: Side;
  source: string;
  rev: number;
  starts: number;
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
      const a = board.decks[r.leader],
        b = board.decks[side],
        planned = s.plan?.decks[side] ?? b;
      const cancel = () => requests.current.delete(side);
      if (
        liveLoadMode(getChoices(), targets(s), side) !==
          (r.mute ? "muted" : "current") ||
        now > r.expires ||
        s.room.invite !== r.invite ||
        a.id !== r.source ||
        a.rev !== r.rev ||
        a.starts !== r.starts ||
        !a.playing ||
        external(s.audio, side) ||
        external(s.audio, r.leader)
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
        dropLeader(board, side) !== r.leader
      ) {
        cancel();
        continue;
      }
      r.ready ??= now;
      const incoming = songs[side],
        source = songs[r.leader];
      // Give the normal deck analysis a chance to supply the first drop.
      if (!incoming?.suggestions && now - r.ready < 1200) continue;
      const pair = planDrop(
        a,
        b,
        source,
        incoming,
        bpm(board, r.leader),
        HZ,
        r.groups,
      );
      if (!pair) {
        if (
          now - r.ready < 2000 &&
          (!incoming?.suggestions || !source?.suggestions)
        )
          continue;
        cancel();
        complain("Deck " + (side + 1) + " paused. No matching drop in range.");
        continue;
      }
      const target = { side, id: b.id, rev: b.rev };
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
      void issue("control", {
        change: {
          ...target,
          op: "align_point",
          value: pair.targetAt,
          align: { leader: r.leader, id: a.id, rev: a.rev, at: pair.at },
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
    leader = dropLeader(board, side);
  if (
    leader == null ||
    mode === "paused" ||
    (s.room?.group && (song.privateTrack || song.privateList))
  )
    return;
  const ref = board.decks[leader];
  const pending: Request = {
    mute: mode === "muted",
    groups: savedMixes(),
    id: rowSource(song.id) ? "" : song.id,
    before: board.decks[side].rev,
    invite: s.room?.invite,
    leader,
    source: ref.id,
    rev: ref.rev,
    starts: ref.starts,
    expires: performance.now() + 12000,
  };
  requests.set(side, pending);
  return pending;
}
