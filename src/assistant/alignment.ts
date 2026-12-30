import type { Deck, Song } from "../api";
import { doubling } from "../smart-snap.ts";
import { hz } from "./input.ts";

// Tempo sync, beat alignment and phrase alignment are three separate things.
// Everything here compares one snapshot of two decks. Positive means the
// moving deck's music arrives late. Beats are those of the faster deck, so 87
// under 174 BPM still meets on every beat.
export type Music = { deck: Deck; song?: Song; tempo: number };
export const units = { beat: 1, bar: 4, phrase: 64 } as const;
export type Unit = keyof typeof units;

const beat = (m: Music) => (60 * hz) / m.deck.marks.bpm;
export const speed = (m: Music) => m.tempo / m.deck.marks.bpm;
const beats = (m: Music, at: number) => (at - m.deck.marks.grid) / beat(m);
const own = (m: Music) => (m.song?.id === m.deck.id ? m.song : undefined);
const drop = (m: Music) =>
  own(m)?.primary_drop ?? (m.deck.marks.drop > 0 ? m.deck.marks.drop : null);

/** The last phrase line behind the playhead. Without one, count from the
 * first line, the drop or the grid. Hype sits inside a phrase. */
function phraseLine(m: Music) {
  const lines = (own(m)?.phrases ?? [])
    .filter((p) => p.kind !== "hype")
    .map((p) => p.at)
    .sort((a, b) => a - b);
  const at =
    lines.findLast((at) => at <= m.deck.pos + 1) ??
    lines[0] ??
    drop(m) ??
    m.deck.marks.grid;
  // A marker placed by hand may sit just off its beat.
  return Math.round(beats(m, at));
}
function scale(reference: Music, target: Music) {
  const count = 2 ** doubling(target.tempo, reference.tempo);
  return { count, fast: Math.max(count, 1) };
}
/** Source frames on the moving deck in one beat of the faster deck. */
export function step(reference: Music, target: Music) {
  const { count, fast } = scale(reference, target);
  return (beat(target) * count) / fast;
}
export function late(reference: Music, target: Music, unit: Unit) {
  const { count, fast } = scale(reference, target);
  const at = (m: Music) =>
    beats(m, m.deck.pos) - (unit === "phrase" ? phraseLine(m) : 0);
  const delta = (at(reference) - at(target) / count) * fast;
  const size = units[unit];
  return delta - size * Math.ceil(delta / size - 0.5);
}

/** The nearest place on the tape that puts both decks on the same line. */
export function nearest(reference: Music, target: Music, unit: Unit) {
  const { deck } = target;
  const delta = late(reference, target, unit),
    size = units[unit],
    frames = step(reference, target);
  return [0, -1, 1]
    .map((n) => deck.pos + (delta + n * size) * frames)
    .filter((at) => at >= 0 && at < deck.length)
    .sort((a, b) => Math.abs(a - deck.pos) - Math.abs(b - deck.pos))[0] as
    number | undefined;
}

/** Where the moving deck is when `value` meets `at` on the reference. */
export const meeting = (
  reference: Music,
  target: Music,
  at: number,
  value: number,
) => value - ((at - reference.deck.pos) / speed(reference)) * speed(target);

/** The same moment on both decks: one position for a double, else the drops. */
export function match(reference: Music, target: Music) {
  if (reference.deck.id === target.deck.id) return reference.deck.pos;
  const a = drop(reference),
    b = drop(target);
  if (a != null && b != null) return meeting(reference, target, a, b);
}

const tidy = (n: number) => Math.round(n * 1000) / 1000 || 0;
export const tempoMatched = (reference: Music, target: Music) =>
  Math.abs(target.tempo / scale(reference, target).count - reference.tempo) <
  0.01;

/** What the DJ and the model may read back. Never a promise, only a sample. */
export type Timing = {
  beatsLateWithinBeat: number;
  beatsLateWithinPhrase: number;
  sameTrackBeatsLate?: number;
  dropBeatsLate?: number;
  tempoMatched: boolean;
};
export function timing(reference: Music, target: Music): Timing {
  const same = reference.deck.id === target.deck.id;
  const at = match(reference, target);
  const apart =
    at === undefined
      ? undefined
      : tidy((at - target.deck.pos) / step(reference, target));
  return {
    beatsLateWithinBeat: tidy(late(reference, target, "beat")),
    beatsLateWithinPhrase: tidy(late(reference, target, "phrase")),
    ...(apart !== undefined &&
      (same ? { sameTrackBeatsLate: apart } : { dropBeatsLate: apart })),
    tempoMatched: tempoMatched(reference, target),
  };
}

/** Keep the decks that already agree. Ties go to the tempo master. */
export function anchor<T extends Music & { side: number }>(
  rows: T[],
  master?: number | null,
): T | undefined {
  const agree = (a: T) =>
    rows.filter((b) => Math.abs(late(a, b, "phrase")) < 0.1).length;
  return rows
    .map((row) => ({ row, votes: agree(row) }))
    .sort(
      (a, b) =>
        b.votes - a.votes ||
        Number(b.row.side === master) - Number(a.row.side === master),
    )[0]?.row;
}
