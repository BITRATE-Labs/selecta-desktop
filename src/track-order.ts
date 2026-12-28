// Both the immediate small-list path and the collection worker use exactly
// the same collation. Positions preserve duplicate playlist occurrences.
export type OrderKeys = {
  titles: string[];
  ids: string[];
  values: (string | number)[];
  descending: boolean;
};
// An order contains positions, so the original sequence and both tie
// breakers must match, including repeated occurrences.
export function sameOrderKeys(a: OrderKeys, b: OrderKeys) {
  if (a.descending !== b.descending || a.ids.length !== b.ids.length)
    return false;
  for (let i = 0; i < a.ids.length; i++) {
    if (
      a.ids[i] !== b.ids[i] ||
      a.titles[i] !== b.titles[i] ||
      a.values[i] !== b.values[i]
    )
      return false;
  }
  return true;
}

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
export function retained<T extends { id: string; listRow?: { row: string } }>(
  previous: T[],
  current: T[],
  byId: Map<string, T>,
  bindings?: Record<string, { id: string }>,
) {
  // A filtered playlist can now show only the second copy of a file.
  // Keep its new text, address and position even while a worker sorts it.
  if (current[0]?.listRow) {
    const keyed = new Map(current.map((t) => [t.listRow?.row, t]));
    const rows: T[] = [];
    for (const old of previous) {
      const next = old.listRow && keyed.get(old.listRow.row);
      if (next) rows.push(next);
    }
    return rows;
  }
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
