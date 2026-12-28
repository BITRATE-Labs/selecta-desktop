// Same sorted occurrence sequence for the worker and short playlists.
import assert from "node:assert/strict";
import console from "node:console";
import { positions, retained, sameOrderKeys } from "../src/track-order.ts";
import {
  changeAdditions,
  playlistPositions,
  withAdditions,
} from "../src/playlist-additions.ts";
const titles = ["Signal 30", "Signal 2", "A", "A", "A", "Signal 10"];
const ids = ["1", "2", "3", "4", "3", "5"];
const order = (values, descending = false) => [
  ...positions({ values, titles, ids, descending }),
];
assert.deepEqual(order(titles), [2, 4, 3, 1, 5, 0]);
assert.deepEqual(order(titles, true), [0, 5, 1, 2, 4, 3]);
assert.deepEqual(order([41, "", 3, 3, 3, 0], true), [0, 2, 4, 3, 5, 1]);
assert.deepEqual(order([41, "", 3, 3, 3, 0]), [5, 2, 4, 3, 0, 1]);
assert.deepEqual(order(["", "", 1, 1, 1, ""]), [2, 4, 3, 1, 5, 0]);

const table = { titles, ids, values: [11, 7, 5, 5, 5, ""], descending: true };
assert.ok(sameOrderKeys(table, structuredClone(table)));
for (const change of [
  { descending: false },
  { ids: ids.slice(1) },
  { ids: ids.toReversed() },
  { ids: ids.with(4, "new") },
  { titles: titles.with(2, "New title") },
  { values: table.values.with(1, 9) },
  { values: table.values.with(5, 0) },
]) {
  assert.equal(sameOrderKeys(table, { ...table, ...change }), false);
}

const prev = ["one", "two", "two", "three", "one"].map((id) => ({ id }));
const fresh = ["one", "two", "three", "four"].map((id) => ({
  id,
  refreshed: true,
}));
const byId = new Map(fresh.map((row) => [row.id, row]));
const playlist = [fresh[1], fresh[0], fresh[3], fresh[1]];
assert.deepEqual(retained(prev, playlist, byId), [
  fresh[0],
  fresh[1],
  fresh[1],
]);
assert.deepEqual(retained(prev, [], byId), []);
// A background refresh can replace a provider key with a local file ID.
// Keep its slot during sorting, using only current playlist occurrences.
const linked = ["rb:1", "two", "rb:1", "rb:2"].map((id) => ({ id }));
const bindings = { "rb:1": { id: "one" }, "rb:2": { id: "three" } };
assert.deepEqual(retained(linked, playlist, byId, bindings), [
  fresh[0],
  fresh[1],
]);
const large = Array.from({ length: 23047 }, (_, n) => String(n));
const plays = large.map((x) => (Number(x) * 733) % 23047);
const ranked = positions({
  titles: large,
  ids: large,
  values: plays,
  descending: true,
});
assert.equal(new Set(ranked).size, large.length);
for (let i = 1; i < ranked.length; i++)
  assert(plays[ranked[i - 1]] >= plays[ranked[i]]);
console.log(
  "Track order preserves repeated entries, tie breaks, natural numbers and missing fields.",
);

import { readingOrder } from "../src/read-ahead.ts";
const visible = ["1", "2", "3", "4", "2", "5", "6", "7"].map((id) => ({ id }));
assert.deepEqual(readingOrder(visible, 4, ["2"]), ["5", "4"]);
assert.deepEqual(readingOrder(visible, 4, ["2"], visible[0]), ["1", "5", "4"]);
assert.deepEqual(readingOrder(visible.toReversed(), 3, ["2"]), ["4", "5"]);
assert.deepEqual(readingOrder(visible, 0, ["4", "5"]), ["1", "2", "6"]);
assert.deepEqual(readingOrder(visible, -1, ["2"]), ["3", "1"]);
assert.deepEqual(readingOrder(visible, -1, []), []);
assert.deepEqual(
  readingOrder(
    [{ id: "3", unavailable: "missing" }, { id: "rb:83" }, { id: "1" }],
    0,
    [],
    { id: "4", remote: true },
  ),
  ["rb:83"],
);
console.log(
  "Local read-ahead respects visible sort, repeated edits, unplayable rows and existing decks",
);

import { playlistRows } from "../src/playlist-tree.ts";
const lists = [[], ["Deep"], ["Deep", "Space"], ["Deep"], [], ["Deep"], []].map(
  (folder, i) => ({ key: "p" + i, name: "list" + i, folder, ids: [] }),
);
const folders = [
  { key: "a", depth: 0, at: 1, name: "Deep" },
  { key: "b", depth: 1, at: 2, name: "Space" },
  { key: "c", depth: 0, at: 5, name: "Deep" },
  { key: "d", depth: 0, at: 7, name: "Empty" },
];
const show = (...closed) =>
  playlistRows(lists, folders, new Map(closed.map((k) => [k, false]))).map(
    (x) => x.key,
  );
