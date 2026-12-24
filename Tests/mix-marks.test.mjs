import { test } from "node:test";
import assert from "node:assert/strict";
import { capture, activeTags, rank } from "../src/mix-marks.ts";
const deck = (id, pos, playing = true) => ({
  id,
  pos,
  length: 1000,
  playing,
  volume: 0,
  marks: { cue: 0, drop: 0 },
});
test("capture the preceding phrase on every running deck, including muted decks", () => {
  const decks = Array.from({ length: 8 }, (_, i) => deck(String(i), 120));
  decks.push(deck("paused", 120, false));
  const songs = decks.map((_, i) => ({
    phrases: [
      { at: 40, origin: "manual", kind: "drop" },
      { at: 121, origin: "detected", kind: "break" },
    ],
    mine: { cues: [{ at: 80, key: "a", slot: i ? 0 : null }] },
  }));
  const group = capture(decks, songs);
  assert.equal(group.length, 8);
  assert.ok(group.every((p) => p.at === 80));
  decks[0].pos = 50;
  assert.equal(capture(decks, songs)[0].at, 40);
  const tags = activeTags([group], ["0", "1"]);
  assert.equal(tags.get("0")[0].color, tags.get("1")[0].color);
  assert.equal(activeTags([group], ["0"]).size, 0);
});
test("rank previous partners, parallel keys, tempo and artists without loaded tracks", () => {
  const song = (id, key, bpm = 174, artist = "") => ({
    id,
    key,
    marks: { bpm },
    artist,
  });
  const rows = [
    song("a", "4A"),
    song("b", "7B"),
    song("c", "8B"),
    song("d", "4A", 100),
    song("e", "8B", 174, "Artist"),
    song("f", "9A"),
  ];
  const result = rank(
    rows,
    [rows[0].id],
    "4A",
    174,
    "Artist",
    [
      [
        { id: "a", at: 1 },
        { id: "f", at: 20 },
      ],
    ],
    (s) => s.key,
  ).map((s) => s.id);
  assert.deepEqual(result.slice(0, 2), ["f", "b"]);
  assert.ok(result.indexOf("e") < result.indexOf("c"));
  assert.ok(!result.includes("a"));
});
test("marks retain their colors and stacking order while matching decks stay visible", () => {
  const pair = (id) => [
    { id: "a", at: 5 },
    { id, at: 12 },
  ];
  const groups = [pair("b"), pair("c")];
  const first = activeTags(groups, ["a", "b", "c"]);
  const colors = (t) => t.get("a").map((p) => p.color);
  const more = [pair("d"), ...globalThis.structuredClone(groups)];
  const second = activeTags(more, ["d", "c", "b", "a"], first);
  assert.deepEqual(colors(second).slice(0, 2), colors(first));
  assert.equal(new Set(colors(second)).size, 3);
  assert.equal(second.get("d")[0].color, colors(second)[2]);
  assert.equal(second.get("d")[0].group, 0);
  const less = activeTags(more, ["a", "c", "d"], second);
  assert.equal(less.get("c")[0].color, first.get("c")[0].color);
  assert.equal(less.get("d")[0].color, second.get("d")[0].color);
  const again = activeTags([pair("e"), ...more], ["e", "a", "c", "d"], less);
  assert.equal(again.get("e")[0].color, first.get("b")[0].color);
});
