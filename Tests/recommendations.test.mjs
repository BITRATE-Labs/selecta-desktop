import test from "node:test";
import assert from "node:assert/strict";
import { recommend, queuePicks, matchesGenre } from "../src/mix-marks.ts";
const song = (id, genre = "") => ({
  id,
  artist: "Artist",
  key: "7B",
  marks: { bpm: 174 },
  meta: { Genre: genre },
});
test("genre uses whole tags and supports multiple styles", () => {
  const track = song("a", "DnB; Neurofunk, Dancefloor");
  assert.ok(matchesGenre(track, "NEUROFUNK"));
  assert.ok(matchesGenre(track, "dancefloor"));
  assert.ok(!matchesGenre(track, "dance"));
  assert.ok(matchesGenre({}, ""));
});
test("recommendations explain real signals and give a light genre preference", () => {
  const rows = [
    song("a"),
    song("b", "DnB; Neurofunk"),
    song("c"),
    song("d", "Neurofunk"),
  ];
  const result = recommend(
    rows,
    ["master"],
    "4A",
    174,
    "Artist",
    [[{ id: "master" }, { id: "c" }]],
    (s) => s.key,
    [],
    undefined,
    new Set(["d"]),
    "neurofunk",
  );
  assert.deepEqual(
    result.rows.map((s) => s.id),
    ["c", "b", "a"],
  );
  assert.match(result.reasons.get("c"), /Marked mix/);
  assert.match(
    result.reasons.get("b"),
    /Parallel key.*174 BPM.*Same artist.*Neurofunk/,
  );
  assert.doesNotMatch(result.reasons.get("a"), /Neurofunk/);
});
test("filtered queue keeps visible order and skips queued aliases, duplicates, remote and missing files", () => {
  const rows = [
    song("rb:a"),
    { ...song("x"), remote: true },
    { ...song("y"), unavailable: "missing" },
    ...["b", "b", "c", "d", "e", "f", "g"].map((id) => song(id)),
  ];
  assert.deepEqual(
    queuePicks(rows, ["a"], { "rb:a": { id: "a" } }).map((s) => s.id),
    ["b", "c", "d", "e", "f"],
  );
});
test("learns new pairs from two distinct shared partners on one deck, without counting repeated marks", () => {
  const group = (...ids) => ids.map((id) => ({ id, at: 0 }));
  const groups = [
    group("master", "x"),
    group("master", "y"),
    group("other", "z"),
    group("repeat", "x"),
    group("repeat", "x"),
    group("split", "x"),
    group("split", "z"),
    group("new", "x", "y"),
  ];
  const rows = ["repeat", "split", "new", "x", "played"].map((id) => song(id));
  const result = recommend(
    rows,
    ["master", "other"],
    "4A",
    174,
    "",
    groups,
    (s) => s.key,
    [],
    undefined,
    new Set(["played"]),
  );
  assert.deepEqual(
    result.rows.map((s) => s.id),
    ["x", "new", "repeat", "split"],
  );
  assert.match(result.reasons.get("new"), /2 shared mix partners/);
  assert.doesNotMatch(result.reasons.get("repeat"), /shared/);
  assert.doesNotMatch(result.reasons.get("split"), /shared/);
  assert.doesNotMatch(result.reasons.get("x"), /shared/);
});

test("empty decks suggest openers from mix history and new music, even without Labs", () => {
  const rows = [
    song("plain"),
    song("pair"),
    song("marked"),
    { ...song("missing"), unavailable: "missing" },
    song("played"),
    {
      ...song("added"),
      meta: { DateAdded: new Date().toLocaleDateString("sv-SE") },
    },
  ];
  const result = recommend(
    rows,
    [],
    "",
    0,
    "",
    [[{ id: "marked", at: 1 }]],
    (s) => s.key,
    [],
    new Map(),
    new Set(["played"]),
    "",
    [["other", "pair"]],
  );
  assert.deepEqual(
    result.rows.map((s) => s.id),
    ["marked", "pair", "added", "plain"],
  );
  assert.match(result.reasons.get("marked"), /Marked mix/);
  assert.match(result.reasons.get("added"), /Added/);
  assert.equal(result.reasons.has("plain"), false);
});

test("unmarked libraries have stable opening picks and return to matching after load", () => {
  const rows = ["a", "b", "c", "d"].map((id) => ({
    ...song(id),
    key: "",
    marks: { bpm: 0 },
  }));
  const open = (input) =>
    recommend(input, [], "", 0, "", [], (s) => s.key).rows;
  assert.equal(open(rows).length, 4);
  assert.deepEqual(open(rows), open([...rows].reverse()));
  assert.deepEqual(
    recommend(rows, ["master"], "4A", 174, "", [], (s) => s.key).rows,
    [],
  );
});

test("parallel key preferences are bidirectional and preserve the catalog", () => {
  const rows = [song("major"), { ...song("minor"), key: "4A" }];
  function first(key, keyMode) {
    return recommend(
      rows,
      ["master"],
      key,
      174,
      "",
      [],
      (s) => s.key,
      [],
      undefined,
      undefined,
      "",
      [],
      {
        discover: false,
        keyMode,
        history: { performed: new Set(), practiced: new Set() },
      },
    ).rows[0].key;
  }
  assert.equal(first("7B"), "7B");
  assert.equal(first("7B", "A"), "4A");
  assert.equal(first("4A", "B"), "7B");
  assert.equal(first("4A", "paired"), first("7B", "paired"));
  assert.deepEqual(
    rows.map((s) => s.key),
    ["7B", "4A"],
  );
});
