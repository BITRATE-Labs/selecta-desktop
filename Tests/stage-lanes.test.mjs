import assert from "node:assert/strict";
import test from "node:test";
import { deckLanes, laneCount, laneTimes } from "../src/stage-lanes.ts";
import { parseLayout } from "../src/stage-layout.ts";
import { streamLayout } from "../src/stream-layout.ts";
import { layersOf } from "../src/visual-show.ts";

const deck = (change) => ({
  ...{ id: "a", length: 1000, playing: true, private: false },
  ...{ fader: 1, assign: 0, parts: 31 },
  ...change,
});
/** Runs the lanes at 50 frames a second and keeps the lowest and highest. */
function play() {
  const lanes = deckLanes();
  let t = 0;
  return (ms, decks, { master = 0.5, cross = 0 } = {}) => {
    const seen = decks.map(() => ({ low: 1, high: 0, last: 0 }));
    for (const end = t + ms; t < end;) {
      t += 20;
      lanes.step(decks, master, cross, t, 20);
      decks.forEach((d, i) => {
        const now = lanes.alpha(i, d.id);
        seen[i].low = Math.min(seen[i].low, now);
        seen[i].high = Math.max(seen[i].high, now);
        seen[i].last = now;
      });
    }
    return seen;
  };
}

test("a lane fades in with its track and leaves two seconds after it", () => {
  const run = play();
  assert.equal(run(1000, [deck({ fader: 0 })])[0].high, 0);
  const [half] = run(laneTimes.in / 2, [deck()]);
  assert.ok(half.last > 0.3 && half.last < 0.7);
  assert.equal(run(laneTimes.in, [deck()])[0].last, 1);
  assert.equal(laneTimes.hold, 2000);
  assert.equal(run(1980, [deck({ fader: 0 })])[0].low, 1);
  const [leaving] = run(laneTimes.out / 2, [deck({ fader: 0 })]);
  assert.ok(leaving.last > 0.2 && leaving.last < 0.8);
  assert.equal(run(laneTimes.out, [deck({ fader: 0 })])[0].last, 0);
});

test("cuts, stops and quiet breaks shorter than two seconds never show", () => {
  const run = play();
  run(1000, [deck()]);
  for (const gap of [{ fader: 0 }, { playing: false }, { parts: 0 }]) {
    assert.equal(run(1500, [deck(gap)])[0].low, 1);
    assert.equal(run(100, [deck()])[0].low, 1);
  }
  // The level says nothing here: a silent break on an open fader stays.
  assert.equal(run(9000, [deck()])[0].low, 1);
});

test("the fader, the crossfader, the master and the stems open a lane", () => {
  for (const [change, out] of [
    [{ fader: 0.02 }],
    [{ playing: false }],
    [{ parts: 0 }],
    [{ private: true }],
    [{ private: undefined }],
    [{ id: "" }],
    [{ length: 0 }],
    [{ assign: -1 }, { cross: 1 }],
    [{}, { master: 0 }],
  ])
    assert.equal(play()(3000, [deck(change)], out)[0].high, 0);
  assert.equal(play()(3000, [deck({ fader: 0.1 })])[0].last, 1);
});

test("a hidden or replaced track leaves at once", () => {
  const run = play();
  run(1000, [deck()]);
  assert.equal(run(20, [deck({ private: true })])[0].last, 0);
  run(1000, [deck()]);
  assert.ok(run(20, [deck({ id: "b" })])[0].last < 0.1);
});

test("each deck keeps its own lane", () => {
  const run = play();
  const off = deck({ fader: 0 });
  assert.deepEqual(
    run(3000, [off, deck(), off, deck()]).map((d) => d.last),
    [0, 1, 0, 1],
  );
});

test("there is a lane for each deck in view, and more when more are used", () => {
  const decks = (...used) =>
    Array.from({ length: 8 }, (_, i) =>
      deck({ id: used.includes(i) ? "x" : "" }),
    );
  assert.equal(laneCount(2, decks()), 2);
  assert.equal(laneCount(2, decks(0, 1)), 2);
  assert.equal(laneCount(4, decks(0)), 4);
  assert.equal(laneCount(2, decks(2)), 4);
  assert.equal(laneCount(4, decks(6)), 8);
  assert.equal(laneCount(undefined, decks()), 4);
});

test("names are off until the DJ asks, also in older layouts", () => {
  const wave = (layout) =>
    parseLayout(layout).zones.find((z) => z.content === "waveform");
  assert.equal(wave(streamLayout).trackNames, false);
  const credits = {
    ...{ id: "Playing1", content: "deck", display: "playing" },
    ...{ rect: [45, 151, 538, 227], titles: "audible", overlay: true },
  };
  const older = (change) => ({
    ...streamLayout,
    zones: [
      ...streamLayout.zones.map((z) =>
        z.content === "waveform" ? { ...z, titles: "audible", waveRows: 4 } : z,
      ),
      { ...credits, ...change },
    ],
  });
  const has = (change) =>
    [parseLayout(older(change)).zones, layersOf(older(change))].map((zones) =>
      zones.some((z) => z.id === "Playing1"),
    );
  assert.equal(wave(older()).trackNames, false);
  assert.deepEqual(has(), [false, false]);
  // The DJ's own credits stay.
  assert.deepEqual(has({ rect: [60, 151, 538, 200] }), [true, true]);
  assert.deepEqual(has({ titles: "always" }), [true, true]);
  assert.throws(
    () =>
      parseLayout({ zones: [{ ...streamLayout.zones[1], trackNames: "yes" }] }),
    /trackNames/,
  );
});
