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
  type Deck,
  type Side,
  type Snapshot,
  type Song,
} from "./api";
import {
  loadStart,
  dropLeader,
  choosePhrase,
  ending,
  lastEntry,
  nextPhrase,
  noMatch,
  preparedPosition,
} from "./drop-align";
import { leadingDecks, onlySound, onMaster } from "./silence-rule";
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
  /** It replaces the only deck people heard, so the music goes on with it. */
  goOn: boolean;
  /** The DJ knows that it waits for a line. */
  waits?: boolean;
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
  marks?: Deck["marks"];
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
  const old = r.marks ?? b.marks;
  r.marks = b.marks;
  // A measured grid can move the start cue with it. Alone it moves only when
  // the DJ calls a memory cue.
  const called =
    old.cue !== b.marks.cue &&
    old.grid === b.marks.grid &&
    old.bpm === b.marks.bpm;
  return (
    !called &&
    b.id === r.id &&
    !b.playing &&
    !b.starts &&
    !b.holding &&
    (b.pos === b.marks.cue || (r.goOn && b.pos === 0)) &&
    mayUse(b, s) &&
    !b.offered &&
    !b.jog?.touch &&
    !b.jog?.frames &&
    !(b.loop_out > b.loop_in)
  );
}

type DropRequests = Map<Side, Request>;
type Songs = (Song | undefined)[];

function unchangedSource(s: Snapshot, r: Request, i: Side) {
  const board = s.view.board;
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
}

function stillWanted(
  s: Snapshot,
  side: Side,
  r: Request,
  now: number,
  unchanged: (i: Side) => boolean,
) {
  const choice = startChoice();
  return (
    choice.mode === r.choice.mode &&
    choice.start === r.choice.start &&
    leaderStillApplies(s, side, r, unchanged) &&
    !(now > r.expires) &&
    s.room?.invite === r.invite &&
    !external(s.audio, side)
  );
}

// A measured grid and its linked start cue can reach the plan one block
// before the live board. Wait for that same load to catch up.
function cueInFlight(b: Deck, planned: Deck) {
  return (
    planned.id === b.id &&
    planned.rev === b.rev &&
    !planned.starts &&
    planned.marks.cue !== b.marks.cue &&
    planned.pos === planned.marks.cue &&
    b.pos === b.marks.cue
  );
}

function untouchedPlan(s: Snapshot, b: Deck, planned: Deck, r: Request) {
  if (
    r.mute &&
    (planned.fader !== b.fader || (b.fader !== 0 && b.fader !== r.fader))
  )
    return false;
  return (
    planned.id === b.id &&
    planned.rev === b.rev &&
    !planned.playing &&
    !planned.holding &&
    planned.pos === b.pos &&
    !planned.offered &&
    mayUse(planned, s)
  );
}

function targetFor(side: Side, b: Deck) {
  return { side, id: b.id, rev: b.rev };
}

function preparePaused(
  side: Side,
  b: Deck,
  incoming: Song | undefined,
  r: Request,
) {
  const value = preparedPosition(b, incoming, r.start, HZ);
  if (value == null || value < 0 || value >= b.length) return;
  // Stopped at a memory cue, the deck also returns there with Cue.
  const marks = { ...b.marks, cue: r.start === "memory" ? value : b.marks.cue };
  if (value !== b.pos || marks.cue !== b.marks.cue)
    void issue("control", {
      change: {
        ...targetFor(side, b),
        op: "seek",
        value,
        ...(r.start === "memory" && { marks }),
      },
    });
}

const lines = (s: Snapshot) => (i: Side) => external(s.audio, i);

function park(
  s: Snapshot,
  side: Side,
  b: Deck,
  incoming: Song | undefined,
  r: Request,
) {
  preparePaused(side, b, incoming, r);
  // The plan too: another DJ's Play may be accepted and not heard yet.
  const alone = [s.view.board, s.plan].every(
    (board) => !board || onlySound(board, side, lines(s)),
  );
  if (!r.goOn || !alone) return false;
  void issue("control", {
    goes_on: true,
    change: { ...targetFor(side, b), op: "play", value: 0 },
  });
  return true;
}

