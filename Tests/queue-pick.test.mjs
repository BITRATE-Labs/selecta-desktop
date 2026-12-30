import test from "node:test";
import assert from "node:assert/strict";
import { trackChoices as hiddenTracks } from "../src/hidden-tracks.ts";
import {
  firstVisible,
  queuePick,
  samePick,
  takePick,
  queueAdvanced,
} from "../src/queue-pick.ts";

const hide = (...ids) => ({ hasId: (id) => ids.includes(id) });
const hidden = hide("x", "y");

test("empty, entirely hidden and sparse queues expose only real visible positions", () => {
  assert.equal(firstVisible(undefined, hidden), -1);
  assert.equal(firstVisible([], hidden), -1);
  assert.equal(firstVisible(["x", "y"], hidden), -1);
  const sparse = ["x", "", "", "y", "a"];
  delete sparse[1];
  assert.equal(firstVisible(sparse, hidden), 4);
  assert.equal(queuePick({ ids: ["x", "y"] }, hidden), undefined);
  assert.equal(queuePick({ ids: ["x", "a", "y"] }, hidden).more, false);
});

test("a hidden file and its linked source stay queued after the last visible track", () => {
  const lib = { songs: [], catalog: { native_ids: { "rb:1": { id: "a" } } } };
  const view = hiddenTracks(lib, new Set(["a"]));
  const pick = queuePick({ ids: ["rb:1", "b", "a"] }, view);
  assert.equal(pick.id, "b");
  assert.equal(pick.index, 1);
  assert.equal(pick.more, false);
  const rest = { ids: ["rb:1", "a"] };
  assert.equal(queueAdvanced(pick, rest), true);
  assert.equal(queuePick(rest, view), undefined);
  assert.equal(firstVisible(rest.ids, hiddenTracks(lib, new Set())), 0);
});

test("loading a visible track preserves hidden rows and waits for the right removal", () => {
  const list = { ids: ["x", "y", "a", "b"], rows: ["1", "2", "3", "4"] };
  const pick = queuePick(list, hidden);
  assert.equal(pick.more, true);
  assert.deepEqual(takePick(pick), {
    action: "remove_at",
    key: "mine-queue",
    index: 2,
    id: "a",
  });
  assert.equal(queueAdvanced(pick, list), false);
  assert.equal(queueAdvanced(pick, globalThis.structuredClone(list)), false);
  const after = { ids: ["x", "y", "b"], rows: ["1", "2", "4"] };
  assert.equal(queueAdvanced(pick, after), true);
  assert.equal(queuePick(after, hidden).index, 2);
  assert.throws(
    () => queueAdvanced(pick, { ids: ["y", "a", "b"], rows: ["2", "3", "4"] }),
    /Queue changed/,
  );
  assert.throws(() => queueAdvanced(pick, undefined), /Queue changed/);
});

test("a queue edit or new visibility rule cannot redirect a pending pick", () => {
  const list = { ids: ["x", "a"], rows: ["1", "2"] };
  const pick = queuePick(list, hidden);
  assert.equal(samePick(pick, queuePick(list, hide())), false);
  assert.equal(samePick(pick, queuePick(list, hide("x", "a"))), false);
  assert.equal(
    samePick(pick, queuePick({ ids: ["a"], rows: ["2"] }, hidden)),
    false,
  );
  assert.equal(
    samePick(pick, queuePick({ ids: ["x", "b"], rows: ["1", "3"] }, hidden)),
    false,
  );
  assert.equal(
    samePick(
      pick,
      queuePick({ ids: ["x", "a", "b"], rows: ["1", "2", "3"] }, hidden),
    ),
    true,
  );
});

test("a duplicate must keep its own row key at load and acknowledgement", () => {
  const list = { ids: ["x", "a", "a"], rows: ["1", "2", "3"] };
  const pick = queuePick(list, hidden);
  assert.deepEqual(takePick(pick), {
    action: "remove_rows",
    key: "mine-queue",
    rows: [[1, "a"]],
    keys: list.rows,
  });
  const swapped = { ...list, rows: ["1", "3", "2"] };
  assert.equal(samePick(pick, queuePick(swapped, hidden)), false);
  assert.throws(() => queueAdvanced(pick, swapped), /Queue changed/);
  assert.throws(
    () => queueAdvanced(pick, { ids: ["x", "a"], rows: ["1", "2"] }),
    /Queue changed/,
  );
  assert.equal(
    queueAdvanced(pick, { ids: ["x", "a"], rows: ["1", "3"] }),
    true,
  );
  assert.equal(
    samePick(
      queuePick({ ids: list.ids }, hidden),
      queuePick({ ids: ["x", "a"] }, hidden),
    ),
    false,
  );
});

test("ordinary and final picks work with omitted empty row keys", () => {
  const pick = queuePick({ ids: ["a"], rows: ["1"] }, hidden);
  assert.deepEqual(takePick(pick), {
    action: "remove_at",
    key: "mine-queue",
    index: 0,
    id: "a",
  });
  assert.equal(queueAdvanced(pick, { ids: [] }), true);
  assert.equal(
    queueAdvanced(queuePick({ ids: ["a", "b"] }, hidden), { ids: ["b"] }),
    true,
  );
});
