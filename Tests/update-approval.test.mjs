import assert from "node:assert/strict";
import test from "node:test";
import { acceptUpdate } from "../src/update-approval.ts";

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

test("a deferred, withdrawn or superseded offer cannot start a manual update", async () => {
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
