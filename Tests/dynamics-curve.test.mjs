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

test("auto gain and the final limiter show across the mix exactly once", () => {
  const levels = {
    rider: 6.1,
    limiting: 1.1,
    bands: [
      [0, 0, 0],
      [0, 1, 0.5],
      [0, 0, 0],
    ],
  };
  const out = { limiter: true, rider: true, rider_max: 2 };
  const near = (v, expected) => assert.ok(Math.abs(v - expected) < 0.001);
  for (const multiband of [false, true]) {
    const output = { ...out, multiband };
    const bands = masterDynamics(output, levels);
    near(bandChange(bands, 0)[1], 7.2);
    near(bandChange(bands, 15)[1], multiband ? 8.7 : 7.2);
    near(bandChange(bands, 29)[1], 7.2);
    const off = masterDynamics({ ...output, rider: false }, levels);
    near(bandChange(off, 0)[1], 1.1);
    const bypass = masterDynamics({ ...output, limiter: false }, levels);
    assert.deepEqual(bandChange(bypass, 0), [0, 0]);
  }
  assert.deepEqual(levels.bands[1], [0, 1, 0.5]);
});

test("a lift reserves headroom for fast upward gain in both modes", () => {
  for (const multiband of [false, true]) {
    const output = {
      rider: true,
      rider_max: 3,
      limiter: true,
      upward: true,
      multiband,
    };
    const levels = { rider: -2, boost: 2.5, bands: [[2.5, 0, 0]] };
    assert.deepEqual(bandChange(masterDynamics(output, levels), 0), [3, 0]);
    assert.deepEqual(
      bandChange(masterDynamics(output, { rider: -2 }), 0),
      [2, 0],
    );
  }
});
