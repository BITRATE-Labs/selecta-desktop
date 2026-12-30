import type { Deck, Side } from "../api";
import {
  count,
  frames,
  hz,
  items,
  numberIn,
  object,
  oneOf,
  only,
  requireThat,
  seconds,
  type Args,
} from "./input.ts";

export const controls = ["fader", "low", "mid", "high", "trim"] as const;
export type MixerControl = (typeof controls)[number];
export type ClockDeck = { side: Side; id: string; rev: number; starts: number };
export type Move = {
  deck: ClockDeck;
  control: MixerControl;
  start: number;
  end: number;
  from: number;
  to: number;
};
export type Draft = { reference: ClockDeck; steps: Move[] };
export const onDeck = (side: Side, d: Deck): ClockDeck => ({
  side,
  id: d.id,
  rev: d.rev,
  starts: d.starts,
});
export const matchesDeck = (t: ClockDeck, d?: Deck) =>
  d?.id === t.id && d.rev === t.rev && d.starts === t.starts;
export const sideNumber = (value: unknown) => (count(value, 1, 8) - 1) as Side;
export function bar(d: Deck) {
  requireThat(
    !d.no_tempo && d.has_grid !== false && d.marks.bpm > 0,
    "Set the beatgrid on the reference deck.",
  );
  return (4 * hz * 60) / d.marks.bpm;
}
function nextBar(d: Deck, point: number) {
  const width = bar(d);
  return (
    d.marks.grid + Math.ceil((point - d.marks.grid) / width - 1e-8) * width
  );
}
// Preserve the original frame on partial updates and on echoes of an older
// four-decimal listing. Round bar positions once, after computing both ends.
function point(clock: Deck, at: unknown, measure: unknown, original?: number) {
  if (measure != null)
    return clock.marks.grid + (numberIn(measure, 1, 100000) - 1) * bar(clock);
  if (original != null && (at == null || seconds(original) === at))
    return original;
  return frames(at);
}
const specified = (...values: unknown[]) =>
  values.filter((v) => v != null).length;

function interval(clock: Deck, v: Args, prior?: Move) {
  const starts = specified(v.startAt, v.startBar, v.afterBars);
  const ends = specified(v.endAt, v.endBar, v.bars);
  requireThat(
    starts <= 1 && ends <= 1 && (prior || (starts === 1 && ends === 1)),
    "Choose one start and one end or duration per move.",
  );
  const origin =
    v.afterBars == null
      ? point(clock, v.startAt, v.startBar, prior?.start)
      : nextBar(clock, clock.pos) + numberIn(v.afterBars, 0, 1024) * bar(clock);
  const start = Math.round(origin);
  const end = Math.round(
    v.bars == null
      ? point(clock, v.endAt, v.endBar, prior?.end)
      : origin + numberIn(v.bars, 1 / 64, 1024) * bar(clock),
  );
  requireThat(
    start >= clock.pos && end > start && end < clock.length,
    "Choose a future interval inside the reference track.",
  );
  return { start, end };
}
function readMove(
  clock: Deck,
  deck: (n: Side) => Deck,
  data: unknown,
  prior?: Move,
) {
  const v = object(data);
  only(v, "deck control startAt endAt startBar endBar afterBars bars from to");
  requireThat(Object.keys(v).length > 0);
  const side = sideNumber(v.deck ?? (prior && prior.deck.side + 1)),
    d = deck(side);
  const control = oneOf(v.control ?? prior?.control, controls);
  const max = control === "fader" ? 1 : 2;
  return {
    deck: onDeck(side, d),
    control,
    ...interval(clock, v, prior),
    from: v.from == null ? undefined : numberIn(v.from, 0, max),
    to: numberIn(v.to ?? prior?.to, 0, max),
  };
}

type RequestedMove = Omit<Move, "from"> & { from?: number };
function resolveLevels(
  ordered: RequestedMove[],
  clock: Deck,
  deck: (side: Side) => Deck,
  prior?: Draft,
) {
  const lanes = new Map<string, Move>();
  const resolved = new Map<(typeof ordered)[number], Move>();
  for (const move of [...ordered].sort((a, b) => a.start - b.start)) {
    const d = deck(move.deck.side);
    requireThat(matchesDeck(move.deck, d), "A scheduled track changed.");
    const lane = move.deck.side + "." + move.control;
    const last = lanes.get(lane);
    requireThat(
      !last || last.end <= move.start,
      "Move times overlap on the same control.",
    );
    const retained = prior?.steps.includes(move as Move);
    const from =
      retained && move.start <= clock.pos
        ? move.from!
        : (last?.to ?? d[move.control]);
    if (!retained && move.from != null)
      requireThat(
        Math.abs(move.from - from) < 0.0001,
        "Use the actual starting level or leave from out.",
      );
    const step = { ...move, from };
    lanes.set(lane, step);
    resolved.set(move, step);
  }

  return ordered.map((move) => resolved.get(move)!);
}
// Edits are local until the complete replacement passes validation. Preserve
// the order presented to the DJ while resolving levels in chronological order.
export function draftMoves(
  a: Args,
  deck: (n: Side) => Deck,
  prior?: Draft,
): Draft {
  only(a, "action referenceDeck moves position");
  const action = oneOf(a.action, ["set", "add", "update", "remove"]);
  requireThat(action === "set" || prior, "No pending mix plan. Set one first.");
  const side =
    action === "set" ? sideNumber(a.referenceDeck) : prior!.reference.side;
  requireThat(a.referenceDeck == null || side === sideNumber(a.referenceDeck));
  const clock = deck(side);
  requireThat(
    clock.playing &&
      !clock.loop_out &&
      (action === "set" || matchesDeck(prior!.reference, clock)),
    "Choose the same playing reference deck without a loop.",
  );
  const ordered: RequestedMove[] = action === "set" ? [] : [...prior!.steps];
  if (action === "remove" || action === "update") {
    const index = count(a.position, 1, ordered.length) - 1;
    const old = prior!.steps[index];
    requireThat(
      matchesDeck(old.deck, deck(old.deck.side)),
      "A scheduled track changed.",
    );
    requireThat(
      old.start > clock.pos,
      "This move has started. Cancel the plan to take over.",
    );
    if (action === "remove") {
      requireThat(a.moves == null);
      ordered.splice(index, 1);
    } else {
      ordered[index] = readMove(clock, deck, items(a.moves, 1)[0], old);
    }
  } else {
    requireThat(a.position == null);
    ordered.push(
      ...items(a.moves, 48).map((input) => readMove(clock, deck, input)),
    );
  }
  requireThat(ordered.length <= 48, "Schedule at most 48 moves.");

  return {
    reference: onDeck(side, clock),
    steps: resolveLevels(ordered, clock, deck, prior),
  };
}

// Six decimal places round-trip to every source sample at 48 kHz.
const sourceTime = (frame: number) => Math.round((frame * 1e6) / hz) / 1e6;
export function describeMoves(plan: Draft) {
  return {
    referenceDeck: plan.reference.side + 1,
    moves: plan.steps.map((m, i) => ({
      position: i + 1,
      deck: m.deck.side + 1,
      control: m.control,
      startAt: sourceTime(m.start),
      endAt: sourceTime(m.end),
      from: m.from,
      to: m.to,
    })),
  };
}
