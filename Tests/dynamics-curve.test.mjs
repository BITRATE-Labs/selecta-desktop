import test from "node:test";
import assert from "node:assert/strict";
import { bandChange, masterDynamics } from "../src/dynamics-curve.ts";

test("the full mix applies the same measured boost and cut to every frequency", () => {
  const levels = { boost: 2, compression: 1.25, limiting: 0.5 };
  const output = { upward: true, compressor: true, limiter: true };
  const bands = masterDynamics(output, levels);
  for (const i of [0, 10, 15, 21, 29])
    assert.deepEqual(bandChange(bands, i), [2, 1.75]);
  assert.deepEqual(bandChange(masterDynamics(output, {}), 18), [0, 0]);
  assert.equal(masterDynamics(undefined, levels), undefined);
  assert.equal(masterDynamics({ ...output, legacy: true }, levels), undefined);
  assert.equal(masterDynamics({}, levels), undefined);
});

test("master overlays separate lift from compressor and limiter cuts", () => {
  const bands = [
    [2, 1, 0.5],
    [0, 2, 1],
    [1, 0, 0],
  ];
  assert.equal(
    masterDynamics({ multiband: true }, { bands, boost: 10 }),
    bands,
  );
  assert.deepEqual(bandChange(bands, 0), [2, 1.5]);
  assert.deepEqual(bandChange(bands, 15), [0, 3]);
  assert.deepEqual(bandChange(bands, 29), [1, 0]);
  assert.deepEqual(bandChange([], 8), [0, 0]);
});
