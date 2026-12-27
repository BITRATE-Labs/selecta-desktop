import assert from "node:assert/strict";
import {
  nextPage,
  perPage,
  place,
  previousPage,
  showRows,
} from "../src/beatport-view.ts";

// Playlists arrive in the background: every third number, then two of three,
// then all. Each time the rest lands in between.
const some = (test) =>
  Array.from({ length: 900 }, (_, i) => ({ id: String(i) })).filter((_, i) =>
    test(i),
  );
const [early, later, all] = [
  some((i) => i % 3 === 0),
  some((i) => i % 3 !== 1),
  some(() => true),
];
const ids = (shown) => shown.rows.map((r) => r.id);
const how = (more = {}) => ({
  view: 1,
  hold: true,
  first: () => 0,
  keep: () => undefined,
  ...more,
});
const page = showRows(undefined, early, how());
assert.equal(page.rows.length, perPage);
// While they arrive, nothing on screen changes, not even the array.
assert.equal(showRows(page, later, how()), page);
assert.equal(showRows(page, all, how()), page);
// The next page starts after the last row on screen, the one before ends
// before the first.
const second = showRows(
  page,
  later,
  how({ view: 2, first: () => nextPage(page, later) }),
);
assert.equal(ids(page).at(-1), "141");
assert.equal(ids(second)[0], "143");
const back = showRows(
  second,
  all,
  how({ view: 3, first: () => previousPage(second, all) }),
);
assert.equal(ids(back).at(-1), "142");
// At the end the row that must stay keeps its place on the page.
const done = showRows(page, all, how({ hold: false, keep: () => 20 }));
assert.equal(ids(done)[20], ids(page)[20]);
assert.equal(ids(done).filter((id) => ids(page).includes(id)).length, 16);
// Later pages keep their first row, the first page starts with the new ones.
const settled = showRows(second, all, how({ view: 2, hold: false }));
assert.equal(ids(settled)[0], ids(second)[0]);
const top = showRows(page, all, how({ hold: false }));
assert.deepEqual(ids(top).slice(0, 3), ["0", "1", "2"]);
// Nothing on screen yet: show what comes.
const empty = showRows(undefined, [], how());
assert.deepEqual(ids(showRows(empty, early, how())), ids(page));
// A page with room left fills below its last row and moves nothing.
const few = showRows(undefined, early.slice(0, 5), how());
const filled = showRows(few, later, how());
assert.deepEqual(ids(filled).slice(0, 6), ["0", "3", "6", "9", "12", "14"]);
assert.equal(filled.rows.length, perPage);
// A filter can leave fewer rows than the page that was asked for.
const last = showRows(undefined, all.slice(0, 100), how({ first: () => 480 }));
assert.equal(last.start, 96);
assert.equal(place([{ id: "a" }, { id: "b" }, { id: "a" }], "a", 3), 2);
assert.equal(place([{ id: "a" }], "z", 0), -1);
console.log("Beatport list · rows on screen stay while playlists arrive");
