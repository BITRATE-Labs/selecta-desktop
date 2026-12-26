import type { Deck, Loading, Role } from "./api";

export function overviewBuffer(
  deck: Pick<Deck, "id" | "length">,
  transfer?: Loading | null,
  role?: Role,
) {
  if (!transfer || transfer.id !== deck.id || !(deck.length > 0)) return;
  const ranges: [number, number][] = [];
  for (const [start, end] of transfer.available_ranges ?? [
    transfer.available,
  ]) {
    const from = Math.max(0, start);
    const until = Math.min(deck.length, end);
    if (from < until) ranges.push([from, until]);
  }
  const seek = transfer.pending_seek;
  // Other DJs can see the impending jump. Once it expires, only the DJ
  // who requested it needs a reminder and a way to retry it.
  const ghost =
    seek &&
    (seek.automatic || seek.who === role) &&
    seek.at >= 0 &&
    seek.at < deck.length
      ? seek
      : undefined;
  const retry = ghost && !ghost.automatic ? ghost.at : undefined;
  return { ranges, ghost, retry };
}
