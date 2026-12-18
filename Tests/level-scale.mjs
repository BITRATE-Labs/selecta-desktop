import assert from "node:assert/strict";
import { meterHeight, meterBands, peakColor } from "../src/level-scale.ts";
for (const input of [true, false]) {
  assert.equal(meterHeight(0, input), 0);
  const bands = meterBands(input);
  assert.ok(Math.abs(1 - bands.reduce((x, b) => x + b.size, 0)) < 1e-10);
  for (let n = -600, prev = 0; n <= 120; n++) {
    const level = meterHeight(10 ** (n / 200), input);
    assert.ok(level >= prev && level <= 1);
    prev = level;
  }
}
assert.equal(meterHeight(1, true), 0.8);
assert.equal(meterHeight(1, false), 1);
assert.equal(meterHeight(10 ** (-6 / 20), false), 0.875);
assert.equal(peakColor(meterHeight(1, true), true), "#ffe090");
assert.equal(peakColor(meterHeight(2, true), true), "#ff5759");
assert.equal(peakColor(meterHeight(0.999, false), false), "transparent");
assert.equal(peakColor(meterHeight(1, false), false), "#ff5759");
