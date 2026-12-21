import assert from "node:assert/strict";
import { envelope, division, waveScale } from "../src/wave-envelope.ts";

assert.deepEqual(envelope(new Uint8Array(100), 0, 200), {
  height: 0,
  low: 0,
  mid: 0,
});
for (let level = 1, prev = 0; level <= 255; level++) {
  const a = envelope(Uint8Array.of(level, level, 0, 0), 0, 1);
  assert.ok(a.height > prev && a.height < 1);
  assert.ok(Math.abs(a.low - a.height) < 1e-12);
  assert.ok(Math.abs(a.mid - a.height) < 1e-12);
  prev = a.height;
}
const balanced = envelope(Uint8Array.of(230, 155, 155, 155), 0, 1);
assert.ok(balanced.low / balanced.height > 0.38);
assert.ok(balanced.mid > balanced.low && balanced.mid < balanced.height);
assert.equal(envelope(Uint8Array.of(255, 0, 180, 200), 0, 1).low, 0);
const hard = Uint8Array.of(255, 155, 134, 101);
const soft = Uint8Array.of(255, 60, 49, 30);
assert.ok(
  envelope(hard, 0, 1).height > envelope(soft, 0, 1).height + 0.18,
  "Repeated peaks must still show variation",
);
const row = new Uint8Array(400);
row.set(hard);
assert.ok(envelope(row, 0, 100).height < 0.45 * envelope(hard, 0, 1).height);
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
assert.ok(envelope(quiet, 3, 4, gain).height > 0.67);
assert.ok(envelope(quiet, 0, 1, gain).height < 0.98);
assert.equal(
  envelope(quiet, 3, 4, gain).height,
  envelope(quiet, 99, 100, gain).height,
);
const dense = Uint8Array.of(255, 199, 133, 105);
assert.ok(
  envelope(dense, 0, 1).height < 0.9,
  "Sustained dense bands leave visible headroom",
);
