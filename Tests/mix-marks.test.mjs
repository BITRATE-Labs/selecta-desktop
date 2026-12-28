import { test } from "node:test";
import assert from "node:assert/strict";
import { onMaster } from "../src/silence-rule.ts";
import {
  capture,
  activeTags,
  rank,
  mixConfirmation,
  markKey,
} from "../src/mix-marks.ts";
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

test("saved mixes keep the route of each deck even after the faders move", () => {
  const decks = ["b", "a", "line", "paused"].map((id, i) => ({
    ...deck(id, 120, i !== 3),
    assign: 0,
    trim: 1,
    fader: i === 0 ? 0 : 1,
  }));
  const board = { cross: 0, master: 1, decks };
  const save = () =>
    capture(decks, [], (side) => onMaster(board, side, (i) => i === 2));
  const marked = save();
  decks[0].fader = 1;
  const now = save();
  assert.deepEqual(marked, [
    { id: "a", at: 0 },
    { id: "b", at: 0, offMaster: true },
    { id: "line", at: 0, offMaster: true },
  ]);
  assert.equal(
    mixConfirmation(marked),
    "Mix marked · 1 on master · 2 off master",
  );
  assert.equal(
    mixConfirmation(now, true),
    "Mix already marked · 2 on master · 1 off master",
  );
  const tags = activeTags(JSON.parse(JSON.stringify([now, marked])), [
    "a",
    "b",
    "line",
  ]);
  assert.deepEqual(
    tags.get("b").map((t) => t.offMaster),
    [undefined, true],
  );
  assert.equal(tags.get("a")[1].color, tags.get("b")[1].color);
  assert.equal(mixConfirmation([marked[1]]), "Phrase marked · Off master");
  board.master = 0;
  assert.equal(
    mixConfirmation(save()),
    "Mix marked · 0 on master · 3 off master",
  );
});
test("silent decks do not create a performed pairing or a common partner", () => {
  const points = (other) => [
    { id: "live", at: 1 },
    { id: "off", at: 2, offMaster: true },
    { id: other, at: 3 },
  ];
  const groups = [points("one"), points("two")];
  const songs = ["live", "off", "one", "two"].map((id) => ({
    id,
    artist: "",
    marks: { bpm: 0 },
  }));
  const pick = (id) =>
    rank(songs, [id], "", 0, "", groups, () => "").map((s) => s.id);
  assert.deepEqual(pick("off"), []);
  assert.deepEqual(pick("live").sort(), ["one", "two"]);
  assert.equal(
    activeTags([points("one")], ["live", "off"]).get("off")[0].offMaster,
    true,
  );
});
test("two copies of one track retain independent master routing", () => {
  const same = [deck("same", 10), deck("same", 10)];
  const a = capture(same, [], (i) => i === 0),
    b = capture(same, [], (i) => i === 1);
  assert.deepEqual(a, b);
  assert.equal(a[1].offMaster, true);
});

test("marks remember mixer changes within a phrase without following the meters", () => {
  const start = [
    {
      id: "a",
      at: 120,
      mix: { pos: 150, fader: 0.5, peak: 0.76, high: 1, parts: 3 },
    },
  ];
  const now = structuredClone(start);
  now[0].mix.pos = 176;
  now[0].mix.peak = 0.6;
  assert.equal(markKey(start), markKey(now));
  for (const setting of ["high", "fader", "parts"]) {
    const edit = structuredClone(now);
    edit[0].mix[setting] = 0;
    assert.notEqual(markKey(start), markKey(edit));
  }
  assert.deepEqual(activeTags([start], ["a"]).get("a")[0].mix, start[0].mix);
});
