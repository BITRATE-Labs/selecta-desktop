import { createHash, createCipheriv, createHmac } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { join } from "node:path";
// Independent writer for generated lab files. Never use this fixed seed for music.
const digest = (b) => createHash("sha256").update(b).digest("hex");
const chunkSizeBytes = 1048576;
const num = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(n));
  return b;
};
function encrypt(plain, seed, version = 1) {
  const count = Math.ceil(plain.length / chunkSizeBytes);
  const label = (n) => Buffer.from("selecta/blob-" + n + "/v" + version);
  const expand = (...fields) =>
    createHmac("sha256", seed)
      .update(Buffer.concat([...fields, Buffer.of(1)]))
      .digest();
  const key = expand(label("key"));
  const tags = [];
  const chunks = [];
  for (let i = 0; i < count; i++) {
    const args = [num(chunkSizeBytes), num(i)];
    const enc = createCipheriv(
      "aes-256-gcm",
      key,
      expand(label("nonce"), ...args).subarray(0, 12),
    );
    enc.setAAD(Buffer.concat([label("aad"), ...args, num(count)]));
    chunks.push(
      enc.update(plain.subarray(i * chunkSizeBytes, (i + 1) * chunkSizeBytes)),
      enc.final(),
    );
    tags.push(enc.getAuthTag().toString("hex"));
  }
  const file = Buffer.concat(chunks);
  return {
    file,
    access: {
      fileSha: digest(plain),
      keyVersion: version,
      chunkTags: tags,
      chunkSizeBytes,
      sizeBytes: plain.length,
      ciphertextSha: digest(file),
    },
  };
}
function known() {
  const k = Buffer.alloc(32, 49);
  const stream = encrypt(Buffer.alloc(chunkSizeBytes + 73), k, 9).file;
  const check = encrypt(stream, k, 9);
  if (!check.file.every((b) => b === 0)) throw Error("reference vector");
  return check.access;
}

assert.deepEqual(known(), {
  fileSha: "d36adb47cdbd8d80bcaed9f1bd04bd6f35b178e036c07056de12d6dab5a9c2fc",
  keyVersion: 9,
  chunkTags: [
    "1ca9f7b94054c51e67f70b970c864d10",
    "431fbdd410d9397918830298dddfe52a",
  ],
  chunkSizeBytes: 1048576,
  sizeBytes: 1048649,
  ciphertextSha:
    "437886cdfb732df5e55d1d16b4e871900493e35eaaca2589d0e033563c04e988",
});
const dest = process.argv[2];
if (dest) {
  const seed = Buffer.alloc(32, 0x4e);
  const { file, access } = encrypt(
    readFileSync(join(dest, "chimes.wav")),
    seed,
  );
  assert.equal(access.chunkTags.length, 2);
  writeFileSync(join(dest, "ciphertext.bin"), file, { flag: "wx" });
  writeFileSync(
    join(dest, "access.json"),
    JSON.stringify({
      ...access,
      url: null,
      blobSecret: seed.toString("hex"),
      filename: "chimes.wav",
    }),
    { flag: "wx" },
  );
}
