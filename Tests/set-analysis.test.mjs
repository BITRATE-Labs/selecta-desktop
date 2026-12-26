import test from "node:test";
import assert from "node:assert/strict";
import { detectDoubles, mainSet, suggestRange } from "../src/set-analysis.ts";

const hz = 48000;
const span = (start, end) => ({ start: start * hz, end: end * hz });
const play = (side, id, start, end) => ({ side, id, ...span(start, end) });

test("only isolated short edges are trimmed, including repeated false starts", () => {
  const rows = [
    play(0, "test", 2, 4),
    play(1, "cue", 14, 19),
    play(0, "a", 30, 100),
    play(1, "b", 45, 62),
    play(2, "c", 108, 112),
    play(1, "d", 150, 250),
    play(0, "test", 270, 300),
  ];
  assert.deepEqual(suggestRange(rows, 320 * hz, 10, 30), span(30, 250));
  assert.deepEqual(suggestRange(rows, 320 * hz, 10, 0), span(2, 300));
  assert.deepEqual(suggestRange(rows, 320 * hz, 21, 30), span(2, 300));
});

test("a brief break at either edge stays inside the set", () => {
  assert.deepEqual(
    suggestRange(
      [play(1, "b", 18, 98), play(0, "a", 4, 9), play(0, "c", 107, 111)],
      120 * hz,
      10,
      30,
    ),
    span(4, 111),
  );
});

test("no clear main section preserves the audible range, or the full silent take", () => {
  assert.deepEqual(suggestRange([], 60 * hz, 10, 30), span(0, 60));
  assert.deepEqual(
    suggestRange([play(0, "a", 3, 12), play(0, "b", 30, 50)], 60 * hz, 10, 30),
    span(3, 50),
  );
});

test("minimum duration applies after clipping, with no duplicate song or pair", () => {
  const rows = [
    play(0, "a", 1, 65),
    play(1, "b", 5, 45),
    play(2, "a", 2, 60),
    play(3, "c", 29, 55),
  ];
  assert.deepEqual(detectDoubles(rows, span(12, 50), 16), [
    { a: "a", b: "b", ...span(12, 45) },
    { a: "a", b: "c", ...span(29, 50) },
    { a: "b", b: "c", ...span(29, 45) },
  ]);
  assert.deepEqual(detectDoubles(rows, span(30, 45), 16), []);
});

test("separate overlaps never add up to a sustained pair", () => {
  const rows = [
    play(0, "a", 0, 120),
    play(1, "b", 0, 10),
    play(1, "b", 11, 21),
    play(1, "b", 25, 45),
    play(1, "b", 60, 91),
    play(1, "c", 120, 140),
  ];
  assert.deepEqual(detectDoubles(rows, span(0, 140), 16), [
    { a: "a", b: "b", ...span(25, 45) },
    { a: "a", b: "b", ...span(60, 91) },
  ]);
});

test("main set ignores long sound checks and keeps breaks inside the performance", () => {
  const rows = [
    play(0, "a", 0, 190),
    play(0, "b", 610, 780),
    play(0, "c", 2100, 2700),
    play(1, "d", 2720, 4620),
  ];
  assert.deepEqual(mainSet(rows, 6354 * hz), span(2100, 4620));
});
