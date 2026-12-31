import { isDrop } from "./drop-timing.ts";
import { anatomy, phraseStart, sectionAt, sections } from "./anatomy.ts";
import type { Group } from "./mix-marks";
import type { Deck, Song, Side, Board, PhraseMarker } from "./api";
import { phraseBeats } from "./call-positions.ts";
import {
  busy,
  compatibleClock,
  doubling,
  effectiveBpm,
  landmarks,
  smartSnap,
} from "./smart-snap.ts";

import { heard, leadingDecks, onMaster } from "./silence-rule.ts";
import type { StartChoice } from "./start-choice.ts";

type Start = StartChoice["start"];
// Beats of music a load needs before it can start in time.
const least = 1;
export function loadStart(
  board: Board,
  side: Side,
  choice: StartChoice,
  firstAtZero = true,
): Start {
  return firstAtZero && !board.decks.some((d, i) => i !== side && d.playing)
    ? "beginning"
    : choice.start;
}
export function dropLeader(board: Board, side: Side) {
  const master = board.tempo_master;
  if (master != null && master !== side && board.decks[master]?.playing)
    return master;
  const free = (d: Deck, i: number) =>
    i !== side && d.playing && d.length > 0 && !d.sync && !busy(d);
  const found = leadingDecks(board, side).findIndex(free);
  return found < 0 ? undefined : (found as Side);
}

function primaryDrop(song: Song | undefined, rows: PhraseMarker[]) {
  const selected = song?.primary_drop;
  return rows.find((p) => isDrop(p) && p.at === selected) ?? rows.find(isDrop);
}

// A drop right at the start has no music before it to come in on. The next
// one does.
function usableDrop(
  song: Song | undefined,
  rows: PhraseMarker[],
  step: number,
) {
  const first = primaryDrop(song, rows);
  const early = (p: PhraseMarker) => p.at < 2 * least * step;
  return first && early(first)
    ? rows.find((p) => isDrop(p) && !early(p))
    : first;
}

export function preparedPosition(
  d: Deck,
  song: Song | undefined,
  start: Start,
  hz: number,
  rows = anatomy(song, d, hz),
) {
  if (start === "cue") return d.marks.cue;
  if (start === "beginning") return 0;
  if (start === "memory")
    return landmarks(d, song, false).find((p) => p.key != null)?.at;
  const drop = primaryDrop(song, rows);
  if (!drop) return;
  if (start === "drop") return drop.at;
  return (
    phraseStart(
      rows,
      drop.at,
      start === "two" ? 2 : 1,
      (60 * hz) / d.marks.bpm,
    ) ?? 0
  );
}

type Match = {
  at: number;
  targetAt: number;
  destination: number;
  saved: boolean;
  cost: number;
};
// The leader and follower may count the same beat at different tempos.
// Every proposed pair goes through the same timing and bounds checks.
function searchMatches(
  a: Deck,
  b: Deck,
  tempo: number,
  incomingTempo: number,
  hz: number,
) {
  // One beat of the playing track, in frames of each.
  const beat = (60 * hz) / a.marks.bpm,
    step = (60 * hz * incomingTempo) / tempo / b.marks.bpm;
  const follower = { ...b, sync: true, pos: 0 };
  const ahead = (at: number) => (at - a.pos) / beat;
  let best: Match | undefined;
  function consider(at: number, target: number, cost: number, saved = false) {
    if (
      (best && cost >= best.cost) ||
      ahead(at) < least ||
      at >= a.length ||
      target <= 0 ||
      target >= b.length
    )
      return;
    const point = (at: number) => ({ at, name: "Drop", role: "drop" });
    const pair = smartSnap(
      [[point(at)], [point(target)]],
      a,
      follower,
      tempo,
      incomingTempo,
      hz,
    );
    // A fresh load may be parked on or after the drop. Smart Snap already
    // checked that the projected start fits in the track.
    if (pair)
      best = {
        at,
        targetAt: pair.targetAt,
        destination: pair.destination,
        saved,
        cost,
      };
  }
  return {
    a,
    b,
    ahead,
    beat,
    step,
    consider,
    get best() {
      return best;
    },
  };
}
type Search = ReturnType<typeof searchMatches>;

