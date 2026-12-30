import test from "node:test";
import assert from "node:assert/strict";
import { MixHistory } from "../src/smart-load.ts";
import { SmartSwap } from "../src/smart-swap.ts";

const deck = (playing = false, fader = 1) => ({
  id: "song",
  rev: 1,
  playing,
  fader,
  assign: 0,
  length: 100,
});
const board = () => ({
  decks: [deck(), deck(), deck(), deck()],
  cross: 0,
  master: 1,
});
const pick = (h, b, plan = b, blocked = []) =>
  h.choose(b, plan, (i) => !blocked.includes(i), true);

test("a muted runner wins, but even a tiny open fader protects playback", () => {
  const b = board(),
    h = new MixHistory();
  b.decks = [deck(true, 0.001), deck(), deck(true, 0), deck(true)];
  assert.equal(pick(h, b), 2);
  assert.equal(pick(h, b, b, [2]), 1);
  assert.equal(
    h.choose(b, b, () => true, false),
    1,
  );
  const pending = structuredClone(b);
  pending.decks[2].fader = 1;
  assert.equal(pick(h, b, pending), 1);
  assert.equal(pick(h, pending, b), 1);
  b.decks[1].playing = true;
  assert.equal(pick(h, b, b, [2]), undefined);
});
test("mix time ignores the closed crossfader, survives pause and resets on reload", () => {
  const b = board(),
    h = new MixHistory();
  b.decks[1] = deck(true);
  b.decks[1].assign = -1;
  b.cross = 1;
  b.decks[3] = deck(true);
  h.observe(b, 0);
  h.observe(b, 480000);
  b.decks[1].playing = b.decks[3].playing = false;
  h.observe(b, 480001);
  assert.equal(pick(h, b), 3);
  b.decks[3].rev++;
  h.observe(b, 480002);
  assert.equal(pick(h, b), 0);
  b.decks[0].rev++;
  h.observe(b, 480003);
  assert.equal(pick(h, b), 1);
});
test("skip stale, held, jogged, offered and unready decks", () => {
  const b = board(),
    h = new MixHistory();
  b.decks[0].jog = { touch: true };
  b.decks[1].offered = true;
  b.decks[2].length = 0;
  const p = structuredClone(b);
  p.decks[3].holding = true;
  assert.equal(pick(h, b, p), undefined);
  p.decks[3].holding = false;
  p.decks[3].rev++;
  assert.equal(pick(h, b, p), undefined);
});

test("only a confirmed replacement consumes the head of the queue", async () => {
  const { loadedPick } = await import("../src/smart-load.ts");
  const pick = { id: "b", before: 4 };
  const ready = { id: "b", rev: 5, length: 123 };
  assert.equal(loadedPick(pick, ready), true);
  for (const change of [{ rev: 4 }, { length: 0 }, { id: "a" }])
    assert.equal(loadedPick(pick, { ...ready, ...change }), false);
});
test("planned and live decks must agree even when an eight-deck view is changing", () => {
  const b = board(),
    h = new MixHistory();
  b.decks = Array.from({ length: 8 }, () => deck(true));
  b.decks[7].fader = 0;
  h.observe(b, 100);
  assert.equal(pick(h, b), 7);
  assert.equal(pick(h, b, board()), undefined);
});

function swappedLayout() {
  // Deliberately put decks 2 and 4 on the left.
  return {
    view: { board: board() },
    midi_layout: { left: [2, 4], right: [1, 3] },
    midi_sides: [1, 0],
    room: { invite: "test" },
  };
}

test("Smart Swap follows the selected side exactly once, in either reply order", () => {
  const s = swappedLayout(),
    swaps = new SmartSwap(),
    changes = [];
  const settle = () => swaps.settle(s, true, (c) => changes.push(c));
  const left = swaps.begin(s, 3, true),
    right = swaps.begin(s, 2, true);
  left("next");
  settle();
  assert.deepEqual(changes, []);
  for (const target of s.view.board.decks.slice(2))
    Object.assign(target, { rev: 2, id: "next" });
  settle();
  assert.deepEqual(changes, [{ action: "follow", side: 0, deck: 4, from: 2 }]);
  right("next");
  settle();
  settle();
  assert.equal(changes.length, 2);
  assert.deepEqual(changes[1], { action: "follow", side: 1, deck: 3, from: 1 });
});

test("A late load cannot reclaim a deck after a manual choice or room change", () => {
  for (const change of [
    (s) => (s.midi_sides[0] = 3),
    (s) => (s.room.invite = "other"),
    (s) => (s.view.board.decks[1].jog = { touch: true }),
    (s) => (s.view.board.decks[1].holding = true),
    (s) => (s.view.board.decks[3].id = "another"),
    (s) => (s.controller_aside = true),
  ]) {
    const s = swappedLayout(),
      swaps = new SmartSwap();
    swaps.begin(s, 3, true)("next");
    Object.assign(s.view.board.decks[3], { rev: 2, id: "next" });
    const original = structuredClone(s);
    change(s);
    swaps.settle(s, true, () => assert.fail("unexpected switch"));
    swaps.settle(original, true, () => assert.fail("stale switch"));
  }
});
