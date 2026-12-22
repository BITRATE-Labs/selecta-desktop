import type { Group } from "./mix-marks";
import type { Deck, Song, Side, Board } from "./api";
import { landmarks, smartSnap } from "./smart-snap.ts";
export function dropLeader(board: Board, side: Side) {
  const master = board.tempo_master;
  if (master != null && master !== side && board.decks[master]?.playing)
    return master;
  const playing = board.decks.flatMap((d, i) =>
    i !== side && d.playing && d.length ? [i as Side] : [],
  );
  return playing.length === 1 ? playing[0] : undefined;
}
function busy(d: Deck) {
  return (
    d.holding ||
    d.loop_out > d.loop_in ||
    d.jog?.touch ||
    d.jog?.frames ||
    d.jog?.reverse ||
    d.has_grid === false
  );
}
export function planDrop(
  a: Deck,
  b: Deck,
  source: Song | undefined,
  incoming: Song | undefined,
  tempo: number,
  hz: number,
  groups: Group[] = [],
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
  const beat = (60 * hz) / a.marks.bpm;
  const marks = landmarks(a, source, true);
  const target = landmarks(b, incoming, true).find(
    (p) => p.role === "drop" && p.at > 0,
  );

  // A new load can rewind from a saved start cue. Score only the first drop,
  // using the same beat-phase correction as Smart Snap.
  const follower = { ...b, sync: true, pos: 0 };
  const match = (at: number, phrase: boolean, cue = target) => {
    if (!cue || cue.at >= b.length) return;
    if (at >= a.length || at - a.pos < 4 * beat) return;
    const pair = smartSnap(
      [[{ at, name: "Drop", role: "drop" }], [cue]],
      a,
      follower,
      tempo,
      tempo,
      hz,
    );
    if (!pair) return;
    return {
      at,
      targetAt: pair.targetAt,
      destination: pair.destination,
      phrase,
    };
  };
  // Pair only points captured in the same mix. Duplicate copies of a song
  // within a group have no unique source and destination.
  if (a.id !== b.id) {
    let saved: ReturnType<typeof match>;
    for (const group of groups) {
      const from = group.filter((p) => p.id === a.id);
      const to = group.filter((p) => p.id === b.id);
      if (
        from.length !== 1 ||
        to.length !== 1 ||
        (saved && saved.at <= from[0].at)
      )
        continue;
      const result = match(from[0].at, false, {
        at: to[0].at,
        name: "Mix",
        role: "drop",
      });
      if (result) saved = result;
    }
    if (saved) return saved;
  }
  if (!target) return;
  const drops = marks.filter((p) => p.role === "drop");
  const upcoming = drops.find((p) => p.at - a.pos >= 4 * beat);
  const recent = drops.filter((p) => p.at <= a.pos + 4 * beat).at(-1);
  if (recent) {
    const expected = recent.at + 64 * beat;
    const change = marks.find(
      (p) => p.role === "change" && Math.abs(p.at - expected) <= 4 * beat,
    );
    const at = change?.at ?? expected;
    if (
      (!upcoming || upcoming.at > at + 4 * beat) &&
      !marks.some(
        (p) =>
          p.at > recent.at &&
          p.at <= at &&
          ["break", "outro", "intro"].includes(p.role ?? ""),
      )
    ) {
      const result = match(at, true);
      if (result) return result;
    }
  }
  if (upcoming) return match(upcoming.at, false);
}
