import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";
import { once } from "node:events";
import net from "node:net";
import {
  broadcast,
  browser,
  claimCode,
  connect,
  denied,
  page,
  paired,
  start,
  unusedPort,
} from "./helper.mjs";
import { generated, receiver } from "./media.mjs";

test("Browser mux to local RTMP preserves every encoded packet and decodes", async (t) => {
  const source = generated();
  const server = "rtmp://127.0.0.1:" + (await unusedPort()) + "/live";
  await start(t, [server]);
  const verify = await receiver(t, server);
  await broadcast(t, source);
  await verify(source);
  assert.ok(source.length > 10000);
});

const local = "rtmp://127.0.0.1:1935/live";

test("The browser link can switch between named local profiles without pairing twice", async (t) => {
  const source = generated();
  const servers = [];
  for (let i = 0; i < 2; i++)
    servers.push("rtmp://127.0.0.1:" + (await unusedPort()) + "/live");
  await start(t, servers);
  const publish = await browser(t);
  for (const [index, server] of servers.entries()) {
    const verify = await receiver(t, server);
    await publish(index, source);
    await verify(source);
  }
});

test("Only top-level navigation can see a code, and only the exact configured Origin upgrades", async (t) => {
  await start(t, [local]);
  for (const headers of [
    { Host: "example.org" },
    { Origin: "https://example.org" },
    { "Sec-Fetch-Mode": "cors" },
    { "Sec-Fetch-Dest": "iframe" },
  ]) {
    assert.equal((await page(headers)).status, 403);
  }
  for (const options of [
    { origin: undefined },
    { origin: "null" },
    { origin: "http://example.org" },
    { origin: "https://example.org:8443" },
    { origin: "https://example.org.invalid" },
    { headers: { Host: "example.org" } },
    { headers: { Authorization: "denied" } },
  ])
    await denied(options);
  await denied({}, "?profile=Test");
});

test("One-use pairing gates profile access and excludes a second client", async (t) => {
  await start(t, [local, local]);
  const first = await connect(t);
  await first.exchange({ type: "start", profile: "Test 0" }, "error");
  await first.closed;
  const bad = await connect(t);
  await bad.exchange({ type: "pair", code: "invalid" }, "error");
  await bad.closed;
  const { ws, code, closed } = await paired(t, 2);
  assert.ok(!(await page()).body.includes("<code>"));
  const second = await connect(t);
  await second.exchange({ type: "pair", code }, "error");
  await second.closed;
  ws.close();
  await closed;
  const third = await connect(t);
  await third.exchange({ type: "pair", code }, "error");
  await third.closed;
  assert.ok((await claimCode()) !== code);
});

test("Unknown profiles, extra destination fields and pre-start media fail closed", async (t) => {
  await start(t, [local]);
  for (const message of [
    { type: "start", profile: local },
    { type: "start", profile: "Test 0", server: local },
    Buffer.alloc(100),
  ]) {
    const { exchange, closed } = await paired(t);
    const reply = await exchange(message, "error");
    assert.ok(!JSON.stringify(reply).includes(local));
    await closed;
  }
});

test("An oversized frame delivers the rejection before the socket closes", async (t) => {
  await start(t, [local]);
  const tooLarge = Buffer.alloc(1024 * 1024 + 1);
  for (let i = 0; i < 8; i++) {
    const { exchange, closed } = await paired(t);
    const reply = await exchange(tooLarge, "error");
    assert.match(reply.message, /1 MiB/);
    const [code] = await closed;
    assert.notEqual(code, 1006);
  }
});

test("Stop cancels a stalled handshake without blocking the heartbeat", async (t) => {
  const server = net.createServer().listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  await start(t, ["rtmp://127.0.0.1:" + server.address().port + "/live"]);
  const { ws, exchange } = await paired(t);
  const incoming = once(server, "connection");
  ws.send(JSON.stringify({ type: "start", profile: "Test 0" }));
  const [peer] = await incoming;
  t.after(() => peer.destroy());
  const closed = once(peer, "close", {
    signal: globalThis.AbortSignal.timeout(3500),
  });
  peer.resume();
  await exchange({ type: "ping" }, "pong");
  await exchange({ type: "stop" }, "stopped");
  await closed;
  await exchange({ type: "ping" }, "pong");
});

test("A refused local ingest returns a static failure without destination data", async (t) => {
  const server = "rtmp://127.0.0.1:" + (await unusedPort()) + "/live";
  await start(t, [server]);
  const { exchange, closed } = await paired(t);
  const reply = await exchange({ type: "start", profile: "Test 0" }, "error");
  assert.ok(!JSON.stringify(reply).includes(server));
  await closed;
});
