import type { Song } from "./api";

type Credit = Pick<Song, "title" | "artist">;
// Keep derived credits on the view. They follow UI copies, but aren't part of
// the file's identity, saved tags, sync or room JSON.
const display = Symbol("display credit");
const edited = Symbol("manual credit");
type View = Credit & { [display]?: Credit; [edited]?: true };
export function manualCredit<T extends Credit>(song: T): T {
  return { ...song, [edited]: true, [display]: undefined };
}
export function withCredit<T extends Credit>(
  song: T,
  title?: string,
  artist?: string,
): T {
  if ((song as View)[edited] || (!title && !artist)) return song;
  return {
    ...song,
    [display]: { title: title ?? song.title, artist: artist ?? song.artist },
  };
}
export function creditOf<T extends Credit>(song: T): Credit {
  return (song as View)[display] ?? song;
}
const cache = new WeakMap<Credit, Credit>();
export function displayed<T extends Credit>(song: T): T {
  const credit = creditOf(song);
  if (credit === song) return song;
  let result = cache.get(song);
  if (!result) cache.set(song, (result = { ...song, ...credit }));
  return result as T;
}
