import assert from "node:assert/strict";
import { dragWindow, zoomAround } from "../src/visible-audio.ts";
const box = { start: 2000, span: 2000 };
for (const x of [0, 0.15, 0.5, 1]) {
  assert.strictEqual(zoomAround(box, 10000, 2000, 1000, x), box);
  assert.strictEqual(zoomAround(box, 10000, 1e4, 1e4, x).span, 10000);
  const full = { start: 0, span: 10000 };
  assert.strictEqual(zoomAround(full, 10000, 2, 20000, x), full);
  const z = zoomAround(box, 10000, 500, 1500, x);
  assert.equal(z.start + z.span * x, box.start + box.span * x);
}
const gesture = (side, dx, dy = 0) =>
  dragWindow(box, 10000, 200, side, dx, dy, 0.25);
assert.deepEqual(gesture("left", 357), { start: 2357, span: 1643 });
assert.deepEqual(gesture("right", 357), { start: 2000, span: 2357 });
assert.deepEqual(gesture("left", 10000), { start: 3800, span: 200 });
assert.deepEqual(gesture("right", -10000), { start: 2000, span: 200 });
assert.deepEqual(gesture("body", -120, 3), { start: 1880, span: 2000 });
assert.deepEqual(gesture("body", 0, -100), { start: 2250, span: 1000 });
assert.deepEqual(gesture("body", 0, 100), { start: 1500, span: 4000 });
assert.deepEqual(gesture("body", 1e7, 30), {
  start: 10000 - gesture("body", 0, 30).span,
  span: gesture("body", 0, 30).span,
});
console.log(
  "Sample and editor navigation preserves anchors, locked edges and both wheel limits",
);
