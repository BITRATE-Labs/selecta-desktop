import test from "node:test";
import assert from "node:assert/strict";
import { firstDropRange, predictionFrames } from "../src/buffer-hints.ts";

const beat = 24000;
const deck = {
  id: "track",
  length: 512 * beat,
  marks: { bpm: 120, grid: 0, cue: 2 * beat, drop: 160 * beat },
};
const song = {
  id: "track",
  mine: { cues: [{ key: "hot", slot: 1, at: 7 * beat }] },
  phrases: [
    { at: 64 * beat, kind: "phrase", origin: "estimated" },
    { at: 128 * beat, kind: "hype", origin: "estimated" },
    { kind: "drop", at: 160 * beat, origin: "manual" },
    { kind: "drop", at: 320 * beat, origin: "detected" },
  ],
};
test("prioritize loaded pairs, 96-beat approach, first drop, start, pads and later drops", () => {
  const group = [
    { id: "track", at: 110 * beat },
    { id: "other", at: 20 * beat },
  ];
  const frames = predictionFrames(
    deck,
    song,
    [group],
    ["track", "other"],
    "one",
  );
  assert.deepEqual(
    frames.map((n) => n / beat),
    [110, 64, 160, 0, 2, 7, 320],
  );
  assert.equal(
    predictionFrames(deck, song, [group], ["track"], "one")[0],
    64 * beat,
  );
});
test("hints are finite, distinct, bounded and keep space for core positions", () => {
  const groups = Array.from({ length: 16 }, (_, i) => [
    { id: "track", at: (i + 3) * beat },
    { id: "other", at: 0 },
  ]);
  const frames = predictionFrames(
    deck,
    song,
    groups,
    ["track", "other"],
    "drop",
  );
  assert.ok(
    frames.length <= 8 && frames.includes(0) && frames.includes(64 * beat),
  );
  assert.equal(new Set(frames).size, frames.length);
  assert.ok(
    frames.every((n) => Number.isSafeInteger(n) && n >= 0 && n < deck.length),
  );
});
test("a resolved empty timeline clears stale prefetch targets", () => {
  assert.deepEqual(
    predictionFrames(deck, { ...song, phrases: [] }, [], [], "drop"),
    [0, 2 * beat, 7 * beat],
  );
});

test("the opening build includes hype even with a later preferred drop", () => {
  const hz = 48000;
  assert.deepEqual(
    firstDropRange(deck, { ...song, primary_drop: 320 * beat }, hz),
    [64 * beat, 160 * beat],
  );
  const phrases = [
    { kind: "drop", at: 16 * beat, origin: "estimated" },
    { kind: "drop", at: 48 * beat, origin: "manual" },
  ];
  assert.deepEqual(firstDropRange(deck, { phrases }, hz), [0, 48 * beat]);
  assert.equal(firstDropRange(deck, { phrases: [] }, hz), undefined);
  assert.equal(
    firstDropRange({ ...deck, has_grid: false }, song, hz),
    undefined,
  );
});
