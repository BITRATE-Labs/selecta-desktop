import type { Deck, Song, Side, PhraseMarker } from "./api";
import { isDrop } from "./drop-timing.ts";
import { anatomy } from "./anatomy.ts";
import { smartSnap } from "./smart-snap.ts";
import type { Tag } from "./mix-marks";

export function savedPreviews(
  tags: Map<string, Tag[]>,
  ref: string,
  candidate: string,
  length: number,
  frames: number,
) {
  if (ref === candidate) return [];
  function unique(id: string) {
    const points = new Map<number, Tag | undefined>();
    for (const p of tags.get(id) ?? [])
      points.set(p.group, points.has(p.group) ? undefined : p);
    return points;
  }
  const right = unique(candidate);
  const seen = new Set<string>();
  return Array.from(unique(ref)).flatMap(([group, left]) => {
    const other = right.get(group);
    if (
      !left ||
      !other ||
      left.at < 0 ||
      other.at < 0 ||
      left.at >= length ||
      other.at >= frames
    )
      return [];
    const key = left.at + "/" + other.at;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ at: left.at, targetAt: other.at, color: left.color }];
  });
}

export type PreviewIntent = {
  candidateId: string;
  side: Side;
  id: string;
  rev: number;
  at: number;
  targetAt: number;
};

// Associate the points only with the one object handed to the standard loader.
// Never serialize audition data or leave an intent on a library row.
const intents = new WeakMap<Song, PreviewIntent>();
export function previewTrack(song: Song, intent: PreviewIntent) {
  const copy = { ...song };
  intents.set(copy, intent);
  return copy;
}
export function previewIntent(song: Song) {
  const intent = intents.get(song);
  intents.delete(song);
  return intent;
}

export function initialPoint(rows: PhraseMarker[], from: number, beat: number) {
  if (from === 0 && rows[0]?.at === 0 && isDrop(rows[0])) return 0;
  const ahead = rows.filter((p) => p.at >= from + beat * 4);
  const next = ahead.find((p) => isDrop(p) || p.kind === "phrase");
  const drop = ahead.find(isDrop);
  return (
    (drop && (from === 0 || drop.at <= from + 64 * beat) ? drop : next)?.at ??
    ahead[0]?.at ??
    rows.at(-1)?.at ??
    0
  );
}
export function shiftPoint(at: number, by: 1 | -1, rows: PhraseMarker[]) {
  return (
    by === 1 ? rows.find((p) => p.at > at) : rows.findLast((p) => p.at < at)
  )?.at;
}

// Recheck against the playing deck after decoding. If its phrase has passed,
// preserve the incoming selection and only substitute a future reference.
export function previewMatch(
  intent: PreviewIntent,
  ref: Deck,
  target: Deck,
  tempo: number,
  hz: number,
  song?: Song,
) {
  if (
    target.id !== intent.candidateId ||
    ref.id !== intent.id ||
    ref.rev !== intent.rev ||
    !ref.playing ||
    target.playing ||
    [ref, target].some(
      (d) =>
        !d.length ||
        d.has_grid === false ||
        d.holding ||
        d.loop_out > d.loop_in ||
        d.jog?.touch ||
        d.jog?.frames ||
        d.jog?.reverse ||
        !(d.marks.bpm > 0),
    ) ||
    !(tempo > 0) ||
    Math.abs(tempo / target.marks.bpm - 1) * 100 > target.range + 1e-7 ||
    intent.targetAt <= 0 ||
    intent.targetAt >= target.length
  )
    return;
  const beat = (hz * 60) / ref.marks.bpm;
  const min = ref.pos + 0.5 * beat;
  const advanced = intent.at < min;
  const at = advanced
    ? anatomy(song, ref, hz).find(
        (p) => p.at >= min && (isDrop(p) || p.kind === "phrase"),
      )?.at
    : intent.at;
  if (at == null || at >= ref.length) return;
  const pair = smartSnap(
    [[{ at, name: "Reference" }], [{ at: intent.targetAt, name: "Candidate" }]],
    ref,
    { ...target, sync: true, pos: 0 },
    tempo,
    tempo,
    hz,
  );
  if (!pair) return;
  return {
    side: intent.side,
    at,
    targetAt: pair.targetAt,
    destination: pair.destination,
    advanced,
  };
}
