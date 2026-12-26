// A recording or another DJ can use more decks than the local layout shows.
export function laneCount(visible: number, used: number[]) {
  const highest = used.reduce(
    (count, side) => Math.max(count, side + 1),
    visible,
  );
  return Math.ceil(highest / 2) * 2;
}

export function fxDestination(target: number, deckCount: number) {
  return (
    ["Master", "Sampler", "Mic"][target - deckCount] ?? "Deck " + (target + 1)
  );
}
