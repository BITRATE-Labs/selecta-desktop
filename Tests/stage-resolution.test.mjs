import test from "node:test";
import assert from "node:assert/strict";
import { monitorSize } from "../src/stage-resolution.ts";
test("fit monitors without upscaling or distorting the packed output", () => {
  assert.deepEqual(monitorSize(1920, 1080, 320, 200, 1), [320, 180]);
  assert.deepEqual(monitorSize(1280, 720, 600, 180, 1), [320, 180]);
  assert.deepEqual(monitorSize(1280, 720, 2400, 1400, 2), [1280, 720]);
  assert.deepEqual(monitorSize(1920, 1080, 600, 500, 2), [900, 506]);
});