assert.deepEqual(show(), [
  "p0",
  "a",
  "p1",
  "b",
  "p2",
  "p3",
  "p4",
  "c",
  "p5",
  "p6",
  "d",
]);
assert.deepEqual(show("a"), ["p0", "a", "p4", "c", "p5", "p6", "d"]);
assert.deepEqual(show("b", "c"), [
  "p0",
  "a",
  "p1",
  "b",
  "p3",
  "p4",
  "c",
  "p6",
  "d",
]);
assert.deepEqual(
  playlistRows(lists, undefined, new Map()).map((x) =>
    x.kind === "branch" ? x.name : x.key,
  ),
  ["p0", "Deep", "p1", "Space", "p2", "p3", "p4", "Deep", "p5", "p6"],
);
console.log(
  "Playlist headers, independent folds and nested source order passed",
);

// A linked edit can gain a local binding, disappear and reappear after a
// refresh. Its raw source occurrences stay distinct even when hashes tie.
const base = {
  key: "rk-list-9",
  name: "Night shift",
  folder: [],
  originIds: ["rb:1", "rb:2", "rb:2"],
  ids: ["a", "b", "b"],
};
const book = { file: "One/master.db", stamp: "s" };
const viewOf = (rows, source = base, link = book) =>
  withAdditions(
    source,
    new Map([
      [base.key, { key: base.key, source: book.file, rows, revision: "r" }],
    ]),
    link,
  );
const multi = viewOf(
  changeAdditions(viewOf([]), ["d", "b", "e"], undefined, {
    id: "b",
    index: 2,
    after: false,
  }),
);
assert.deepEqual(multi.ids, ["a", "b", "d", "b", "e", "b"]);
assert.deepEqual(
  viewOf(
    changeAdditions(multi, ["a", "b"], undefined, {
      id: "d",
      index: 2,
      after: true,
    }),
  ).ids,
  ["a", "b", "d", "a", "b", "b", "e", "b"],
);
assert.deepEqual(viewOf(changeAdditions(multi, ["b", "a"])).ids, [
  "a",
  "b",
  "d",
  "b",
  "e",
  "b",
  "b",
  "a",
]);
assert.throws(
  () =>
    changeAdditions(multi, ["a", "b"], undefined, {
      id: "b",
      index: 2,
      after: true,
    }),
  /changed/,
);
let view = viewOf([]);
view = viewOf(changeAdditions(view, "b"));
assert.deepEqual(view.ids, ["a", "b", "b", "b"]);
view = viewOf(
  changeAdditions(view, "x", undefined, { id: "b", index: 2, after: false }),
);
assert.deepEqual(view.ids, ["a", "b", "x", "b", "b"]);
assert.deepEqual(view.overlay.placed.get(2).near, {
  row: "rb:2",
  nth: 1,
  after: false,
});
view = viewOf(
  changeAdditions(view, "y", undefined, { id: "x", index: 2, after: true }),
);
assert.deepEqual(view.ids, ["a", "b", "x", "y", "b", "b"]);
assert.deepEqual(
  playlistPositions(
    view.ids,
    ["x", "b", "b", "b"].map((id) => ({ id })),
  ),
  [2, 1, 4, 5],
);
view = viewOf(
  changeAdditions(view, "x", 2, { id: "y", index: 3, after: true }),
);
assert.deepEqual(view.ids, ["a", "b", "y", "x", "b", "b"]);
const extras = changeAdditions(view, "y", 2, "remove");
assert.deepEqual(
  viewOf(extras, {
    ...base,
    originIds: ["rb:2", "rb:2", "rb:1", "rb:3"],
    ids: ["z", "z", "a", "q"],
  }).ids,
  ["z", "x", "z", "a", "q", "b"],
);
assert.deepEqual(
  viewOf(extras, { ...base, originIds: ["rb:2", "rb:3"], ids: ["z", "q"] }).ids,
  ["z", "q", "x", "b"],
);
assert.deepEqual(
  viewOf(extras, base, { ...book, file: "Other/master.db" }).ids,
  base.ids,
);
assert.throws(() => changeAdditions(view, "b", 1, "remove"), /changed/);
assert.throws(() => changeAdditions(view, "y", 3, "remove"), /changed/);
assert.throws(
  () => changeAdditions(view, "b", 5, { id: "a", index: 1, after: true }),
  /changed/,
);
const xml = { key: "xml:One", name: "One", folder: [], ids: ["a", "b"] };
const bare = withAdditions(xml, new Map(), book);
assert.deepEqual(
  changeAdditions(bare, "x", undefined, { id: "a", index: 0, after: true }),
  [{ id: "x", near: { row: "a", nth: 0, after: true } }],
);
assert.deepEqual(base.ids, ["a", "b", "b"]);
console.log(
  "Linked additions retain positions, sources and duplicates through filtering and refresh.",
);
