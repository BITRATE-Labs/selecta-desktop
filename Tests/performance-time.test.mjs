import test from "node:test";
import assert from "node:assert/strict";
import { advance, elapsed } from "../src/performance-time.ts";

test("arm until a playing deck reaches master, independent of recording", () => {
  assert.deepEqual(advance({}, 10, false, true), {});
  assert.deepEqual(advance({}, 20, true, false), {});
  assert.deepEqual(advance({}, 30, true, true), { start: 30 });
});
test("ignore short gaps and rearm for a sustained early cut", () => {
  const gap = advance({ start: 0 }, 1200, false, false);
  assert.deepEqual(advance(gap, 2000, true, true), { start: 0 });
  assert.deepEqual(advance(gap, 2200, true, false), {});
  assert.deepEqual(advance({}, 3000, true, true), { start: 3000 });
});
test("use the cut time at the minute boundary and keep timing later breaks", () => {
  const gap = advance({ start: 0 }, 59900, true, false);
  assert.deepEqual(advance(gap, 60900, false, false), {});
  assert.deepEqual(advance({ start: 0 }, 60000, false, false), { start: 0 });
});
test("reset restarts audible playback or waits in silence", () => {
  assert.deepEqual(advance({ start: 0 }, 90000, true, true, true), {
    start: 90000,
  });
  assert.deepEqual(advance({ start: 0 }, 90000, true, false, true), {});
  assert.equal(elapsed(0), "00:00");
  assert.equal(elapsed(59999), "00:59");
  assert.equal(elapsed(3661000), "1:01:01");
});
