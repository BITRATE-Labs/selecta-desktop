import { rushSeconds, travelCost, type SnapSchedule } from "./snap-schedule.ts";
import { dropPairs, isDrop } from "./drop-timing.ts";
import { cues, label } from "./markers.ts";
import type { Deck, Song, Side } from "./api";

export function snapLeader(
  decks: Pick<Deck, "length" | "playing">[],
  master: Side | null | undefined,
  side: Side,
) {
  if (master != null && master !== side) return master;
  const other = decks.flatMap((d, n) =>
    n !== side && d.length && d.playing ? [n as Side] : [],
  );
  return master == null || other.length === 1 ? other[0] : undefined;
}
export function busy(d: Deck) {
  return (
    d.holding ||
    d.loop_out > d.loop_in ||
    d.jog?.touch ||
    d.jog?.frames ||
    d.jog?.reverse ||
    d.has_grid === false
  );
}

export function effectiveBpm(decks: Deck[], i: Side) {
  const clock = decks[decks[i].sync ? decks[i].leader : i];
  return clock
    ? (clock.held_bpm ?? clock.marks.bpm * (1 + (clock.pitch ?? 0) / 100)) *
        2 ** (decks[i].doubling ?? 0)
    : NaN;
}

/** The rule of `doubling` in engine/src/mix/tempo.rs, for a deck that does
 * not follow yet: -1 for 87 BPM under 174, 0 for different music. */
export function doubling(own: number, tempo: number) {
  const n = Math.round(Math.log2(own / tempo));
  return Math.abs(n) <= 2 && Math.abs(own / tempo / 2 ** n - 1) <= 0.1 ? n : 0;
}

export function compatibleClock(
  decks: Deck[],
  i: Side,
  leader: Side,
  tempo: number,
  hz: number,
) {
  if (i === leader) return true;
  const phase = (d: Deck) => ((d.pos - d.marks.grid) * d.marks.bpm) / (60 * hz);
  const own = effectiveBpm(decks, i),
    count = 2 ** doubling(own, tempo);
  // In beats of the faster deck.
  const delta =
    (phase(decks[i]) / count - phase(decks[leader])) * Math.max(count, 1);
  return (
    Math.abs(own / count - tempo) < 0.01 &&
    Math.abs(delta - Math.round(delta)) <= 0.05
  );
}

export function snapOrigin(d: Deck) {
  return !d.playing && d.starts === 0 && d.pos === d.marks.cue ? 0 : d.pos;
}

type SnapClick = {
  at: number;
  tolerance: number;
  preview?: {
    radius: number;
    add: (ref: Deck, at: number, targetAt: number, destination: number) => void;
  };
};

export function snapAcrossDecks(
  decks: Deck[],
  master: Side | null | undefined,
  side: Side,
  points: (i: Side) => Point[],
  hz: number,
  click?: SnapClick,
  schedule?: SnapSchedule,
) {
  const d = decks[side];
  if (!d?.length || busy(d)) return;
  const follower = click ? d : { ...d, pos: snapOrigin(d) };
  const targets = points(side);
  let bestRate = 0;
  const clock =
    master != null && master !== side && decks[master]?.playing
      ? master
      : undefined;
  const rolling = decks.some(
    (ref, i) => i !== side && ref.playing && ref.length,
  );
  function canLead(i: Side, ref: Deck) {
    if (i === side || !ref.length || busy(ref)) return false;
    if (!ref.playing && (rolling || click || d.playing || i !== master))
      return false;
    return (
      clock == null ||
      compatibleClock(decks, i, clock, effectiveBpm(decks, clock), hz)
    );
  }
  let best:
    (NonNullable<ReturnType<typeof smartSnap>> & { side: Side }) | undefined;
  for (const [n, ref] of decks.entries()) {
    const i = n as Side;
    if (!canLead(i, ref)) continue;
    const pair = smartSnap(
      [points(i), targets],
      ref,
      follower,
      effectiveBpm(decks, i),
      effectiveBpm(decks, side),
      hz,
      click,
      ref.playing ? schedule : undefined,
    );
    if (!pair) continue;
    const cost =
      pair.cost + (ref.fader === 0 ? 16 : 0) + (i === master ? 0 : 0.25);
    if (schedule && best)
      schedule.crossing(cost, best.cost, schedule.rate, bestRate);
    if (!best || cost < best.cost) {
      best = { ...pair, side: i, cost };
      bestRate = schedule?.rate ?? 0;
    }
  }
  return best;
}

