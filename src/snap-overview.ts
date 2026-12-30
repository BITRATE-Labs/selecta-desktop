import type { Board, Deck, Side } from "./api";
import { phraseBeats } from "./call-positions.ts";
import {
  busy,
  compatibleClock,
  doubling,
  effectiveBpm,
  snapAcrossDecks,
  snapLeader,
  type Point,
} from "./smart-snap.ts";

export type Landing = {
  side: Side;
  at: number;
  targetAt: number;
  destination: number;
};
type Pointer = {
  at: number;
  width: number;
  checking?: boolean[];
  primary?: Landing;
};

// A section can start on a different bar from the beginning of the file.
// Carry its phase through gaps in the analysis. Bass hits and hype markers
// can sit inside a phrase, so they only participate in explicit cue matches.
function boundary(
  d: Deck,
  points: Point[],
  pos: number,
  step: number,
  beat: number,
) {
  let closest: Point | undefined;
  for (const p of points) {
    if (!p.role || p.role === "hype" || p.role === "bass") continue;
    if (!closest || Math.abs(p.at - pos) < Math.abs(closest.at - pos))
      closest = p;
    if (p.at >= pos) break;
  }
  const grid = d.marks.grid;
  const origin = closest
    ? grid + Math.round((closest.at - grid) / beat) * beat
    : grid;
  return origin + Math.round((pos - origin) / step) * step;
}

// Use the same projected positions and speed ratio as AlignPoint. Prefer the
// real cue pairs scored by Smart Snap, then fill empty stretches of the track
// from the local phrase or, on an unmarked track, the beatgrid.
export function overviewSnap(
  decks: Deck[],
  master: Board["tempo_master"],
  side: Side,
  points: (i: Side) => Point[],
  hz: number,
  { at, width, checking, primary }: Pointer,
): Landing | undefined {
  const target = decks[side];
  const available = (i: Side) => {
    const d = decks[i];
    return (
      d?.length &&
      !checking?.[i] &&
      !d.no_tempo &&
      !busy(d) &&
      Number.isFinite(d.marks.grid) &&
      d.marks.bpm > 0
    );
  };
  if (
    !available(side) ||
    !(width > 0 && Number.isFinite(width)) ||
    !(at >= 0 && at < target.length) ||
    snapLeader(decks, master, side) == null
  )
    return;
  const pixel = target.length / width;
  // The button compares future cues from the current playhead. The pointer
  // has a different origin, but a direct hit on that line still means it.
  if (
    primary &&
    primary.side !== side &&
    available(primary.side) &&
    decks[primary.side].playing &&
    Math.abs(primary.destination - at) <= pixel
  )
    return primary;
  const tolerance = 8 * pixel;
  const pair = snapAcrossDecks(
    decks,
    master,
    side,
    (i) => (available(i) ? points(i) : []),
    hz,
    { at, tolerance },
  );
  if (pair)
    return {
      side: pair.side,
      at: points(pair.side)[pair.index[0]].at,
      targetAt: pair.targetAt,
      destination: pair.destination,
    };

  const tempo = effectiveBpm(decks, side);
  const beat = (60 * hz) / target.marks.bpm;
  let best: Landing | undefined;
  let score = Infinity;
  for (const [n, ref] of decks.entries()) {
    const i = n as Side;
    if (i === side || !ref.playing || !available(i) || ref.pos >= ref.length)
      continue;
    if (
      master != null &&
      master !== side &&
      decks[master]?.playing &&
      !compatibleClock(decks, i, master, effectiveBpm(decks, master), hz)
    )
      continue;
    const clock = effectiveBpm(decks, i);
    const ratio = tempo / target.marks.bpm / (clock / ref.marks.bpm);
    if (!(ratio > 0 && Number.isFinite(ratio))) continue;
    const refBeat = (60 * hz) / ref.marks.bpm;
    const count = 2 ** doubling(tempo, clock);
    const phrase = phraseBeats * beat * Math.min(count, 1);
    // Keep room for a free seek between half phrases on a narrow overview.
    const half = phrase / 2 > 2 * tolerance ? 2 : 1;
    const anchor = boundary(
      ref,
      points(i),
      ref.pos,
      (phraseBeats * refBeat) / Math.max(count, 1) / half,
      refBeat,
    );
    const offset = (ref.pos - anchor) * ratio;
    const value = boundary(
      target,
      points(side),
      at - offset,
      phrase / half,
      beat,
    );
    const destination = value + offset;
    const distance = Math.abs(destination - at);
    if (!(
      destination >= 0 &&
      destination < target.length &&
      distance <= tolerance
    ))
      continue;
    const cost =
      distance / tolerance +
      (ref.fader === 0 ? 2 : 0) +
      (master === i ? 0 : 0.1);
    if (cost >= score) continue;
    score = cost;
    // A virtual boundary can be just outside an edit. The equivalent pair
    // at the moving playhead is always inside both recordings.
    best = { side: i, at: ref.pos, targetAt: destination, destination };
  }
  return best;
}
