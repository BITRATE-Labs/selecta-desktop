import assert from "node:assert/strict";
import test from "node:test";
import { laneCount, fxDestination } from "../src/deck-coverage.ts";

test("show unused pairs only up to the chosen count or highest active deck", () => {
  assert.equal(laneCount(2, []), 2);
  assert.equal(laneCount(4, [0, 3]), 4);
  assert.equal(laneCount(4, [4]), 6);
  assert.equal(laneCount(2, [7, 1]), 8);
  assert.equal(laneCount(8, [0]), 8);
});
test("deck five through eight remain distinct from the three FX buses", () => {
  assert.deepEqual(
    [4, 5, 6, 7, 8, 9, 10].map((i) => fxDestination(i, 8)),
    ["Deck 5", "Deck 6", "Deck 7", "Deck 8", "Master", "Sampler", "Mic"],
  );
});
