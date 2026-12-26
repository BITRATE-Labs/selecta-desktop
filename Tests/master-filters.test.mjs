import test from "node:test";
import assert from "node:assert/strict";
import { masterFilters, followMasterKey } from "../src/master-filters.ts";

const loaded = { length: 5000, key_shift: 1 };
const songs = [{ key: "8A" }, { key: "D minor" }];

test("a loaded or playing deck does not stand in for an unassigned master", () => {
  assert.deepEqual(
    masterFilters({ decks: [{ ...loaded, playing: true }] }, songs, 174),
    { key: "", tempo: "" },
  );
  assert.deepEqual(
    masterFilters({ tempo_master: 0, decks: [{ length: 0 }] }, songs, 174),
    { key: "", tempo: "" },
  );
});
test("master uses live transposition and the BPM shown on the deck", () => {
  const board = { tempo_master: 0, decks: [loaded, { ...loaded, key_pad: 5 }] };
  assert.deepEqual(masterFilters(board, songs, 174.123), {
    key: "3A",
    tempo: "174.12",
  });
  assert.deepEqual(masterFilters({ ...board, tempo_master: 1 }, songs, 172), {
    key: "7A",
    tempo: "172",
  });
});
test("unavailable key and tempo disable only the affected action", () => {
  const board = { tempo_master: 0, decks: [loaded] };
  assert.deepEqual(masterFilters(board, [{ key: "?" }], 174), {
    key: "",
    tempo: "174",
  });
  assert.deepEqual(masterFilters(board, [], 174), { key: "", tempo: "174" });
  for (const value of [NaN, 0, 361])
    assert.deepEqual(masterFilters(board, songs, value), {
      key: "3A",
      tempo: "",
    });
});

test("master key follow keeps parallel pairs together in either direction", () => {
  for (const key of ["4A", "7B"]) {
    assert.equal(followMasterKey(key), "4A/7B");
    assert.equal(followMasterKey(key, 1), "4A");
    assert.equal(followMasterKey(key, 2), "7B");
  }
  assert.equal(followMasterKey("11A", 2), "2B");
  assert.equal(followMasterKey("", 2), "");
});