function savedMatches({ a, b, consider, ahead }: Search, groups: Group[]) {
  if (a.id !== b.id)
    for (const group of groups) {
      const from = group.filter((p) => p.id === a.id),
        to = group.filter((p) => p.id === b.id);
      if (from.length === 1 && to.length === 1)
        consider(from[0].at, to[0].at, ahead(from[0].at), true);
    }
}

function namedCues(
  { a, b, consider, ahead, step }: Search,
  source?: Song,
  incoming?: Song,
) {
  const incomingCues = landmarks(b, incoming, true).filter(
    (p) => p.key && p.label,
  );
  for (const from of landmarks(a, source, true)) {
    if (!from.key || !from.label) continue;
    for (const to of incomingCues)
      if (from.label === to.label)
        consider(
          from.at,
          to.at,
          300 + Math.abs(Math.min(64, to.at / step) - ahead(from.at)),
        );
  }
}

function timeline(
  { a, beat, ahead }: Search,
  source: Song | undefined,
  hz: number,
) {
  const marks = anatomy(source, a, hz);
  const parts = sections(marks, a.length, beat);
  const here = sectionAt(parts, a.pos + least * beat);
  const coming = marks.find((p) => isDrop(p) && ahead(p.at) >= least);
  return { here, coming, parts, marks };
}
type Timeline = ReturnType<typeof timeline>;

// First come, first served: the coming drop, or the next phrase of the
// running one. Then a half line, then where the running drop ends.
function nearbyDrop(
  { consider, ahead }: Search,
  { here, coming }: Timeline,
  target: PhraseMarker,
) {
  if (coming && ahead(coming.at) <= 64 + least)
    consider(coming.at, target.at, ahead(coming.at));
  if (here?.name === "Drop") {
    for (const { at, half } of here.lines)
      consider(at, target.at, ahead(at) + (half ? 100 : 0));
    consider(here.end, target.at, 200 + ahead(here.end));
  }
}

// One phrase or less before the other drop: both together is better, even
// when that takes longer.
function together(
  search: Search,
  { marks, parts }: Timeline,
  target: PhraseMarker,
) {
  const { best, consider, beat } = search;
  if (!best) return;
  const at = best.at;
  const drop =
    sectionAt(parts, at)?.name !== "Drop" &&
    marks.find((p) => isDrop(p) && p.at > at);
  if (drop && (drop.at - at) / beat <= 68)
    consider(drop.at, target.at, best.cost - 1);
  return search.best;
}

// No drop in reach: phrase on phrase, near the preferred run-up. Lines in a
// break that has not started yet do not count.
function phraseMatches(
  { a, consider, ahead, beat, step }: Search,
  { parts, coming }: Timeline,
  target: PhraseMarker,
  start: Start,
  position?: number,
) {
  const preferred = Math.max(0, (target.at - (position ?? 0)) / step);
  const lines = parts.flatMap((s) =>
    s.start > a.pos + least * beat && ["Break", "Outro"].includes(s.name)
      ? []
      : s.lines.filter((l) => !l.half && ahead(l.at) >= least),
  );
  for (const { at } of lines) {
    if (ahead(at) > preferred + 33 && (start === "one" || start === "two"))
      break;
    const drop = start === "drop" || at === coming?.at;
    consider(
      at,
      target.at,
      300 + Math.abs(preferred - ahead(at)) + (drop ? 0 : 40),
    );
  }
}

// Short edits can run out of intro before the next full phrase.
// Count back from that boundary, half a phrase before four bars, keeping at
// least four bars of music available on the incoming track. Never guess a
// drop from an unnamed cue.
function shortIntro(
  { a, ahead, step, beat, consider }: Search,
  { here }: Timeline,
  target: PhraseMarker,
) {
  const next =
    here?.lines.find((l) => !l.half && ahead(l.at) >= least)?.at ?? here?.end;
  if (
    next &&
    next < a.length &&
    target.at >= 16 * step &&
    target.at < ahead(next) * step
  )
    for (const [cost, beats] of [32, 16, 48].entries())
      consider(next - beats * beat, target.at, 500 + cost);
}

