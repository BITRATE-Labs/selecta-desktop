import { isDrop } from "./drop-timing.ts";
import { anatomy, phraseStart } from "./anatomy.ts";
import type { Group } from "./mix-marks";
import type { Deck, Song, Side, Board, PhraseMarker } from "./api";
import {
  busy,
  compatibleClock,
  landmarks,
  preferEntry,
  smartSnap,
} from "./smart-snap.ts";

import type { StartChoice } from "./start-choice.ts";

type Start = StartChoice["start"];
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
  const playing = board.decks.flatMap((d, i) =>
    i !== side && d.playing && d.length && !d.sync && !busy(d)
      ? [i as Side]
      : [],
  );
  return playing.find((i) => board.decks[i].fader !== 0) ?? playing[0];
}

function primaryDrop(song: Song | undefined, rows: PhraseMarker[]) {
  const selected = song?.primary_drop;
  return rows.find((p) => isDrop(p) && p.at === selected) ?? rows.find(isDrop);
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
  phrase: boolean;
  saved: boolean;
  cost: number;
};
function bestMatch(
  a: Deck,
  b: Deck,
  source: Song | undefined,
  incoming: Song | undefined,
  tempo: number,
  hz: number,
  groups: Group[],
  start: Start,
  rows: PhraseMarker[],
) {
  if (
    !a.playing ||
    b.playing ||
    busy(a) ||
    busy(b) ||
    source?.has_grid === false ||
    incoming?.has_grid === false ||
    !(tempo > 0 && a.marks.bpm > 0 && b.marks.bpm > 0) ||
    Math.abs(tempo / b.marks.bpm - 1) * 100 > b.range + 1e-7
  )
    return;
  const beat = (60 * hz) / a.marks.bpm,
    step = (60 * hz) / b.marks.bpm;
  const follower = { ...b, sync: true, pos: 0 };
  let best: Match | undefined;
  function consider(
    at: number,
    target: number,
    kind: "saved" | "drop" | "second" | "phrase",
    preferred: number,
    estimated = false,
  ) {
    const ahead = (at - a.pos) / beat;
    if (ahead < 4 || at >= a.length || target <= 0 || target >= b.length)
      return;
    const point = (at: number) => ({ at, name: "Drop", role: "drop" });
    const pair = smartSnap(
      [[point(at)], [point(target)]],
      a,
      follower,
      tempo,
      tempo,
      hz,
    );
    // A fresh load may be parked on or after the drop. Smart Snap already
    // checked that the projected start fits in the track.
    if (!pair) return;
    const saved = kind === "saved";
    // A full build is worth waiting for. Prefer a real drop on close calls,
    // then its next phrase, then an ordinary section boundary.
    const cost = saved
      ? ahead
      : Math.abs(preferred - ahead) +
        (estimated ? 2 : 0) +
        (start === "drop" || kind === "drop" ? 0 : kind === "second" ? 12 : 40);
    const earlier =
      best && !saved
        ? preferEntry(
            pair.destination,
            best.destination,
            target - preferred * step,
            step,
          )
        : undefined;
    if (!best || (earlier ?? cost < best.cost))
      best = {
        at,
        targetAt: pair.targetAt,
        destination: pair.destination,
        phrase: kind === "second" || kind === "phrase",
        saved,
        cost,
      };
  }
  if (a.id !== b.id)
    for (const group of groups) {
      const from = group.filter((p) => p.id === a.id),
        to = group.filter((p) => p.id === b.id);
      if (from.length === 1 && to.length === 1)
        consider(from[0].at, to[0].at, "saved", 0);
    }
  if (best) return best;
  const target = primaryDrop(incoming, rows);
  if (!target) {
    const incomingCues = landmarks(b, incoming, true).filter(
      (p) => p.key && p.label,
    );
    for (const from of landmarks(a, source, true)) {
      if (!from.key || !from.label) continue;
      for (const to of incomingCues)
        if (from.label === to.label)
          consider(from.at, to.at, "phrase", Math.min(64, to.at / step));
    }
    return best;
  }
  const position = preparedPosition(b, incoming, start, hz, rows);
  const preferred = Math.max(0, (target.at - (position ?? 0)) / step);
  const marks = anatomy(source, a, hz);
  for (const [i, p] of marks.entries()) {
    if (!isDrop(p) && p.kind !== "phrase") continue;
    const second = marks[i - 1]?.kind === "drop";
    if (
      p.kind === "phrase" &&
      p.origin === "estimated" &&
      ["break", "outro"].includes(marks[i - 1]?.kind)
    )
      continue;
    if (
      (p.at - a.pos) / beat > preferred + 33 &&
      (start === "one" || start === "two")
    )
      continue;
    consider(
      p.at,
      target.at,
      p.kind === "drop" ? "drop" : second ? "second" : "phrase",
      preferred,
      p.origin === "estimated",
    );
  }
  // Short edits can run out of intro before the next full phrase.
  // Count back from that boundary, keeping at least four bars of music
  // available on the incoming track. Never guess a drop from an unnamed cue.
  if (!best && target.at >= 16 * step) {
    const index = marks.findIndex((p) => p.at > a.pos);
    const next = marks[index];
    if (
      next &&
      (isDrop(next) ||
        (next.kind === "phrase" &&
          !(
            next.origin === "estimated" &&
            ["break", "outro"].includes(marks[index - 1]?.kind)
          )))
    ) {
      for (
        let at = next.at - 16 * beat;
        at >= a.pos + 4 * beat;
        at -= 16 * beat
      )
        consider(at, target.at, "phrase", preferred);
    }
  }
  return best;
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
    hz,
    groups,
    start,
    anatomy(incoming, b, hz),
  );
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
) {
  const b = decks[side];
  const rows = anatomy(songs[side], b, hz);
  const origin = preparedPosition(b, songs[side], start, hz, rows) ?? 0;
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
      tempo,
      hz,
      groups,
      start,
      rows,
    );
    if (!match) continue;
    const cost =
      match.cost + (d.fader === 0 ? 16 : 0) + (i === leader ? 0 : 0.25);
    const earlier =
      best && !match.saved && !best.saved
        ? preferEntry(
            match.destination,
            best.destination,
            origin,
            (60 * hz) / b.marks.bpm,
          )
        : undefined;
    if (
      !best ||
      (match.saved !== best.saved ? match.saved : (earlier ?? cost < best.cost))
    )
      best = { ...match, cost, side: i };
  }
  return best;
}
