import { useEffect, useMemo, useState } from "react";
import type { Song } from "./api";
import type { Catalog } from "./music";
import { field, type Sort } from "./crate";
import { shownTitle } from "./track-columns";
import { positions, retained, type OrderKeys } from "./track-order";

const none: Song[] = [];
type Sorted = { source: string; input: Song[]; result: Song[]; sort: string };
function keys(rows: Song[], sort: Sort, camelot: boolean): OrderKeys {
  const { by, desc } = sort;
  const titles = rows.map(shownTitle);
  const values =
    by === "title" || by === "order"
      ? titles
      : rows.map((t) => field(t, by, camelot));
  return { titles, values, ids: rows.map((t) => t.id), descending: desc };
}
const arrange = (rows: Song[], order: Uint32Array) =>
  Array.from(order, (i) => rows[i]);
// Keep the previous visible order while a new column is being sorted.
// Only re-use current rows. A missing or replaced file cannot be selected
// just because an older worker had a reference to its identifier.
export function useSongOrder(
  rows: Song[],
  source: string,
  sort: Sort,
  camelot: boolean,
  byId: Map<string, Song>,
  bindings: Catalog["native_ids"],
) {
  const [done, setDone] = useState<Sorted>();
  const immediate = rows.length < 1024 || sort.by === "order";
  const spec = [sort.by, sort.desc, camelot].join("/");
  const ready =
    done?.input === rows && done.sort === spec && done.source === source;
  useEffect(() => {
    if (immediate || ready) return;
    let worker: Worker | undefined;
    const table = keys(rows, sort, camelot);
    let current = true;
    const finish = (order: Uint32Array) => {
      worker?.terminate();
      if (current)
        setDone({
          source,
          input: rows,
          result: arrange(rows, order),
          sort: spec,
        });
      current = false;
    };
    const fallback = () => {
      if (current) finish(positions(table));
    };
    try {
      // Send column values and tie breakers only. The library holds paths,
      // cue lists and artwork that do not belong in an ordering request.
      worker = new Worker(new URL("./order-worker.ts", import.meta.url), {
        type: "module",
        name: "Track order",
      });
      worker.onmessage = ({ data }: MessageEvent<Uint32Array>) => finish(data);
      worker.onerror = fallback;
      worker.postMessage(table);
    } catch {
      fallback();
    }
    return () => {
      current = false;
      worker?.terminate();
    };
  }, [immediate, ready, rows, sort, spec, camelot, source]);
  const ordered = useMemo(() => {
    if (sort.by === "order") return rows;
    if (immediate) return arrange(rows, positions(keys(rows, sort, camelot)));
    if (!done || source !== done.source) return none;
    if (done.input === rows) return done.result;
    return retained(done.result, rows, byId, bindings);
  }, [rows, source, immediate, done, sort, camelot, byId, bindings]);
  return { ordered, sorting: !immediate && !ready };
}
