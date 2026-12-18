import type { Playlist } from "./music";

// Anchor to an occurrence of a source row, not its current file binding or
// screen position. A null anchor always follows the end of the source list.
export type Placement = { index: number; id: string; after: boolean };
type Near = { row: string; nth: number; after: boolean };
type Addition = { id: string; near: Near | null };
export type Additions = {
  key: string;
  source: string | null;
  revision: string;
  rows: Addition[];
};
export type Overlay = {
  source: string | null;
  stamp?: string;
  revision?: string;
  originals: string[];
  placed: Map<number, Addition>;
};

function occurrences(ids: string[]) {
  const slots = new Map<string, number[]>();
  ids.forEach((id, i) => {
    const group = slots.get(id);
    if (group) group.push(i);
    else slots.set(id, [i]);
  });
  return slots;
}

// All copies of one track tie in the stable sort and pass the same filters.
export function playlistPositions(ids: string[], rows: { id: string }[]) {
  if (ids.length === rows.length && rows.every((row, i) => row.id === ids[i]))
    return;
  const slots = occurrences(ids);
  const indexes = new Map<string, number>();
  return rows.map(({ id }) => {
    const n = indexes.get(id) ?? 0;
    indexes.set(id, n + 1);
    return slots.get(id)?.[n] ?? -1;
  });
}

export function withAdditions(
  list: Playlist,
  layers: Map<string, Additions>,
  link?: { file: string; stamp: string },
): Playlist {
  const source = link?.file ?? null;
  const saved = layers.get(list.key);
  const layer = saved?.source === source ? saved : undefined;
  const originals = list.originIds ?? list.ids;
  const placed = new Map<number, Addition>();
  const overlay: Overlay = {
    source,
    stamp: link?.stamp,
    revision: layer?.revision,
    originals,
    placed,
  };
  if (!layer?.rows.length) return { ...list, overlay };
  const slots = occurrences(originals);
  const rows = layer.rows
    .map((row) => {
      const near = row.near;
      const i = near && slots.get(near.row)?.[near.nth];
      return {
        row,
        gap: near && i != null ? i + Number(near.after) : list.ids.length,
      };
    })
    .sort((a, b) => a.gap - b.gap);
  const ids: string[] = [];
  let next = 0;
  for (const { row, gap } of rows) {
    while (next < gap) ids.push(list.ids[next++]);
    placed.set(ids.length, row);
    ids.push(row.id);
  }
  while (next < list.ids.length) ids.push(list.ids[next++]);
  return { ...list, ids, overlay };
}

export function changeAdditions(
  list: Playlist,
  id: string | string[],
  from?: number,
  target?: Placement | "remove",
) {
  const layer = list.overlay;
  if (
    !layer ||
    (from != null && layer.placed.get(from)?.id !== id) ||
    (target === "remove" && from == null) ||
    (target && target !== "remove" && list.ids[target.index] !== target.id)
  )
    throw Error("The playlist changed. Try again.");
  const positions = [...layer.placed.keys()];
  const rows = [...layer.placed.values()];
  if (target === "remove") {
    rows.splice(positions.indexOf(from!), 1);
    return rows;
  }
  let near: Near | null = null;
  let insert = rows.length;
  if (target) {
    const { index, after } = target;
    const before = positions.filter((i) => i < index).length;
    const local = layer.placed.get(index);
    insert = before + Number(!!local && after);
    if (local) near = local.near;
    else {
      const original = index - before;
      const row = layer.originals[original];
      let nth = 0;
      for (let i = 0; i < original; i++) if (layer.originals[i] === row) nth++;
      near = { row, nth, after };
    }
  }
  const ids = typeof id === "string" ? [id] : id;
  rows.splice(insert, 0, ...ids.map((id) => ({ id, near })));
  if (from != null) {
    const old = positions.indexOf(from);
    rows.splice(old + Number(insert <= old), 1);
  }
  return rows;
}
