import type { Deck, Side } from "../api";
import type { transitions } from "./sets.ts";
import {
  numbered,
  onDeck,
  type Draft,
  type MixerControl,
  type Move,
} from "./automation.ts";
import { hz, requireThat, seconds } from "./input.ts";

export type Style = "blend" | "bass_swap";
export type Pair = { source: number; target: number };
export type Options = { bars: number; transition: Style; pair?: Pair };
export type Moment = {
  source: number;
  target: number;
  begin: number;
  end: number;
  alignAfter: number;
  reason: string;
  transition: Style;
};
export type MusicClock = {
  deck: Deck;
  speed: number;
  drop?: number;
};

const gridded = (d: Deck) =>
  !d.no_tempo && d.has_grid !== false && d.marks.bpm > 0;
const barFrames = (d: Deck) => (240 * hz) / d.marks.bpm;
const clamp = (v: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(v, hi));
function nearest(
  origin: number,
  interval: number,
  around: number,
  lo: number,
  hi: number,
) {
  const first = Math.ceil((lo - origin) / interval);
  const last = Math.floor((hi - origin) / interval);
  if (first > last) return;
  return (
    origin +
    interval * clamp(Math.round((around - origin) / interval), first, last)
  );
}
// A half-time recording can share a tempo without a drastic pitch bend.
// Use a short blend at native speed when the tempos are too far apart.
export function matchPitch(tempo: number, d: Deck) {
  if (d.sync || d.tempo_lock || !gridded(d) || !(tempo > 0)) return;
  const ratio = tempo / d.marks.bpm;
  const pitch = [ratio, ratio / 2, ratio * 2]
    .map((x) => 100 * (x - 1))
    .sort((a, b) => Math.abs(a) - Math.abs(b))[0];
  return Math.abs(pitch) <= Math.min(d.range, 8) ? pitch : 0;
}
export function sharesBeat(a: MusicClock, b: MusicClock) {
  if (!gridded(a.deck) || !gridded(b.deck)) return false;
  const x = (a.deck.marks.bpm * a.speed) / (b.deck.marks.bpm * b.speed);
  return [0.5, 1, 2].some((r) => Math.abs(x / r - 1) < 0.003);
}
const framesPerSecond = (d: MusicClock) => d.speed * hz;

function transitionWindow(
  a: MusicClock,
  b: MusicClock,
  preferredSeconds: number,
  options: Options,
) {
  const ra = framesPerSecond(a),
    rb = framesPerSecond(b);
  const from = a.deck,
    to = b.deck;
  requireThat(ra > 0 && rb > 0, "Check the tempo faders.");
  const sameTempo = sharesBeat(a, b);
  const bar = gridded(from) ? barFrames(from) / ra : 2;
  const room = (from.length - from.pos) / ra;
  const span = Math.min(
    sameTempo ? options.bars * bar : Math.min(4, options.bars * bar),
    Math.max(2, (room - 10) * 0.65),
    // Leave the next deck enough material for both this handoff and
    // staging the following recording, even with a short radio edit.
    Math.max(2, (to.length / rb - 28) / 2),
  );
  const half = span / 2;
  const first = from.pos + (half + 5) * ra;
  const last = from.length - (half + 3) * ra;
  const earliest = (half + 7) * rb;
  const latest = to.length - (half + Math.max(20, span + 10)) * rb;
  requireThat(
    first < last && earliest < latest,
    "The tracks need more room for a transition.",
  );
  const goal = clamp(from.pos + preferredSeconds * ra, first, last);

  return {
    ra,
    rb,
    from,
    to,
    sameTempo,
    first,
    last,
    earliest,
    latest,
    goal,
    half,
  };
}

type Candidate = (
  pair: Pair | undefined,
  reason: string,
  loose?: boolean,
) => Moment | undefined;
function preferredMoment(
  hints: Partial<ReturnType<typeof transitions>>,
  options: Options,
  goal: number,
  sameTempo: boolean,
  candidate: Candidate,
) {
  const marks =
    hints.mixMarks?.filter((p) => !p.sourceOffMaster && !p.targetOffMaster) ??
    [];
  const choice = options.pair;
  const chosen = (p?: Pair) =>
    !!p && choice?.source === p.source && choice.target === p.target;
  if (marks.some(chosen)) {
    const picked = candidate(choice, "Saved mix marks");
    if (picked) return picked;
  }
  const double = sameTempo
    ? candidate(hints.dropSuggestion, "Paired drops")
    : undefined;
  if (double && chosen(hints.dropSuggestion)) return double;
  for (const pair of [...marks].sort(
    (u, v) => Math.abs(u.source - goal / hz) - Math.abs(v.source - goal / hz),
  )) {
    const picked = candidate(pair, "Saved mix marks");
    if (picked) return picked;
  }

  return double;
}

function alignedPoint(
  deck: Deck,
  anchor: number,
  goal: number,
  first: number,
  last: number,
) {
  const bar = barFrames(deck);
  return (
    nearest(anchor, 16 * bar, goal, first + 1, last - 1) ??
    nearest(anchor, bar, goal, first + 1, last - 1)
  );
}