/** A start the DJ was promised never goes away without a word. */
function cancel(requests: DropRequests, side: Side, r: Request, s: Snapshot) {
  requests.delete(side);
  const decks = [s.view.board.decks[side], s.plan?.decks[side]];
  if (r.waits && decks.every((d) => !d || (d.id === r.id && !d.playing)))
    complain(`Deck ${side + 1} stays paused.`);
}

/** Another deck came on air while this one waited for its line. */
function joined(s: Snapshot, side: Side, r: Request) {
  return [s.view.board, s.plan].some((board) =>
    board?.decks.some(
      (_, i) =>
        i !== side && !r.sources[i]?.playing && onMaster(board, i, lines(s)),
    ),
  );
}

function requestSync(
  requests: DropRequests,
  side: Side,
  r: Request,
  now: number,
  b: Deck,
  leader: Side,
  sourceRev: number,
) {
  if (r.sync) return;
  r.sync = "pending";
  r.expires = Math.min(r.expires, now + 1500);
  void issue("control", {
    change: {
      ...targetFor(side, b),
      op: "sync",
      value: 2 + leader,
      source_rev: sourceRev,
    },
  }).then((ok) => {
    if (requests.get(side) !== r) return;
    if (ok) r.sync = "accepted";
    else requests.delete(side);
  });
}

