import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { join } from "node:path";
import { test } from "node:test";
import { listenBroker } from "./broker.mjs";

const config = {
  binary: join(import.meta.dirname, "intentionally-missing-clock"),
  secret: randomBytes(32).toString("hex"),
  localRelay: "127.0.0.1:8797",
};

test("a pilot cannot accidentally start with no relay or a short gateway key", () => {
  assert.throws(
    () => listenBroker({ ...config, secret: "secret" }),
    /gateway key/,
  );
  assert.throws(
    () => listenBroker({ ...config, localRelay: undefined }),
    /relay/,
  );
  assert.throws(() => listenBroker({ ...config, binary: "clock" }), /absolute/);
});

test("the broker authenticates before spawning and releases failed starts", async (t) => {
  const server = listenBroker(config);
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  await once(server, "listening");
  assert.equal(server.address().address, "127.0.0.1");
  const url = "http://127.0.0.1:" + server.address().port + "/api/hosted/rooms";
  const headers = {
    Authorization: "Bearer " + config.secret,
    "X-Selecta-Account": "test",
    "X-Selecta-Host": "1",
  };
  async function check(code, changes = {}, body) {
    const res = await fetch(url, {
      method: "POST",
      headers: { ...headers, ...changes },
      body,
    });
    assert.equal(res.status, code);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(await res.json(), {});
  }
  await check(403, { Authorization: "Bearer " + "0".repeat(64) });
  await check(403, { "X-Selecta-Account": "" });
  await check(403, { "X-Selecta-Host": "0" });
  await check(400, {}, "untrusted options");
  await check(502);
  await check(502);
});
