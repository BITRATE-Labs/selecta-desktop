import assert from "node:assert/strict";
import {
  bandHeights,
  bandLevels,
  classicBands,
  division,
  envelope,
  rgbColumn,
  stackedBands,
  waveScale,
} from "../src/wave-envelope.ts";

assert.equal(envelope(new Uint8Array(100), 0, 200), 0);
assert.deepEqual(bandHeights(new Uint8Array(100), 0, 200), {
  low: 0,
  mid: 0,
  high: 0,
});
for (let level = 1, prev = 0, last; level <= 255; level++) {
  const height = envelope(Uint8Array.of(level, level, 0, 0), 0, 1);
  assert.ok(height > prev && height < 1);
  prev = height;
  const bands = bandHeights(Uint8Array.of(level, level, level, level), 0, 1);
  for (const key of ["low", "mid", "high"])
    assert.ok(bands[key] >= (last?.[key] ?? 0) && bands[key] <= 1);
  last = bands;
}
const noBass = bandHeights(Uint8Array.of(255, 0, 180, 200), 0, 1);
assert.equal(noBass.low, 0);
assert.ok(noBass.mid > 0.4 && noBass.high > 0.75);
// Bass alone keeps its own height and barely leaks into the mids.
const bassOnly = bandHeights(Uint8Array.of(230, 180, 0, 0), 0, 1);
assert.ok(bassOnly.low > 0.6 && !bassOnly.mid && !bassOnly.high);
// Narrow columns share a bass cycle, but a hat stays sharp.
const pulse = new Uint8Array(80);
pulse.set([255, 200, 0, 200], 40);
assert.equal(bandHeights(pulse, 8, 9).low, 0);
assert.ok(bandHeights(pulse, 12, 13, undefined, 9).low > 0.2);
assert.equal(bandHeights(pulse, 12, 13, undefined, 9).high, 0);
// Bass must never show before the kick that makes it, at any zoom.
const kick = new Uint8Array(400);
for (let i = 50; i < 100; i++) kick.set([230, 180, 60, 40], i * 4);
for (const step of [0.3, 1, 2.5])
  for (let end = 50; end > 40; end -= step)
    assert.equal(bandHeights(kick, end - step, end, undefined, 8).low, 0);
assert.equal(
  bandHeights(kick, 50, 51, undefined, 8).low,
  bandHeights(kick, 70, 71, undefined, 8).low,
  "A kick must reach full height in its first column",
);
const hard = Uint8Array.of(255, 155, 134, 101);
const soft = Uint8Array.of(255, 60, 49, 30);
assert.ok(
  envelope(hard, 0, 1) > envelope(soft, 0, 1) + 0.18,
  "Repeated peaks must still show variation",
);
const row = new Uint8Array(400);
row.set(hard);
assert.ok(envelope(row, 0, 100) < 0.45 * envelope(hard, 0, 1));
assert.deepEqual(envelope(row, 0.21, 0.4), envelope(hard, 0.21, 0.4));
for (let a = 0; a < 4; a++)
  for (let b = 0; b < 4; b++) {
    const down = a * 4 + 16 * b;
    assert.equal(division(down, a, b), 64);
    assert.equal(division(down + 64, a, b), 64);
    assert.equal(division(down, a, b, false), 16);
    assert.equal(division(down + 16, a, b), 16);
    assert.equal(division(down + 4, a, b), 4);
    assert.equal(division(down + 3, a, b), 1);
  }
console.log(
  "PASS waveform contrast, silence, peak pooling and all phrase offsets",
);

const quiet = Uint8Array.from(
  Array.from({ length: 400 }, () => [144, 88, 67, 40]).flat(),
);
quiet.set([255, 255, 80, 20], 0);
const loud = Uint8Array.from(
  Array.from({ length: 400 }, () => [255, 180, 135, 85]).flat(),
);
assert.equal(waveScale(loud), 1);
assert.equal(waveScale(new Uint8Array(1024)), 1);
assert.ok(waveScale(quiet) > 2 && waveScale(quiet) <= 4);
const gain = waveScale(quiet);
assert.ok(envelope(quiet, 3, 4, gain) > 0.67);
assert.ok(envelope(quiet, 0, 1, gain) < 0.98);
assert.equal(envelope(quiet, 3, 4, gain), envelope(quiet, 99, 100, gain));
// Quiet fitting must not turn moderate hats into a white block.
const hats = Uint8Array.of(130, 0, 0, 65);
// Faint hiss under a loud track stays faint.
const hiss = Uint8Array.from(
  Array.from({ length: 400 }, () => [255, 180, 135, 30]).flat(),
);
assert.ok(bandHeights(hiss, 0, 1, bandLevels(hiss)).high < 0.03);
assert.ok(bandHeights(hats, 0, 1).high < 0.35);
assert.deepEqual(
  rgbColumn(hats, 0, 1, 4).ink,
  rgbColumn(hats, 0, 1).ink,
  "Fitting a quiet track must not change its colours",
);
// Each band is drawn against its own level in the track.
const track = (treble) =>
  Uint8Array.from(
    Array.from({ length: 400 }, () => [255, 180, 135, treble]).flat(),
  );
const dull = bandLevels(track(100)),
  bright = bandLevels(track(130));
assert.ok(dull[2] < bright[2]);
assert.equal(dull[0], bright[0]);
assert.ok(
  bandHeights(track(100), 0, 1, dull).high >
    bandHeights(track(100), 0, 1, bright).high,
);
for (const bands of [
  stackedBands(loud, 0, 9, bandLevels(loud)),
  classicBands(loud, 0, 9),
])
  assert.ok(
    0 < bands.low &&
      bands.low < bands.mid &&
      bands.mid < bands.high &&
      bands.high <= 1,
  );
assert.equal(
  classicBands(loud, 0, 9).high,
  envelope(loud, 0, 9),
  "Classic shares out the plain outline",
);
const dense = Uint8Array.of(255, 199, 133, 105);
assert.ok(
  envelope(dense, 0, 1) < 0.9,
  "Sustained dense bands leave visible headroom",
);
