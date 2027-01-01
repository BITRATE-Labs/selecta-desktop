import { leadingDecks } from "./silence-rule";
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

/** The pair the button would use, and the move that lines it up. */
export function snapChange(
  board: Board,
  side: Side,
  songs: (Song | undefined)[],
  tags: Map<string, Tag[]>,
) {
  const d = board.decks[side];
  const pair = buttonSnap(
    leadingDecks(board, side),
    board.tempo_master,
    side,
    (i) => {
      const deck = board.decks[i];
      return landmarks(deck, songs[i], true, tags.get(deck.id));
    },
    HZ,
  );
  if (!pair) return;
  const leader = pair.side,
    ref = board.decks[leader];
  return {
    pair,
    change: {
      side,
      id: d.id,
      rev: d.rev,
      op: "align_point",
      value: pair.targetAt,
      align: { leader, id: ref.id, rev: ref.rev, at: pair.at },
    },
  };
}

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
  const snap = snapChange(board, side, songs, tags);
  if (!snap) return complain("No matching upcoming cues. Try Align.");
  void issue("control", {
    change: { ...snap.change, ...(midi && { input: "midi" }) },
  });
}

export function sameTracks(a: Board, b: Board) {
  return (
    a.decks.length === b.decks.length &&
    a.decks.every((d, i) => d.id === b.decks[i].id && d.rev === b.decks[i].rev)
  );
}
