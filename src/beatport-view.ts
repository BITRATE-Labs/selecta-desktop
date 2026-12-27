// Which rows of the Beatport library are on screen. Playlists arrive in the
// background and land everywhere in the sorted list, so the rows on screen
// stay until the DJ turns a page, searches, filters or reopens the tab.
export const perPage = 48;
type Row = { id: string };
export type Shown<T extends Row> = {
  // Changes with each of those choices, and only then.
  view: number;
  start: number;
  rows: T[];
  // The list these rows were taken from.
  from: T[];
};

/** Where a row is now. A playlist can hold it twice, so the nearest counts. */
export function place(rows: Row[], id: string, near: number) {
  if (rows[near]?.id === id) return near;
  let best = -1;
  rows.forEach((row, i) => {
    if (
      row.id === id &&
      (best < 0 || Math.abs(i - near) < Math.abs(best - near))
    )
      best = i;
  });
  return best;
}

/** `keep` is the place on the page of the row that must not move. */
export function showRows<T extends Row>(
  was: Shown<T> | undefined,
  from: T[],
  {
    view,
    hold,
    first,
    keep,
  }: {
    view: number;
    hold: boolean;
    first: () => number;
    keep: () => number | undefined;
  },
): Shown<T> {
  const page = (at: number) => {
    const start =
      at < from.length
        ? Math.max(0, at)
        : Math.floor(Math.max(0, from.length - 1) / perPage) * perPage;
    return { view, start, rows: from.slice(start, start + perPage), from };
  };
  if (was?.view !== view || !was.rows.length) return page(first());
  if (was.from === from) return was;
  if (hold) {
    // Rows can still join below the last one of a page that is not full.
    const room = perPage - was.rows.length;
    const last = was.start + was.rows.length - 1;
    const at = place(from, was.rows[was.rows.length - 1].id, last) + 1;
    const more = room > 0 && at > 0 ? from.slice(at, at + room) : [];
    return more.length ? { ...was, rows: [...was.rows, ...more] } : was;
  }
  const slot = keep() ?? (was.start ? 0 : undefined);
  const row = slot === undefined ? undefined : was.rows[slot];
  const at = row ? place(from, row.id, was.start + slot!) : -1;
  return page(at < 0 ? was.start : at - slot!);
}

export function nextPage<T extends Row>({ start, rows }: Shown<T>, from: T[]) {
  const last = start + rows.length - 1;
  const at = rows.length ? place(from, rows[rows.length - 1].id, last) : -1;
  return (at < 0 ? last : at) + 1;
}
export function previousPage<T extends Row>(
  { start, rows }: Shown<T>,
  from: T[],
) {
  const at = rows.length ? place(from, rows[0].id, start) : -1;
  return Math.max(0, (at < 0 ? start : at) - perPage);
}
