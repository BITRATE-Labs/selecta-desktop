import test from "node:test";
import assert from "node:assert/strict";
import { SessionPlays, withAliases } from "../src/session-plays.ts";
import { rank } from "../src/mix-marks.ts";

test("current history outlives the eight recent plays and clears without counting stale snapshots", () => {
  const h = new SessionPlays();
  for (let n = 0; n < 16; n++) h.observe([[String(n), 34]]);
  assert.equal(h.ids.size, 16);
  const first = h.ids;
  h.clear();
  assert.equal(
    h.observe([
      ["15", 34],
      ["14", 34],
    ]),
    false,
  );
  assert.equal(h.ids.size, 0);
  assert.equal(first.size, 16);
  assert.equal(
    h.observe([
      ["14", 35],
      ["15", 34],
    ]),
    true,
  );
  assert.deepEqual([...h.ids], ["14"]);
});
test("history excludes played tracks and their linked rows even for marked mixes", () => {
  const h = new SessionPlays();
  h.observe([["a", 9]]);
  const rows = ["a", "rb:1", "fresh", "loaded"].map((id) => ({
    id,
    artist: "A",
    key: "4A",
    marks: { bpm: 174 },
  }));
  const get = () =>
    rank(
      rows,
      ["loaded"],
      "4A",
      174,
      "A",
      [[{ id: "loaded" }, { id: "a" }]],
      (s) => s.key,
      [],
      new Map(),
      withAliases(h.ids, { "rb:1": { id: "a" } }),
    ).map((s) => s.id);
  assert.deepEqual(get(), ["fresh"]);
  h.clear();
  assert.deepEqual(get(), ["a", "rb:1", "fresh"]);
});
