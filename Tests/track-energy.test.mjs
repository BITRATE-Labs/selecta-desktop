import assert from "node:assert/strict";
import test from "node:test";
import { trackEnergy } from "../src/track-energy.ts";

// Match Clip::bands in engine/src/track.rs. Peak is amplitude, the rest RMS.
function wave(frame, length = 8192, gain = 1) {
  const bytes = new Uint8Array(length * 4);
  for (let i = 0; i < length; i++) {
    bytes.set(
      frame(i).map((v) => Math.round(255 * Math.sqrt(v * gain))),
      i * 4,
    );
  }
  return bytes;
}
const song = { id: "local", marks: { bpm: 174 } };
const silent = () => [0, 0, 0, 0];
const pad = () => [0.48, 0.015, 0.17, 0.004];
// Two beats across 256 bins, with off-beat kicks, snares and shorter hats.
function breaks(i) {
  const beat = i % 256;
  const kick = beat < 20 || (beat >= 192 && beat < 211);
  const snare = beat >= 128 && beat < 144;
  const hat = i % 32 < 5;
  return [
    kick || snare ? 0.99 : 0.71,
    kick ? 0.56 : 0.29 + 0.08 * Math.sin(i / 13),
    snare ? 0.43 : 0.19,
    hat || snare ? 0.21 : 0.053,
  ];
}
test("missing, invalid, incomplete and silent waveforms produce no energy tag", () => {
  for (const data of [
    undefined,
    null,
    [],
    new Uint8Array(11),
    wave(breaks, 12),
    wave(breaks, 64001),
    wave((i) => (i >= 1024 && i < 1120 ? breaks(i) : silent())),
    wave(silent),
    wave(breaks, 8192, 0.00001),
    wave(() => [0.99, 0, 0, 0]),
    wave(() => [0, 0.4, 0.3, 0.2]),
    wave((i) => (i === 106 ? breaks(i) : silent())),
  ]) {
    assert.equal(trackEnergy(song, data), undefined);
  }
});
test("remote room previews do not become local energy tags", () => {
  assert.equal(trackEnergy({ ...song, remote: true }, wave(breaks)), undefined);
});
test("one clipped peak in a quiet master does not change the estimate", () => {
  const bins = wave(breaks, 8192, 0.125);
  const before = trackEnergy(song, bins);
  bins.set([255, 190, 150, 90], 4096);
  assert.equal(trackEnergy(song, bins).level, before.level);
});
test("denser arrangements carry progressively more energy", () => {
  const levels = [1, 2, 3, 4, 5, 6, 7, 8].map(
    (n) =>
      trackEnergy(
        song,
        wave((i) => (i % 1024 < n * 128 ? breaks(i) : silent())),
      ).level,
  );
  assert.deepEqual(
    levels,
    levels.toSorted((a, b) => a - b),
  );
  assert.ok(new Set(levels).size >= 4);
});
test("busy breaks outrank sparse hits and a sustained midrange pad at the same tempo", () => {
  const dense = trackEnergy(song, wave(breaks));
  const sparse = trackEnergy(
    song,
    wave((i) => (i % 128 < 10 ? breaks(i) : silent())),
  );
  const sustained = trackEnergy(song, wave(pad));
  assert.ok(dense.level >= 4);
  assert.ok(sparse.level <= 2);
  assert.ok(sustained.level <= 2);
  assert.ok(dense.reason.length > 0);
});
test("a breakdown lowers the score, but short intro and outro silence have little effect", () => {
  const dense = trackEnergy(song, wave(breaks));
  const sections = trackEnergy(
    song,
    wave((i) => (i % 2048 < 1024 ? breaks(i) : pad())),
  );
  assert.ok(sections.level < dense.level);
  const padded = trackEnergy(
    song,
    wave((i) => (i < 256 || i >= 8448 ? silent() : breaks(i - 256)), 8704),
  );
  assert.equal(padded.level, dense.level);
});
test("gain and metadata alone cannot make a different track energy", () => {
  for (const frame of [
    pad,
    breaks,
    (i) => (i % 128 < 10 ? breaks(i) : silent()),
  ]) {
    const normal = trackEnergy(song, wave(frame));
    for (const gain of [0.5, 0.25, 0.0625]) {
      const quieter = trackEnergy(
        { id: "different", title: "Loud", marks: { bpm: 85 } },
        wave(frame, 8192, gain),
      );
      assert.equal(quieter.level, normal.level);
    }
  }
});
test("analysis is deterministic and does not edit the input or depend on sample length", () => {
  const bins = wave(breaks, 64000);
  const copy = bins.slice();
  const result = trackEnergy(song, bins);
  assert.deepEqual(trackEnergy(song, bins), result);
  assert.deepEqual(bins, copy);
  assert.equal(result.level, trackEnergy(song, wave(breaks)).level);
  assert.ok(
    Number.isInteger(result.level) && result.level >= 1 && result.level <= 5,
  );
});
