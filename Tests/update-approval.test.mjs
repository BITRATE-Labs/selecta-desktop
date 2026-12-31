import assert from "node:assert/strict";
import test from "node:test";
import {
  acceptUpdate,
  localSession,
  updateBlock,
} from "../src/update-approval.ts";

function offer(transfer) {
  const calls = [];
  const state = {
    update: { digest: "seen" },
    policy: "auto",
    pending: false,
    deferred: false,
  };
  const request = {
    transfer,
    approved: () => state,
    prepare: async (digest) => {
      calls.push(["prepare", digest]);
      state.pending = true;
    },
    restart: async () => {
      calls.push(["restart"]);
    },
  };
  return { request, state, calls, click: () => acceptUpdate("seen", request) };
}

test("Update joins the existing download and restarts only the approved version", async () => {
  const transfer = Promise.withResolvers();
  const { click, state, calls } = offer(transfer.promise);
  const done = click();
  await Promise.resolve();
  assert.deepEqual(calls, []);
  state.pending = true;
  transfer.resolve();
  await done;
  assert.deepEqual(calls, [["restart"]]);
});

test("closing during transfer withdraws restart approval even when the files become ready", async () => {
  const transfer = Promise.withResolvers();
  const { click, request, state, calls } = offer(transfer.promise);
  const done = click();
  request.approved = () => undefined;
  state.pending = true;
  transfer.resolve();
  await done;
  assert.deepEqual(calls, []);
});

test("a deferred, withdrawn or superseded offer cannot start an idle update", async () => {
  for (const patch of [
    { deferred: true },
    { policy: "off" },
    { update: null },
    { update: { digest: "replacement" }, pending: true },
  ]) {
    const { state, click, calls } = offer();
    Object.assign(state, patch);
    await click();
    assert.deepEqual(calls, [], JSON.stringify(patch));
  }
});

test("a requested download can run during a set but does not end it", async () => {
  for (const pending of [false, true]) {
    const { request, state, click, calls } = offer();
    request.duringSession = true;
    state.deferred = !pending;
    state.pending = pending;
    await click();
    assert.deepEqual(calls, pending ? [] : [["prepare", "seen"]]);
  }
});

test("session downloads still honor a withdrawn offer or changed version", async () => {
  for (const patch of [{ policy: "off" }, { update: { digest: "new" } }]) {
    const { request, state, click, calls } = offer();
    request.duringSession = true;
    Object.assign(state, patch, { deferred: true });
    await click();
    assert.deepEqual(calls, []);
  }
});

test("confirmation captures exactly the playing decks and the current take", () => {
  const deck = { id: "clip", rev: 2, starts: 3, playing: false };
  const s = { view: { board: { decks: [deck] } } };
  assert.equal(localSession(s), undefined);
  deck.playing = true;
  assert.deepEqual(localSession(s), {
    decks: [["clip", 2, 3, true]],
    recording: null,
  });
  s.record = [48000, true, true, false, 0];
  assert.match(updateBlock(s, false), /recording status/);
  for (const automatic of [true, false]) {
    s.recordings = { active: "take-1", automatic };
    assert.equal(updateBlock(s, false), "");
    assert.deepEqual(localSession(s).recording, ["take-1", automatic]);
  }
  assert.match(updateBlock(s), /stream status/);
  assert.match(updateBlock(s, true), /Stop the stream/);
  assert.match(updateBlock({ ...s, review: {} }, false), /decks/);
  assert.match(
    updateBlock({ ...s, importing: { active: true } }, false),
    /import/,
  );
  for (const room of [
    { role: "host" },
    { role: "dj-1", group: { people: [{ role: "dj-1" }, { role: "dj-2" }] } },
  ]) {
    assert.match(updateBlock({ ...s, room }, false), /room/);
  }
  const alone = { role: "dj-1", group: { people: [{ role: "dj-1" }] } };
  assert.equal(updateBlock({ ...s, room: alone }, false), "");
});

test("an explicit Update prepares the reviewed release before restarting", async () => {
  const { click, calls } = offer();
  await click();
  assert.deepEqual(calls, [["prepare", "seen"], ["restart"]]);
});

test("approval and selection are checked again after manual preparation", async () => {
  for (const change of ["closed", "replaced", "canceled"]) {
    const { click, request, state, calls } = offer();
    const prepare = request.prepare;
    request.prepare = async (digest) => {
      await prepare(digest);
      if (change === "closed") request.approved = () => undefined;
      if (change === "replaced") state.update.digest = "other";
      if (change === "canceled") state.pending = false;
    };
    await click();
    assert.deepEqual(calls, [["prepare", "seen"]], change);
  }
});

test("a transfer error reaches the offer without a retry or restart", async () => {
  const { click, calls } = offer(Promise.reject(new Error("offline")));
  await assert.rejects(click, /offline/);
  assert.deepEqual(calls, []);
});
