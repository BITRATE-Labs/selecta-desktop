import type { Side } from "./api";

export const deckCounts = [2, 4, 6, 8] as const;

// A controller, another DJ or a replay can load a deck outside the local layout.
export function visibleDeckCount(requested: number, active: boolean[]) {
  const wanted = deckCounts.find((n) => n === requested) ?? 4;
  const occupied = 2 * Math.ceil((active.lastIndexOf(true) + 1) / 2);
  return Math.min(active.length, Math.max(wanted, occupied));
}

export function shortcutSide(
  key: string,
  shift: boolean,
  upper: boolean,
): Side {
  const right = ["l", "k", "j", "o", "u", "i", "b", "n", "m", "]"].includes(
    key,
  );
  return ((upper ? 4 : 0) + (shift ? 2 : 0) + Number(right)) as Side;
}

// Keep the same space on both layers. A disconnected jog has no label slot.
export function jogLayer(i: Side, layers: readonly boolean[], review: boolean) {
  if (review || (!layers[i] && !layers[i ^ 2])) return null;
  return layers[i] ? (i & 1 ? "R" : "L") : "";
}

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
