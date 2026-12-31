import assert from "node:assert/strict";
import test from "node:test";
import { masterAdditions, playingOnMaster } from "../src/master-playlist.ts";

const deck = (id, patch) => ({
  id,
  playing: true,
  length: 30,
  trim: 1,
  fader: 1,
  assign: 0,
  ...patch,
});
const b = { master: 0.9, cross: 0, decks: [deck("a"), deck("b"), deck("c")] };
const channels = (board) => playingOnMaster(board, [], () => false);
test("playlist capture follows the master bus through a blend, not just the tempo master", () => {
  assert.deepEqual(channels({ ...b, tempo_master: 2 }), ["a", "b", "c"]);
  const board = {
    ...b,
    decks: [
      deck("a", { assign: -1 }),
      deck("b", { assign: 1 }),
      deck("c", { fader: 0 }),
    ],
  };
  assert.deepEqual(channels({ ...board, cross: -1 }), ["a"]);
  assert.deepEqual(channels({ ...board, cross: 0.7 }), ["a", "b"]);
  assert.deepEqual(channels({ ...board, cross: 1 }), ["b"]);
  assert.deepEqual(channels({ ...board, master: 0 }), []);
});
test("paused, held, cue only, silent, empty and line input decks stay out", () => {
  const off = [
    { playing: false },
    { holding: true },
    { key_preview: true },
    { fader: 0.005 },
    { trim: 0 },
    { parts: 0 },
    { length: 0 },
  ];
  const decks = off
    .map((v, i) => deck(String(i), v))
    .concat(deck("line"), deck("quiet", { fader: 0.15 }));
  assert.deepEqual(
    playingOnMaster({ ...b, decks }, [], (i) => i === 7),
    ["quiet"],
  );
});
test("append in deck order, skipping hidden tracks, duplicate decks and bound playlist IDs", () => {
  const songs = new Map(["a", "b", "c", "d", "e"].map((id) => [id, { id }]));
  const hidden = { has: (t) => t.id === "e" };
  const pick = (p) =>
    masterAdditions(
      ["d", "a", "d", "b", "c", "e"],
      songs,
      { r: { id: "a" } },
      hidden,
      p,
    );
  for (const p of [
    { key: "mine-1" },
    { key: "mine-queue" },
    { key: "linked", overlay: {} },
  ]) {
    const ids = ["r", "b"];
    assert.deepEqual(
      pick({ ...p, ids }).tracks.map((t) => t.id),
      ["d", "c"],
    );
    assert.deepEqual(ids, ["r", "b"]);
  }
  assert.equal(pick(undefined), undefined);
  assert.equal(pick({ key: "locked", ids: [] }), undefined);
});
test("a personal list may keep a room reference, shared lists never receive private or remote files", () => {
  const other = { id: "b", remote: true };
  const items = new Map([
    ["a", { id: "a", privateList: true }],
    ["c", { id: "c" }],
  ]);
  const playing = playingOnMaster(b, [undefined, other], () => false);
  const pick = (p, r) =>
    masterAdditions(
      playing,
      items,
      undefined,
      { has: () => false },
      p,
      r,
    )?.tracks.map((t) => t.id);
  assert.deepEqual(pick({ key: "mine-1", ids: [] }), ["a", "b", "c"]);
  assert.deepEqual(pick({ key: "mixed", ids: [], overlay: {} }), ["a", "c"]);
  assert.equal(pick(undefined, { contribute: false }), undefined);
  assert.deepEqual(pick(undefined, { contribute: true, loaded: false }), []);
  assert.deepEqual(
    pick(undefined, { contribute: true, loaded: true, tracks: [] }),
    ["c"],
  );
});
test("a list that has every playing track says so, one that lacks a blocked track does not", () => {
  const items = new Map([
    ["a", { id: "a" }],
    ["b", { id: "b", unavailable: true }],
  ]);
  const done = (playing, ids) =>
    masterAdditions(
      playing,
      items,
      { r: { id: "a" } },
      { has: () => false },
      {
        key: "mine-1",
        ids,
      },
    ).done;
  assert.equal(done(["a", "a"], ["r"]), true);
  assert.equal(done(["a"], []), false);
  assert.equal(done(["a", "b"], ["a"]), false);
  assert.equal(done([], ["a"]), false);
});
