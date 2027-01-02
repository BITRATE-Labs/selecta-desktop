import { type Song, type Side, type Snapshot, bpm, letter } from "../api";
import { beatsText } from "../music";

import type { Deck } from "../api";

function untilDrop(s: Snapshot, songs: (Song | undefined)[], side: Side) {
  const b = s.view.board;
  const deck = b.decks[side],
    song = songs[side];
  if (song?.phrases === undefined)
    return deck.marks.drop > 0 ? s.drop?.[side] : null;
  const at = song.primary_drop;
  if (at == null || jogging(deck)) return null;
  const loop = deck.loop_out > deck.loop_in;
  if (loop && at >= deck.loop_out) return null;
  const distance =
    at -
    deck.pos +
    (loop && at < deck.pos && at >= deck.loop_in
      ? deck.loop_out - deck.loop_in
      : 0);
  return (distance * deck.marks.bpm) / bpm(b, side);
}

function jogging(deck: Deck) {
  return deck.jog?.frames || deck.jog?.touch || deck.jog?.reverse;
}

function startCue(
  wait: number | null,
  both: boolean,
  follow: Side,
  q: (side: Side) => boolean,
) {
  if (wait == null) return "Check marks or loop";
  if (both)
    return Math.abs(wait) < 0.05 ? "Drops aligned" : beatsText(wait) + " apart";
  // Quantize brings a press within half a beat to the right place.
  if (Math.abs(wait) < (q(follow) ? 0.125 : 0.05))
    return "Start " + letter(follow) + " now";
  return letter(follow) + (wait > 0 ? " in " : " late by ") + beatsText(wait);
}

export function dropTiming(
  s: Snapshot,
  songs: (Song | undefined)[],
  pair: [Side, Side],
  live: boolean,
  q: (side: Side) => boolean,
) {
  const b = s.view.board,
    room = s.room;
  const [x, y] = pair;
  const both = b.decks[x].playing && b.decks[y].playing;
  const leader = b.decks[y].playing && !b.decks[x].playing ? y : x;
  const follow = leader === x ? y : x;
  const ahead =
    live && room && !both && b.decks[leader].playing
      ? room.lead_ms + (room.role === "friend" ? room.rtt_ms * 0.5 : 0)
      : 0;
  const w = untilDrop(s, songs, leader),
    z = untilDrop(s, songs, follow);
  const wait =
    w != null && z != null && !b.decks[leader].no_tempo
      ? (w - z - 48 * ahead) / ((4 * 48000 * 60) / bpm(b, leader))
      : null;
  const bothLoaded = !!b.decks[x].length && !!b.decks[y].length;
  return { bothLoaded, prompt: startCue(wait, both, follow, q) };
}
