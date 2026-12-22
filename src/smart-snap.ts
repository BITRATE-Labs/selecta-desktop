import { dropPairs } from "./drop-timing.ts";
import type { Deck, Song, Side } from "./api";

export function snapLeader(
  decks: Pick<Deck, "length" | "playing">[],
  master: Side | null | undefined,
  side: Side,
) {
  if (master !== side) return master ?? undefined;
  const other = decks.flatMap((d, n) =>
    n !== side && d.length && d.playing ? [n as Side] : [],
  );
  return other.length === 1 ? other[0] : undefined;
}
export type Point = {
  at: number;
  name: string;
  key?: string;
  role?: string;
  slot?: number;
  label?: string;
  mixes?: number[];
  delay?: number;
};

export function landmarks(
  d: Pick<Deck, "marks" | "length">,
  song: Song | undefined,
  auto: boolean,
  tags?: { at: number; group: number }[],
) {
  const points = new Map<number, Point>();
  function add(p: Point) {
    if (p.at >= 0 && p.at < d.length) {
      const frame = Math.round(p.at);
      // A named pad can also be an analysed drop at the same frame.
      const old = points.get(frame);
      points.set(frame, {
        ...old,
        ...p,
        role: p.role ?? old?.role,
        slot: p.slot ?? old?.slot,
        label: p.label || old?.label,
      });
    }
  }
  if (auto)
    for (const p of song?.suggestions ?? []) {
      add({ at: p.at, name: "Auto · " + p.kind, role: p.kind });
      if (p.bass_at != null)
        add({ at: p.bass_at, name: "Auto · bass", role: "bass" });
    }
  add({ at: d.marks.cue, name: "Start cue" });
  if (d.marks.drop > 0) add({ at: d.marks.drop, name: "Drop", role: "drop" });
  const hidden = new Set(song?.mine?.hidden);
  const pads = new Set(song?.mine?.cues.map((c) => c.slot));
  for (const cue of [
    ...(song?.source?.cues ?? []).filter(
      (p) => !hidden.has(p.key) && (p.slot == null || !pads.has(p.slot)),
    ),
    ...(song?.mine?.cues ?? []),
  ]) {
    if (cue.slot != null && !auto) continue;
    add({
      at: cue.at,
      key: cue.key,
      slot: cue.slot ?? undefined,
      label: cue.name?.trim().toLowerCase(),
      role: cue.name
        ?.toLowerCase()
        .match(/\b(drop|intro|break|bass|outro)\b/)?.[1],
      name:
        cue.name ||
        (cue.slot != null
          ? "Pad " + (cue.slot + 1)
          : cue.end
            ? "Saved loop"
            : "Memory cue"),
    });
  }
  if (auto && song)
    for (const pair of dropPairs(song, d.marks.bpm)) {
      for (const at of [pair.start, pair.bass]) {
        const p = points.get(Math.round(at));
        if (p) p.delay = pair.beats;
      }
    }
  // Match saved groups by identity, independent of the dynamic display color.
  for (const tag of tags ?? []) {
    const point = points.get(Math.round(tag.at));
    if (point) (point.mixes ??= []).push(tag.group);
  }
  return [...points.values()].sort((a, b) => a.at - b.at);
}

// Compare the two projected playheads, not the absolute cue times.
// On a close split, give the DJ the extra run-up on the moving deck.
export function preferEntry(
  candidate: number,
  current: number,
  origin: number,
  step: number,
) {
  const a = candidate - origin,
    b = current - origin;
  if (a * b < 0 && Math.abs(a + b) <= step + 1e-6) return a < 0;
}

// Score in master beats so the same move feels the same at any tempo.
// Identity bonuses only outweigh a few beats of travel. A distant matching
// pad should never pull the DJ across the track.
export function smartSnap(
  lists: Point[][],
  master: Deck,
  follower: Deck,
  masterBpm: number,
  followerBpm: number,
  hz: number,
  click?: { at: number; tolerance: number },
) {
  const speedA = masterBpm / master.marks.bpm,
    speedB = followerBpm / follower.marks.bpm;
  if (
    ![speedA, speedB, masterBpm, followerBpm].every(
      (n) => Number.isFinite(n) && n > 0,
    )
  )
    return;
  const beat = (hz * 60) / masterBpm;
  const origin = click?.at ?? follower.pos;
  let best:
    | {
        targetAt: number;
        destination: number;
        index: number[];
        reason: string;
        cost: number;
      }
    | undefined;
  let bestMarked = false;
  for (const [i, a] of lists[0].entries()) {
    const secondsA = (a.at - master.pos) / speedA / hz;
    if (secondsA <= 0) continue;
    for (const [j, b] of lists[1].entries()) {
      // Keep the cue pair for scoring. Only shift the temporary alignment
      // target by the shortest phase difference, in source track frames.
      let targetAt = b.at;
      if (follower.sync || (master.sync && masterBpm === followerBpm)) {
        const step = (hz * 60) / follower.marks.bpm;
        const aBeats =
          ((a.at - master.marks.grid) * master.marks.bpm) / (hz * 60);
        const delta = (b.at - follower.marks.grid) / step - aBeats;
        targetAt -= (delta - Math.ceil(delta - 0.5)) * step;
        if (targetAt < origin || targetAt >= follower.length) continue;
      }
      const destination = targetAt - ((a.at - master.pos) * speedB) / speedA;
      if (destination < 0 || destination >= follower.length || b.at <= origin)
        continue;
      // Compare the click to the projected playhead, not to a cue flag.
      if (click && Math.abs(destination - origin) > click.tolerance) continue;
      const lead = (secondsA * masterBpm) / 60,
        follow = (b.at - origin) / speedB / beat;
      const marked =
        master.id !== follower.id &&
        a.mixes?.some((id) => b.mixes?.includes(id));
      const named = a.label && a.label === b.label;
      const role = a.role && a.role === b.role;
      const delayed = role && a.delay != null && a.delay === b.delay;
      const slot = a.slot != null && a.slot === b.slot;
      const saved = a.key != null && b.key != null;
      // Reward each saved marker independently, even if the other deck
      // only has analysis. Automatic role matches break close ties.
      const manual = Number(a.key != null) + Number(b.key != null);
      const bonus = named
        ? 6
        : role
          ? a.role === "change"
            ? 2
            : manual
              ? 5
              : 3
          : slot
            ? 3
            : saved
              ? 1
              : 0;
      // Leave a playing DJ time to confirm. Keep imminent cues available if
      // they are the only workable pair.
      const rush =
        master.playing && Math.min(lead, follow) * beat < hz * 1.5 ? 12 : 0;
      const cost =
        Math.abs(lead - follow) +
        (lead + follow) * 0.2 +
        rush -
        bonus -
        4.5 * manual -
        (marked ? 4 : 0) -
        (delayed ? 2 : 0);
      const earlier =
        best && bestMarked === !!marked
          ? preferEntry(destination, best.destination, origin, beat * speedB)
          : undefined;
      if (!best || (earlier ?? cost < best.cost)) {
        bestMarked = !!marked;
        const reason = marked
          ? "Marked mix"
          : delayed
            ? "Matching delayed drops"
            : named
              ? "Matching cue names"
              : role
                ? "Matching " +
                  (a.role === "change" ? "phrase" : a.role) +
                  " cues"
                : slot
                  ? "Matching hot cue slots"
                  : saved
                    ? "Nearby saved cues"
                    : "Nearby cues";
        best = { targetAt, destination, index: [i, j], reason, cost };
      }
    }
  }
  return best;
}
