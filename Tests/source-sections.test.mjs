// The row of playlist sources, and each source flat from the left edge.
import assert from "node:assert/strict";
import test from "node:test";
import {
  arrivals,
  beside,
  fitRow,
  flat,
  forget,
  listSources,
  personKey,
  short,
  whoLeft,
} from "../src/source-sections.ts";

const alex = { owner: "dj-2", name: "Alex", count: 3 };
const mira = { owner: "dj-3", name: "Mira", count: 2 };
const nobody = { own: 0, people: [], links: [], computers: 0, folders: false };
const keys = (rows) => rows.map((s) => s.key);
const rekordbox = { key: "xml", name: "Rekordbox", count: 9 };
const serato = { key: "serato", name: "Serato", count: 4 };

test("Only sources that exist show, in one order", () => {
  assert.deepEqual(listSources(nobody), []);
  assert.deepEqual(keys(listSources({ ...nobody, own: 2 })), ["you"]);
  const every = listSources({
    own: 2,
    people: [mira, alex],
    links: [rekordbox, serato],
    beatport: 0,
    computers: 1,
    folders: true,
  });
  assert.deepEqual(keys(every), [
    "you",
    personKey(mira),
    personKey(alex),
    "xml",
    "beatport",
    "serato",
    "computers",
    "paths",
  ]);
});
test("The DJ's main linked library is the first one", () => {
  const main = (links) =>
    keys(listSources({ ...nobody, links }).filter((s) => s.main));
  assert.deepEqual(main([rekordbox, serato]), ["xml"]);
  assert.deepEqual(main([serato]), ["serato"]);
});

test("New people come after those already there", () => {
  const first = arrivals([], ["dj-3"]);
  const both = arrivals(first, ["dj-2", "dj-3"]);
  assert.deepEqual(both, ["dj-3", "dj-2"]);
  assert.equal(arrivals(both, ["dj-2", "dj-3"]), both, "nothing to draw");
  assert.deepEqual(arrivals(both, ["dj-2"]), ["dj-2"]);
  // Back again, at the end.
  assert.deepEqual(arrivals(["dj-2"], ["dj-3", "dj-2"]), ["dj-2", "dj-3"]);
});

const crowd = Array.from({ length: 8 }, (_, i) => ({
  owner: "dj-" + (i + 2),
  name: "DJ " + i,
  count: 1,
}));
const row = (people) => [
  { key: "", name: "All playlists" },
  ...listSources({
    own: 2,
    people,
    links: [rekordbox],
    beatport: 4,
    computers: 0,
    folders: true,
  }),
];
test("A narrow row folds people away first, never Rekordbox", () => {
  const sources = row(crowd);
  const wide = fitRow(sources, "", 400);
  assert.deepEqual([wide.shown, wide.hidden], [sources, []]);
  for (let space = 60; space < 400; space += 5)
    for (const { key: chosen } of sources) {
      const { shown, hidden, width } = fitRow(sources, chosen, space);
      for (const key of ["", "you", "xml", chosen])
        assert.ok(keys(shown).includes(key), key + " at " + space);
      assert.equal(shown.length + hidden.length, sources.length);
      assert.ok(space < 125 || width <= space, "too wide at " + space);
      // Beatport and Folders give way only when no other person is left.
      if (hidden.some((s) => !s.owner))
        assert.ok(shown.every((s) => !s.owner || s.key === chosen));
    }
  const some = fitRow(sources, personKey(crowd[7]), 190);
  const seen = some.shown.filter((s) => s.owner).map((s) => s.name);
  assert.deepEqual([seen[0], seen.at(-1)], ["DJ 0", "DJ 7"]);
});

test("Someone who left is named once, everyone else is kept", () => {
  const sources = row([alex]);
  assert.equal(whoLeft(personKey(alex), sources), undefined);
  assert.equal(whoLeft(personKey(mira), sources), "Mira");
  // Somebody else with the same place in the room is not Alex.
  const other = { ...alex, name: "Bea: B" };
  assert.equal(whoLeft(personKey(other), sources), "Bea: B");
  // A library that is still being read may come back.
  assert.equal(whoLeft("serato", sources), undefined);
  assert.equal(whoLeft("", sources), undefined);
});
test("A pane keeps its source, but no person for the next start", () => {
  assert.equal(forget("xml"), "xml");
  assert.equal(forget(personKey(alex)), "");
  assert.equal(forget(undefined), "");
  assert.equal(forget(7), "");
});

test("Left and right wrap at the ends, as in Ctrl+K", () => {
  assert.equal(beside(["", "a", "b"], "", -1), "b");
  assert.equal(beside(["", "a", "b"], "a", 1), "b");
  assert.equal(beside(["", "a", "b"], "b", 1), "");
});

// Folders as playlistRows makes them: what is in a closed one is not there.
const tree = (all) => (folds) => {
  let closed = Infinity;
  return all.flatMap(([kind, key, depth]) => {
    if (depth > closed) return [];
    const open = folds.get(key) ?? false;
    closed = kind === "branch" && !open ? depth : Infinity;
    return [{ kind, key, depth, open }];
  });
};
const drawn = (rows) => rows.map((r) => r.key + r.depth);
test("A lonely wrapper folder costs no level, real folders do", () => {
  const wrapped = tree([
    ["list", "all", 0],
    ["branch", "Rekordbox", 0],
    ["branch", "Sets", 1],
    ["branch", "2026", 2],
    ["list", "a", 3],
    ["list", "b", 2],
  ]);
  const whole = (r) => r.key === "all";
  assert.deepEqual(drawn(flat(wrapped, new Map(), whole)), [
    "all0",
    "20260",
    "b0",
  ]);
  const open = new Map([["2026", true]]);
  assert.deepEqual(drawn(flat(wrapped, open, whole)), [
    "all0",
    "20260",
    "a1",
    "b0",
  ]);
  // With a list beside it, the folder says something.
  const beside = tree([
    ["list", "own", 0],
    ["branch", "Rekordbox", 0],
    ["list", "a", 1],
  ]);
  assert.deepEqual(drawn(flat(beside, new Map())), ["own0", "Rekordbox0"]);
  const empty = tree([["branch", "Empty", 0]]);
  assert.deepEqual(drawn(flat(empty, new Map())), ["Empty0"]);
});
test("Everything shows a few rows of each source, folders closed", () => {
  const rows = [
    { kind: "missing", key: "missing", depth: 0 },
    { kind: "branch", key: "y", depth: 0, open: true },
    { kind: "list", key: "a", depth: 1 },
    ...["b", "c", "d"].map((key) => ({ kind: "list", key, depth: 0 })),
  ];
  assert.deepEqual(
    short(rows).map((r) => [r.key, r.open]),
    [
      ["y", false],
      ["b", undefined],
      ["c", undefined],
    ],
  );
});
