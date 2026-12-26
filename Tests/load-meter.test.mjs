import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  loadAt,
  loadLine,
  loadTone,
  memorySize,
  timeLeft,
} from "../src/load-meter.ts";
// An even scale that ends where the sound cuts out, and never leaves its box.
assert.deepEqual(
  [0, 35, 70, 100, 340, -1].map(loadAt),
  [0, 0.35, 0.7, 1, 1, 0],
);
// Quiet until the desk would warn.
assert.deepEqual([0, 69, 70, 99, 100, 340].map(loadTone), [
  "",
  "",
  "high",
  "high",
  "over",
  "over",
]);
// Newest at the right, also before five minutes are over.
assert.equal(loadLine([0, 50, 200], 3, 100, 40), "0,40 50,20 100,0");
assert.equal(loadLine([50], 3, 100, 40), "100,20");
assert.equal(loadLine([9, 0, 50, 100], 3, 100, 40), "0,40 50,20 100,0");
assert.deepEqual([9, 60, 200, 9000].map(timeLeft), [
  "9 min",
  "1 h 0 min",
  "3 h 20 min",
  "over 100 h",
]);
assert.deepEqual([412, 1024, 32560].map(memorySize), [
  "412 MB",
  "1.0 GB",
  "31.8 GB",
]);
// The meter turns amber where the desk starts to warn.
const desk = readFileSync("src-tauri/src/desk/health.rs", "utf8");
const high = Math.round(100 * desk.match(/LOAD_HIGH: f32 = ([\d.]+)/)[1]);
assert.deepEqual([high - 1, high].map(loadTone), ["", "high"]);
console.log("Sound load meter rules passed.");
