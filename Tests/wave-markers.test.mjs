import assert from "node:assert/strict";
import test from "node:test";
import { mixDiamonds, waveClick } from "../src/wave-markers.ts";

test("mix diamonds center pairs and grow sideways in two rows", () => {
  const layout = (count) =>
    [
      ...mixDiamonds(
        Array.from({ length: count }, (_, i) => ({ at: 50, color: String(i) })),
        (at) => at,
        100,
        30,
        3.5,
      ),
    ].map(({ x, y }) => [x, y]);
  assert.deepEqual(layout(1), [[50, 15]]);
  assert.deepEqual(layout(2), [
    [50, 10.5],
    [50, 19.5],
  ]);
  assert.deepEqual(layout(3), [
    [45.5, 10.5],
    [45.5, 19.5],
    [54.5, 15],
  ]);
  assert.deepEqual(layout(4), [
    [45.5, 10.5],
    [45.5, 19.5],
    [54.5, 10.5],
    [54.5, 19.5],
  ]);
});

test("mix diamonds stay inside short waveforms at both ends without moving cue times", () => {
  const tags = [0, 100, 0, 100, 0, -1, 101].map((at, i) => ({
    at,
    color: String(i),
  }));
  const dots = [...mixDiamonds(tags, (at) => at, 100, 16, 5)];
  assert.deepEqual(
    dots.map((d) => d.color),
    ["0", "2", "4", "1", "3"],
  );
  for (const { x, y, radius } of dots) {
    assert.ok(x >= radius + 0.75 && x <= 100 - radius - 0.75);
    assert.ok(y >= radius + 0.75 && y <= 16 - radius - 0.75);
  }
  assert.deepEqual(
    tags.map((t) => t.at),
    [0, 100, 0, 100, 0, -1, 101],
  );
});

const lane = {
  w: 500,
  h: 80,
  span: 50000,
  length: 50000,
  overview: true,
  cue: 0,
  drop: 40000,
  markers: true,
  points: [
    { at: 10000 },
    { at: 10500, auto: true },
    { at: 20000, auto: true },
    { at: 20700, auto: true },
    { at: 30000, hot: true },
  ],
};
const hit = (x, changes = {}, y = 40, from = 0) =>
  waveClick({ ...lane, ...changes }, from, x, y, false, undefined);

test("overview chooses the closest visible mark within eight CSS pixels", () => {
  assert.equal(hit(8), 0);
  assert.equal(hit(8.1), undefined);
  assert.equal(hit(392), 40000);
  assert.equal(hit(300), 30000);
  assert.equal(hit(199), 20000);
  assert.equal(hit(192, { w: 1000 }), 10000);
  assert.equal(hit(208, { w: 1000 }), 10500);
  assert.equal(hit(106, { points: [{ at: 10000 }, { at: 11000 }] }), 11000);
});

test("hidden marks and suppressed automatic points cannot steal clicks", () => {
  assert.equal(hit(105), 10000);
  assert.equal(hit(207), 20000);
  assert.equal(hit(300, { markers: false }), undefined);
  assert.equal(hit(500, { drop: 50000 }), undefined);
});

test("detail only accepts an explicit marker flag in the grabbed view", () => {
  const detail = { overview: false, span: 25000 };
  assert.equal(hit(100, detail, 40, 5000), undefined);
  assert.equal(hit(100, detail, 4, 5000), 10000);
  assert.equal(hit(100, detail, 78, 5000), 10000);
  assert.equal(hit(0, detail, 2, 10050), undefined);
});

test("Shift bypasses marker snapping and blank detail clicks stay inert", () => {
  assert.equal(waveClick(lane, 0, 304, 40, false, 31000), 30000);
  assert.equal(waveClick(lane, 0, 304, 40, true, 30400), 30400);
  assert.equal(waveClick(lane, 0, 310, 40, false, 31000), 31000);
  const detail = { ...lane, overview: false };
  assert.equal(waveClick(detail, 0, 304, 40, false, 31000), undefined);
  assert.equal(waveClick(detail, 0, 304, 3, true, 30400), undefined);
});
