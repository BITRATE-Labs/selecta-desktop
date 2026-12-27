import test from "node:test";
import { markers } from "../src/markers.ts";
import {
  original,
  assignPad,
  moveMarker,
  inverse,
  changeMarker,
  newMarker,
} from "../src/marker-edits.ts";
import assert from "node:assert/strict";
import { cursorFrame, shiftGrid, barBeat } from "../src/editor-time.ts";
import {
  shiftMarkers,
  previewMarkers,
  reviseMarker,
} from "../src/anatomy-edits.ts";

test("a clipped downbeat still starts bar one and accepts cues at zero", () => {
  const beat = (48000 * 60) / 174;
  const grid = 66167;
  assert.equal(barBeat(0, grid, beat), "1.1");
  assert.equal(barBeat(grid, grid, beat), "2.1");
  assert.equal(cursorFrame(12, grid, beat, 9732414, beat), 0);
  assert.equal(cursorFrame(12, grid, beat, 9732414, -1), 12);
  assert.equal(cursorFrame(0, beat * 4 - 384, beat, 9732414, beat), 0);
  assert.equal(
    cursorFrame(0, beat * 4 - 385, beat, 9732414, beat),
    Math.round(beat - 385),
  );
  assert.equal(barBeat(0, beat * 4 - 385, beat), "");
});

test("moving the grid earlier wraps at the track edge", () => {
  assert.equal(shiftGrid(0, -100, 100, 800), 300);
  assert.equal(shiftGrid(0, -100, 100, 200), null);
});
test("moving a drop retires the original and preserves its delayed bass interval", () => {
  const drop = { kind: "drop", at: 1000, bass_at: 1800, origin: "detected" };
  const draft = { edits: [], primary: null, anchor: null };
  assert.deepEqual(shiftMarkers(draft, [drop], 0, 1400, 3000, "one").edits, [
    {
      original: { kind: "drop", at: 1000 },
      replacement: { kind: "drop", at: 1400, bass_at: 2200, origin: "manual" },
    },
  ]);
  assert.equal(shiftMarkers(draft, [drop], 0, 2300, 3000, "one"), undefined);
  assert.equal(
    shiftMarkers(draft, [drop, { ...drop, at: 2000 }], 0, 1400, 3000, "one"),
    undefined,
  );
});

test("waveform pointer picks a beat within reach, or else the exact place", () => {
  assert.equal(cursorFrame(1091, 100, 500, 3000, 50), 1100);
  assert.equal(cursorFrame(1350, 100, 500, 3000, 250), 1100);
  assert.equal(cursorFrame(1091.4, 100, 500, 3000, -1), 1091);
  assert.equal(cursorFrame(3000, 100, 500, 3000, -1), 2999);
  assert.equal(cursorFrame(1151, 100, 500, 3000, 50), 1151);
  assert.equal(cursorFrame(1150, 100, 500, 3000, 50), 1100);
  assert.equal(cursorFrame(123, 0, Infinity, 3000, 50), 123);
});

test("grid edits replace a detected marker once and preserve an exact free placement", () => {
  const drop = { at: 1000, kind: "drop", origin: "detected", bass_at: 1200 };
  const next = { at: 2000, kind: "phrase", origin: "estimated" };
  const rows = [drop, next];
  const edits = shiftMarkers(
    { edits: [], primary: null, anchor: null },
    [drop],
    0,
    1091,
    3000,
    "one",
  ).edits;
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

test("an occupied pad swaps the full pair in one undo without touching their text or ranges", () => {
  const song = {
    mine: {
      cues: [
        { key: "a", at: 10, slot: 0, memory: true, name: "Loop", end: 90 },
        { key: "b", at: 20, slot: 1, name: "Vocal" },
      ],
    },
    notes: {
      on: { a: { text: "First" }, b: { text: "Second", hover: true } },
      places: [{ key: "c", at: 30, name: "Spot" }],
    },
  };
  const [a, b, c] = markers(song);
  const [saved] = original(song, a);
  const edits = assignPad(song, saved, 1);
  assert.deepEqual(
    edits.map(({ key, now }) => [
      key,
      now.pad,
      now.memory,
      now.note,
      now.hover,
      now.end,
    ]),
    [
      ["a", 1, true, "First", false, 90],
      ["b", 0, false, "Second", true, null],
    ],
  );
  assert.deepEqual(
    inverse(edits).map((p) => p.now),
    [saved.was, original(song, b)[0].was],
  );
  const single = assignPad(song, original(song, c)[0], 1);
  assert.deepEqual(
    single.map((p) => [p.now.pad, p.now.memory]),
    [
      [1, false],
      [null, true],
    ],
  );
  assert.deepEqual(inverse(inverse(single)), single);
  assert.equal(song.mine.cues[1].slot, 1);
});
test("paired imports edit both real keys and move to one own marker", () => {
  const art = { ink: "sky", icon: "vocal" };
  const song = {
    source: {
      cues: [
        { key: "m", at: 100, name: "Verse", end: 160 },
        { key: "h", at: 100, slot: 11, name: "" },
      ],
    },
    mine: { styles: { m: art } },
    notes: { on: { m: { text: "One", hover: true }, h: { text: "Two" } } },
  };
  const [joined] = markers(song);
  assert.equal(joined.with, "m");
  const saved = original(song, joined);
  assert.deepEqual(
    saved.map(({ key, was: s }) => [
      key,
      s.pad,
      s.memory,
      s.name,
      s.end,
      s.art,
      s.note,
      s.hover,
    ]),
    [
      ["h", 11, false, "", null, null, "Two", false],
      ["m", null, true, "Verse", 160, art, "One", true],
    ],
  );
  const look = changeMarker(saved, { note: "Both", art, hover: true });
  assert.ok(
    look.every(
      (p) => p.now.art === art && p.now.note === "Both" && p.now.hover,
    ),
  );
  const [copy, ...hidden] = moveMarker(song, joined, 200);
  assert.match(copy.key, /^mine-[a-f0-9]{16}$/);
  assert.deepEqual(copy.now, {
    at: 200,
    end: 260,
    name: "Verse",
    pad: 11,
    memory: true,
    art,
    note: "Two\nOne",
    hover: true,
    hidden: false,
  });
  assert.deepEqual(hidden, changeMarker(saved, { hidden: true }));
  assert.deepEqual(
    inverse(hidden).map((p) => p.now),
    saved.map((p) => p.was),
  );
  assert.equal(inverse([copy])[0].now, null);
  assert.equal(song.source.cues[0].at, 100);
});
test("new markers can take the live position and undo restores the actual returned state", () => {
  const fresh = newMarker();
  assert.equal(fresh.now.at, undefined);
  const stored = {
    ...fresh,
    now: { ...fresh.now, at: 587, note: "Local\nOther" },
  };
  assert.deepEqual(inverse([stored])[0], {
    key: fresh.key,
    was: stored.now,
    now: null,
  });
  assert.equal(
    markers({ notes: { places: [{ key: "a", at: 1, slot: null }] } })[0].memory,
    false,
  );
});
