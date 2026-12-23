import { test } from "node:test";
import assert from "node:assert/strict";

test("in-memory account signs out immediately and late results cannot re-identify it", async (t) => {
  let resolve;
  let reads = 0;
  const me = {
    id: "person",
    analyticsId: crypto.randomUUID(),
    handle: "proxy",
    name: "Proxy",
  };
  const snapshot = { me, contacts: [], invites: [] };
  const fetch = t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("/poll")) return Response.json({ token: "session" });
    if (url.endsWith("/logout")) throw Error("offline");
    if (reads++ === 0) return Response.json(snapshot);
    return new Promise((r) => {
      resolve = r;
    });
  });
  const account = await import("../src/account.ts");
  assert.equal(fetch.mock.callCount(), 0);
  const seen = [];
  const stop = account.subscribeAccount(() =>
    seen.push(account.accountIdentity()?.analyticsId ?? null),
  );
  await account.pollLogin("device", new AbortController().signal);
  const stale = account.friendAction("state");
  const logout = account.signOut();
  assert.equal(account.accountIdentity(), null);
  await assert.rejects(logout, /reach Friends/);
  resolve(Response.json(snapshot));
  await assert.rejects(stale, /account changed/);
  assert.deepEqual(seen, [me.analyticsId, null]);
  stop();
});