function canAlign(
  a: Deck,
  b: Deck,
  source: Song | undefined,
  incoming: Song | undefined,
  tempo: number,
) {
  return (
    a.playing &&
    !b.playing &&
    !busy(a) &&
    !busy(b) &&
    source?.has_grid !== false &&
    incoming?.has_grid !== false &&
    tempo > 0 &&
    a.marks.bpm > 0 &&
    b.marks.bpm > 0
  );
}

function bestMatch(
  a: Deck,
  b: Deck,
  source: Song | undefined,
  incoming: Song | undefined,
  tempo: number,
  incomingTempo: number,
  hz: number,
  groups: Group[],
  start: Start,
  rows: PhraseMarker[],
  leadIn = false,
) {
  if (!canAlign(a, b, source, incoming, tempo)) return;
  const search = searchMatches(a, b, tempo, incomingTempo, hz);
  savedMatches(search, groups);
  if (search.best) return search.best;
  const target = usableDrop(incoming, rows, search.step);
  if (!target) {
    namedCues(search, source, incoming);
    return search.best;
  }
  const running = timeline(search, source, hz);
  if (leadIn) {
    // Count the incoming track's own phrase, including any short build-up.
    // A file that starts too late can still line up at its drop below.
    const build = phraseStart(rows, target.at, 1, (60 * hz) / b.marks.bpm);
    const next = running.parts
      .flatMap((s) => s.lines)
      .find((l) => !l.half && search.ahead(l.at) >= least);
    if (build != null && next) {
      search.consider(next.at, build, search.ahead(next.at));
      if (search.best) return search.best;
    }
  }
  nearbyDrop(search, running, target);
  if (!search.best) {
    const position = preparedPosition(b, incoming, start, hz, rows);
    phraseMatches(search, running, target, start, position);
    if (!search.best) shortIntro(search, running, target);
  }
  return together(search, running, target);
}

export function planDrop(
  a: Deck,
  b: Deck,
  source: Song | undefined,
  incoming: Song | undefined,
  tempo: number,
  hz: number,
  groups: Group[] = [],
  start: Start = "one",
) {
  return bestMatch(
    a,
    b,
    source,
    incoming,
    tempo,
    tempo * 2 ** doubling(b.marks.bpm, tempo),
    hz,
    groups,
    start,
    anatomy(incoming, b, hz),
  );
}

function preferredMatch(best: Match | undefined, match: Match, cost: number) {
  if (!best) return true;
  return match.saved !== best.saved ? match.saved : cost < best.cost;
}

function followTempo(decks: Deck[], side: Side, leader: Side, tempo: number) {
  const b = decks[side];
  return b.sync && b.leader === leader
    ? effectiveBpm(decks, side)
    : tempo * 2 ** doubling(b.marks.bpm, tempo);
}

// Sync follows the tempo source. A different deck can supply the musical
// reference only when its beat clock agrees with that source.
export function choosePhrase(
  decks: Deck[],
  songs: (Song | undefined)[],
  side: Side,
  leader: Side,
  tempo: number,
  hz: number,
  groups: Group[],
  start: Start,
  eligible: (i: Side) => boolean = () => true,
  leadIn = false,
) {
  const b = decks[side];
  const rows = anatomy(songs[side], b, hz);
  const mine = followTempo(decks, side, leader, tempo);
  let best: (Match & { side: Side }) | undefined;
  for (const [n, d] of decks.entries()) {
    const i = n as Side;
    if (side === i || !d.playing || !eligible(i)) continue;
    if (!compatibleClock(decks, i, leader, tempo, hz)) continue;
    const match = bestMatch(
      d,
      b,
      songs[i],
      songs[side],
      effectiveBpm(decks, i),
      mine,
      hz,
      groups,
      start,
      rows,
      leadIn,
    );
    if (!match) continue;
    const cost = match.cost + (i === leader ? 0 : 0.25);
    if (preferredMatch(best, match, cost)) best = { ...match, cost, side: i };
  }
  return best;
}

/** No line fits yet, because the drop comes too soon after the start. Says in
 * how many seconds, up to a phrase, a line of a playing track is close enough. */
