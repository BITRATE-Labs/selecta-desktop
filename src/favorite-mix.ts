import { capture, type Group } from "./mix-marks.ts";
import type { Deck, Song } from "./api";

// Older versions keep a mix as a plain list of points and carry unknown
// fields along. So every point has the star, not a wrapper around them.
export const isFavorite = (mix: Group) => mix.some((p) => p.favorite);

/** Everything that was marked. Only the star may change later. */
export const mixId = (mix: Group) =>
  JSON.stringify(mix, (key, value) => (key === "favorite" ? undefined : value));

const star = (mix: Group, on: boolean): Group =>
  mix.map((p) => ({ ...p, favorite: on || undefined }));

/** Undefined when the mark is gone. */
export function withFavorite(groups: Group[], mix: Group, on: boolean) {
  const id = mixId(mix);
  const i = groups.findIndex((g) => mixId(g) === id);
  return i < 0 ? undefined : groups.with(i, star(groups[i], on));
}

/** The decks, tracks and cues another press would mark. */
export const markPoints = (decks: Deck[], songs: (Song | undefined)[]) =>
  JSON.stringify(
    decks.map((d, i) => capture([d], [songs[i]]).map((p) => [p.id, p.at])),
  );

/** Mark mix turns into Favorite mix for the mix it just marked. "held" is on
 * for the first seconds after a press, wherever the playheads are. */
export type Offer = { mix: Group; points: string; held: boolean };
export const offerHold = 3000;
export const offerStands = (o: Offer, points: string) =>
  o.held || (!isFavorite(o.mix) && o.points === points);

/** The same offer after the saved marks changed. */
export function followOffer(o: Offer | undefined, groups: Group[]) {
  const id = o && mixId(o.mix);
  const mix = groups.find((g) => mixId(g) === id);
  return o && mix && { ...o, mix };
}
