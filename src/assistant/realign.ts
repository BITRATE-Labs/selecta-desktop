import type { Side } from "../api";
import { activeTags } from "../mix-marks";
import { savedMixes } from "../mix-context";
import { snapChange } from "../snap-action";
import {
  anchor,
  late,
  match,
  meeting,
  nearest,
  speed,
  step,
  timing,
  units,
  type Timing,
  type Unit,
} from "./alignment";
import { nameOf } from "./library";
import {
  deckRow as row,
  gridded,
  looping,
  playingDecks as playing,
  stale,
  usableDeck as usable,
  type DeckRow as Row,
  type Desk,
  type State,
} from "./desk";
import { edit, manual, moves, permitted, ready, sideOf, until } from "./play";
import {
  count,
  frames,
  Guidance,
  oneOf,
  only,
  requireThat,
  type Args,
} from "./input";
import type { Approval } from "./turn";

function movingDeck(state: State, a: Args) {
  if (a.deck != null) return sideOf(a.deck);
  const rows = playing(state);
  const base = anchor(rows, state.s.view.board.tempo_master);
  requireThat(rows.length > 1 && base, "Play two decks with beatgrids first.");
  const off = rows.filter(
    (r) => r !== base && Math.abs(late(base, r, "phrase")) >= 0.05,
  );
  requireThat(off.length, "The playing decks are already on phrase.");
  requireThat(
    off.length === 1,
    "More than one deck is off phrase with deck " +
      (base.side + 1) +
      ": " +
      off.map((r) => r.side + 1).join(", ") +
      ". Move them one at a time.",
  );
  return off[0].side;
}

function check(state: State, i: Side) {
  const d = state.s.view.board.decks[i],
    name = "deck " + (i + 1);
  requireThat(d?.length, "Load a track on " + name + " first.");
  requireThat(!looping(d), "Exit the loop on " + name + " first.");
  requireThat(gridded(d), "Set a beatgrid on " + name + " first.");
}

type Move = { value: number; align: object; overview_snap?: string };
type Plan = { base: Row; target: Row; landing: number; move: Move };
const actions = [
  "smart",
  "phrase",
  "bar",
  "beat",
  "match",
  "points",
  "shift",
] as const;
type Action = (typeof actions)[number];

function reference(state: State, side: Side, wanted?: Side) {
  if (wanted != null) {
    check(state, wanted);
    requireThat(
      wanted !== side &&
        usable(state, wanted) &&
        state.s.view.board.decks[wanted].playing,
      "Choose another deck that is playing as the reference.",
    );
    return row(state, wanted);
  }
  const base = anchor(
    playing(state).filter((r) => r.side !== side),
    state.s.view.board.tempo_master,
  );
  requireThat(base, "Play another deck with a beatgrid to align with.");
  return base;
}

function shifted(base: Row, target: Row, a: Args) {
  const unit = oneOf(a.unit, Object.keys(units) as Unit[]);
  const later = oneOf(a.direction, ["later", "earlier"]) === "later";
  const distance = count(a.amount ?? 1, 1, 64) * units[unit];
  // Music arrives later when the playhead goes back.
  return target.deck.pos + (later ? -1 : 1) * distance * step(base, target);
}

function wantedPosition(action: Action, base: Row, target: Row, a: Args) {
  switch (action) {
    case "match": {
      const at = match(base, target);
      requireThat(at !== undefined, "Both tracks need a primary drop.");
      return at;
    }
    case "points":
      return meeting(base, target, frames(a.referenceAt), frames(a.deckAt));
    case "shift":
      return shifted(base, target, a);
    case "smart":
      return nearest(base, target, "phrase");
    default:
      return nearest(base, target, action);
  }
}

/** The deck button's own choice. Naming a deck that is already on phrase with
 * the button's reference asks for the same thing. Otherwise that deck wins. */
function buttonPlan(
  state: State,
  target: Row,
  wanted?: Side,
): Plan | undefined {
  const { board } = state.s.view;
  const ids = board.decks.filter((d) => d.length).map((d) => d.id);
  const tags = activeTags(savedMixes(), ids);
  const snap = snapChange(board, target.side, state.songs, tags);
  if (!snap) return;
  const base = row(state, snap.pair.side);
  const agrees = (i: Side) =>
    usable(state, i) && Math.abs(late(base, row(state, i), "phrase")) < 0.1;
  if (wanted != null && wanted !== base.side && !agrees(wanted)) return;
  const landing = meeting(base, target, snap.pair.at, snap.pair.targetAt);
  const { value, align } = snap.change;
  return { base, target, landing, move: { value, align } };
}

/** Read both playheads from one snapshot. The engine carries the difference
 * forward, so neither the model nor the network adds an offset. */
function plan(desk: Desk, action: Action, side: Side, a: Args): Plan {
  const state = desk.read();
  ready(desk, side);
  check(state, side);
  const wanted = a.reference == null ? undefined : sideOf(a.reference);
  const target = row(state, side);
  const button =
    action === "smart" ? buttonPlan(state, target, wanted) : undefined;
  if (button) return button;
  const base = reference(state, side, wanted);
  const landing = wantedPosition(action, base, target, a);
  requireThat(
    landing !== undefined && landing >= 0 && landing < target.deck.length,
    "Deck " + (side + 1) + " has no music at that point.",
  );
  const { id, rev, pos } = base.deck;
  return {
    base,
    target,
    landing,
    move: {
      value: landing,
      overview_snap: target.deck.playing ? "playing" : "paused",
      align: { leader: base.side, id, rev, at: pos },
    },
  };
}