// The button, controller and guide all pair the same upcoming cues. A mouse
// seek has a different origin and tolerance and deliberately skips this rule.
export function buttonSnap(
  decks: Deck[],
  master: Side | null | undefined,
  side: Side,
  points: (i: Side) => Point[],
  hz: number,
  schedule?: SnapSchedule,
) {
  if (snapLeader(decks, master, side) == null) return;
  const future = (i: Side) => {
    const d = decks[i],
      from = i === side ? snapOrigin(d) : d.pos;
    return points(i).filter((p) => p.at > from + 1);
  };
  const lists: Point[][] = [];
  const match = snapAcrossDecks(
    decks,
    master,
    side,
    (i) => (lists[i] ??= future(i)),
    hz,
    undefined,
    schedule,
  );
  if (!match) return;
  return { ...match, at: lists[match.side][match.index[0]].at };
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
  estimated?: boolean;
};

function phrasePoints(song: Song | undefined, add: (p: Point) => void) {
  for (const p of song?.phrases ?? []) {
    if (p.kind === "drop" && !isDrop(p)) continue;
    add({
      at: p.at,
      name: p.kind,
      role: p.kind,
      estimated: p.origin === "estimated",
    });
    if (p.kind === "drop" && p.bass_at != null)
      add({ at: p.bass_at, name: "Bass", role: "bass" });
  }
}

function markDelays(points: Map<number, Point>, song: Song, bpm: number) {
  for (const pair of dropPairs(song, bpm)) {
    for (const at of [pair.start, pair.bass]) {
      const p = points.get(Math.round(at));
      if (p) p.delay = pair.beats;
    }
  }
}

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
  if (auto) phrasePoints(song, add);
  const start = d.marks.cue;
  const inherited = song?.mine?.pinned?.includes("cue")
    ? undefined
    : song?.source?.memoryBeats?.get(start);
  add({ at: inherited ?? start, name: "Start cue" });
  for (const cue of cues(song)) {
    if (!cue.memory && !auto) continue;
    add({
      at: cue.at,
      key: cue.key,
      slot: cue.slot ?? undefined,
      label: cue.name?.trim().toLowerCase(),
      name:
        !cue.name && cue.slot == null && cue.end ? "Saved loop" : label(cue),
    });
  }
  if (auto && song) markDelays(points, song, d.marks.bpm);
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

function matchReason(
  marked: boolean,
  delayed: boolean,
  named: boolean,
  role: string | undefined,
  slot: boolean,
  saved: boolean,
) {
  if (marked) return "Marked mix";
  if (delayed) return "Matching delayed drops";
  if (named) return "Matching cue names";
  if (role) return "Matching " + role + " cues";
  if (slot) return "Matching hot cue slots";
  return saved ? "Nearby saved cues" : "Nearby cues";
}

function affinity(a: Point, b: Point, distinct: boolean) {
  const marked = distinct && a.mixes?.some((id) => b.mixes?.includes(id));
  const named = a.label && a.label === b.label;
  const role = a.role && a.role === b.role;
  const delayed = role && a.delay != null && a.delay === b.delay;
  const slot = a.slot != null && a.slot === b.slot;
  const saved = a.key != null && b.key != null;
  const manual = Number(a.key != null) + Number(b.key != null);
  const bonus = cueBonus(a, !!named, !!role, slot, saved, manual);
  const reason = matchReason(
    !!marked,
    !!delayed,
    !!named,
    role ? a.role : undefined,
    slot,
    saved,
  );
  return { marked: !!marked, delayed, manual, bonus, reason };
}

