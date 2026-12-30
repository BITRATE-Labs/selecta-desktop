import assert from "node:assert/strict";
import { log } from "node:console";
import {
  bandHeights as heldHeights,
  bandLevels,
  bandReach,
  classicBands,
  envelope,
  heldBands,
  keepSwings,
  columnHeight,
  overviewHeight,
  rgbColumn,
  rgbOverview,
  stackedBands,
  swingColumn,
  readWave,
  detailOf,
  swingsOf,
  waveScale,
} from "../src/wave-envelope.ts";

// One moving 3 Band column, as the painter asks for a whole strip of them.
const bandHeights = (raw, first, end, reach, decay = 1, gain = 1) =>
  heldHeights(heldBands(raw, first, end, decay, gain), first, end, reach);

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
assert.ok(bassOnly.low > 0.5 && !bassOnly.mid && !bassOnly.high);
// A hit stands at full height at once, then sinks without ever rising.
const pulse = new Uint8Array(400);
pulse.set([255, 200, 160, 200], 40);
let last = 1;
for (let at = 10; at < 60; at++) {
  const now = bandHeights(pulse, at, at + 1, undefined, 9);
  assert.ok(now.low > 0 && now.low < last);
  last = now.low;
}
assert.ok(last < 0.02, "A hit must clear before the next bar");
assert.equal(bandHeights(pulse, 9, 10, undefined, 9).low, 0);
// Rekordbox draws the white tip of a typical snare this tall. A fit to the
// average error alone stops at 0.63.
const snare = new Uint8Array(400);
snare.set([255, 150, 170, 140], 40);
const tip = bandHeights(snare, 10, 11, undefined, 9).high;
assert.ok(tip > 0.7 && tip < 0.8, String(tip));
// Highs sink faster than lows, so the next hat or snare stands clear.
const fall = heldBands(pulse, 10, 30, 9);
const at = (bin, band) => fall.bands[3 * (bin - fall.from) + band];
assert.ok(at(19, 2) / at(10, 2) < 0.45 * (at(19, 0) / at(10, 0)));
// Two columns that meet inside a bin must not both show it.
assert.equal(bandHeights(pulse, 8.5, 10.5, undefined, 9).low, 0);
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
// Faint hiss under a loud track stays faint, and a quiet track is raised.
const hiss = Uint8Array.from(
  Array.from({ length: 400 }, () => [255, 180, 135, 30]).flat(),
);
assert.ok(bandHeights(hiss, 0, 1, bandReach(hiss)).high < 0.03);
assert.ok(
  bandHeights(quiet, 3, 4, bandReach(quiet), 1, gain).mid >
    2 * bandHeights(quiet, 3, 4).mid,
);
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
assert.ok(bandLevels(track(100))[2] < bandLevels(track(130))[2]);
assert.equal(bandLevels(track(100))[0], bandLevels(track(130))[0]);
const dull = bandReach(track(100)),
  bright = bandReach(track(130));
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

// The RGB overview of a steady beat must not fill up as it gets narrower.
const beats = new Uint8Array(4 * 17880);
for (let i = 0; i < 17880; i += 40) beats.set([255, 220, 160, 140], i * 4);
const mean = (width) => {
  const step = 17880 / width;
  let sum = 0;
  for (let x = 0; x < width; x++)
    sum += rgbOverview(beats, x * step, (x + 1) * step).height;
  return sum / width;
};
assert.ok(mean(1788) < 0.4);
assert.ok(Math.abs(mean(300) - mean(1788)) < 0.02);

// Muted stem outlines and deck colour skip unused RGB calculations.
for (const [a, b] of [
  [0, 0.5],
  [0.9, 3],
  [4.5, 38.75],
  [90, 340.75],
  [17879, 17881],
]) {
  for (const gain of [0.55, 1, 1.6]) {
    assert.equal(
      columnHeight(beats, a, b, gain),
      rgbColumn(beats, a, b, gain, 20, 14).height,
    );
    assert.equal(
      overviewHeight(beats, a, b, gain),
      rgbOverview(beats, a, b, gain).height,
    );
  }
}