// All bounds are expressed in wall time, all outputs in the original file's
// frames. A model may choose an existing pair but cannot bypass the bounds.
export function chooseMoment(
  a: MusicClock,
  b: MusicClock,
  preferredSeconds: number,
  hints: Partial<ReturnType<typeof transitions>>,
  options: Options,
): Moment {
  const {
    ra,
    rb,
    from,
    to,
    sameTempo,
    first,
    last,
    earliest,
    latest,
    goal,
    half,
  } = transitionWindow(a, b, preferredSeconds, options);
  function candidate(
    pair: Pair | undefined,
    reason: string,
    loose = false,
  ): Moment | undefined {
    if (!pair) return;
    const source = Math.round(pair.source * hz),
      target = Math.round(pair.target * hz);
    if (!(
      source >= first &&
      source <= last &&
      target >= earliest &&
      target <= latest
    ))
      return;
    if (
      !loose &&
      Math.abs(source - goal) / ra > Math.max(22, preferredSeconds * 0.42)
    )
      return;
    return {
      source,
      target,
      begin: Math.round(source - half * ra),
      end: Math.round(source + half * ra),
      alignAfter: Math.ceil(
        source - ra * Math.min(target / rb - 0.5, half + 20),
      ),
      reason,
      transition: sameTempo ? options.transition : "blend",
    };
  }

  const picked = preferredMoment(hints, options, goal, sameTempo, candidate);
  if (picked) return picked;
  const sourceAnchor = a.drop || from.marks.drop || from.marks.grid;
  const targetAnchor = b.drop || to.marks.drop || to.marks.grid;
  const at = sameTempo
    ? alignedPoint(from, sourceAnchor, goal, first, last)
    : undefined;
  const desired = clamp(
    targetAnchor || earliest + rb * 4,
    earliest + 1,
    latest - 1,
  );
  const incoming = sameTempo
    ? alignedPoint(to, targetAnchor, desired, earliest, latest)
    : undefined;
  const landed = candidate(
    {
      source: (at ?? clamp(goal, first + 1, last - 1)) / hz,
      target: (incoming ?? desired) / hz,
    },
    at != null && incoming != null ? "Phrase alignment" : "Short blend",
    true,
  );
  requireThat(landed, "There is no safe point left for this transition.");
  return landed;
}
function move(
  side: Side,
  d: Deck,
  control: MixerControl,
  start: number,
  end: number,
  to: number,
): Omit<Move, "position"> {
  return { deck: onDeck(side, d), control, start, end, from: d[control], to };
}
export function crossfade(
  source: Side,
  a: Deck,
  target: Side,
  b: Deck,
  cue: Moment,
): Draft {
  requireThat(
    a.playing &&
      b.playing &&
      b.fader === 0 &&
      a.fader > 0 &&
      a.pos < cue.begin &&
      cue.end < a.length,
    "The transition window or mixer changed.",
  );
  const steps = [
    move(source, a, "fader", cue.begin, cue.end, 0),
    move(target, b, "fader", cue.begin, cue.end, a.fader),
  ];
  if (cue.transition === "bass_swap") {
    const half = Math.floor(
      Math.min((cue.end - cue.begin) / 4, barFrames(a) / 2),
    );
    const start = cue.source - half,
      end = cue.source + half;
    steps.push(
      move(source, a, "low", start, end, 0),
      move(target, b, "low", start, end, 1),
    );
  }
  return { reference: onDeck(source, a), steps: numbered(steps) };
}
export function closing(
  side: Side,
  source: MusicClock,
  remaining: number,
): Draft {
  const { deck } = source,
    rate = framesPerSecond(source);
  const end = Math.round(
    Math.min(deck.length - rate, deck.pos + remaining * rate),
  );
  const fade = gridded(deck) ? 4 * barFrames(deck) : rate * 6;
  const begin = Math.round(Math.max(deck.pos + rate * 1.5, end - fade));
  requireThat(
    end > begin && deck.playing,
    "The end of the track is too close to fade.",
  );
  return {
    reference: onDeck(side, deck),
    steps: numbered([move(side, deck, "fader", begin, end, 0)]),
  };
}
export function describeMoment(m: Moment) {
  return {
    sourceAt: seconds(m.source),
    targetAt: seconds(m.target),
    startAt: seconds(m.begin),
    endAt: seconds(m.end),
    transition: m.transition,
    reason: m.reason,
  };
}

// The DJ can reshape a handoff or add parallel EQ lanes while it is
// queued. Keep the two deck identities, the audible overlap and the
// handoff itself, which the next transition depends on.
export function checkHandoff(
  plan: Draft,
  source: Side,
  target: Side,
  cue: Moment,
) {
  const last = (i: Side, key: MixerControl) =>
    plan.steps
      .filter((m) => m.deck.side === i && m.control === key)
      .sort((a, b) => a.end - b.end)
      .at(-1);
  requireThat(
    plan.reference.side === source &&
      plan.steps.every(
        (s) =>
          (s.deck.side === source || s.deck.side === target) &&
          s.end <= cue.end + hz &&
          (s.control !== "trim" || s.to > 0.01),
      ),
    "Keep the edit on these two decks inside the handoff.",
  );
  // The sum of two linear fader lanes has its minima at their
  // breakpoints. Check every one, including intermediate edits.
  const faders = (side: Side) =>
    plan.steps
      .filter((s) => s.deck.side === side && s.control === "fader")
      .sort((a, b) => a.start - b.start);
  const left = faders(source),
    right = faders(target);
  const volume = (lane: Move[], at: number) => {
    let level = lane[0]?.from ?? 0;
    for (const m of lane) {
      if (at <= m.start) break;
      level =
        at >= m.end
          ? m.to
          : m.from + ((m.to - m.from) * (at - m.start)) / (m.end - m.start);
    }
    return level;
  };
  const audible = (at: number) => volume(left, at) + volume(right, at) > 0.01;
  const outgoing = last(source, "fader"),
    incoming = last(target, "fader");
  requireThat(
    outgoing &&
      incoming &&
      outgoing.to === 0 &&
      incoming.to > 0.01 &&
      [...left, ...right].every((m) => audible(m.start) && audible(m.end)) &&
      (cue.transition !== "bass_swap" || (last(target, "low")?.to ?? 0) > 0),
    "Leave an audible handoff. Stop Live to take over instead.",
  );
}
