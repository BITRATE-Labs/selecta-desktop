import assert from "node:assert/strict";
import { WindowFrames } from "../src/stage-window.ts";
const tick = () => new Promise((resolve) => setImmediate(resolve));
let calls = 0;
let closed = 0;
const frames = new WindowFrames(async () => {
  calls++;
  return { close: () => closed++ };
});
assert.equal(frames.read(false, 0), undefined);
assert.equal(calls, 0);
frames.read(true, 10);
frames.read(true, 11);
await tick();
assert.ok(frames.read(true, 50));
assert.equal(calls, 1);
frames.read(true, 160);
frames.read(false, 161);
await tick();
assert.equal(closed, 2);
assert.equal(frames.read(false, 180), undefined);
console.log(
  "Window capture stops and discards in-flight frames on a scene change.",
);
const fast = new WindowFrames(async () => {
  calls++;
  return { close() {} };
});
const before = calls;
fast.read(true, 0);
await tick();
fast.read(true, 65);
await tick();
assert.equal(calls - before, 2);
fast.read(false, 66);
