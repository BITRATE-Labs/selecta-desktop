import assert from "node:assert/strict";
import test from "node:test";
import { localDetail, mergeRegions } from "../src/stem-bins.ts";

test("Studio progress only changes nearby windows, including the 100ms blends", () => {
  const key = (first, last, until) => localDetail(first, last, 600, 0, until);
  assert.deepEqual(key(600, 1200, 3), key(600, 1200, 4));
  assert.deepEqual(key(1200, 1800, 3), { from: 1, until: 3 });
  assert.deepEqual(key(1200, 1800, 4), { from: 1, until: 4 });
  assert.equal(key(1800, 2400, 3), null);
  assert.deepEqual(key(1810, 2410, 5), { from: 3, until: 5 });
  assert.deepEqual(localDetail(1190, 1801, 600, 2, 5), { from: 2, until: 4 });
});

test("a partial update preserves the last stem picture, even for silent bins", () => {
  const peaks = new Uint8Array([5, 6, 7, 8, 9, 10, 11, 12]);
  const patch = (offset, n) => ({ offset, bytes: new Uint8Array(4).fill(n) });
  const first = mergeRegions(undefined, peaks, "vocals", [
    patch(0, 2),
    patch(1, 3),
  ]);
  const next = mergeRegions(first, peaks, "vocals", [patch(1, 0)]);
  assert.deepEqual([...next.bins], [...peaks, 2, 2, 2, 2, 0, 0, 0, 0]);
  assert.equal(first.bins.at(-1), 3);
  assert.equal(mergeRegions(next, peaks, "vocals", [patch(1, 0)]), next);
  assert.equal(mergeRegions(next, peaks, "vocals", []), next);
  for (const changed of [
    mergeRegions(first, peaks, "drums", [patch(1, 1)]),
    mergeRegions(first, peaks.slice(), "vocals", [patch(1, 1)]),
  ])
    assert.deepEqual([...changed.bins], [...peaks, 0, 0, 0, 0, 1, 1, 1, 1]);
});
