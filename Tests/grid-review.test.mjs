import test from "node:test";
import assert from "node:assert/strict";
import { gridReview, reviewStore } from "../src/grid-review.ts";

const marks = { bpm: 140, grid: 4800 };
const song = {
  id: "audio-id",
  meta: { SelectaGridSource: "provider" },
  analysis: { ...marks, grid: 7200, recommended: true },
};
const review = gridReview(song, marks, 48000);
test("compare only the local imported grid and ignore harmless timing differences", () => {
  assert.equal(review.detail, "Beat timing 50 ms later");
  assert.equal(review.label, "Grid +50 ms");
  assert.equal(
    gridReview(song, { ...marks, bpm: 141 }, 48000).label,
    "Grid −1 BPM",
  );
  for (const patch of [
    { remote: true },
    { roomGrid: undefined },
    { mine: { pinned: ["grid"] } },
    { mine: { manual: true, pinned: [] } },
    { mine: { manual: true, pinned: ["phrases"] } },
    { analysis: null },
    { meta: {} },
    { meta: { SelectaGridSource: "selecta" } },
  ])
    assert.equal(gridReview({ ...song, ...patch }, marks, 48000), undefined);
  assert.equal(gridReview(song, { ...marks, grid: 7000 }, 48000), undefined);
});
test("defer once, keep across restarts, revisit changed analysis or imports", () => {
  const data = new Map();
  const storage = {
    getItem: (k) => data.get(k),
    setItem: (k, v) => data.set(k, v),
  };
  const a = reviewStore(storage);
  assert.equal(a.record(song.id, review), true);
  assert.equal(a.record(song.id, review), false);
  assert.equal(reviewStore(storage).pending(song.id), true);
  assert.equal(reviewStore(storage).deferred(song.id, review), false);
  a.defer(song.id, review);
  const later = reviewStore(storage);
  assert.equal(later.deferred(song.id, review), true);
  assert.equal(later.record(song.id, review), false);
  assert.equal(later.pending(song.id), true);
  later.keep(song.id, review);
  const b = reviewStore(storage);
  assert.equal(b.pending(song.id), false);
  assert.equal(b.record(song.id, review), false);
  assert.equal(
    b.record(song.id, gridReview(song, { ...marks, grid: 2000 }, 48000)),
    true,
  );
  assert.equal(
    b.record(
      song.id,
      gridReview(
        { ...song, analysis: { ...song.analysis, bpm: 141 } },
        marks,
        48000,
      ),
    ),
    true,
  );
  b.clear(song.id);
  assert.equal(b.pending(song.id), false);
  assert.equal(b.record(song.id, review), true);
});
