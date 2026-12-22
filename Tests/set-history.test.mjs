import { test } from "node:test";
import assert from "node:assert/strict";
import { recommend } from "../src/mix-marks.ts";
import {
  readSets,
  saveSet,
  learnedPairs,
  initialSet,
  overlapKey,
} from "../src/set-history.ts";
const candidate = { a: "one", b: "two", start: 100, end: 500 };
const meta = { name: "take-a", info: { frames: 1000 } };
function store() {
  const data = new Map();
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, v),
  };
}
test("Review is opt-in per overlap, Performance learns automatically, Practice retracts only this recording", () => {
  const db = store();
  const draft = initialSet(meta, readSets(db));
  assert.equal(draft.mode, "Review");
  const save = (name, mode, accepted = []) =>
    saveSet(name, { ...draft, mode, accepted }, [candidate], db);
  const pairs = () => learnedPairs(readSets(db));
  save("a", "Review");
  assert.deepEqual(pairs(), []);
  save("a", "Review", [overlapKey(candidate)]);
  assert.deepEqual(pairs(), [["one", "two"]]);
  save("b", "Performance");
  save("a", "Practice");
  assert.deepEqual(pairs(), [["one", "two"]]);
  save("b", "Review");
  assert.deepEqual(pairs(), []);
});
test("trim replaces learned pairs and restores saved boundaries only on the same take", () => {
  const db = store(),
    draft = initialSet(meta, []);
  saveSet(meta.name, { ...draft, mode: "Performance" }, [candidate], db);
  saveSet(meta.name, { ...draft, start: 600, mode: "Performance" }, [], db);
  assert.equal(initialSet(meta, readSets(db)).start, 600);
  assert.equal(
    initialSet({ ...meta, info: { frames: 2000 } }, readSets(db)).start,
    0,
  );
  assert.deepEqual(learnedPairs(readSets(db)), []);
});
test("recorded matches boost either partner once, below manual marks, and respect play history", () => {
  const rows = ["one", "two", "three", "four"].map((id) => ({
    id,
    artist: "",
    marks: { bpm: 174 },
  }));
  const rank = (pairs, played) =>
    recommend(
      rows,
      ["two"],
      "",
      174,
      "",
      [
        [
          { id: "two", at: 1 },
          { id: "four", at: 2 },
        ],
      ],
      () => "",
      [],
      new Map(),
      played,
      "",
      pairs,
    );
  const pairs = [
    ["three", "two"],
    ["three", "two"],
  ];
  const result = rank(pairs);
  assert.deepEqual(
    result.rows.map((r) => r.id),
    ["four", "three", "one"],
  );
  assert.match(result.reasons.get("three"), /Recorded double/);
  assert.match(rank([]).reasons.get("four"), /Marked mix/);
  assert.deepEqual(
    rank(pairs, new Set(["three"])).rows.map((r) => r.id),
    ["four", "one"],
  );
});