// A short percussion hit can tint nearby sound, but the RGB shading may
// neither lead the hit nor leave a trail in the silence after it.
const beat = Uint8Array.of(0, 0, 0, 0, 255, 220, 160, 140, 0, 0, 0, 0);
const shade = (i) => rgbColumn(beat, i, i + 1, 1, 12, 5, true);
assert.equal(shade(0).height, 0);
assert.ok(shade(1).height > 0.5 && shade(1).height < 1);
assert.equal(shade(2).height, 0);
assert.deepEqual(shade(1).ink, rgbColumn(beat, 1, 2, 1, 12, 5).ink);

// The sound itself: only for the bins it was measured with.
const swung = new Uint8Array(400).fill(200),
  pairs = new Uint8Array(200);
for (let i = 0; i < 200; i += 2) pairs.set(i < 40 ? [255, 64] : [160, 144], i);
assert.equal(swingColumn(swung), undefined, "Old data has no swings");
keepSwings(swung);
keepSwings(swung, new Uint8Array());
keepSwings(swung, new Uint8Array(198));
assert.equal(swingsOf(swung), undefined, "Swings must fit the bins");
keepSwings(swung, pairs);
assert.equal(swingsOf(swung), pairs);
const [top, bottom] = swingColumn(swung)(3, 4);
// Signed detail travels beside the original bands. A hit at the end of
// the first coarse bin must not spread across the other three quarters.
const display = Uint8Array.of(
  83,
  87,
  86,
  1,
  1,
  0,
  0,
  0,
  255,
  200,
  180,
  100,
  128,
  128,
  128,
  128,
  128,
  128,
  128,
  128,
  255,
  64,
);
const picture = readWave(display.buffer);
assert.equal(picture.arriving, false);
assert.deepEqual([...picture.bins], [255, 200, 180, 100]);
assert.deepEqual([...swingsOf(picture.bins)], [128, 128]);
assert.equal(detailOf(picture.bins).length, 8);
const trace = swingColumn(picture.bins);
assert.deepEqual(trace(0, 0.75), [0, 0]);
assert.deepEqual(trace(0.75, 1), [top, bottom]);
assert.deepEqual(trace(0, 1), [top, bottom]);
assert.throws(() => readWave(display.slice(0, -1).buffer));
assert.ok(Math.abs(top - 0.9) < 1e-9 && bottom < -0.22 && bottom > -0.24);
assert.deepEqual(
  swingColumn(swung, 4)(3, 4),
  [top, bottom],
  "A track that already reaches full scale is not raised into clipping",
);
const above = swingColumn(swung)(30, 31);
assert.ok(above[1] > 0, "A column need not touch the middle line");
assert.ok(swingColumn(swung)(19, 24)[0] > 0.8);
assert.deepEqual(
  swingColumn(swung)(18, 30),
  [top, bottom],
  "Wide columns still show a hit at their start",
);
// A high zoom can spread a single measurement over six screen pixels.
const fine = swingColumn(swung);
const slope = Array.from(
  { length: 6 },
  (_, i) => fine(19.5 + i / 6, 19.5 + (i + 1) / 6)[0],
);
assert.ok(
  slope.every((v, i) => !i || v < slope[i - 1]),
  "Zoom interpolates between adjacent peaks",
);
assert.ok(slope[0] < top && slope[5] > above[0], "No overshoot");
const tailBins = new Uint8Array(40).fill(128);
tailBins.set([255, 64], 38);
const lateHit = new Uint8Array(80);
keepSwings(lateHit, tailBins);
assert.deepEqual(
  swingColumn(lateHit)(0, 20),
  [top, bottom],
  "The last transient in a wide pixel is visible",
);
// A stem is raised like the full track behind it, and no further.
const stem = new Uint8Array(400).fill(60);
keepSwings(stem, new Uint8Array(200).fill(160));
assert.ok(
  swingColumn(stem, 4)(3, 4)[0] > 3 * swingColumn(stem, 4, swung)(3, 4)[0],
);
const faint = new Uint8Array(400).fill(60);
keepSwings(faint, new Uint8Array(200).fill(160));
assert.ok(swingColumn(faint, 2)(3, 4)[0] > 1.99 * swingColumn(faint)(3, 4)[0]);
const still = new Uint8Array(400);
keepSwings(still, new Uint8Array(200).fill(128));
for (const at of [3, 500])
  assert.ok(
    swingColumn(still, 4)(at, at + 1).every((v) => !v),
    "Silence",
  );
log("PASS waveform contrast, silence and peak pooling");
