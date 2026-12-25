import assert from "node:assert/strict";
import test from "node:test";
import {
  audible,
  follow,
  meterBars,
  radioFrame,
  songOf,
  trackTitle,
} from "../src/radio.ts";

const deck = {
  id: "aa",
  card: "aa",
  rev: 1,
  pos: 48000,
  speed: 1,
  remaining: 0,
  loop_in: 0,
  loop_out: 0,
  starts: 1,
  length: 480000,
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
test("songs move with the mixer clock between ten updates a second", () => {
  const view = (at: number) => ({
    frame: at,
    master: 0.8,
    decks: [{ ...deck, pos: 48000 + at }],
  });
  let a = follow(undefined, view(0), 1000);
  a = follow(a, view(4800), 1100);
  const now = audible(a, 1150)!;
  assert.equal(now.master, 0.8);
  assert.equal(now.decks[0].id, "aa");
  assert.equal(now.decks[0].level, 0.5);
  assert.ok(Math.abs(now.decks[0].pos - (48000 + 4800 + 2400)) < 1);
  // Sound still on its way to the speakers: the picture waits for it.
  assert.ok(Math.abs(audible(a, 1050)!.decks[0].pos - (48000 + 2400)) < 1);
  // No update for a while means no music is arriving.
  assert.equal(audible(a, 2000), undefined);
  assert.equal(audible(undefined, 0), undefined);
});
test("an empty deck is no song, and a title belongs only to its own track", () => {
  const empty = { ...deck, id: "00", length: 0 };
  const a = follow(undefined, { frame: 0, master: 1, decks: [empty] }, 0);
  assert.equal(audible(a, 0)!.decks[0].id, "");
  const next = { ...deck, card: "bb", title: "Next one" };
  assert.equal(songOf([next], "aa"), undefined);
  assert.equal(songOf([deck], "zz"), undefined);
  assert.deepEqual(
    songOf([next, { ...deck, title: "Circadian - Rush" }], "aa"),
    { title: "Rush", artist: "Circadian" },
  );
  assert.equal(songOf([{ ...deck, title: null }], "aa")!.title, "");
});