const fields: Record<Action, string> = {
  smart: "",
  phrase: "",
  bar: "",
  beat: "",
  match: "",
  points: " referenceAt deckAt",
  shift: " amount unit direction",
};
const names: Record<Action, string> = {
  smart: "Smart Sync",
  phrase: "Align phrases on",
  bar: "Align bars on",
  beat: "Align beats on",
  match: "Match up",
  points: "Align points on",
  shift: "Shift",
};
const say = (n: number) =>
  Math.abs(n) +
  (Math.abs(n) === 1 ? " beat " : " beats ") +
  (n > 0 ? "late" : "early");

function summary(now: Timing) {
  const { beatsLateWithinPhrase: phrase, sameTrackBeatsLate: same } = now;
  if (!now.tempoMatched) return "tempos differ";
  if (same !== undefined && Math.abs(same) < 0.05) return "exactly together";
  return Math.abs(phrase) < 0.05 ? "on phrase" : say(phrase) + " on the phrase";
}
function advice(now: Timing) {
  if (!now.tempoMatched)
    return "The decks will drift. Turn on tempo sync with control, then use action phrase.";
  if (Math.abs(now.beatsLateWithinBeat) >= 0.05)
    return "Still off the beat. Tell the DJ.";
}

const sameDeck = (a: Row, b: Row) =>
  a.side === b.side && a.deck.id === b.deck.id && a.deck.rev === b.deck.rev;
const travel = (p: Plan) =>
  (p.landing - p.target.deck.pos) / step(p.base, p.target);

function review(desk: Desk, title: string, { base, target }: Plan) {
  const line = target.deck.playing
    ? "Jump while playing. The other decks keep going."
    : base.deck.playing
      ? "Start it now at its current fader level."
      : "Move the paused deck.";
  const song = desk.dir.read().track(target.deck.id)!;
  return { kind: "live" as const, title, lines: [nameOf(song), line] };
}

function send(desk: Desk, { base, target, move }: Plan) {
  const a = base.deck,
    b = target.deck;
  return moves(desk, [
    {
      ...edit(target.side, b),
      ...move,
      op: "align_point",
      expected_playing: b.playing,
      expected_reference: a.playing,
      ...(!b.playing && { expected_mix: [a.fader, a.low, b.fader, b.low] }),
    },
  ]);
}

/** Wait for the desk to show the move, then sample what is left over. */
async function confirm(desk: Desk, p: Plan) {
  const { base, target } = p;
  const read = () => {
    const state = desk.read();
    const b = row(state, base.side),
      t = row(state, target.side);
    requireThat(
      permitted(state, t.side) && sameDeck(t, target) && sameDeck(b, base),
      stale,
    );
    return { b, t };
  };
  const apart = (b: Row, t: Row, at = t.deck.pos) =>
    at - (b.deck.pos / speed(b)) * speed(t);
  const goal = apart(base, target, p.landing);
  // A synced deck lands on its clock's nearest beat, so it can be half a beat
  // from the exact point. The readback reports what is left.
  const synced = target.deck.sync || base.deck.sync;
  const slack = step(base, target) * (synced ? 0.51 : 0.1);
  const there = (b: Row, t: Row) => Math.abs(apart(b, t) - goal) <= slack;
  // A correction that small looks finished before the desk has made it.
  if (there(base, target))
    await new Promise((resolve) => setTimeout(resolve, 400));
  const rolling = target.deck.playing || base.deck.playing;
  let arrived = true;
  try {
    await until(
      desk,
      () => {
        const { b, t } = read();
        return t.deck.playing === rolling && there(b, t);
      },
      3000,
    );
  } catch (e) {
    if (!(e instanceof Guidance)) throw e;
    arrived = false;
  }
  const { b, t } = read();
  return { arrived, now: timing(b, t) };
}

/** Move a loaded deck into time while the others keep playing. */
export async function realign(desk: Desk, a: Args, approve: Approval) {
  const action = oneOf(a.action, actions);
  only(a, "action deck reference" + fields[action]);
  const side = movingDeck(desk.read(), a);
  const first = plan(desk, action, side, a);
  const { target } = first;
  const ids = { deck: side + 1, reference: first.base.side + 1 };
  for (const op of ["align_point", "seek"]) manual(side, op);
  if (!target.deck.playing) manual(side, "play");
  if (target.deck.playing && Math.abs(travel(first)) < 0.02)
    return {
      result: {
        unchanged: true,
        ...ids,
        timing: timing(first.base, target),
        note: "Already lined up this way. If it still sounds wrong use action phrase, match or shift.",
      },
    };
  const title =
    names[action] + " deck " + ids.deck + " to deck " + ids.reference;
  await approve(review(desk, title, first));
  // Playheads moved during the review. Nothing else may have.
  ready(desk, side, target.deck);
  const next = plan(desk, action, side, a);
  requireThat(
    sameDeck(next.base, first.base) &&
      next.base.deck.playing === first.base.deck.playing,
    stale,
  );
  await send(desk, next);
  const { arrived, now } = await confirm(desk, next);
  requireThat(
    arrived,
    "Deck " +
      ids.deck +
      " did not reach the requested point. Now " +
      summary(now) +
      " with deck " +
      ids.reference +
      ".",
  );
  const completed = title + " · " + summary(now);
  return {
    receipt: completed,
    result: {
      completed,
      ...ids,
      playheadMovedBeats: Math.round(travel(next) * 1000) / 1000,
      timing: now,
      next: advice(now),
    },
  };
}
