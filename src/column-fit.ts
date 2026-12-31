import type { Column } from "./layout";
import type { Field } from "./crate-row";

const widths: Partial<Record<Field, number>> = {
  title: 120,
  artist: 75,
  bpm: 50,
  key: 43,
  plays: 71,
  length: 60,
  rating: 62,
  year: 54,
  count: 82,
  colour: 52,
  from: 62,
  kind: 88,
  comments: 180,
  playlistNote: 180,
  info: 230,
};
export const rowHeight = (dense: boolean, scale: number) =>
  Math.ceil((dense ? 22 : 28) * (1 + (scale - 1) * 0.82));
export type ColumnSizes = Partial<Record<Field, number>>;

export function columnWidth(key: Field, scale: number, sizes: ColumnSizes) {
  return (
    sizes[key] ?? Math.ceil((widths[key] ?? 111) * (1 + (scale - 1) * 0.83))
  );
}

// Only include facts already in the row. File paths, notes and other
// free-form personal fields stay opt-in even on a very wide desk.
const extra: Column[] = [
  "album",
  "rating",
  "plays",
  "kind",
  "date",
  "count",
  "label",
  "year",
  "last",
  "from",
];
export const automaticField = (key: string) => extra.some((k) => k === key);

export function fitColumns(
  base: Column[],
  width: number,
  scale: number,
  sizes: ColumnSizes,
  sort: Field | "order",
) {
  // Reserve title, artist, position, the column picker and scroll gutter
  // before spending the rest. Never hide the current sort on resize.
  const cost = (key: Field) => columnWidth(key, scale, sizes);
  const title = sizes.title ?? 243 * scale;
  const artist = sizes.artist ?? 144 * scale;
  let room = width - title - artist - 94 * scale;
  for (const key of base) if (key !== "artist") room -= cost(key);
  const include = new Set(base);
  if (sort !== "title" && sort !== "order" && extra.includes(sort)) {
    include.add(sort);
    room -= cost(sort);
  }
  for (const key of extra) {
    if (include.has(key)) continue;
    room -= cost(key);
    if (room < 0) break;
    include.add(key);
  }
  return [
    ...base,
    ...extra.filter((key) => include.has(key) && !base.includes(key)),
  ];
}
