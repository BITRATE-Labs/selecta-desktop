import type { Side } from "./api";

export function deckOrder(sides: Side[], mirror: boolean, flipRows: boolean) {
  const rows = sides
    .filter((_, i) => i % 2 === 0)
    .map((_, i) => sides.slice(2 * i, 2 * i + 2));
  if (flipRows) rows.reverse();
  return rows.flatMap((row) => (mirror ? row.reverse() : row));
}

export function mixerOrder(
  sides: Side[],
  mirror: boolean,
  alphabetical: boolean,
) {
  if (alphabetical) return sides;
  const order = [
    ...sides.filter((i) => i % 2 === 0).reverse(),
    ...sides.filter((i) => i % 2 !== 0),
  ];
  return mirror ? order.reverse() : order;
}

export function deckPairs(sides: Side[]) {
  const neighbors: [Side, Side][] = [],
    others: [Side, Side][] = [];
  for (const a of sides)
    for (const b of sides)
      if (a < b) ((a ^ 1) === b ? neighbors : others).push([a, b]);
  return [...neighbors, ...others];
}
