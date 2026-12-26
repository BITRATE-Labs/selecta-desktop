import test from "node:test";
import assert from "node:assert/strict";
import { paneOrder } from "../src/pane-order.ts";

test("shrink in click order, keep unused panes in their relative order", () => {
  assert.deepEqual(paneOrder(4, 2, [3, 1]), [3, 1, 0, 2]);
  assert.deepEqual(paneOrder(4, 1, [2]), [2, 0, 1, 3]);
});
test("grow by choosing destinations for each existing pane", () => {
  assert.deepEqual(paneOrder(2, 4, [3, 0]), [1, 2, 3, 0]);
  assert.deepEqual(paneOrder(1, 2, [1]), [1, 0, 2, 3]);
});
test("same-size reorders and every valid sequence preserve all four views", () => {
  assert.deepEqual(paneOrder(2, 2, [1, 0]), [1, 0, 2, 3]);
  function walk(a, b, picks) {
    if (picks.length === Math.min(a, b)) {
      const order = paneOrder(a, b, picks);
      assert.deepEqual([...order].sort(), [0, 1, 2, 3]);
      picks.forEach((v, i) =>
        assert.equal(a < b ? order[v] : order[i], a < b ? i : v),
      );
      return;
    }
    for (let i = 0; i < Math.max(a, b); i++)
      if (!picks.includes(i)) walk(a, b, [...picks, i]);
  }
  for (const a of [1, 2, 4]) for (const b of [1, 2, 4]) walk(a, b, []);
});
