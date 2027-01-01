import { useEffect, useMemo, useState } from "react";
import type { Song } from "./api";
import type { Catalog } from "./music";
import { field, type Sort } from "./crate";
import { displayed } from "./display-credits";
import { shownTitle } from "./track-columns";
import {
  positions,
  retained,
  sameOrderKeys,
  type OrderKeys,
} from "./track-order";

const none: Song[] = [];
type Sorted = {
  source: string;
  sort: string;
  input: Song[];
  result: Song[];
  keys: OrderKeys;
  order: Uint32Array;
};
// Keep the sort keys and positions for one order per collection snapshot.
// Playlist occurrences and shared lists stay independent.
const completed = new WeakMap<Song[], Sorted>();

function keys(rows: Song[], sort: Sort, camelot: boolean): OrderKeys {
  const { by, desc } = sort;
  const titles = rows.map((t) => shownTitle(displayed(t)));
  const values =
    by === "title" || by === "order"
      ? titles
      : rows.map((t) => field(t, by, camelot));
  return { titles, values, ids: rows.map((t) => t.id), descending: desc };
}
function arrange(rows: Song[], order: Uint32Array) {
  const result = new Array<Song>(order.length);
  for (let i = 0; i < order.length; i++) result[i] = rows[order[i]];
  return result;
}

// Keep the previous visible order while a new column is being sorted.
// Only re-use current rows. A missing or replaced file cannot be selected
// just because an older worker had a reference to its identifier.
export function orderSubset(rows: Song[], sort: Sort, camelot: boolean) {
  return sort.by === "order"
    ? rows
    : arrange(rows, positions(keys(rows, sort, camelot)));
}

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
  const collection = source === "all" || source === "local";
  const spec = [sort.by, sort.desc, camelot].join("/");
  const table = useMemo(
    () => (immediate ? undefined : keys(rows, sort, camelot)),
    [immediate, rows, sort, camelot],
  );
  const ready = useMemo(() => {
    if (!table) return;
    const prior =
      done?.source === source && done.sort === spec ? done : undefined;
    if (prior?.input === rows) return prior;
    // Vault transfers refresh the library, often changing only a badge.
    // Reuse positions before painting, but always bind them to the new rows.
    const saved = prior ?? (collection ? completed.get(rows) : undefined);
    if (
      saved?.source === source &&
      saved.sort === spec &&
      sameOrderKeys(saved.keys, table)
    )
      return {
        ...saved,
        input: rows,
        keys: table,
        result: arrange(rows, saved.order),
      };
  }, [collection, done, rows, source, spec, table]);
  useEffect(() => {
    if (!table) return;
    if (ready) {
      if (collection) completed.set(rows, ready);
      if (ready !== done) setDone(ready);
      return;
    }
    let worker: Worker | undefined;
    let current = true;
    const stop = () => {
      if (!current) return;
      current = false;
      worker?.terminate();
    };
    const finish = (order: Uint32Array) => {
      if (!current) return;
      stop();
      setDone({
        source,
        input: rows,
        result: arrange(rows, order),
        sort: spec,
        keys: table,
        order,
      });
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
    return stop;
  }, [collection, done, ready, rows, source, spec, table]);
  const ordered = useMemo(() => {
    if (sort.by === "order") return rows;
    if (immediate) return orderSubset(rows, sort, camelot);
    if (ready) return ready.result;
    if (!done || source !== done.source) return none;
    if (done.input === rows) return done.result;
    return retained(done.result, rows, byId, bindings);
  }, [rows, source, immediate, ready, done, sort, camelot, byId, bindings]);
  return { ordered, sorting: !immediate && !ready };
}
