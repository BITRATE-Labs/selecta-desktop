import { buttonSnap, landmarks } from "./smart-snap";
import {
  complain,
  HZ,
  issue,
  mayUse,
  type Board,
  type Side,
  type Snapshot,
  type Song,
} from "./api";
import type { Tag } from "./mix-marks";

export type SnapGesture = (
  state: Snapshot,
  side: Side,
  track: [string, number],
) => void;

export function triggerSnap(
  board: Board,
  room: Snapshot["room"],
  side: Side,
  songs: (Song | undefined)[],
  tags: Map<string, Tag[]>,
  midi = false,
) {
  const d = board.decks[side];
  if (!d?.length || !room?.online || !mayUse(d, { room })) return;
  const pair = buttonSnap(
    board.decks,
    board.tempo_master,
    side,
    (i) => {
      const deck = board.decks[i];
      return landmarks(deck, songs[i], true, tags.get(deck.id));
    },
    HZ,
  );
  if (!pair) return complain("No matching upcoming cues. Try Align.");
  const leader = pair.side,
    ref = board.decks[leader];
  void issue("control", {
    change: {
      side,
      id: d.id,
      rev: d.rev,
      op: "align_point",
      value: pair.targetAt,
      ...(midi && { input: "midi" }),
      align: { leader, id: ref.id, rev: ref.rev, at: pair.at },
    },
  });
}

export function sameTracks(a: Board, b: Board) {
  return (
    a.decks.length === b.decks.length &&
    a.decks.every((d, i) => d.id === b.decks[i].id && d.rev === b.decks[i].rev)
  );
}
