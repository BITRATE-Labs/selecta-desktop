import test from "node:test";
import assert from "node:assert/strict";
import { loadQueue, rowAfter } from "../src/select-next.ts";

const list = (ids) => [...ids].map((id) => ({ id }));
const deck = (id = "-", rev = 1, length = 100) => ({ id, rev, length });
const ok = () => false;
// Two decks, and a list whose selection starts on its first row.
function desk(ids) {
  const queue = loadQueue();
  const rows = list(ids);
  const decks = [deck(), deck()];
  let cursor = 0;
  return {
    queue,
    decks,
    press: (side) => rows[queue.press(side, 0, rows, cursor)].id,
    settle(failed = ok, now = 0) {
      for (const row of queue.settle(decks, failed, now)) {
        const next = rowAfter(row, rows);
        if (next >= 0) cursor = next;
      }
      return cursor;
    },
  };
}

test("the row after a load counts by position in the list as it is now", () => {
  const rows = list("abca");
  const after = (at, now) => rowAfter({ pane: 0, rows, at }, list(now));
  assert.equal(after(0, "abca"), 1);
  assert.equal(after(2, "abca"), 3);
  assert.equal(after(3, "abca"), -1);
  // b went missing, or was filtered out.
  assert.equal(after(0, "aca"), 1);
  // Put right after it, or moved, since the press.
  assert.equal(after(0, "axbca"), 1);
  assert.equal(after(0, "bcaa"), 3);
  // Recommended leaves out the loaded track and puts the rest in a new order.
  assert.equal(after(0, "cb"), 1);
  assert.equal(after(2, "b"), -1);
  // A library row that became a file on this computer keeps its place.
  const real = (id) => (id === "a" ? "file" : id);
  const now = [{ id: "file" }, { id: "file" }, { id: "c" }];
  assert.equal(rowAfter({ pane: 0, rows: list("aac"), at: 0 }, now, real), 1);
});

test("the selection moves only when the deck has the track", () => {
  const d = desk("abc");
  assert.equal(d.press(0), "a");
  const load = d.queue.sent(0, 1);
  assert.equal(d.settle(), 0);
  d.queue.answered(load, "a", 0);
  assert.equal(d.settle(), 0);
  d.decks[0] = deck("a", 2, 0);
  assert.equal(d.settle(), 0);
  d.decks[0] = deck("a", 2);
  assert.equal(d.settle(), 1);
  assert.equal(d.settle(), 1);
});

test("two quick loads take two tracks, whichever deck is ready first", () => {
  for (const order of [
    [0, 1],
    [1, 0],
  ]) {
    const d = desk("abc");
    const ids = [0, 1].map((side) => {
      const id = d.press(side);
      d.queue.answered(d.queue.sent(side, 1), id, 0);
      return id;
    });
    assert.deepEqual(ids, ["a", "b"]);
    // A second press for the same deck means the same track.
    assert.equal(d.press(0), "a");
    // Also if its row became a file on this computer meanwhile.
    const file = (id) => (id === "a" ? "file" : id);
    const bound = [{ id: "file" }, { id: "b" }, { id: "c" }];
    assert.equal(d.queue.press(0, 0, bound, 0, file), 0);
    assert.equal(d.queue.press(2, 0, bound, 0, file), 2);
    // The last row stays for a third deck.
    const short = desk("ab");
    short.press(0);
    short.queue.sent(0, 1);
    short.press(1);
    short.queue.sent(1, 1);
    assert.equal(short.press(2), "b");
    for (const side of order) {
      d.decks[side] = deck(ids[side], 2);
      d.settle();
    }
    assert.equal(d.settle(), 2);
    assert.equal(d.press(0), "c");
  }
});

test("a load that is refused, fails or waits for the DJ moves nothing", () => {
  const refused = desk("abc");
  refused.press(0);
  const load = refused.queue.sent(0, 1);
  assert.equal(refused.press(1), "b");
  refused.queue.sent(1, 1);
  refused.queue.answered(load, undefined);
  // It is still selected, and b is on its way to the other deck.
  assert.equal(refused.press(0), "a");

  const broken = desk("abc");
  broken.press(0);
  broken.queue.answered(broken.queue.sent(0, 1), "a", 0);
  broken.decks[0] = deck("a", 2, 0);
  assert.equal(
    broken.settle(() => true),
    0,
  );
  assert.equal(broken.press(1), "a");

  const silent = desk("abc");
  silent.press(0);
  silent.queue.answered(silent.queue.sent(0, 1), "a", 0);
  assert.equal(silent.settle(ok, 13000), 0);
  assert.equal(silent.press(1), "a");

  // Deck 1 still asks, so deck 2 takes the selected track too.
  const asking = desk("abc");
  assert.equal(asking.press(0), "a");
  assert.equal(asking.press(1), "a");
  asking.queue.answered(asking.queue.sent(0, 1), "a", 0);
  asking.decks[0] = deck("a", 2);
  assert.equal(asking.settle(), 1);
});

test("the DJ's own selection wins, also over a confirmed load", () => {
  for (const confirmed of [false, true]) {
    const d = desk("abc");
    d.press(0);
    const load = confirmed ? undefined : d.queue.sent(0, 1);
    d.queue.moved(0);
    if (confirmed) assert.equal(d.queue.sent(0, 1), undefined);
    else d.queue.answered(load, "a", 0);
    d.decks[0] = deck("a", 2);
    assert.equal(d.settle(), 0);
  }
});
