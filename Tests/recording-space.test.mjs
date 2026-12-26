import test from "node:test";
import assert from "node:assert/strict";
import { minutesLeft } from "../src/recording-space.ts";
test("the minutes end when the recording does, not when the drive is full", () => {
  const minute = 60 * 384_000;
  assert.equal(minutesLeft(2 ** 26 + 30 * minute, false, true), 30);
  assert.equal(minutesLeft(2 ** 30 + 30 * minute, false, true, true), 30);
  assert.equal(minutesLeft(2 ** 30, false, true, true), 0);
  assert.equal(minutesLeft(5, true, true, true), 0);
  assert.equal(minutesLeft(null, true, true), undefined);
  assert.equal(minutesLeft(2 ** 40, false, false), undefined);
});
