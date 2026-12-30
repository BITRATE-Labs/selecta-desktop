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
import {
  loadStart,
  dropLeader,
  choosePhrase,
  noMatch,
  preparedPosition,
} from "./drop-align";
import { startChoice, type StartChoice } from "./start-choice";
import { savedMixes } from "./mix-context";
import { rowSource } from "./rekordbox";
import {
  previewIntent,
  previewMatch,
  type PreviewIntent,
} from "./drop-preview-plan";

type Request = {
  preview?: PreviewIntent;
  mute: boolean;
  smartMute: boolean;
  fader: number;
  groups: ReturnType<typeof savedMixes>;
  before: number;
  id: string;
  invite?: string;
  leader?: Side;
  choice: StartChoice;
  leadIn: boolean;
  start: StartChoice["start"];
  sources: { id: string; rev: number; starts: number; playing: boolean }[];
  expires: number;
  ready?: number;
  sync?: "pending" | "accepted";
};
function dropMode(s: Snapshot, side: Side, smartMute: boolean) {
  const choices = getChoices();
  return liveLoadMode(
    smartMute ? { ...choices, mute: true } : choices,
    targets(s),
    side,
  );
}
function leaderStillApplies(
  s: Snapshot,
  side: Side,
  r: Request,
  unchanged: (i: Side) => boolean,
) {
  if (r.leader == null) return true;
  if (!r.preview && getChoices().leadIn !== r.leadIn) return false;
  if (
    dropMode(s, side, r.smartMute) !== (r.mute ? "muted" : "current") ||
    !unchanged(r.leader)
  )
    return false;
  return r.preview
    ? unchanged(r.preview.side) && previewClock(s, r.preview.side) === r.leader
    : dropLeader(s.view.board, side) === r.leader;
}

function untouchedDeck(s: Snapshot, side: Side, r: Request) {
  const b = s.view.board.decks[side];
  return (
    b.id === r.id &&
    !b.playing &&
    !b.starts &&
    !b.holding &&
    b.pos === b.marks.cue &&
    mayUse(b, s) &&
    !b.offered &&
    !b.jog?.touch &&
    !b.jog?.frames &&
    !(b.loop_out > b.loop_in)
  );
}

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
        !leaderStillApplies(s, side, r, unchanged) ||
        now > r.expires ||
        s.room.invite !== r.invite ||
        external(s.audio, side)
      ) {
        cancel();
        continue;
      }
      if (b.rev === r.before || !b.length || !r.id) continue;
      // A measured grid and its linked start cue can reach the plan one
      // block before the live board. Wait for that same load to catch up.
      if (
        planned.id === b.id &&
        planned.rev === b.rev &&
        !planned.starts &&
        planned.marks.cue !== b.marks.cue &&
        planned.pos === planned.marks.cue &&
        b.pos === b.marks.cue
      )
        continue;
      if (
        !untouchedDeck(s, side, r) ||
        planned.id !== b.id ||
        planned.rev !== b.rev ||
        planned.playing ||
        planned.holding ||
        planned.pos !== b.pos ||
        planned.offered ||
        !mayUse(planned, s) ||
        (r.mute &&
          (planned.fader !== b.fader || (b.fader !== 0 && b.fader !== r.fader)))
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
        const value = preparedPosition(b, incoming, r.start, HZ);
        if (value != null && value >= 0 && value < b.length && value !== b.pos)
          void issue("control", { change: { ...target, op: "seek", value } });
      };
      if (r.leader == null) {
        if (
          waiting &&
          incoming?.phrases == null &&
          ["one", "two", "drop"].includes(r.start)
        )
          continue;
        preparePaused();
        continue;
      }
      const a = board.decks[r.leader];
      const awaitingAnalysis =
        !r.preview &&
        (incoming?.phrases == null ||
          board.decks.some(
            (_, i) => unchanged(i as Side) && songs[i]?.phrases == null,
          ));
      if (waiting && awaitingAnalysis) continue;
      const pair = r.preview
        ? previewMatch(
            r.preview,
            board.decks[r.preview.side],
            b,
            bpm(board, r.preview.side),
            HZ,
            songs[r.preview.side],
          )
        : choosePhrase(
            board.decks,
            songs,
            side,
            r.leader,
            bpm(board, r.leader),
            HZ,
            r.groups,
            choice.start,
            unchanged,
            r.leadIn,
          );
      if (!pair) {
        if (now - r.ready < 2000 && awaitingAnalysis) continue;
        if (r.preview) cancel();
        else preparePaused();
        complain(
          "Deck " + (side + 1) + " paused. " + noMatch(a, b, incoming) + ".",
        );
        continue;
      }
      // A failed or abandoned sync must never let a later manual Sync start a track.
      if (r.sync === "pending") continue;
      if (!b.sync || b.leader !== r.leader) {
        if (!r.sync) {
          r.sync = "pending";
          r.expires = Math.min(r.expires, now + 1500);
          void issue("control", {
            change: {
              ...target,
              op: "sync",
              value: 2 + r.leader,
              source_rev: a.rev,
            },
          }).then((ok) => {
            if (requests.current.get(side) !== r) return;
            if (ok) r.sync = "accepted";
            else cancel();
          });
        }
        continue;
      }
      cancel();
      if (!planned.sync || planned.leader !== r.leader) continue;
      const reference = board.decks[pair.side];
      void issue("control", {
        catch: r.mute,
        change: {
          ...target,
          op: "align_point",
          mute_on_load: r.mute,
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

function previewClock(s: Snapshot, side: Side) {
  const ref = s.view.board.decks[side];
  return ref.sync ? ref.leader : side;
}

export function armDrop(
  requests: Map<Side, Request>,
  side: Side,
  song: Song,
  s: Snapshot,
  smartMute: boolean,
) {
  requests.delete(side);
  const preview = previewIntent(song);
  const mode = dropMode(s, side, smartMute);
  const board = s.view.board,
    choice = startChoice(),
    start = loadStart(board, side, choice, getChoices().firstAtZero),
    leader =
      choice.mode === "auto"
        ? preview
          ? previewClock(s, preview.side)
          : dropLeader(board, side)
        : undefined;
  if (
    (choice.mode === "classic" && start !== "beginning") ||
    (choice.mode === "auto" &&
      mode === "paused" &&
      (leader != null || start !== "beginning")) ||
    (leader == null && start === "cue") ||
    (s.room?.group && (song.privateTrack || song.privateList))
  )
    return;

  const pending: Request = {
    preview,
    mute: leader != null && mode === "muted",
    smartMute,
    fader: board.decks[side].fader,
    groups: savedMixes(),
    id: rowSource(song.id) ? "" : song.id,
    before: board.decks[side].rev,
    invite: s.room?.invite,
    leader,
    choice,
    leadIn: getChoices().leadIn,
    start,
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
