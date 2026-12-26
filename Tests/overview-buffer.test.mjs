import test from "node:test";
import assert from "node:assert/strict";
import { overviewBuffer } from "../src/overview-buffer.ts";

const deck = { id: "track", length: 5000 };
const transfer = {
  id: deck.id,
  available: [300, 700],
  available_ranges: [
    [0, 700],
    [2100, 3200],
  ],
};
const pending_seek = {
  who: "host",
  at: 2541.25,
  automatic: false,
  ready: true,
};
const pending = { ...transfer, pending_seek };

test("overview shows separate prepared islands and falls back to the contiguous range for older rooms", () => {
  assert.deepEqual(
    overviewBuffer(deck, transfer, "host")?.ranges,
    transfer.available_ranges,
  );
  assert.deepEqual(
    overviewBuffer(deck, { ...transfer, available_ranges: undefined }, "host")
      ?.ranges,
    [[300, 700]],
  );
  assert.deepEqual(
    overviewBuffer(deck, { ...transfer, available_ranges: [] }, "host")?.ranges,
    [],
  );
});

test("only the DJ who made a timed-out seek gets the exact retry position", () => {
  assert.equal(overviewBuffer(deck, pending, "host")?.retry, 2541.25);
  assert.equal(overviewBuffer(deck, pending, "friend")?.retry, undefined);
  assert.equal(overviewBuffer(deck, pending, undefined)?.retry, undefined);
  const waiting = {
    ...pending,
    pending_seek: { ...pending_seek, automatic: true, ready: false },
  };
  assert.equal(overviewBuffer(deck, waiting, "host")?.retry, undefined);
  assert.equal(overviewBuffer(deck, waiting, "host")?.ghost?.at, 2541.25);
  assert.equal(
    overviewBuffer(
      deck,
      { ...pending, pending_seek: { ...pending_seek, ready: false, at: 0 } },
      "host",
    )?.retry,
    0,
  );
});

test("ignore stale transfers and positions outside the current track", () => {
  assert.equal(
    overviewBuffer({ ...deck, id: "other" }, pending, "host"),
    undefined,
  );
  assert.equal(
    overviewBuffer({ ...deck, length: 0 }, pending, "host"),
    undefined,
  );
  assert.equal(
    overviewBuffer(
      deck,
      { ...pending, pending_seek: { ...pending_seek, at: 5000 } },
      "host",
    )?.ghost,
    undefined,
  );
  assert.deepEqual(
    overviewBuffer(
      deck,
      {
        ...transfer,
        available_ranges: [
          [0, 0],
          [200, 50],
          [100, 9000],
        ],
      },
      "host",
    )?.ranges,
    [[100, 5000]],
  );
});
