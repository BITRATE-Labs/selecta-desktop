import test from "node:test";
import assert from "node:assert/strict";
import { recommend, matchesGenre } from "../src/mix-marks.ts";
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

const pathRows = (ids, extra = {}) =>
  ids.map((id) => ({ ...song(id), title: "Track " + id, ...extra[id] }));
const linked = (...ids) => ids.map((id) => ({ id, at: 0 }));
function network(rows, groups, recorded = []) {
  return recommend(
    rows,
    ["root"],
    "",
    0,
    "",
    groups,
    () => "",
    [],
    undefined,
    undefined,
    "",
    recorded,
  );
}
test("a single chain reaches three steps, excludes cycles and explains the shortest route", () => {
  const rows = pathRows(["root", "far", "third", "second", "direct"]);
  const links = [
    linked("root", "direct"),
    linked("second", "direct"),
    linked("second", "third"),
    linked("third", "far"),
  ];
  const result = network(rows, [
    ...links,
    ...links,
    linked("second", "second"),
  ]);
  assert.deepEqual(
    result.rows.map((s) => s.id),
    ["direct", "second", "third"],
  );
  assert.match(
    result.reasons.get("second"),
    /2 marked mixes away.*Track direct/,
  );
  assert.match(
    result.reasons.get("third"),
    /3 marked mixes away.*Track direct.*Track second/,
  );
  assert.equal(result.reasons.get("direct"), "Marked mix");
  const shortcut = network(rows, [...links, linked("third", "root")]);
  assert.doesNotMatch(shortcut.reasons.get("third"), /away/);
});
test("recorded transitions can extend marked paths without revealing private or missing titles", () => {
  const rows = pathRows(["middle", "next", "mixed", "hidden"], {
    middle: { privateTrack: true },
    next: { unavailable: "Missing" },
  });
  const result = network(
    rows,
    [
      linked("root", "middle"),
      linked("root", "next"),
      linked("root", "elsewhere"),
    ],
    [
      ["middle", "mixed"],
      ["next", "hidden"],
      ["elsewhere", "hidden"],
    ],
  );
  for (const id of ["mixed", "hidden"]) {
    assert.match(result.reasons.get(id), /2 mixes away/);
    assert.doesNotMatch(
      result.reasons.get(id),
      /middle|next|elsewhere|marked/i,
    );
  }
  assert.ok(!result.rows.some((s) => s.id === "next"));
});
test("a catch-all partner has less influence than a specific chain", () => {
  const rows = pathRows(["broad", "specific"]);
  const links = [
    linked("root", "hub"),
    linked("hub", "broad"),
    linked("root", "one"),
    linked("one", "specific"),
  ];
  for (let i = 0; i < 100; i++) links.push(linked("hub", "track" + i));
  const result = network(rows, links);
  assert.deepEqual(
    result.rows.map((s) => s.id),
    ["specific", "broad"],
  );
});
test("a personal style can match an imported genre without stacking multiple bonuses", () => {
  const rows = [
    song("plain"),
    {
      ...song("match"),
      tags: [{ name: "Jungle" }],
      tagGroups: [{ name: "DnB" }, { name: "Jungle" }],
    },
  ];
  const result = recommend(
    rows,
    ["root"],
    "",
    174,
    "",
    [],
    () => "",
    [],
    undefined,
    undefined,
    "Drum & Bass",
  );
  assert.equal(result.rows[0].id, "match");
  assert.match(result.reasons.get("match"), /DnB/);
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
