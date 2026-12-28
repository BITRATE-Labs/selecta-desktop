import assert from "node:assert/strict";
import test from "node:test";
import {
  bands,
  deskTree,
  leaves,
  paneTree,
  stripTree,
  mapSplit,
  libraryPlacement,
} from "../src/workspace-splits.ts";
import { customPositions, swapSlots, validSlots } from "../src/deck-order.ts";
const sides = [4, 7, 0, 3, 1, 2, 5, 6];
const standard = {
  waveDock: "above",
  mixerDock: "center",
  footerDock: "bottom",
  libraryDock: "below",
};
const locate = (node, key) =>
  typeof node === "object" &&
  (node.key === key
    ? node
    : node.children.map((ch) => locate(ch, key)).find(Boolean));

test("deck permutations keep all eight positions and survive reduced counts", () => {
  const population = [..."12345678"];
  for (let i = 0; i < 8; i++)
    for (const to of population) {
      const swapped = swapSlots("12345678", i, to);
      assert.equal(swapped[i], to);
      assert.ok(validSlots(swapped));
      assert.equal(swapSlots(swapped, i, population[i]), "12345678");
    }
  for (const bad of [
    null,
    12345678,
    "1234567",
    "12345677",
    "123456789",
    "01234567",
    "auto",
  ])
    assert.equal(validSlots(bad), false);
  assert.deepEqual(customPositions([0, 1], "58234167"), [1, 0]);
});

test("workspace can move a nested group without touching channel identity", () => {
  const tree = deskTree(standard, sides, true, true, "below");
  assert.deepEqual(
    tree.children.map((n) => n.key ?? n),
    ["header", "body", "footer"],
  );
  assert.deepEqual(leaves(locate(tree, "left")), [4, 0, 1, 5]);
  assert.deepEqual(leaves(locate(tree, "right")), [7, 3, 2, 6]);
  assert.deepEqual(leaves(tree), [
    "header",
    "waves",
    "wave-grip",
    4,
    0,
    1,
    5,
    "mixer",
    7,
    3,
    2,
    6,
    "library-grip",
    "library",
    "footer",
  ]);
  for (const dock of ["left", "right", "above", "below"])
    for (const mixerDock of ["left", "right", "center"]) {
      const custom = deskTree(
        { ...standard, waveDock: "below", footerDock: "top", mixerDock },
        sides,
        true,
        true,
        dock,
      );
      assert.equal(
        locate(custom, "body").axis,
        ["left", "right"].includes(dock) ? "x" : "y",
      );
      assert.deepEqual(leaves(custom).slice(0, 2), ["header", "footer"]);
      assert.deepEqual(leaves(locate(custom, "performance")).slice(-2), [
        "wave-grip",
        "waves",
      ]);
      const rig = locate(custom, "desk");
      assert.equal(
        rig.children.indexOf("mixer"),
        ["left", "center", "right"].indexOf(mixerDock),
      );
      assert.deepEqual(
        leaves(custom)
          .filter((n) => typeof n === "number")
          .sort(),
        [0, 1, 2, 3, 4, 5, 6, 7],
      );
    }
});

test("hidden sections collapse and narrow windows keep every control reachable", () => {
  const view = deskTree(standard, [0, 1], false, false, "below");
  assert.deepEqual(leaves(view), ["header", 0, "mixer", 1, "footer"]);
  assert.equal(libraryPlacement("right", false, false), "below");
  assert.equal(libraryPlacement("left", true, false), "left");
  assert.equal(libraryPlacement("above", true, true), "below");
  assert.equal(libraryPlacement("above", false, false), "above");
});

test("panes and mixer strips use nested splits and maintain reading order", () => {
  const grid = paneTree("quad", 0.35, 0.6);
  assert.deepEqual(leaves(grid), [0, 1, 2, 3]);
  assert.equal(grid.axis, "y");
  assert.deepEqual(grid.weights, [0.6, 0.4]);
  assert.deepEqual(grid.children[0].weights, [0.35, 0.65]);
  assert.equal(
    mapSplit(grid, String, (n, children) => "(" + children.join(n.axis) + ")"),
    "((0x1)y(2x3))",
  );
  assert.deepEqual(leaves(paneTree("splitY", 0.3, 0.6)), [0, 1]);
  assert.deepEqual(leaves(paneTree("one", 0.3, 0.6)), [0]);
  assert.deepEqual(leaves(stripTree(sides, true)), [
    4,
    7,
    0,
    3,
    "monitor",
    1,
    2,
    5,
    6,
  ]);
  assert.deepEqual(leaves(stripTree(sides, false)), ["monitor"]);
  assert.deepEqual(bands("x", [0.4, 0.6]), {
    gridTemplateColumns: "minmax(0,0.4fr) minmax(0,0.6fr)",
    gridTemplateRows: "minmax(0,1fr)",
  });
});
