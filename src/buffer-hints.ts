import type { Deck, Song } from "./api";
import { isDrop } from "./drop-timing.ts";
import { anatomy } from "./anatomy.ts";
import { preparedPosition } from "./drop-align.ts";
import type { Group } from "./mix-marks";
import { landmarks } from "./smart-snap.ts";
import type { StartChoice } from "./start-choice";

export function predictionFrames(
  deck: Deck,
  song: Song | undefined,
  groups: Group[],
  loaded: string[],
  start: StartChoice["start"],
  hz = 48000,
) {
  const frames = new Set<number>();
  function add(at?: number) {
    if (
      at != null &&
      Number.isFinite(at) &&
      at >= 0 &&
      Math.round(at) < deck.length &&
      frames.size < 8
    )
      frames.add(Math.round(at));
  }
  for (const g of groups) {
    if (!g.some((p) => p.id !== deck.id && loaded.includes(p.id))) continue;
    add(g.find((p) => p.id === deck.id)?.at);
    if (frames.size >= 2) break;
  }
  const rows = anatomy(song, deck, hz);
  const drops = rows.filter(isDrop);
  add(preparedPosition(deck, song, start, hz, rows));
  add(preparedPosition(deck, song, "one", hz, rows));
  add(drops[0]?.at);
  add(0);
  add(deck.marks.cue);
  const cues = landmarks(deck, song, true).filter((p) => p.key != null);
  add(cues.find((p) => p.slot != null)?.at);
  add(drops[1]?.at);
  for (const cue of cues) add(cue.at);
  for (const drop of drops.slice(2)) add(drop.at);
  return [...frames];
}
