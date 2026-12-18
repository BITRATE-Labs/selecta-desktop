// Publish only an already-signed Windows archive, from this Windows user.
// A rejected manifest, partial upload or read-back mismatch leaves stable alone.
import assert from "node:assert/strict";
import { createHash, createPublicKey, verify } from "node:crypto";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import {
  publisherConfig,
  downloadToken,
  uploadToken,
} from "./channel-credentials.mjs";

const stable = "https://dj-updates.basicbit.net/stable/channel.json";
const origin = new URL(stable).origin;
const zip = "Selecta-win-x64.zip";
const chunk = 16 * 1024 * 1024;
const cfg = publisherConfig();
assert.equal(
  cfg.feed,
  stable,
  "Refusing to send update credentials to another origin",
);
const key = createPublicKey({
  key: {
    kty: "OKP",
    crv: "Ed25519",
    x: Buffer.from(cfg.key, "hex").toString("base64url"),
  },
  format: "jwk",
});
const reader = downloadToken(cfg);
const version = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
function inspect(raw) {
  assert(raw.length > 0 && Buffer.byteLength(raw) <= 16384);
  const { signature, payload } = JSON.parse(raw);
  assert(/^[a-f0-9]{128}$/.test(signature) && typeof payload === "string");
  assert(
    verify(null, Buffer.from(payload), key, Buffer.from(signature, "hex")),
    "Bad channel signature",
  );
  const p = JSON.parse(payload);
  assert.equal(p.product, "net.basicbit.selecta.desktop");
  assert.equal(p.target, "windows-x86_64");
  assert(version.test(p.release.app));
  assert(Number.isInteger(p.bytes) && p.bytes > 0 && p.bytes <= chunk * 26);
  assert(/^[a-f0-9]{64}$/.test(p.archive));
  return p;
}
async function request(method, path, token, body, headers = {}) {
  assert(path.startsWith("/") && !path.startsWith("//"));
  assert.equal(token.length, 32);
  return fetch(origin + path, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(900000),
    body,
    headers: { ...headers, authorization: "Bearer " + token.toString("hex") },
  });
}
async function requireStatus(response, status) {
  if (response.status === status) return;
  await response.body?.cancel();
  throw Object.assign(Error("Unexpected response HTTP " + response.status), {
    status: response.status,
  });
}
async function retry(operation, count = 5) {
  for (let i = 0; ; i++) {
    try {
      return await operation();
    } catch (e) {
      if (
        i + 1 >= count ||
        (e.status && e.status < 500 && ![408, 429].includes(e.status)) ||
        e.code === "ERR_ASSERTION"
      )
        throw e;
      console.log("Retrying after", e.cause?.code ?? e.status ?? e.name);
      await pause(Math.min(12000, 2000 * 2 ** i));
    }
  }
}
async function current() {
  const res = await request("GET", "/stable/channel.json", reader);
  if (res.status === 404) {
    await res.body?.cancel();
    return null;
  }
  await requireStatus(res, 200);
  const slot = res.headers.get("x-release-slot");
  assert(slot === "0" || slot === "1");
  const raw = await res.text();
  return { slot: Number(slot), raw, p: inspect(raw) };
}
async function checkBytes(iterable, p) {
  const hash = createHash("sha256");
  let n = 0;
  for await (const b of iterable) {
    n += b.byteLength;
    assert(n <= p.bytes);
    hash.update(b);
  }
  assert.equal(n, p.bytes);
  assert.equal(hash.digest("hex"), p.archive);
}
async function publish(folder) {
  const raw = readFileSync(join(folder, "channel.json"), "utf8");
  const p = inspect(raw);
  const file = join(folder, p.release.app, zip);
  assert.equal(statSync(file).size, p.bytes);
  await checkBytes(createReadStream(file), p);
  const previous = await retry(current);
  if (previous?.raw === raw) {
    console.log("Already active and verified", p.release.app, p.archive);
    return;
  }
  if (previous) {
    const parts = previous.p.release.app.split(".").map(Number);
    assert(
      p.release.app
        .split(".")
        .map((v, i) => Number(v) - parts[i])
        .find((n) => n !== 0) > 0,
      "Release must advance",
    );
  }
  const slot = previous ? 1 - previous.slot : 0;
  const path = "/publish/" + slot + "/";
  const writer = uploadToken();
  let i = 0;
  const parts = Math.ceil(p.bytes / chunk);
  for await (const data of createReadStream(file, { highWaterMark: chunk })) {
    assert.equal(data.length, Math.min(chunk, p.bytes - i * chunk));
    await retry(async () =>
      requireStatus(
        await request("PUT", path + "part/" + i, writer, data, {
          "x-archive-sha256": p.archive,
        }),
        204,
      ),
    );
    console.log("Staged", ++i, "of", parts);
  }
  assert.equal(i, parts);
  await retry(async () => {
    const staged = await request("POST", path + "verify", writer, raw);
    await requireStatus(staged, 200);
    await checkBytes(staged.body, p);
  });
  console.log("Read back", p.bytes, "bytes. SHA-256", p.archive);
  const before = await retry(current);
  assert.equal(before?.raw, previous?.raw, "The channel changed during upload");
  await requireStatus(
    await request("POST", path + "activate", writer, raw),
    204,
  );
  writer.fill(0);
  for (let i = 0; i < 20; i++) {
    const next = await retry(current);
    if (next?.raw === raw && next.slot === slot) {
      console.log("Active signed Windows release", p.release.app, "slot", slot);
      return;
    }
    await pause(5000);
  }
  throw Error(
    "Activation acknowledged. Read-back of the new manifest is pending.",
  );
}
try {
  const [arg] = process.argv.slice(2);
  assert(
    arg && process.argv.length === 3,
    "Supply --status or the signed Feed directory",
  );
  if (arg === "--status") {
    const seen = await retry(current);
    console.log(
      seen
        ? "Signed release " + seen.p.release.app + " in slot " + seen.slot
        : "Authenticated. Channel has no release yet.",
    );
  } else await publish(resolve(arg));
} catch (e) {
  console.error("Channel check failed.", e.message, e.cause?.code ?? "");
  process.exitCode = 1;
} finally {
  reader.fill(0);
}
