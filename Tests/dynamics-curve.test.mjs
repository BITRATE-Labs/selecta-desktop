import test from "node:test";
import assert from "node:assert/strict";
import { bandChange } from "../src/dynamics-curve.ts";
test("master overlays separate lift from compressor and limiter cuts", () => {
  const bands = [
    [2, 1, 0.5],
    [0, 2, 1],
    [1, 0, 0],
  ];
  assert.deepEqual(bandChange(bands, 0), [2, 1.5]);
  assert.deepEqual(bandChange(bands, 15), [0, 3]);
  assert.deepEqual(bandChange(bands, 29), [1, 0]);
  assert.deepEqual(bandChange([], 8), [0, 0]);
});