function cueBonus(
  a: Point,
  named: boolean,
  role: boolean,
  slot: boolean,
  saved: boolean,
  manual: number,
) {
  if (named) return 6;
  if (role) return a.role === "phrase" ? 2 : manual ? 5 : 3;
  return slot ? 3 : saved ? 1 : 0;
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
  click?: SnapClick,
  schedule?: SnapSchedule,
) {
  const speedA = masterBpm / master.marks.bpm,
    speedB = followerBpm / follower.marks.bpm;
  if (
    ![speedA, speedB, masterBpm, followerBpm].every(
      (n) => Number.isFinite(n) && n > 0,
    )
  )
    return;
  const beat = (hz * 60) / masterBpm,
    count = 2 ** doubling(followerBpm, masterBpm);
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
    schedule?.cue(a.at - master.pos, speedA, hz);
    for (const [j, b] of lists[1].entries()) {
      if (schedule && !i && follower.playing)
        schedule.cue(b.at - origin, speedB, hz);
      // Keep the cue pair for scoring. Only shift the temporary alignment
      // target by the shortest phase difference, in source track frames.
      let targetAt = b.at;
      if (follower.sync || (master.sync && masterBpm * count === followerBpm)) {
        // In beats of the faster deck, so two drops meet on any of them.
        const step = (Math.min(count, 1) * hz * 60) / follower.marks.bpm;
        const aBeats =
          ((a.at - master.marks.grid) * master.marks.bpm) / (hz * 60);
        const delta =
          (b.at - follower.marks.grid) / step - aBeats * Math.max(count, 1);
        targetAt -= (delta - Math.ceil(delta - 0.5)) * step;
        if (
          (!click?.preview && targetAt < origin) ||
          targetAt >= follower.length
        )
          continue;
        if (follower.playing) schedule?.before((targetAt - origin) / speedB);
      }
      const destination = targetAt - ((a.at - master.pos) * speedB) / speedA;
      if (destination < 0) schedule?.before(-destination / speedB);
      if (destination < 0 || destination >= follower.length) continue;
      // Compare the click to the projected playhead, not to a cue flag.
      if (click) {
        const distance = Math.abs(destination - origin);
        // Share one traversal and the same beat correction with the overview.
        // Dim, distant guides do not expand the click's scoring window.
        if (
          click.preview &&
          b.at > destination &&
          distance < click.preview.radius
        )
          click.preview.add(master, a.at, targetAt, destination);
        if (distance > click.tolerance || targetAt < origin) continue;
      }
      if (b.at <= origin) continue;
      const lead = (secondsA * masterBpm) / 60,
        follow = (b.at - origin) / speedB / beat;
      const { marked, delayed, manual, bonus, reason } = affinity(
        a,
        b,
        master.id !== follower.id,
      );
      // Leave a playing DJ time to confirm. Keep imminent cues available if
      // they are the only workable pair.
      const rush =
        master.playing && Math.min(lead, follow) * beat < hz * rushSeconds
          ? 12
          : 0;
      const cost =
        Math.abs(lead - follow) +
        (lead + follow) * travelCost +
        rush +
        3 *
          (Number(!!a.estimated && !a.key) + Number(!!b.estimated && !b.key)) -
        bonus -
        4.5 * manual -
        (marked ? 4 : 0) -
        (delayed ? 2 : 0);
      const rate = schedule?.candidate(
        follower.playing,
        beat,
        lead,
        follow,
        (destination - origin) / speedB,
        best ? (best.destination - origin) / speedB : undefined,
      );
      if (schedule && best)
        schedule.crossing(cost, best.cost, rate!, schedule.rate);
      const earlier =
        best && bestMarked === marked
          ? preferEntry(destination, best.destination, origin, beat * speedB)
          : undefined;
      if (!best || (earlier ?? cost < best.cost)) {
        bestMarked = marked;
        if (schedule) schedule.rate = rate!;
        best = { targetAt, destination, index: [i, j], reason, cost };
      }
    }
  }
  return best;
}
