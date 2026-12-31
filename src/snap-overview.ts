import type { Board, Deck, Side } from "./api";
import { phraseBeats } from "./call-positions.ts";
import {
  busy,
  compatibleClock,
  doubling,
  effectiveBpm,
  isSection,
  phraseSpacing,
  snapAcrossDecks,
  snapClock,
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
    if (!isSection(p)) continue;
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

type Overview = {
  decks: Deck[];
  master: Board["tempo_master"];
  side: Side;
  hz: number;
  at: number;
  pixel: number;
  tolerance: number;
  previews?: number[];
  cues: number[];
  available: (i: Side) => boolean;
  points: (i: Side) => Point[];
};

function directHit(
  { side, decks, at, pixel, available }: Overview,
  primary?: Landing,
) {
  // The button compares future cues from the current playhead. The pointer
  // has a different origin, but a direct hit on that line still means it.
  return primary &&
    primary.side !== side &&
    available(primary.side) &&
    decks[primary.side].playing &&
    Math.abs(primary.destination - at) <= pixel
    ? primary
    : undefined;
}

function cueLanding(search: Overview) {
  const {
    decks,
    master,
    side,
    hz,
    at,
    tolerance,
    pixel,
    previews,
    cues,
    points,
  } = search;
  let direct: Landing | undefined;
  const pair = snapAcrossDecks(decks, master, side, points, hz, {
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
  });
  if (direct || !pair) return direct;
  return {
    side: pair.side,
    at: points(pair.side)[pair.index[0]].at,
    targetAt: pair.targetAt,
    destination: pair.destination,
  };
}

function phraseProjection(
  search: Overview,
  i: Side,
  tempo: number,
  beat: number,
) {
  const { decks, side, hz, tolerance, points } = search;
  const ref = decks[i],
    target = decks[side];
  const clock = effectiveBpm(decks, i);
  const ratio = tempo / target.marks.bpm / (clock / ref.marks.bpm);
  if (!(ratio > 0 && Number.isFinite(ratio))) return;
  const refBeat = (60 * hz) / ref.marks.bpm;
  const count = 2 ** doubling(tempo, clock);
  const phrase = phraseBeats * beat * Math.min(count, 1);
  // Offer half phrases unless both tracks keep to whole ones, and only with
  // room for a free seek between them.
  const whole =
    phraseSpacing(points(i), ref.marks.bpm * Math.max(count, 1), hz) ===
      phraseBeats &&
    phraseSpacing(points(side), target.marks.bpm / Math.min(count, 1), hz) ===
      phraseBeats;
  const half = !whole && phrase / 2 > 2 * tolerance ? 2 : 1;
  const anchor = boundary(
    ref,
    points(i),
    ref.pos,
    (phraseBeats * refBeat) / Math.max(count, 1) / half,
    refBeat,
  );
  return { offset: (ref.pos - anchor) * ratio, step: phrase / half };
}

function overlapsCue(cues: number[], destination: number, tolerance: number) {
  for (const p of cues) if (Math.abs(p - destination) <= tolerance) return true;
  return false;
}

function phraseLanding(
  search: Overview,
  beat: number,
  { offset, step }: { offset: number; step: number },
) {
  const { decks, side, pixel, at, previews, cues, tolerance } = search;
  const target = decks[side],
    points = search.points(side);
  let landing: number | undefined;
  const nearby = previews
    ? Math.min(previewCount, Math.ceil((previewPixels * pixel) / step))
    : 0;
  for (let n = -nearby; n <= nearby; n++) {
    const grid = boundary(target, points, at - offset + n * step, step, beat);
    const destination = grid + offset;
    const distance = Math.abs(destination - at);
    if (!(destination >= 0 && destination < target.length)) continue;
    // A click on a real cue takes precedence. Don't show an adjacent grid
    // line that would hand the click to that cue or to another section.
    if (
      distance >= previewPixels * pixel ||
      (!previews && distance > tolerance) ||
      overlapsCue(cues, destination, tolerance) ||
      Math.abs(boundary(target, points, grid, step, beat) - grid) > 1
    )
      continue;
    if (previews) addPreview(previews, destination, at, pixel);
    if (n !== 0 || distance > tolerance) continue;
    landing = destination;
  }
  return landing;
}

function canProject(search: Overview, i: Side, ref: Deck) {
  return (
    i !== search.side &&
    ref.playing &&
    search.available(i) &&
    ref.pos < ref.length
  );
}

function phraseCost(search: Overview, i: Side, destination: number) {
  const distance = Math.abs(destination - search.at);
  return distance / search.tolerance + (search.master === i ? 0 : 0.1);
}

function fallback(search: Overview) {
  const { decks, side, hz, master } = search;
  const target = decks[side];
  const clock = snapClock(decks, master, side);
  const tempo = effectiveBpm(decks, side);
  const beat = (60 * hz) / target.marks.bpm;
  let best: Landing | undefined;
  let score = Infinity;
  for (const [n, ref] of decks.entries()) {
    const i = n as Side;
    if (!canProject(search, i, ref)) continue;
    if (clock && !compatibleClock(decks, i, clock.side, clock.tempo, hz))
      continue;
    const projection = phraseProjection(search, i, tempo, beat);
    if (!projection) continue;
    const destination = phraseLanding(search, beat, projection);
    if (destination == null) continue;
    const cost = phraseCost(search, i, destination);
    if (cost >= score) continue;
    score = cost;
    // A virtual boundary can be just outside an edit. The equivalent pair
    // at the moving playhead is always inside both recordings.
    best = { side: i, at: ref.pos, targetAt: destination, destination };
  }
  return best;
}

function selectPreview(previews: number[], selected: Landing, pixel: number) {
  for (let n = previews.length - 1; n >= 0; n--)
    if (Math.abs(previews[n] - selected.destination) < 3 * pixel)
      previews.splice(n, 1);
  previews.unshift(selected.destination);
  if (previews.length > previewCount) previews.pop();
}

function findLanding(search: Overview, primary?: Landing) {
  const { previews, pixel } = search;
  const hit = directHit(search, primary);
  if (hit && !previews) return hit;
  const scored = cueLanding(search);
  const cue = hit ?? scored;
  if (cue && !previews) return cue;
  const grid = fallback(search);
  const selected = cue ?? grid;
  if (selected && previews) selectPreview(previews, selected, pixel);
  return selected;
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
      !!d?.length &&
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
  // A pointer move can visit the same deck for many guides. Keep one
  // snapshot per deck for this projection only, including empty cue lists.
  const lists: Point[][] = [];
  const search: Overview = {
    decks,
    master,
    side,
    hz,
    at,
    pixel,
    tolerance: 8 * pixel,
    previews,
    cues: [],
    available,
    points: (i) => (lists[i] ??= available(i) ? points(i) : []),
  };
  return findLanding(search, primary);
}