function alignWhenSynced(
  requests: DropRequests,
  side: Side,
  r: Request,
  s: Snapshot,
  now: number,
  leader: Side,
  pair: { side: Side; at: number; targetAt: number },
) {
  // A failed or abandoned sync must never let a later manual Sync start a track.
  if (r.sync === "pending") return;
  const board = s.view.board;
  const b = board.decks[side],
    planned = s.plan?.decks[side] ?? b;
  if (!b.sync || b.leader !== leader) {
    requestSync(requests, side, r, now, b, leader, board.decks[leader].rev);
    return;
  }
  requests.delete(side);
  if (!planned.sync || planned.leader !== leader) return;
  const reference = board.decks[pair.side];
  void issue("control", {
    catch: r.mute,
    change: {
      ...targetFor(side, b),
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

function needsPhrases(start: Request["start"], incoming?: Song) {
  return incoming?.phrases == null && ["one", "two", "drop"].includes(start);
}

function matchReadyDeck(
  requests: DropRequests,
  side: Side,
  r: Request,
  s: Snapshot,
  songs: Songs,
  now: number,
  unchanged: (i: Side) => boolean,
) {
  const board = s.view.board,
    b = board.decks[side],
    incoming = songs[side];
  r.ready ??= now;
  const elapsed = now - r.ready;
  if (r.leader == null) {
    if (elapsed < 1200 && !r.goOn && needsPhrases(r.start, incoming)) return;
    requests.delete(side);
    park(s, side, b, incoming, r);
    return;
  }
  const last = ending(board, side, HZ, lines(s));
  const awaitingAnalysis =
    elapsed < 2000 &&
    // Sync still has to be confirmed before the last beat.
    !(last && last.left < 3) &&
    !r.goOn &&
    !r.preview &&
    (incoming?.phrases == null ||
      board.decks.some(
        (_, i) => unchanged(i as Side) && songs[i]?.phrases == null,
      ));
  if (elapsed < 1200 && awaitingAnalysis) return;
  const decks = leadingDecks(board, side),
    tempo = bpm(board, r.leader);
  const search: Parameters<typeof choosePhrase> = [
    decks,
    songs,
    side,
    r.leader,
    tempo,
    HZ,
    r.groups,
    r.choice.start,
    unchanged,
    r.leadIn,
  ];
  let pair = r.preview
    ? previewMatch(
        r.preview,
        board.decks[r.preview.side],
        b,
        bpm(board, r.preview.side),
        HZ,
        songs[r.preview.side],
      )
    : choosePhrase(...search);
  if (!pair && !awaitingAnalysis && !r.preview && !r.goOn) {
    const wait = nextPhrase(...search);
    if (wait != null) {
      r.expires = now + wait * 1000 + 3000;
      if (!r.waits)
        complain(`Deck ${side + 1} starts in ${Math.ceil(wait)} s.`);
      r.waits = true;
      return;
    }
  }
  if (!pair && !awaitingAnalysis && !r.preview && last && unchanged(last.side))
    pair = lastEntry(
      decks,
      songs,
      side,
      r.leader,
      last.side,
      tempo,
      HZ,
      r.start,
    );
  if (pair) {
    // Two decks that wait must not come in together.
    if (r.waits)
      for (const [i, other] of requests)
        if (i !== side && other.waits) cancel(requests, i, other, s);
    alignWhenSynced(requests, side, r, s, now, r.leader, pair);
    return;
  }
  if (awaitingAnalysis) return;
  requests.delete(side);
  if (!r.preview && park(s, side, b, incoming, r)) return;
  const a = board.decks[r.leader];
  complain(
    "Deck " + (side + 1) + " paused. " + noMatch(a, b, incoming, last) + ".",
  );
}

function advanceDrop(
  requests: DropRequests,
  side: Side,
  r: Request,
  s: Snapshot,
  songs: Songs,
  now: number,
) {
  const unchanged = (i: Side) => unchangedSource(s, r, i);
  if (
    !stillWanted(s, side, r, now, unchanged) ||
    (r.waits && joined(s, side, r))
  ) {
    cancel(requests, side, r, s);
    return;
  }
  const b = s.view.board.decks[side],
    planned = s.plan?.decks[side] ?? b;
  if (b.rev === r.before || !b.length || !r.id || cueInFlight(b, planned))
    return;
  if (!untouchedDeck(s, side, r) || !untouchedPlan(s, b, planned, r)) {
    cancel(requests, side, r, s);
    return;
  }
  matchReadyDeck(requests, side, r, s, songs, now, unchanged);
}

export function useDropAlign(
  s: Snapshot | undefined,
  songs: (Song | undefined)[],
  auto: boolean,
) {
  const requests = useRef(new Map<Side, Request>());
  useLayoutEffect(() => {
    const pending = requests.current;
    if (!pending.size) return;
    if (!s || s.review || auto || !s.room?.online) {
      pending.clear();
      return;
    }
    const advance = () => {
      for (const [side, r] of pending)
        advanceDrop(pending, side, r, s, songs, performance.now());
    };
    advance();
    // With nothing playing, no newer state may come while a load waits.
    const timer = window.setInterval(advance, 120);
    return () => window.clearInterval(timer);
  }, [s, songs, auto]);
  return requests;
}

function previewClock(s: Snapshot, side: Side) {
  const ref = s.view.board.decks[side];
  return ref.sync ? ref.leader : side;
}

function loadLeader(
  s: Snapshot,
  side: Side,
  choice: StartChoice,
  preview?: PreviewIntent,
) {
  if (choice.mode !== "auto") return;
  return preview
    ? previewClock(s, preview.side)
    : dropLeader(s.view.board, side);
}

function privateInGroup(s: Snapshot, song: Song) {
  return s.room?.group && (song.privateTrack || song.privateList);
}

export function armDrop(
  requests: Map<Side, Request>,
  side: Side,
  song: Song,
  s: Snapshot,
  smartMute: boolean,
  replaces = false,
) {
  requests.delete(side);
  const preview = previewIntent(song);
  const mode = dropMode(s, side, smartMute);
  const board = s.view.board,
    old = board.decks[side],
    choice = startChoice();
  const goOn =
    replaces &&
    choice.mode === "auto" &&
    mode !== "paused" &&
    old.playing &&
    !old.holding &&
    onlySound(board, side, lines(s));
  const start = loadStart(board, side, choice, getChoices().firstAtZero),
    // Following a silent deck must not mute the only one people hear.
    leader =
      goOn && mode === "muted"
        ? undefined
        : loadLeader(s, side, choice, preview);
  if (
    (choice.mode === "classic" && start !== "beginning") ||
    (choice.mode === "auto" &&
      mode === "paused" &&
      (leader != null || start !== "beginning")) ||
    (leader == null && start === "cue" && !goOn) ||
    privateInGroup(s, song)
  )
    return;

  const pending: Request = {
    preview,
    goOn,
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
