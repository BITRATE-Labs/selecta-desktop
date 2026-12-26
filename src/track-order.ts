// Both the immediate small-list path and the collection worker use exactly
// the same collation. Positions preserve duplicate playlist occurrences.
export type OrderKeys = {
  titles: string[];
  ids: string[];
  values: (string | number)[];
  descending: boolean;
};
const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});
export function positions({ titles, ids, values, descending }: OrderKeys) {
  const order = Uint32Array.from(values, (_, i) => i);
  const sign = descending ? -1 : 1;
  order.sort((a, b) => {
    const x = values[a],
      y = values[b];
    if (x === "" && y !== "") return 1;
    if (y === "" && x !== "") return -1;
    return (
      sign *
        (typeof x === "number" && typeof y === "number"
          ? x - y
          : collator.compare(String(x), String(y))) ||
      collator.compare(titles[a], titles[b]) ||
      collator.compare(ids[a], ids[b])
    );
  });
  return order;
}

// A playlist can change while the sorter is busy. An edit may still be in
// All tracks after it leaves this playlist, or may occur fewer times in it.
export function retained<T extends { id: string }>(
  previous: T[],
  current: T[],
  byId: Map<string, T>,
  bindings?: Record<string, { id: string }>,
) {
  const remaining = new Map<string, number>();
  for (const row of current)
    remaining.set(row.id, (remaining.get(row.id) ?? 0) + 1);
  const rows: T[] = [];
  for (const row of previous) {
    // Linked tracks can acquire a local ID between two library snapshots.
    const id = bindings?.[row.id]?.id ?? row.id;
    const count = remaining.get(id);
    if (!count) continue;
    remaining.set(id, count - 1);
    const next = byId.get(id);
    if (next) rows.push(next);
  }
  return rows;
}
