import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import process from "node:process";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdtemp, writeFile, unlink, rmdir } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import WebSocket from "ws";
import { CastLink } from "../../src/browser-cast-link.ts";

const origin = "https://example.org";
const host = "127.0.0.1";
const port = 39783;
const address = "ws://127.0.0.1:39783/publish";
const event = (emitter, name) =>
  once(emitter, name, { signal: globalThis.AbortSignal.timeout(7000) });

export async function unusedPort() {
  const listener = net.createServer().listen(0, host);
  await event(listener, "listening");
  const assigned = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  return assigned;
}

export async function start(t, servers) {
  const key = randomBytes(24).toString("hex");
  const profiles = servers.map((server, index) => ({
    name: "Test " + index,
    service: "Custom",
    server,
    key,
  }));
  const directory = await mkdtemp(join(tmpdir(), "publisher-test-"));
  const config = join(directory, "profiles.json");
  await writeFile(config, JSON.stringify({ origin, profiles }), {
    mode: 0o600,
  });
  const exe =
    process.platform === "win32"
      ? "selecta-publisher.exe"
      : "selecta-publisher";
  const binary = resolve(
    process.env.CARGO_TARGET_DIR ?? "target",
    process.env.PUBLISHER_TEST_RELEASE === "1" ? "release" : "debug",
    exe,
  );
  const child = spawn(binary, [config], { windowsHide: true });
  let output = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (part) => {
      output += part;
    });
  t.after(async () => {
    if (child.exitCode === null) {
      const closed = event(child, "close");
      child.kill();
      await closed;
    }
    await unlink(config);
    await rmdir(directory);
    assert.ok(!output.includes(key) && !output.includes(config));
    assert.ok(servers.every((server) => !output.includes(server)));
  });
  await event(child, "spawn");
  await event(child.stdout, "data");
  assert.ok(
    output.includes("http://127.0.0.1:39783/"),
    "Start failed. Is the helper already open?",
  );
}

export async function page(headers = {}) {
  const req = http.get({ host, port, path: "/", headers, agent: false });
  const [response] = await event(req, "response");
  let body = "";
  for await (const part of response) body += part;
  return { status: response.statusCode, headers: response.headers, body };
}

export async function claimCode() {
  const { status, headers, body } = await page();
  assert.equal(status, 200);
  assert.equal(headers["cache-control"], "no-store");
  assert.equal(headers["x-frame-options"], "DENY");
  assert.equal(headers["access-control-allow-origin"], undefined);
  const code = body.match(/<code>([A-Z0-9]{12})<\/code>/)?.[1];
  assert.ok(code, "The local code page must be available.");
  return code;
}

export async function denied(options = {}, suffix = "") {
  const ws = new WebSocket(address + suffix, { origin, ...options });
  const [request, response] = await event(ws, "unexpected-response");
  response.resume();
  request.destroy();
  assert.equal(response.statusCode, 403);
}

export async function connect(t) {
  const ws = new WebSocket(address, { origin });
  t.after(() => ws.terminate());
  await event(ws, "open");
  const closed = once(ws, "close");
  async function exchange(payload, expected) {
    const reply = event(ws, "message");
    ws.send(Buffer.isBuffer(payload) ? payload : JSON.stringify(payload));
    const [bytes] = await reply;
    const message = JSON.parse(bytes);
    assert.equal(message.type, expected, "Unexpected publisher event.");
    return message;
  }
  return { ws, exchange, closed };
}

export async function paired(t, profileCount = 1) {
  const code = await claimCode();
  const session = await connect(t);
  const reply = await session.exchange({ type: "pair", code }, "paired");
  const expected = Array.from({ length: profileCount }, (_, index) => ({
    name: "Test " + index,
    service: "Custom",
  }));
  assert.ok(
    Object.keys(reply).length === 2 &&
      JSON.stringify(reply.profiles) === JSON.stringify(expected),
    "Only display names and service labels should be shared.",
  );
  return { ...session, code };
}

export async function broadcast(t, source) {
  const { ws, exchange } = await paired(t);
  await exchange({ type: "ping" }, "pong");
  await exchange({ type: "start", profile: "Test 0" }, "ready");
  const live = event(ws, "message");
  for (let i = 0; i < source.length; i += 1873)
    ws.send(source.subarray(i, i + 1873));
  const [bytes] = await live;
  assert.equal(JSON.parse(bytes).type, "live");
  await exchange({ type: "ping" }, "pong");
  await exchange({ type: "stop" }, "stopped");
  await exchange({ type: "ping" }, "pong");
}

export async function browser(t) {
  const messages = new EventEmitter();
  const next = async (type) => {
    const [message] = await event(messages, "reply");
    assert.equal(message.type, type);
    return message;
  };
  const code = await claimCode();
  const link = new CastLink(
    (url) => {
      assert.equal(url, address);
      return new WebSocket(url, { origin });
    },
    code,
    (message) => messages.emit("reply", message),
  );
  t.after(() => link.close());
  const { profiles } = await next("paired");
  return async (index, bytes) => {
    link.send({ type: "start", profile: profiles[index].name });
    await next("ready");
    link.write(bytes);
    await next("live");
    link.send({ type: "stop" });
    await next("stopped");
  };
}
