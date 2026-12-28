import assert from "node:assert/strict";
import test from "node:test";
import {
  axes,
  axisInfo,
  dragPanel,
  nudgePanel,
  placementStyle,
} from "../src/headset-placement.ts";

const defaults = Object.fromEntries(
  axes.map((id) => [id, axisInfo(id).default]),
);

test("dragging in the front view changes only the horizontal and vertical offsets", () => {
  assert.deepEqual(dragPanel(defaults, false, 600, 50, 25), {
    offset: 0.5,
    height: -0.21,
  });
  assert.deepEqual(dragPanel(defaults, false, 300, -25, -12.5), {
    offset: -0.5,
    height: 0.29,
  });
  assert.deepEqual(dragPanel(defaults, false, 0, 2, 2), {});
  assert.deepEqual(dragPanel(defaults, false, 600, -800, 800), {
    offset: -1.5,
    height: -0.7,
  });
});

test("a corner resizes symmetrically and always keeps the same 16:9 centre", () => {
  const at = { ...defaults, width: 1, height: -0.3, offset: 0.65 };
  const diagonal = dragPanel(at, true, 600, 40, 22.5);
  assert.deepEqual(diagonal, { width: 1.8 });
  assert.deepEqual(dragPanel(at, true, 600, 0, -500), { width: 0.65 });
  assert.deepEqual(dragPanel(at, true, 600, 500, 0), { width: 2.8 });
  const before = placementStyle(at);
  const after = placementStyle({ ...at, ...diagonal });
  assert.deepEqual(after, { ...before, width: "30%" });
});

test("the entire panel stays within reach at every limit", () => {
  for (const offset of [-1.5, 1.5])
    for (const height of [-0.7, 0.9])
      for (const width of [0.65, 2.8]) {
        const style = placementStyle({ ...defaults, offset, height, width });
        const radius = parseFloat(style.width) / 2;
        for (const centre of [style.left, style.top]) {
          assert.ok(parseFloat(centre) - radius >= -1e-8);
          assert.ok(parseFloat(centre) + radius <= 100 + 1e-8);
        }
      }
});

test("arrow and size keys nudge, Shift fine tunes and unrelated keys fall through", () => {
  assert.deepEqual(nudgePanel(defaults, "ArrowRight", false), { offset: 0.05 });
  assert.deepEqual(nudgePanel(defaults, "ArrowLeft", true), { offset: -0.01 });
  assert.deepEqual(nudgePanel(defaults, "ArrowUp", true), { height: 0.05 });
  assert.deepEqual(nudgePanel(defaults, "ArrowDown", false), { height: -0.01 });
  assert.deepEqual(nudgePanel(defaults, "+", false), { width: 1.5 });
  assert.deepEqual(nudgePanel(defaults, "-", false), { width: 1.4 });
  assert.deepEqual(nudgePanel(defaults, "_", true), { width: 1.44 });
  assert.equal(nudgePanel(defaults, " ", false), undefined);
});
