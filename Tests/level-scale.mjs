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
// Every dB step stays the same height from -45 to +3 dBFS.
const at = (db, channel = true) => meterHeight(10 ** (db / 20), channel);
for (let db = -45; db <= 3; db += 1)
  assert.ok(Math.abs(at(db) - (db + 45) / 48) < 1e-10, "Height at " + db);
assert.equal(at(0), 15 / 16);
assert.equal(at(6), 1);
assert.equal(at(-50), 0);

// The colour under the bar's top, which shows short-term RMS.
const band = (db) => {
  let top = 0;
  for (const b of meterBands(true)) if (at(db) <= (top += b.size)) return b;
};
const [, , , yellow, amber, orange, red] = meterBands(true).map((b) => b.color);
assert.equal(meterBands(true).at(-1).size, 6 / 48);
// Measured 80 ms RMS of a loud synthetic master (peaks -0.3 dBFS): median
// -8.7, 95th percentile -6.6 dB at unity. Each trim step adds its gain.
assert.equal(band(-8.7).color, yellow);
assert.equal(band(-6.6).color, amber);
assert.equal(band(-5.7).color, amber); // about +3 dB trim
assert.equal(band(-3.6).color, orange);
assert.equal(band(-2.7).color, red); // full trim, +6 dB
assert.ok(at(-2.7) > 0.85);
assert.notEqual(band(-15).color, yellow); // a quiet master stays green

// The peak line: orange from -1 dBFS, red past full scale.
assert.equal(peakColor(at(-0.3), true), "#ff9f50");
assert.equal(peakColor(at(-3), true), "#ffe090");
assert.equal(peakColor(at(-12), true), "#a2f6ce");
assert.equal(peakColor(at(0), true), red);
assert.equal(peakColor(at(3), true), red);

// Master and headphones keep -48..0 dB and now hold a coloured peak line.
assert.equal(meterHeight(1, false), 1);
assert.equal(meterHeight(10 ** (-6 / 20), false), 0.875);
assert.equal(peakColor(at(-20, false), false), "#a2f6ce");
assert.equal(peakColor(at(-6, false), false), "#ffe090");
assert.equal(peakColor(at(-1, false), false), "#ff9f50");
assert.equal(peakColor(meterHeight(0.999, false), false), "#ff9f50");
assert.equal(peakColor(meterHeight(1, false), false), red);
assert.equal(peakColor(0, true), "transparent");
assert.equal(peakColor(0, false), "transparent");
