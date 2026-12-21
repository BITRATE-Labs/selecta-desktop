import test from "node:test";
import assert from "node:assert/strict";
import { deckOrder, mixerOrder, deckPairs } from "../src/deck-order.ts";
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
