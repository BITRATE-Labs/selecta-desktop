import { useState } from "react";
import type { Song } from "./api";
import type { Badge, DropMatch } from "./discovery";

/** What the DJ chose to rank: a playlist or a deck, and the filters. */
export type Question = readonly unknown[];
export const sameQuestion = (a: Question, b: Question) =>
  a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

/** The ranking input as it was when the DJ asked. The library goes on changing
 * under a list somebody reads. Only another question is ranked again, or one
 * the caller asks again because nothing was found. */
export function useHeld<T extends { question: Question }>(asked?: T) {
  const [held, hold] = useState(asked);
  const current =
    asked && held && sameQuestion(asked.question, held.question) ? held : asked;
  if (current !== held) hold(current);
  return [current, () => current !== asked && hold(asked)] as const;
}

type Ranked = {
  rows: Song[];
  reasons?: ReadonlyMap<string, string>;
  badges?: ReadonlyMap<string, Badge>;
  dropMatches?: ReadonlyMap<string, DropMatch>;
};

/** The same order with the tracks as they are now. A track that left, as for
 * the playlist or a deck, is only named, so the others can keep their place
 * and it can return to its own. */
export function follow<T extends Ranked>(
  ranked: T,
  pool: readonly Song[],
  recording: (id: string) => string,
  gone: (song: Song) => boolean,
) {
  const byId = new Map(pool.map((s) => [s.id, s]));
  const copies = new Map(pool.map((s) => [s.recordingId ?? s.id, s]));
  const left = new Set<string>();
  const seen = new Set<string>();
  const renamed: [string, string][] = [];
  const rows = ranked.rows.flatMap((old) => {
    const song = byId.get(old.id) ?? copies.get(recording(old.id)) ?? old;
    // Two rows can turn out to be one recording.
    if (seen.has(song.id)) return [];
    seen.add(song.id);
    if (song.id !== old.id) renamed.push([old.id, song.id]);
    if ((song === old && !byId.has(old.id)) || song.unavailable || gone(song))
      left.add(song.id);
    return song;
  });
  function rename<V>(details?: ReadonlyMap<string, V>) {
    if (!details || !renamed.length) return details;
    const result = new Map(details);
    for (const [from, to] of renamed)
      if (details.has(from)) result.set(to, details.get(from)!);
    return result;
  }
  return {
    ...ranked,
    rows,
    left,
    reasons: rename(ranked.reasons),
    badges: rename(ranked.badges),
    dropMatches: rename(ranked.dropMatches),
  };
}

export const isEmpty = ({ rows, left }: { rows: Song[]; left: Set<string> }) =>
  rows.length === left.size;
export const staying = (rows: Song[], left?: ReadonlySet<string>) =>
  left?.size ? rows.filter((s) => !left.has(s.id)) : rows;
