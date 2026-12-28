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
// Every dB step stays the same height from -45 to +8 dBFS.
const at = (db, channel = true) => meterHeight(10 ** (db / 20), channel);
for (let db = -45; db <= 8; db += 1)
  assert.ok(Math.abs(at(db) - (db + 45) / 53) < 1e-10, "Height at " + db);
assert.equal(at(0), 45 / 53);
assert.equal(at(8), 1);
assert.equal(at(-50), 0);

// The colour under the bar's top, which shows short-term RMS.
const band = (db, peakOnly = false) => {
  let top = 0;
  for (const b of meterBands(true, peakOnly))
    if (at(db) <= (top += b.size)) return b;
};
const [, , , yellow, amber, orange, red] = meterBands(true).map((b) => b.color);
assert.equal(band(-8.7).color, yellow);
assert.equal(band(-6.6).color, amber);
assert.equal(band(-5.7).color, orange);
assert.equal(band(-2.7).color, orange);
assert.equal(band(-0.6).color, orange);
assert.equal(band(-0.4).color, red);
assert.notEqual(band(-15).color, yellow);

// Unity trim can produce positive sample peaks during decoding. Both a
// held line and the peak-only fallback should keep those peaks orange.
for (const db of [-0.3, 0, 1.8, 3, 4.9, 5.49]) {
  assert.equal(peakColor(at(db), true), "#ff9f50");
  assert.equal(band(db, true).color, orange);
}
assert.equal(peakColor(at(-3), true), "#ffe090");
assert.equal(peakColor(at(-12), true), "#a2f6ce");
assert.equal(peakColor(at(5.5), true), red);
assert.equal(peakColor(meterHeight(0.98 * 2, true), true), red);
assert.equal(band(5.51, true).color, red);
assert.equal(peakColor(at(8), true), red);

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
