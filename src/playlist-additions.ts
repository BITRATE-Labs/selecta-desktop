import type { Playlist } from "./music";

// Anchor to an occurrence of a source row, not its current file binding or
// screen position. A null anchor always follows the end of the source list.
export type Placement = { index: number; id: string; after: boolean };
type Near = { row: string; nth: number; after: boolean };
type Addition = { id: string; key?: string; near: Near | null };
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

// Without occurrence metadata equal tracks tie in the stable sort.
export function playlistPositions(
  ids: string[],
  rows: { id: string; listRow?: { index: number } }[],
) {
  // A note can make two copies of one track sort or filter differently.
  if (
    rows.length &&
    rows.every((row) => row.listRow && ids[row.listRow.index] === row.id)
  ) {
    const indexes = rows.map((row) => row.listRow!.index);
    return ids.length === rows.length && indexes.every((n, i) => n === i)
      ? undefined
      : indexes;
  }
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

function placeRows(
  list: Playlist,
  overlay: Overlay,
  keys: string[],
  additions: Addition[],
) {
  const { originals, placed } = overlay;
  const slots = occurrences(originals);
  const rows = additions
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
  const rowKeys: string[] = [];
  let next = 0;
  const append = () => {
    rowKeys.push(keys[next]);
    ids.push(list.ids[next++]);
  };
  for (const { row, gap } of rows) {
    while (next < gap) append();
    placed.set(ids.length, row);
    ids.push(row.id);
    rowKeys.push(row.key ?? "");
  }
  while (next < list.ids.length) append();
  return { ids, rows: rowKeys };
}

export function withAdditions(
  list: Playlist,
  layers: Map<string, Additions>,
  link?: {
    file: string;
    stamp: string;
    rowNotes?: Record<string, Record<string, string>>;
  },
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
  const notes = link?.rowNotes?.[list.key] ?? list.notes;
  const counts = new Map<string, number>();
  const keys = originals.map((id) => {
    const nth = counts.get(id) ?? 0;
    counts.set(id, nth + 1);
    return id + "#" + nth;
  });
  if (!layer?.rows.length) return { ...list, rows: keys, notes, overlay };
  return {
    ...list,
    ...placeRows(list, overlay, keys, layer.rows),
    notes,
    overlay,
  };
}

function placement(layer: Overlay, positions: number[], target?: Placement) {
  if (!target) return { near: null, insert: positions.length };
  const { index, after } = target;
  const before = positions.filter((i) => i < index).length;
  const local = layer.placed.get(index);
  const insert = before + Number(!!local && after);
  if (local) return { near: local.near, insert };
  const original = index - before;
  const row = layer.originals[original];
  let nth = 0;
  for (let i = 0; i < original; i++) if (layer.originals[i] === row) nth++;
  return { near: { row, nth, after }, insert };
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
  const { near, insert } = placement(layer, positions, target);
  const ids = typeof id === "string" ? [id] : id;
  const key = from != null ? layer.placed.get(from)?.key : undefined;
  rows.splice(
    insert,
    0,
    ...ids.map((id) => ({ id, near, ...(key && { key }) })),
  );
  if (from != null) {
    const old = positions.indexOf(from);
    rows.splice(old + Number(insert <= old), 1);
  }
  return rows;
}
