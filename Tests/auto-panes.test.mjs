import assert from "node:assert/strict";
import test from "node:test";
import { autoPanes, leastPane, placePanes } from "../src/auto-panes.ts";

const least = { width: 500, height: 300 };
const panes = (...facts) =>
  [0, 1, 2, 3].map((n) => ({
    using: false,
    playing: false,
    loaded: false,
    used: 0,
    ...facts[n],
  }));
const at = (width, height, facts = panes(), was, hand) =>
  autoPanes({ width, height }, least, facts, was, hand);

test("the space decides how many panes there are and where", () => {
  assert.deepEqual(at(800, 400), { space: "one", mode: "one", shown: [0] });
  assert.deepEqual(at(1400, 400), {
    space: "splitX",
    mode: "splitX",
    shown: [0, 1],
  });
  assert.deepEqual(at(800, 900), {
    space: "splitY",
    mode: "splitY",
    shown: [0, 1],
  });
  assert.deepEqual(at(1400, 900).shown, [0, 1, 2, 3]);
});

test("a first look needs no margin", () => {
  assert.equal(at(1000, 400).space, "splitX");
  assert.equal(at(999, 400).space, "one");
});

test("larger text needs a larger pane", () => {
  const [small, large] = [leastPane(1, true), leastPane(2.25, true)];
  assert.ok(large.width > 1.8 * small.width);
  assert.ok(large.height > 1.8 * small.height);
  assert.ok(leastPane(1, false).height > small.height);
});

test("in use, playing, loaded, last used, then the first pane stays", () => {
  const four = at(1400, 900);
  const kept = (...facts) => at(800, 400, panes(...facts), four).shown;
  const using = { using: true };
  const playing = { playing: true, loaded: true };
  const loaded = { loaded: true, used: 5 };
  assert.deepEqual(kept({ used: 9 }, loaded, playing, using), [3]);
  assert.deepEqual(kept({ used: 9 }, loaded, playing), [2]);
  assert.deepEqual(kept({ used: 9 }, loaded), [1]);
  assert.deepEqual(kept({}, {}, { used: 9 }), [2]);
  assert.deepEqual(kept(), [0]);
  assert.deepEqual(
    at(1400, 400, panes({}, playing, {}, using), four).shown,
    [1, 3],
  );
});

test("a shrinking window never brings a pane in, a growing one never takes one", () => {
  const two = at(1400, 400);
  assert.deepEqual(
    at(800, 400, panes({}, {}, { playing: true }), two).shown,
    [0],
  );
  const last = at(800, 400, panes({}, {}, {}, { using: true }), at(1400, 900));
  const grown = at(1400, 400, panes({ playing: true }, { used: 3 }), last);
  assert.deepEqual(grown.shown, [0, 3]);
});

test("the same facts bring the same panes back", () => {
  const facts = panes({}, { playing: true }, { loaded: true }, { used: 4 });
  let fit = at(1400, 900, facts);
  const down = [];
  for (const [w, h] of [
    [1400, 400],
    [800, 400],
    [1400, 400],
    [1400, 900],
  ])
    down.push((fit = at(w, h, facts, fit)).shown.join(""));
  assert.deepEqual(down, ["12", "1", "12", "0123"]);
});

test("only the space changes panes, and a shaking edge does not", () => {
  const two = at(1400, 400);
  assert.equal(at(1400, 400, panes({}, {}, { playing: true }), two), two);
  assert.equal(at(1000, 400, panes(), two), two);
  const one = at(999, 400, panes(), two);
  assert.equal(one.space, "one");
  for (let width = 990; width < 1030; width++)
    assert.equal(at(width, 400, panes(), one), one);
  assert.equal(at(1030, 400, panes(), one).space, "splitX");
});

test("panes chosen by hand return with that space, never over the one in use", () => {
  const hand = { splitX: [0, 1, 2], quad: [3] };
  const one = at(800, 400);
  const two = at(1400, 400, panes(), one, hand);
  assert.deepEqual(two, { space: "splitX", mode: "quad", shown: [0, 1, 2] });
  assert.deepEqual(at(800, 400, panes(), two, hand).shown, [0]);
  assert.deepEqual(at(1400, 900, panes(), two, hand).shown, [3]);
  // Used a moment ago, then closed by hand.
  const closed = panes({}, {}, {}, { using: true });
  assert.deepEqual(
    at(1400, 400, closed, one, { splitX: [0, 1] }).shown,
    [0, 1],
  );
  assert.deepEqual(at(1400, 900, panes({ using: true }), two, hand).shown, [0]);
});

test("two panes take the longer side", () => {
  const place = (width, height) =>
    placePanes("quad", [2, 0], { width, height }, least);
  assert.deepEqual(place(3000, 900), {
    space: "quad",
    mode: "splitX",
    shown: [0, 2],
  });
  assert.equal(place(1200, 1900).mode, "splitY");
});
