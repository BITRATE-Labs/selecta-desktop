import { test } from "node:test";
import assert from "node:assert/strict";
import { recommend } from "../src/mix-marks.ts";
import {
  listeningHistory,
  historyFor,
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

test("performance history distinguishes tracks from pairings and never relaxes a strict filter", () => {
  const db = store(),
    draft = initialSet(meta, []);
  const save = (name, mode, a, b) =>
    saveSet(
      name,
      { ...draft, mode },
      [
        { ...candidate, a, b },
        { ...candidate, a: b, b: a },
      ],
      db,
    );
  save("show", "Performance", "one", "live");
  save("solo", "Performance", "other", "practiced");
  save("home", "Practice", "practiced", "one");
  save("review", "Review", "one", "unconfirmed");
  const rows = ["unknown", "live", "practiced", "played", "one"].map((id) => ({
    id,
    artist: "",
    key: "4A",
    marks: { bpm: 174 },
  }));
  const picks = (filter, ids = ["one"], discover = false) => {
    const saved = readSets(db);
    return recommend(
      rows,
      ids,
      ids.length ? "4A" : "",
      ids.length ? 174 : 0,
      "",
      [],
      (s) => s.key,
      [],
      new Map(),
      new Set(["played"]),
      "",
      learnedPairs(saved),
      { history: listeningHistory(saved), filter, discover },
    );
  };
  const ids = (result) => result.rows.map((s) => s.id);
  assert.deepEqual(ids(picks("unplayed")), ["unknown"]);
  assert.deepEqual(ids(picks("unplayed", [])), ["unknown"]);
  assert.deepEqual(ids(picks("newPair")).sort(), ["practiced", "unknown"]);
  assert.deepEqual(ids(picks("practicedPair")), ["practiced"]);
  assert.deepEqual(ids(picks("livePair")), ["live"]);
  assert.deepEqual(ids(picks("livePair", ["one", "other"])).sort(), [
    "live",
    "practiced",
  ]);
  assert.deepEqual(ids(picks("livePair", ["unknown"])), []);
  assert.equal(ids(picks("all"))[0], "live");
  assert.equal(ids(picks("all", ["one"], true))[0], "practiced");
  assert.equal(picks("all").badges.get("unknown"), "debut");
  assert.equal(picks("all").badges.get("live"), "livePair");
  assert.equal(
    listeningHistory(readSets(db)).livePairs.get("one").get("live"),
    1,
  );
  save("home", "Performance", "one", "practiced");
  assert.deepEqual(ids(picks("practicedPair")), []);
  save("show", "Practice", "one", "live");
  assert.deepEqual(ids(picks("unplayed")).sort(), ["live", "unknown"]);
});

test("saved performance statistics count one pairing per set across alternate files", () => {
  const sets = [
    {
      mode: "Performance",
      pairs: [
        ["a", "c"],
        ["a2", "c"],
        ["a2", "a"],
      ],
    },
    { mode: "Performance", pairs: [["c", "a2"]] },
    { mode: "Practice", tracks: ["b"], pairs: [] },
    { mode: "Performance", tracks: ["d2"], pairs: [] },
  ];
  const id = (x) => x.replace(/2$/, "");
  const history = historyFor(sets, id);
  assert.equal(history.livePairs.get("c").get("a"), 2);
  assert.equal(history.livePairs.get("a").has("a"), false);
  assert.equal(
    history.pairs.some(([a, b]) => a === b),
    false,
  );
  assert.deepEqual([...history.performed].sort(), ["a", "c", "d"]);
  assert.equal(historyFor(sets).livePairs.get("c").get("a"), 1);
  const copy = {
    id: "a2",
    recordingId: "a",
    artist: "Artist",
    marks: { bpm: 174 },
  };
  const picks = (filter) =>
    recommend(
      [copy],
      ["c"],
      "4A",
      174,
      "",
      [],
      () => "4A",
      [],
      new Map(),
      undefined,
      "",
      history.pairs,
      { history, filter, discover: false },
    );
  assert.deepEqual(picks("unplayed").rows, []);
  assert.deepEqual(picks("livePair").rows, [copy]);
  assert.match(picks("livePair").reasons.get("a2"), /Played together live/);
});
