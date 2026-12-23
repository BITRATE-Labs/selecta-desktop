import assert from "node:assert/strict";
import test from "node:test";
import { radioFrame, trackTitle, meterBars } from "../src/radio.ts";

const deck = {
  title: "Rush",
  artist: "Circadian",
  dj: "BASICBIT",
  playing: true,
  level: 0.5,
};
test("only audible decks light up, with a brief hold between hits", () => {
  const both = radioFrame(undefined, [deck, deck], 0.8, 1000);
  assert.deepEqual(
    both.channels.map((c) => c.label),
    ["In mix", "In mix"],
  );
  const silent = { ...deck, level: 0 };
  const gap = radioFrame(both, [silent, { ...deck, playing: false }], 0, 1200);
  assert.deepEqual(
    gap.channels.map((c) => c.label),
    ["In mix", "Paused"],
  );
  assert.equal(gap.channels[0].bars, 0);
  assert.equal(gap.channels[1].bars, 0);
  assert.equal(
    radioFrame(gap, [silent], 0, 1500).channels[0].label,
    "Playing · No signal",
  );
  assert.equal(
    radioFrame(both, [{ ...silent, title: "Other" }], 0, 1100).channels[0]
      .label,
    "Playing · No signal",
  );
  assert.equal(
    radioFrame(undefined, [silent], 0, 100).channels[0].label,
    "Playing · No signal",
  );
});
test("peak history is bounded and the level meter never exceeds its range", () => {
  let frame = radioFrame(undefined, [deck], 0.4, 0);
  for (let i = 1; i <= 120; i++)
    frame = radioFrame(frame, [deck], i / 120, i * 100);
  assert.equal(frame.history.length, 100);
  assert.equal(frame.history.at(-1), 1);
  assert.equal(meterBars(1.4), 17);
  assert.equal(meterBars(0), 0);
  assert.equal(meterBars(NaN), 0);
  assert.ok(meterBars(0.7) > meterBars(0.1));
});
test("remove an artist prefix only when it repeats the known artist", () => {
  assert.equal(
    trackTitle("Circadian - Rush [GTFU] - Final", "Circadian"),
    "Rush [GTFU] - Final",
  );
  assert.equal(trackTitle("Rush - Final", "Circadian"), "Rush - Final");
  assert.equal(trackTitle("Circadian - Rush", null), "Circadian - Rush");
});
