import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import worker from "./worker.mjs";

function service() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  const env = {
    FRIENDS: {
      prepare(sql) {
        return {
          bind(...values) {
            const q = db.prepare(sql);
            return {
              first: async () => q.get(...values),
              all: async () => ({ results: q.all(...values) }),
              run: async () => q.run(...values),
            };
          },
        };
      },
    },
    CLERK_ORIGIN: "https://example.clerk.accounts.dev",
    CLERK_CLIENT_ID: "local",
    LIMIT: { limit: async () => ({ success: true }) },
  };
  async function call(
    action,
    body = {},
    token = "",
    status = 200,
    origin = "https://selecta.basicbit.net",
  ) {
    const response = await worker.fetch(
      new Request("https://friends.selecta.basicbit.net/" + action, {
        method: "POST",
        headers: {
          origin,
          authorization: "Bearer " + token,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      }),
      env,
    );
    const result = await response.json();
    assert.equal(
      response.status,
      status,
      action + " " + JSON.stringify(result),
    );
    return result;
  }
  return { db, call, env };
}

test("device sign-in accepts only the configured verification page and handles pending approval", async (t) => {
  const { call, env } = service();
  const url = "https://accounts.example.com/device";
  t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.equal(init.body.get("client_id"), "local");
    if (path.endsWith("/oauth/device_authorization")) {
      assert.equal(init.body.get("scope"), "openid");
      return Response.json({
        device_code: "private",
        user_code: "ABCD",
        verification_uri: url,
        expires_in: 600,
      });
    }
    return Response.json({ error: "authorization_pending" }, { status: 400 });
  });
  await call("start", {}, "", 502);
  env.VERIFICATION_URI = url;
  const login = await call("start", {}, "", 200, "http://tauri.localhost");
  assert.equal(login.user_code, "ABCD");
  assert.equal(login.interval, 5);
  assert.deepEqual(await call("poll", { device_code: login.device_code }), {
    pending: "authorization_pending",
  });
  const redirect = await worker.fetch(
    new Request("https://friends.selecta.basicbit.net/verify"),
    env,
  );
  assert.equal(redirect.headers.get("location"), url);
});

test("verified identities survive new sessions, names never establish trust, and invites expire", async (t) => {
  const { db, call, env } = service();
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith("/oauth/token"))
      return Response.json({ access_token: init.body.get("device_code") });
    if (url.endsWith("/oauth/userinfo"))
      return Response.json({ sub: init.headers.Authorization.slice(7) });
    throw Error("unexpected request");
  });
  const login = async (subject) =>
    (await call("poll", { device_code: subject })).token;
  const a = await login("user_A"),
    b = await login("user_B"),
    c = await login("user_C");
  const { me } = await call("profile", { handle: "Alice", name: "BASIC" }, a);
  await call("profile", { handle: "alice", name: "BASIC" }, b, 409);
  const { me: other } = await call(
    "profile",
    { handle: "proxy", name: "BASIC" },
    b,
  );
  assert.notEqual(me.id, other.id);
  assert.equal(
    (await call("state", {}, await login("user_A"))).me.analyticsId,
    me.analyticsId,
  );
  await call("invite", { handle: "proxy", code: "ABC123" }, a, 409);
  await call("request", { handle: "proxy" }, a);
  await call("accept", { handle: "proxy" }, a, 409);
  assert.equal((await call("state", {}, b)).contacts[0].status, "incoming");
  await call("accept", { handle: "alice" }, b);
  await call("state", { available: true }, a);
  const view = await call("state", {}, b);
  assert.equal(view.contacts[0].available, true);
  assert.ok(!JSON.stringify(view.contacts).includes(me.analyticsId));
  assert.ok(!JSON.stringify(view.contacts).includes("user_A"));
  await call("invite", { handle: "proxy", code: "not-a-dj-token" }, a, 400);
  await call("invite", { handle: "proxy", code: "ABC123" }, a);
  const { invites } = await call("state", {}, b);
  assert.equal(invites.length, 1);
  assert.equal(invites[0].code, undefined);
  await call("redeem", { id: invites[0].id }, c, 409);
  assert.equal((await call("redeem", { id: invites[0].id }, b)).code, "ABC123");
  await call("redeem", { id: invites[0].id }, b, 409);
  await call("invite", { handle: "proxy", code: "ABC123" }, a);
  db.exec("UPDATE invites SET expires=0");
  assert.equal((await call("state", {}, b)).invites.length, 0);
  await call("invite", { handle: "proxy", code: "ABC123" }, a);
  await call("block", { handle: "alice" }, b);
  assert.equal((await call("state", {}, b)).invites.length, 0);
  assert.equal((await call("state", {}, a)).contacts.length, 0);
  await call("request", { handle: "proxy" }, a, 409);
  await call("unblock", { handle: "alice" }, b);
  await call("request", { handle: "proxy" }, a);
  await call("accept", { handle: "alice" }, b);
  await call("invite", { handle: "proxy", code: "ABC123" }, a);
  const pending = (await call("state", {}, b)).invites[0];
  await call("remove", { handle: "proxy" }, a);
  await call("redeem", { id: pending.id }, b, 409);
  assert.equal((await call("state", {}, b)).invites.length, 0);
  assert.equal((await call("state", {}, b)).contacts.length, 0);
  await call("logout", {}, b);
  await call("state", {}, b, 401);
  await call("state", {}, a, 403, "https://example.org");
  env.LIMIT.limit = async () => ({ success: false });
  await call("request", { handle: "proxy" }, a, 429);
});
