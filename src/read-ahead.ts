// Work only with the pane's final, visible occurrence order. No resort,
// provider lookup or audio access here. The desktop validates the IDs.
type Row = { id: string; unavailable?: string; remote?: boolean };

export function readingOrder(
  rows: readonly Row[],
  selected: number,
  loaded: readonly string[],
  hover?: Row,
): string[] {
  const wanted = new Set<string>();
  const onDeck = new Set(loaded.filter((id) => id && !/^0+$/.test(id)));
  const add = (row?: Row) => {
    if (
      row &&
      row.id &&
      !row.remote &&
      !row.unavailable &&
      !onDeck.has(row.id) &&
      wanted.size < 3
    )
      wanted.add(row.id);
  };
  add(hover);
  const active = rows[selected];
  add(active);
  const positions: number[] = [];
  const pending = new Set(onDeck);
  if (active && pending.delete(active.id)) positions.push(selected);
  // A double may use the same edit on two decks. Prefer the selected
  // occurrence and read each other distinct deck's neighbours once.
  if (pending.size > 0) {
    for (let i = 0; i < rows.length; i++) {
      if (pending.delete(rows[i].id)) positions.push(i);
      if (!pending.size) break;
    }
  }
  const anchors = active ? [...new Set([...positions, selected])] : positions;
  for (const delta of [1, -1]) {
    for (const index of anchors) add(rows[index + delta]);
  }
  return [...wanted];
}
