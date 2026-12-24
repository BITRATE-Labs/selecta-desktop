import test from "node:test";
import assert from "node:assert/strict";
import { cursorFrame, downbeatShift, barBeat } from "../src/editor-time.ts";
import {
  shiftMarkers,
  previewMarkers,
  reviseMarker,
  movePhrase,
} from "../src/anatomy-edits.ts";

test("a clipped downbeat still starts bar one and accepts cues at zero", () => {
  const beat = (48000 * 60) / 174;
  const grid = 66167;
  assert.equal(barBeat(0, grid, beat), "1.1");
  assert.equal(barBeat(grid, grid, beat), "2.1");
  assert.equal(cursorFrame(12, grid, beat, 9732414, false), 0);
  assert.equal(cursorFrame(12, grid, beat, 9732414, true), 12);
  assert.equal(cursorFrame(0, beat * 4 - 384, beat, 9732414, false), 0);
  assert.equal(
    cursorFrame(0, beat * 4 - 385, beat, 9732414, false),
    Math.round(beat - 385),
  );
  assert.equal(barBeat(0, beat * 4 - 385, beat), "");
});

test("a distant beat becomes one without adopting the cursor's timing error", () => {
  const beat = (48000 * 60) / 174;
  const grid = 49632;
  const origin = { grid, bar_offset: 0, phrase_offset: 0 };
  const target = Math.round(grid + 123 * beat);
  const shifted = downbeatShift(origin, beat, 9000000, { at: target + 300 });
  assert.equal(shifted.grid, Math.round(grid - beat));
  assert.equal(barBeat(target, shifted.grid, beat).split(".")[1], "1");
  assert.deepEqual(
    downbeatShift(origin, beat, 9000000, { at: grid + 64 * beat }),
    { ...origin, wraps: 0 },
  );
});
test("moving beat one earlier wraps at the track edge", () => {
  const origin = { grid: 0, bar_offset: 0, phrase_offset: 0 };
  assert.deepEqual(downbeatShift(origin, 100, 800, { by: -1 }), {
    grid: 300,
    bar_offset: 3,
    phrase_offset: 3,
    wraps: 1,
  });
  assert.equal(downbeatShift(origin, 100, 200, { by: -1 }), null);
});
test("moving a drop retires the original and preserves its delayed bass interval", () => {
  const drop = { kind: "drop", at: 1000, bass_at: 1800, origin: "detected" };
  assert.deepEqual(movePhrase([], [drop], 0, 1400, 100, 3000), [
    {
      original: { kind: "drop", at: 1000 },
      replacement: { kind: "drop", at: 1400, bass_at: 2200, origin: "manual" },
    },
  ]);
  assert.equal(movePhrase([], [drop], 0, 2300, 100, 3000), undefined);
  assert.equal(
    movePhrase([], [drop, { ...drop, at: 2000 }], 0, 1400, 100, 3000),
    undefined,
  );
});

test("waveform pointer picks the closest beat, with Alt for exact placement", () => {
  assert.equal(cursorFrame(1091, 100, 500, 3000, false), 1100);
  assert.equal(cursorFrame(1350, 100, 500, 3000, false), 1100);
  assert.equal(cursorFrame(1091.4, 100, 500, 3000, true), 1091);
  assert.equal(cursorFrame(3000, 100, 500, 3000, true), 2999);
  assert.equal(cursorFrame(123, 0, Infinity, 3000, false), 123);
});

test("grid edits replace a detected marker once and preserve an exact free placement", () => {
  const drop = { at: 1000, kind: "drop", origin: "detected", bass_at: 1200 };
  const next = { at: 2000, kind: "phrase", origin: "estimated" };
  const rows = [drop, next];
  const edits = movePhrase([], rows, 0, 1091, 100, 3000);
  const moved = { ...drop, origin: "manual", at: 1091, bass_at: 1291 };
  assert.deepEqual(previewMarkers(rows, edits, 0, 3000), [moved, next]);
  assert.deepEqual(previewMarkers(rows, edits, 5, 3000), [
    moved,
    { ...next, at: 2005 },
  ]);
  assert.deepEqual(
    previewMarkers(rows, reviseMarker(edits, moved, undefined), 0, 3000),
    [next],
  );
  assert.deepEqual(previewMarkers(rows, edits, undefined, 3000), [moved]);
});

test("following moves stop at a confirmed marker and keep delayed bass and primary together", () => {
  const rows = [
    { at: 100, kind: "phrase", origin: "estimated" },
    { at: 500, kind: "drop", origin: "detected", bass_at: 565 },
    { at: 820, kind: "phrase", origin: "estimated" },
    { at: 1500, kind: "break", origin: "manual" },
  ];
  const edits = reviseMarker([], undefined, rows[3]);
  const result = shiftMarkers(
    { edits, primary: 500, anchor: null },
    rows,
    1,
    540,
    2000,
    "following",
  );
  assert.equal(result.primary, 540);
  assert.deepEqual(
    result.edits.map((e) => e.replacement.at).sort((a, b) => a - b),
    [540, 860, 1500],
  );
  assert.equal(
    result.edits.find((e) => e.replacement.at === 540).replacement.bass_at,
    605,
  );
  assert.equal(
    shiftMarkers(
      { edits, primary: 500, anchor: null },
      rows,
      1,
      1200,
      2000,
      "following",
    ),
    undefined,
  );
  const all = shiftMarkers(
    { edits, primary: 500, anchor: 1500 },
    rows,
    1,
    490,
    2000,
    "all",
  );
  assert.equal(all.anchor, 1490);
  assert.deepEqual(
    all.edits.map((e) => e.replacement.at).sort((a, b) => a - b),
    [90, 490, 810, 1490],
  );
  assert.equal(
    shiftMarkers(
      { edits, primary: null, anchor: null },
      rows,
      1,
      300,
      2000,
      "all",
    ),
    undefined,
  );
});

test("group moves can land on another marker's old frame without consuming its edit", () => {
  const rows = [100, 200, 300].map((at) => ({
    at,
    kind: "phrase",
    origin: "manual",
  }));
  const edits = rows.map((replacement) => ({ replacement }));
  const result = shiftMarkers(
    { edits, primary: null, anchor: 100 },
    rows,
    0,
    200,
    500,
    "all",
  );
  assert.deepEqual(
    result.edits.map((e) => e.replacement.at),
    [200, 300, 400],
  );
  assert.equal(result.anchor, 200);
  assert.equal(
    shiftMarkers(
      { edits, primary: null, anchor: 100 },
      rows,
      0,
      200,
      400,
      "all",
    ),
    undefined,
  );
  assert.equal(
    shiftMarkers(
      { edits, primary: null, anchor: 100 },
      rows,
      0,
      200,
      500,
      "one",
    ),
    undefined,
  );
});

test("a single correction holds the next counted boundary in place", () => {
  const rows = [
    { at: 100, kind: "drop", origin: "detected" },
    { at: 6500, kind: "phrase", origin: "estimated" },
  ];
  const result = shiftMarkers(
    { edits: [], primary: 100, anchor: null },
    rows,
    0,
    200,
    10000,
    "one",
  );
  assert.deepEqual(
    result.edits.map((e) => e.replacement.at),
    [200, 6500],
  );
  assert.equal(result.primary, 200);
});
