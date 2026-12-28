import assert from "node:assert/strict";
import {
  barBeat,
  cueShift,
  gridDifference,
  shiftGrid,
} from "../src/editor-time.ts";
const beat = (48000 * 60) / 175;
const grid = 33456;
const deck = { grid, bpm: 175 };
const compare = (patch) => gridDifference(deck, { ...deck, ...patch }, 48000);
assert.equal(
  compare({ grid: 16800 }),
  "Beat 1 of the bar falls 1 beat earlier",
);
assert.equal(compare({ grid: grid + 240 }), undefined);
assert.equal(compare({ grid: grid + 2400 }), "Beat timing 50 ms later");
assert.equal(compare({ grid: Math.round(grid + 64 * beat) }), undefined);
assert.equal(compare({ grid: Math.round(grid + 4 * beat) }), undefined);
assert.equal(compare({ bpm: 174 }), "Tempo 1 BPM slower");
assert.equal(compare({ bpm: 0 }), undefined);
assert.equal(
  compare({ grid: Math.round(grid + 2 * beat) }),
  "Beat 1 of the bar falls 2 beats away",
);
assert.equal(cueShift(grid, grid + 48, beat), 48);
assert.equal(cueShift(grid, 16800, beat), undefined);
assert.equal(cueShift(20, shiftGrid(20, -48, beat, 480000), beat), -48);
assert.equal(barBeat(grid - 1, grid, beat), "");
assert.equal(barBeat(grid, grid, beat), "1.1");
assert.equal(barBeat(Math.round(grid + 254 * beat), grid, beat), "64.3");
assert.equal(barBeat(Math.round(grid + 256 * beat) - 1, grid, beat), "64.4");
assert.equal(barBeat(Math.round(grid + 256 * beat), grid, beat), "65.1");
const later = Math.round(grid + 256 * beat);
assert.equal(barBeat(later, later, beat), "65.1");
assert.equal(barBeat(grid, later, beat), "1.1");
assert.equal(barBeat(later - 1, later, beat), "64.4");
assert.equal(barBeat(0, Math.round(256 * beat), beat), "1.1");
import { dragWindow, zoomAround, windowDrag } from "../src/visible-audio.ts";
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

for (const [grip, x, y, backX, backY] of [
  ["left", 9000, 0, 8999, 0],
  ["right", -9000, 0, -8999, 0],
  ["body", 0, -900, 0, -899],
]) {
  const drag = windowDrag(box, 10000, 200, grip, 1, 0.25);
  assert.equal(drag(x, y).span, 200);
  assert.ok(
    drag(backX, backY).span > 200,
    grip + " should reverse immediately at minimum zoom",
  );
}
const fullDrag = windowDrag(box, 10000, 200, "body", 1, 0.5);
assert.equal(fullDrag(0, 900).span, 10000);
assert.ok(fullDrag(0, 899).span < 10000);
const pan = windowDrag(box, 10000, 200, "body", 1, 0.5);
assert.equal(pan(10000, 0).start, 8000);
assert.equal(pan(9999, 0).start, 7999);

import {
  outside,
  centerSelection,
  scrollZoom,
  zoomFrame,
  keepInView,
  nearestMarker,
  reveal,
} from "../src/visible-audio.ts";
// The view moves only as far as the selected time needs.
assert.equal(keepInView(2000, 1000, 2500, 10000), 2000);
assert.equal(keepInView(2000, 1000, 2000, 10000), 2000);
assert.equal(keepInView(2000, 1000, 2999, 10000), 2000);
assert.equal(keepInView(2000, 1000, 3000, 10000), 2001);
assert.equal(keepInView(2000, 1000, 1500, 10000), 1500);
assert.equal(keepInView(9500, 1000, 9999, 10000), 9000);
assert.equal(keepInView(0, 1, 0, 0), 0);
// A playing deck keeps half a view ahead of it, except at the end.
assert.equal(keepInView(2000, 1000, 2400, 10000, 500), 2000);
assert.equal(keepInView(2000, 1000, 2900, 10000, 500), 2401);
assert.equal(keepInView(2000, 1000, 9900, 10000, 500), 9000);
// A time chosen outside the view comes to its middle, a loop whole if it fits.
const seen = { start: 2000, span: 1000 };
for (const [at, end, start] of [
  [2000, undefined, 2000],
  [2999, undefined, 2000],
  [5000, undefined, 4501],
  [100, undefined, 0],
  [9900, undefined, 9000],
  [2100, 3000, 2000],
  [2100, 3001, 2051],
  [5000, 5600, 4800],
  [5000, 6000, 5000],
  [5000, 9000, 4501],
])
  assert.equal(reveal(seen, at, 10000, end), start, at + " to " + end);
assert.equal(reveal({ start: 0, span: 1 }, 0, 0), 0);
// A time outside the view stays at that exact frame until the DJ picks a new one.
const views = [2000, 2400, 2700, 3500, 2000].map((start) => ({
  start,
  span: 1000,
}));
const selected = 2600;
assert.deepEqual(
  views.map((view) => outside(view, selected)),
  [undefined, undefined, "left", "left", undefined],
);
assert.equal(outside(views[0], 3000), "right");
assert.deepEqual(centerSelection(views[3], selected, 10000), {
  start: 2100,
  span: 1000,
});
assert.deepEqual(centerSelection(views[3], selected, 10000, 3000), {
  start: 2300,
  span: 1000,
});
assert.equal(centerSelection(views[0], 8, 10000).start, 0);
assert.equal(centerSelection(views[0], 9999, 10000).start, 9000);
for (const x of [0, 0.008, 0.2, 0.45, 0.8, 0.999, 1]) {
  const z = scrollZoom(box, 10000, 100, 701, x, false);
  for (const t of [0, 8, 36, 72, 116]) {
    const seen = zoomFrame(box, z, t);
    assert.ok(
      Math.abs(seen.start + seen.span * x - (box.start + box.span * x)) < 2,
    );
  }
}
assert.deepEqual(scrollZoom(box, 10000, 100, 1000, 0.75, true), {
  start: 7000,
  span: 1000,
});
assert.deepEqual(scrollZoom(box, 10000, 100, 1000, 0.25, true), {
  start: 2250,
  span: 1000,
});
// Ten frames to a pixel, five pixels of reach.
const near = (at, chosen = -1) =>
  nearestMarker([1000, 1080], at, 10, 5, chosen);
assert.equal(near(1030), 1000);
assert.equal(near(1050), 1080);
assert.equal(near(1040, 1000), 1080);
assert.equal(near(1040, 1080), 1000);
assert.equal(near(1030, 1000), 1000);
assert.equal(near(940), undefined);
assert.equal(near(950), 1000);
