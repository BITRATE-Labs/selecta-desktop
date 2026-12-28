import test from "node:test";
import assert from "node:assert/strict";
import {
  deckOrder,
  mixerOrder,
  deckPairs,
  jogLayer,
  visibleDeckCount,
  shortcutSide,
} from "../src/deck-order.ts";
test("a reserved or playing deck reveals its whole pair, within the connected board", () => {
  const active = [false, false, false, false, false, false, false, false];
  assert.equal(visibleDeckCount(2, active), 2);
  assert.equal(visibleDeckCount(5, active), 4);
  assert.equal(visibleDeckCount(8, active.slice(0, 4)), 4);
  active[4] = true;
  assert.equal(visibleDeckCount(4, active), 6);
  active[7] = true;
  assert.equal(visibleDeckCount(2, active), 8);
  assert.equal(visibleDeckCount(8, active), 8);
});
test("the upper bank preserves the standard left/right and Shift layout", () => {
  for (let i = 0; i < 8; i++) {
    const right = !!(i % 2);
    assert.equal(shortcutSide(right, !!(i & 2), i >= 4), i);
  }
});
test("jog sides follow physical layers even when the deck layout is mirrored", () => {
  const labels = (layers, review = false) =>
    [0, 1, 2, 3].map((i) => jogLayer(i, layers, review));
  assert.deepEqual(labels([true, false, false, true]), ["L", "", "", "R"]);
  assert.deepEqual(labels([false, true, true, false]), ["", "R", "L", ""]);
  assert.deepEqual(labels([false, true, false, false]), [null, "R", null, ""]);
  const none = [null, null, null, null];
  assert.deepEqual(labels([false, false, false, false]), none);
  assert.deepEqual(labels([true, true, false, false], true), none);
});
test("jog labels show reversed, upper and mirrored assignments only on the local desk", () => {
  const layers = Array(8).fill(false);
  assert.equal(jogLayer(3, layers, false, [3, 2]), "L");
  assert.equal(jogLayer(2, layers, false, [3, 2]), "R");
  assert.equal(jogLayer(7, layers, false, [7, 7]), "LR");
  assert.equal(jogLayer(5, layers, false, [7, 6]), "");
  assert.equal(jogLayer(7, layers, true, [7, 6]), null);
});
for (const count of [2, 4, 6, 8]) {
  const sides = Array.from({ length: count }, (_, i) => i);
  test(
    count + " decks have unique channels, paired rows and every link pair",
    () => {
      for (const mirror of [false, true]) {
        for (const flipRows of [false, true]) {
          const order = deckOrder(sides, mirror, flipRows);
          assert.deepEqual([...order].sort(), sides);
          assert.equal(order[0], (flipRows ? count - 2 : 0) + Number(mirror));
          for (let i = 0; i < count; i += 2)
            assert.equal(order[i] ^ 1, order[i + 1]);
        }
        const order = mixerOrder(sides, mirror, false);
        assert.deepEqual([...order].sort(), sides);
        assert.deepEqual(
          order.slice(count / 2 - 1, count / 2 + 1),
          mirror ? [1, 0] : [0, 1],
        );
      }
      const pairs = deckPairs(sides);
      assert.equal(
        new Set(pairs.map((p) => p.join())).size,
        (count * (count - 1)) / 2,
      );
      if (count === 4)
        assert.deepEqual(pairs, [
          [0, 1],
          [2, 3],
          [0, 2],
          [0, 3],
          [1, 2],
          [1, 3],
        ]);
    },
  );
}
