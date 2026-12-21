import test from "node:test";
import assert from "node:assert/strict";
import {
  dropPairs,
  dropBeats,
  rememberDrops,
  knownDrops,
  timingKey,
} from "../src/drop-timing.ts";
import { rank } from "../src/mix-marks.ts";
import { landmarks, smartSnap } from "../src/smart-snap.ts";

const beat = 24000;
test("changing the grid invalidates saved delays and reanalysis can clear them", () => {
  const song = track("cached", 8);
  rememberDrops(song, song.suggestions);
  assert.deepEqual(knownDrops().get(timingKey(song)), [8]);
  assert.equal(
    knownDrops().has(
      timingKey({ ...song, marks: { ...song.marks, grid: 50 } }),
    ),
    false,
  );
  rememberDrops(song, []);
  assert.equal(knownDrops().has(timingKey(song)), false);
});
const track = (id, delay) => ({
  id,
  artist: "",
  key: "4A",
  marks: { bpm: 120, grid: 0, cue: 0, drop: 0 },
  suggestions: [{ kind: "drop", at: beat * 12, bass_at: beat * (12 + delay) }],
});
test("delayed drops use track beats including fractional and shifted tempos", () => {
  const a = track("a", 6.5);
  assert.equal(dropBeats(beat * 12, beat * 18.5, 120), 6.5);
  assert.equal(dropPairs(a)[0].beats, 6.5);
  assert.equal(dropPairs({ ...a, marks: { bpm: 60 } })[0].beats, 3.25);
  assert.deepEqual(dropPairs(track("b", 0)), []);
  assert.deepEqual(dropPairs(track("b", -1)), []);
});
test("explicit drop and bass markers override detection without pairing hidden cues", () => {
  const a = track("a", 8);
  a.mine = {
    cues: [
      { key: "d", name: "Drop", at: beat * 12 },
      { key: "b", name: "Bass", at: beat * 18.5 },
    ],
  };
  assert.equal(dropPairs(a)[0].beats, 6.5);
  a.mine.hidden = ["x"];
  a.source = { cues: [{ key: "x", name: "Bass", at: beat * 17 }] };
  assert.deepEqual(
    dropPairs(a).map((p) => p.beats),
    [6.5],
  );
});
test("recommendations prefer matching drop offsets without overriding a marked partner", () => {
  const rows = [track("other", 4), track("same", 8), track("saved", 6.5)];
  const ranked = rank(
    rows,
    ["a"],
    "4A",
    120,
    "",
    [
      [
        { id: "a", at: 1 },
        { id: "saved", at: 2 },
      ],
    ],
    (s) => s.key,
    [8],
    new Map(),
  );
  assert.deepEqual(
    ranked.map((s) => s.id),
    ["saved", "same", "other"],
  );
});
test("snap favors matching delayed drops and respects click tolerance", () => {
  const a = track("a", 8),
    b = track("b", 8);
  b.suggestions.unshift({ kind: "drop", at: beat * 11, bass_at: beat * 15 });
  const deck = (s) => ({ ...s, length: beat * 100, pos: beat * 4 });
  const lists = [a, b].map((s) => landmarks(deck(s), s, true));
  const go = (click) =>
    smartSnap(lists, deck(a), deck(b), 120, 120, 48000, click);
  assert.equal(go().reason, "Matching delayed drops");
  assert.equal(go().destination, beat * 4);
  assert.equal(go({ at: beat * 3, tolerance: 10 }).destination, beat * 3);
});
