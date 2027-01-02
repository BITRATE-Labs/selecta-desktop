import test from "node:test";
import assert from "node:assert/strict";
import { gridReview, reviewStore, automaticGrid } from "../src/grid-review.ts";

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
test("only flag a small tempo difference when the two grids audibly separate", () => {
  const hz = 48000;
  const current = { bpm: 150.01, grid: 0 };
  const ref = { ...song, analysis: { bpm: 150, grid: 0 } };
  assert.equal(gridReview(ref, current, hz, hz * 170), undefined);
  assert.equal(gridReview(ref, current, hz, hz * 400).unit, "BPM");
  assert.equal(gridReview(ref, current, hz).unit, "BPM");
  // The same differences matter if the downbeat is already off, or the
  // reference is a beat away. A later whole bar is still the same grid.
  for (const [offset, flagged] of [
    [0.012, true],
    [0.4, true],
    [1.6, false],
  ]) {
    const measured = {
      ...ref,
      analysis: { ...ref.analysis, grid: hz * offset },
    };
    assert.equal(!!gridReview(measured, current, hz, hz * 170), flagged);
  }
});
test("leave pending on load, remember Keep and revisit only a new analysis", () => {
  const data = new Map();
  const storage = {
    getItem: (k) => data.get(k),
    setItem: (k, v) => data.set(k, v),
  };
  const a = reviewStore(storage);
  assert.equal(a.record(song.id, review), true);
  assert.equal(a.record(song.id, review), false);
  assert.equal(reviewStore(storage).pending(song.id), true);
  // Older deferred choices also remain available in the review filter.
  storage.setItem(
    "selecta.gridReviews.v1",
    JSON.stringify([[song.id, "??" + review.key]]),
  );
  const later = reviewStore(storage);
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

test("choose a verified grid without taking focus, and keep deliberate timing", () => {
  const current = { ...marks, cue: 100, drop: 0 };
  const file = { ...song, marks: current, onGrid: true };
  const deck = {
    id: file.id,
    marks: current,
    length: 9000000,
    has_grid: true,
    rev: 7,
  };
  const store = reviewStore();
  const auto = (overrides = {}, changes = {}) =>
    automaticGrid(
      { ...file, ...overrides },
      { ...deck, ...changes },
      48000,
      store,
    );
  assert.deepEqual(auto()?.marks, { ...current, grid: 7200 });
  for (const override of [
    { analysis: { ...song.analysis, recommended: false } },
    { mine: { manual: true, pinned: ["grid"] } },
    { mine: { manual: true, pinned: [] } },
    { roomGrid: undefined },
    { remote: true },
    { unavailable: "missing" },
    { marks: { ...current, grid: 1 } },
  ])
    assert.equal(auto(override), undefined);
  for (const changed of [
    { playing: true },
    { starts: 1 },
    { holding: true },
    { id: "replaced" },
    { jog: { touch: true } },
    { loop_in: 0, loop_out: 500 },
    { offered: true },
  ])
    assert.equal(auto({}, changed), undefined);
  // A called memory cue is the deck's. The grid still comes, for the track.
  const called = auto({}, { marks: { ...current, cue: 5000 } });
  assert.deepEqual(called?.from, current);
  assert.deepEqual(called.marks, { ...current, grid: 7200 });
  store.keep(file.id, review);
  assert.equal(auto(), undefined);
});

test("choosing the measured grid keeps linked beat anchors and off-beat cues distinct", () => {
  const current = { ...marks, cue: 4800, drop: 0 };
  const file = {
    ...song,
    marks: current,
    source: {
      cues: [
        { key: "rb-cue-1", at: 4800 },
        { key: "rb-cue-2", at: 5200 },
      ],
    },
    linked_cues: { suggested: { "rb-cue-1": [7200, null] } },
  };
  const change = automaticGrid(
    file,
    { id: song.id, marks: current, has_grid: true, length: 900000 },
    48000,
    reviewStore(),
  );
  assert.equal(change.alignLinked, true);
  assert.equal(change.marks.cue, 7200);
  assert.deepEqual(change.from, current);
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
