// Same Worker as production, with throwaway keys and a two-slot KV double.
import assert from "node:assert/strict";
import {
  randomBytes,
  createHash,
  sign,
  generateKeyPairSync,
} from "node:crypto";
import worker from "../Channel/worker.mjs";
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const reader = randomBytes(32),
  writer = randomBytes(32),
  files = new Map();
const env = {
  HOST: "updates.invalid",
  SIGN_KEY: Buffer.from(
    publicKey.export({ format: "jwk" }).x,
    "base64url",
  ).toString("hex"),
  READ_HASH: sha(reader),
  WRITE_HASH: sha(writer),
  RELEASES: {
    async put(key, src, { metadata }) {
      files.set(key, {
        bytes: new Uint8Array(await new Response(src).arrayBuffer()),
        metadata,
      });
    },
    async getWithMetadata(key, type) {
      const row = files.get(key);
      if (!row) return { value: null, metadata: null };
      return {
        value:
          type === "stream"
            ? new Response(row.bytes).body
            : new TextDecoder().decode(row.bytes),
        metadata: row.metadata,
      };
    },
  },
};
globalThis.FixedLengthStream = class extends TransformStream {
  constructor(size) {
    let remaining = size;
    super({
      transform(bytes, controller) {
        remaining -= bytes.length;
        controller.enqueue(bytes);
      },
      flush() {
        assert.equal(remaining, 0);
      },
    });
  }
};
const call = (path, token = reader, body, method = "GET", extra = {}) => {
  const headers = { ...extra };
  if (token) headers.authorization = "Bearer " + token.toString("hex");
  if (body) headers["content-length"] = String(body.length);
  return worker.fetch(
    new Request("https://" + env.HOST + path, { method, body, headers }),
    env,
  );
};
const current = "/stable/channel.json",
  zip = "/stable/0.6.2/Selecta-win-x64.zip";
const data = randomBytes(16 * 1024 * 1024 + 34);
const archive = sha(data);
const receipt = (app) => {
  const payload = JSON.stringify({
    product: "net.basicbit.selecta.desktop",
    target: "windows-x86_64",
    release: { app },
    bytes: data.length,
    archive,
    index: sha("file list"),
  });
  return JSON.stringify({
    payload,
    signature: sign(null, Buffer.from(payload), privateKey).toString("hex"),
  });
};
const r = receipt("0.6.2");
const activate = (slot, body, token = writer) =>
  call("/publish/" + slot + "/activate", token, body, "POST");
const part = (i, slot = 0, token = writer) =>
  call(
    "/publish/" + slot + "/part/" + i,
    token,
    data.subarray(i * 2 ** 24, (i + 1) * 2 ** 24),
    "PUT",
    { "x-archive-sha256": archive },
  );
assert.equal((await call(current, null)).status, 403);
assert.equal((await call(current, writer)).status, 403);
assert.equal((await call(current)).status, 404);
assert.equal((await activate(0, r, reader)).status, 403);
assert.equal((await part(0, 0, reader)).status, 403);
assert.equal((await activate(0, r.replace("0.6.2", "2.0.0"))).status, 400);
assert.equal((await activate(0, r)).status, 409);
assert.equal((await part(0)).status, 204);
assert.equal((await activate(0, r)).status, 409);
assert.equal((await call(zip)).status, 404);
assert.equal((await part(1)).status, 204);
assert.equal(
  sha(
    new Uint8Array(
      await (await call("/publish/0/verify", writer, r, "POST")).arrayBuffer(),
    ),
  ),
  archive,
);
assert.equal((await activate(0, r)).status, 204);
assert.equal((await call(zip, null)).status, 403);
assert.equal(await (await call(current)).text(), r);
assert.equal(
  sha(new Uint8Array(await (await call(zip)).arrayBuffer())),
  archive,
);
assert.equal((await part(1)).status, 409);
assert.equal((await activate(1, receipt("0.5.0"))).status, 409);
assert.equal((await activate(1, r)).status, 409);
assert.equal((await part(0, 1)).status, 204);
assert.equal((await part(1, 1)).status, 204);
assert.equal((await activate(1, receipt("0.7.0"))).status, 204);
assert.equal((await call(current)).headers.get("x-release-slot"), "1");
assert.equal((await call(zip)).status, 404);
console.log(
  "PASS private reads, role separation, signed promotion, partial upload refusal, full archive, version and slot checks",
);
