import test from "node:test";
import assert from "node:assert/strict";
import { gridReview, reviewStore, gridSelector } from "../src/grid-review.ts";

const marks = { bpm: 140, grid: 4800 };
const song = {
  id: "audio-id",
  meta: { SelectaGridSource: "provider" },
  analysis: { ...marks, grid: 7200, recommended: true },
};
const review = gridReview(song, marks, 48000);
test("compare only the local imported grid and ignore harmless timing differences", () => {
  assert.equal(review.detail, "Beat timing 50 ms later");
  assert.equal(review.label, "Beats 50 ms later");
  assert.equal(
    gridReview(song, { ...marks, bpm: 141 }, 48000).label,
    "Tempo 1 BPM slower",
  );
  for (const patch of [
    { remote: true },
    { roomGrid: undefined },
    { mine: { pinned: ["grid"] } },
    { mine: { manual: true, pinned: [] } },
    { analysis: null },
    { meta: {} },
    { meta: { SelectaGridSource: "selecta" } },
  ])
    assert.equal(gridReview({ ...song, ...patch }, marks, 48000), undefined);
  assert.equal(gridReview(song, { ...marks, grid: 7000 }, 48000), undefined);
});
test("defer once, refuse for good, revisit only a new analysis", () => {
  const data = new Map();
  const storage = {
    getItem: (k) => data.get(k),
    setItem: (k, v) => data.set(k, v),
  };
  const a = reviewStore(storage);
  assert.equal(a.record(song.id, review), true);
  assert.equal(a.record(song.id, review), false);
  assert.equal(reviewStore(storage).pending(song.id), true);
  assert.equal(reviewStore(storage).deferred(song.id, review), false);
  a.defer(song.id, review);
  const later = reviewStore(storage);
  assert.equal(later.deferred(song.id, review), true);
  assert.equal(later.record(song.id, review), false);
  assert.equal(later.pending(song.id), true);
  later.keep(song.id, review);
  const b = reviewStore(storage);
  assert.equal(b.pending(song.id), false);
  assert.equal(b.record(song.id, review), false);
  // Whatever the DJ does to their own grid, the refusal stays.
  b.clear(song.id);
  const edited = gridReview(song, { ...marks, grid: 2000 }, 48000);
  assert.equal(b.kept(song.id, edited), true);
  assert.equal(b.record(song.id, edited), false);
  assert.equal(
    b.record(
      song.id,
      gridReview(
        { ...song, analysis: { ...song.analysis, bpm: 141 } },
        marks,
        48000,
      ),
    ),
    true,
  );
  b.clear(song.id);
  assert.equal(b.pending(song.id), false);
  assert.equal(b.record(song.id, review), true);
});

test("Select defaults to Use Selecta and the encoder and press work in the same navigation batch", () => {
  const selector = gridSelector();
  const calls = [];
  const show = () =>
    selector.register(
      2,
      "track",
      () => true,
      (choice) => calls.push(choice),
    );
  assert.equal(selector.turn(1), false);
  const close = show();
  assert.equal(selector.press(0, "other"), false);
  assert.equal(selector.press(2, "track"), true);
  assert.deepEqual(calls, ["accept"]);
  close();
  assert.equal(selector.press(2, "track"), false);
  const stop = show();
  selector.turn(-4);
  selector.press(2, "track");
  assert.equal(calls.at(-1), "accept");
  selector.turn(1);
  selector.press(2, "track");
  assert.equal(calls.at(-1), "compare");
  stop();
  assert.equal(selector.turn(1), false);
});
test("Browse targets only the newest visible grid and never commits a stale choice", () => {
  const selector = gridSelector();
  const calls = [];
  const first = selector.register(
    0,
    "one",
    () => true,
    (c) => calls.push("one:" + c),
  );
  const second = selector.register(
    1,
    "two",
    () => true,
    (c) => calls.push("two:" + c),
  );
  const hidden = selector.register(
    2,
    "three",
    () => false,
    () => assert.fail("hidden"),
  );
  selector.turn(1);
  assert.equal(selector.press(2, "three"), false);
  selector.press(0, "one");
  selector.press(1, "two");
  assert.deepEqual(calls, ["one:accept", "two:compare"]);
  selector.turn(-1);
  assert.equal(selector.press(1, "replacement"), true);
  assert.equal(calls.length, 2);
  hidden();
  second();
  first();
});

