import test from "node:test";
import assert from "node:assert/strict";
import { guestPreview } from "../src/guest-preview.ts";

test("closing during code lookup never starts a join", async () => {
  const lookup = Promise.withResolvers();
  const preview = guestPreview(() => lookup.promise, assert.fail);
  const joining = preview.enter("Guest", () => 0.5);
  await preview.cancel();
  lookup.resolve("invite");
  assert.equal(await joining, undefined);
});

test("closing a pending join ignores late success and scopes cancellation", async () => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  let cancelled;
  const preview = guestPreview(
    async () => "invite",
    async (cmd, args) => {
      if (cmd === "join") {
        started.resolve(args);
        return pending.promise;
      }
      if (cmd === "cancel_room") cancelled = args;
    },
  );
  const joining = preview.enter("Guest", () => 0.5);
  const { attempt } = await started.promise;
  await preview.cancel();
  assert.deepEqual(cancelled, { attempt, preview: true });
  pending.resolve();
  assert.equal(await joining, undefined);
});

test("renaming leaves only the guest session, then joins at the current volume", async () => {
  const calls = [];
  const preview = guestPreview(
    async () => "listen/code",
    async (cmd, args) => {
      calls.push({ cmd, ...args });
    },
  );
  await preview.enter("Guest", () => 0.5);
  assert.equal(await preview.enter("DJ", () => 0.2), "listen/code");
  assert.deepEqual(
    calls.map((c) => c.cmd),
    ["speakers", "join", "cancel_room", "speakers", "join"],
  );
  assert.equal(calls[2].attempt, calls[1].attempt);
  assert.notEqual(calls[1].attempt, calls[4].attempt);
  assert.equal(calls[3].value, 0.2);
  assert.equal(calls[4].name, "DJ");
});

test("a failed close can be retried without losing the guest token", async () => {
  const cancelled = [];
  const preview = guestPreview(
    async () => "invite",
    async (cmd, args) => {
      if (cmd !== "cancel_room") return;
      cancelled.push(args.attempt);
      if (cancelled.length === 1) throw Error("disconnected");
    },
  );
  await preview.enter("Guest", () => 0.5);
  await assert.rejects(preview.cancel(), /disconnected/);
  await preview.cancel();
  assert.equal(cancelled.length, 2);
  assert.equal(cancelled[0], cancelled[1]);
});