export function nextPhrase(
  ...[
    decks,
    songs,
    side,
    leader,
    tempo,
    hz,
    groups,
    start,
    ok,
    leadIn,
  ]: Parameters<typeof choosePhrase>
) {
  const b = decks[side];
  const mine = followTempo(decks, side, leader, tempo);
  const step = (60 * hz * mine) / tempo / b.marks.bpm;
  const target = usableDrop(songs[side], anatomy(songs[side], b, hz), step);
  if (!target) return;
  const speed = (i: number) =>
    (hz * effectiveBpm(decks, i as Side)) / decks[i].marks.bpm;
  const run = (target.at * b.marks.bpm) / mine / hz;
  const waits = decks.flatMap((d, i) =>
    i === side || !d.playing || (ok && !ok(i as Side))
      ? []
      : sections(anatomy(songs[i], d, hz), d.length, (60 * hz) / d.marks.bpm)
          .flatMap((s) => s.lines)
          .filter((l) => !l.half)
          .map((l) => (l.at - d.pos) / speed(i) - run + 0.01)
          .filter((wait) => wait > 0 && wait * tempo < 60 * phraseBeats),
  );
  return waits
    .sort((x, y) => x - y)
    .find((wait) => {
      const later = decks.map((d, i) =>
        i !== side && d.playing ? { ...d, pos: d.pos + wait * speed(i) } : d,
      );
      return choosePhrase(
        later,
        songs,
        side,
        leader,
        tempo,
        hz,
        groups,
        start,
        ok,
        leadIn,
      );
    });
}

type Ending = { side: Side; left: number };

/** The last deck people hear, once less than a phrase of it is left. `left` is
 * in seconds. A loop or a line input goes on. */
export function ending(
  board: Board,
  side: Side,
  hz: number,
  line: (i: Side) => boolean = () => false,
): Ending | undefined {
  let last: Ending | undefined;
  for (const [n, d] of board.decks.entries()) {
    const i = n as Side;
    if (i === side) continue;
    if (line(i) && heard(board, d, true)) return;
    if (!onMaster(board, i, line)) continue;
    if (d.loop_out > d.loop_in) return;
    const tempo = effectiveBpm(board.decks, i);
    const left = ((d.length - d.pos) * d.marks.bpm) / tempo / hz;
    if (!last || left > last.left) last = { side: i, left };
  }
  if (!last) return;
  const beats = (last.left * effectiveBpm(board.decks, last.side)) / 60;
  return beats < phraseBeats ? last : undefined;
}

// No phrase line is left before the music stops. Bring the first bar from the
// usual start in on the next bar line, or on the next beat after the last bar.
export function lastEntry(
  decks: Deck[],
  songs: (Song | undefined)[],
  side: Side,
  leader: Side,
  last: Side,
  tempo: number,
  hz: number,
  start: Start,
) {
  const a = decks[last],
    b = decks[side];
  const own = effectiveBpm(decks, last);
  if (
    !compatibleClock(decks, last, leader, tempo, hz) ||
    !canAlign(a, b, songs[last], songs[side], own)
  )
    return;
  const search = searchMatches(
    a,
    b,
    own,
    followTempo(decks, side, leader, tempo),
    hz,
  );
  const { beat, step, ahead } = search;
  const from = preparedPosition(b, songs[side], start, hz) ?? b.pos;
  const bar = (4 * 60 * hz) / b.marks.bpm;
  for (const line of [4 * beat, beat]) {
    const soonest = a.pos + (least + 0.01) * beat - a.marks.grid;
    const at = a.marks.grid + (Math.floor(soonest / line) + 1) * line;
    // It starts right away, so the beats up to that line have to exist.
    const first = Math.max(from, ahead(at) * step) - b.marks.grid;
    search.consider(at, b.marks.grid + Math.ceil(first / bar - 1e-6) * bar, 0);
    if (search.best) return { ...search.best, side: last };
  }
}

// Why a load stays paused, in a few words.
export function noMatch(
  a: Deck,
  b: Deck,
  song: Song | undefined,
  last?: Ending,
) {
  if ([a, b, song].some((x) => x?.has_grid === false)) return "No beat grid";
  if (last)
    return `Deck ${last.side + 1} ends in ${Math.max(1, Math.round(last.left))} s`;
  if (song?.phrases?.some(isDrop) === false) return "No drop marked";
  if (a.loop_out > a.loop_in) return "The playing track is in a loop";
  return "No matching phrase in range";
}