test("half and double tempo stay inside the editor range and preserve fractional BPM", async () => {
  const { scaleTempo } = await import("../src/editor-time.ts");
  assert.equal(scaleTempo(87, 2), 174);
  assert.equal(scaleTempo(174.02, 0.5), 87.01);
  assert.equal(scaleTempo(29, 2), undefined);
  assert.equal(scaleTempo(181, 2), undefined);
  assert.equal(scaleTempo(59, 0.5), undefined);
  assert.equal(scaleTempo(180, 2), 360);
});
test("Use Selecta is the first encoder choice, clamps and resets to Use Selecta", async () => {
  const { suggestedMarks } = await import("../src/grid-review.ts");
  const next = gridSelector(),
    calls = [];
  next.register(
    0,
    "track",
    () => true,
    (c) => calls.push(c),
  );
  next.turn(9);
  next.press(0, "track");
  next.press(0, "track");
  assert.deepEqual(calls, ["keep", "accept"]);
  assert.deepEqual(
    suggestedMarks(
      { ...marks, cue: 256, drop: 5000 },
      {
        ...song.analysis,
        bpm: 174,
        phrases: [],
      },
    ),
    {
      grid: 7200,
      bpm: 174,
      cue: 256,
      drop: 5000,
    },
  );
});
test("a grid that starts whole bars away matches", () => {
  const draft = marks;
  assert.equal(
    gridReview({ ...song, analysis: draft }, marks, 48000),
    undefined,
  );
  assert.equal(
    gridReview(
      {
        ...song,
        analysis: { ...draft, grid: marks.grid + (4 * 48000 * 60) / marks.bpm },
      },
      marks,
      48000,
    ),
    undefined,
  );
  assert.match(
    gridReview(
      {
        ...song,
        analysis: { ...draft, grid: marks.grid + (48000 * 60) / marks.bpm },
      },
      marks,
      48000,
    ).detail,
    /Beat 1 of the bar/,
  );
});
test("tempo tags get a half-time review even without an imported grid", () => {
  const file = {
    tagged: true,
    has_grid: false,
    analysis: { ...marks, bpm: 175 },
  };
  const slow = { ...marks, bpm: 87 };
  assert.equal(gridReview(file, slow, 48000).label, "87 → 175 BPM");
  assert.equal(
    gridReview(
      { ...file, analysis: { ...marks, bpm: 87 } },
      { ...marks, bpm: 174 },
      48000,
    ).label,
    "174 → 87 BPM",
  );
  for (const patch of [
    { tagged: false },
    { roomGrid: undefined },
    { remote: true },
    { mine: { pinned: ["grid"] } },
    { mine: { pinned: ["bpm"] } },
    { analysis: { ...marks, bpm: 170 } },
  ])
    assert.equal(gridReview({ ...file, ...patch }, slow, 48000), undefined);
});
test("only verified exact Rekordbox timing offsets get MP3 delay guidance", () => {
  const file = {
    ...song,
    meta: { SelectaGridSource: "rekordbox" },
    analysis: { ...marks, grid: 3600, mp3_grid_shift_ms: -25 },
  };
  assert.match(gridReview(file, marks, 48000).detail, /MP3/);
  assert.doesNotMatch(
    gridReview({ ...file, meta: song.meta }, marks, 48000).detail,
    /MP3/,
  );
  assert.doesNotMatch(
    gridReview(file, { ...marks, bpm: 141 }, 48000).detail,
    /MP3/,
  );
});
test("a choice kept in 0.8.0 still counts", () => {
  const saved = JSON.stringify([["one", "rekordbox:1/174/0/0:2/174/3/1"]]);
  const store = reviewStore({ getItem: () => saved, setItem() {} });
  assert.ok(store.kept("one", { key: "2/174" }));
});
