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
  previews?: number[];
};
export const previewCount = 5;
const previewPixels = 56;

export function guideOpacity(pixels: number) {
  return Math.max(0, 1 - Math.abs(pixels) / previewPixels) ** 1.4;
}

// Keep a small set of distinct lines ordered by pointer distance. A marker
// and a projected phrase frequently identify the very same screen pixel.
function addPreview(
  rows: number[],
  destination: number,
  at: number,
  pixel: number,
) {
  const distance = Math.abs(destination - at);
  if (distance >= previewPixels * pixel) return;
  if (
    rows.length === previewCount &&
    distance >= Math.abs(rows[previewCount - 1] - at)
  )
    return;
  let n = rows.length;
  for (let j = 0; j < rows.length; j++) {
    const other = rows[j];
    if (Math.abs(other - destination) < 3 * pixel) return;
    if (n === rows.length && distance < Math.abs(other - at)) n = j;
  }
  if (n >= previewCount) return;
  rows.splice(n, 0, destination);
  if (rows.length > previewCount) rows.pop();
}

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
  { at, width, checking, primary, previews }: Pointer,
): Landing | undefined {
  if (previews) previews.length = 0;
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
  const hit =
    primary &&
    primary.side !== side &&
    available(primary.side) &&
    decks[primary.side].playing &&
    Math.abs(primary.destination - at) <= pixel
      ? primary
      : undefined;
  if (hit && !previews) return hit;
  const tolerance = 8 * pixel;
  const cues: number[] = [];
  let direct: Landing | undefined;
  const pair = snapAcrossDecks(
    decks,
    master,
    side,
    (i) => (available(i) ? points(i) : []),
    hz,
    {
      at,
      tolerance,
      preview: {
        radius: (previews ? previewPixels * pixel : tolerance) + tolerance,
        add(ref, reference, targetAt, destination) {
          cues.push(destination);
          if (previews) addPreview(previews, destination, at, pixel);
          const distance = Math.abs(destination - at);
          if (
            distance <= pixel &&
            (!direct || distance < Math.abs(direct.destination - at))
          )
            direct = {
              side: decks.indexOf(ref) as Side,
              at: reference,
              targetAt,
              destination,
            };
        },
      },
    },
  );
  const cue =
    hit ??
    direct ??
    (pair
      ? {
          side: pair.side,
          at: points(pair.side)[pair.index[0]].at,
          targetAt: pair.targetAt,
          destination: pair.destination,
        }
      : undefined);
  if (!previews && cue) return cue;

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
    const step = phrase / half;
    const nearby = previews
      ? Math.min(previewCount, Math.ceil((previewPixels * pixel) / step))
      : 0;
    for (let n = -nearby; n <= nearby; n++) {
      const grid = boundary(
        target,
        points(side),
        at - offset + n * step,
        step,
        beat,
      );
      const destination = grid + offset;
      const distance = Math.abs(destination - at);
      if (!(destination >= 0 && destination < target.length)) continue;
      // A click on a real cue takes precedence. Don't show an adjacent grid
      // line that would hand the click to that cue or to another section.
      if (
        distance >= previewPixels * pixel ||
        cues.some((p) => Math.abs(p - destination) <= tolerance) ||
        Math.abs(boundary(target, points(side), grid, step, beat) - grid) > 1
      )
        continue;
      if (previews) addPreview(previews, destination, at, pixel);
      if (n !== 0 || distance > tolerance) continue;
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
  }
  const selected = cue ?? best;
  if (selected && previews) {
    for (let n = previews.length - 1; n >= 0; n--)
      if (Math.abs(previews[n] - selected.destination) < 3 * pixel)
        previews.splice(n, 1);
    previews.unshift(selected.destination);
    if (previews.length > previewCount) previews.pop();
  }
  return selected;
}
