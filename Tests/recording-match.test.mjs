import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  artistKeys,
  bestCopy,
  compareRecordings,
  titleKey,
} from "../src/recording-match.ts";

const cases = JSON.parse(
  readFileSync(new URL("recording-cases.json", import.meta.url), "utf8"),
);
test("names are read the same way on every side", () => {
  for (const [name, mix, key] of cases.titles)
    assert.equal(titleKey(name, mix), key, name + " / " + mix);
  for (const [artist, keys] of cases.artists)
    assert.deepEqual([...artistKeys(artist)].sort(), keys, artist);
});
test("two descriptions of one recording agree in either order", () => {
  for (const [name, a, b, expected] of cases.pairs) {
    assert.equal(compareRecordings(a, b) ?? null, expected, name);
    assert.equal(compareRecordings(b, a) ?? null, expected, name);
  }
});
test("a shared code wins, then the nearest length", () => {
  const wanted = { title: "Tide", artist: "Lake", seconds: 211, tidal: "1" };
  const far = { title: "Tide", artist: "Lake", seconds: 212.5 };
  const near = { ...far, seconds: 211.2 };
  const coded = { ...far, tidal: "1" };
  const pick = (...copies) => bestCopy(wanted, copies, (copy) => copy);
  assert.equal(pick(far, near), near);
  assert.equal(pick(near, coded), coded);
  assert.equal(pick({ ...near, title: "Tide (VIP)" }), undefined);
});
