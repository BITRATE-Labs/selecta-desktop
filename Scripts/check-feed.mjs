// Check a release feed the way the app does: the notice must verify against
// the committed public key, and the ZIP beside it must match its signed size
// and SHA-256. Pass a local Feed folder or a URL ending in channel.json.
// Without an argument this checks the latest published GitHub release.
import assert from "node:assert/strict";
import { createHash, createPublicKey, verify } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { releaseChannel } from "./update-channel.mjs";

const zip = "Selecta-win-x64.zip";
const version = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const digest = /^[a-f0-9]{64}$/;

export function inspect(raw, hex) {
  assert(raw.length > 0 && Buffer.byteLength(raw) <= 16384);
  const { signature, payload } = JSON.parse(raw);
  assert(/^[a-f0-9]{128}$/.test(signature) && typeof payload === "string");
  const key = createPublicKey({
    key: {
      kty: "OKP",
      crv: "Ed25519",
      x: Buffer.from(hex, "hex").toString("base64url"),
    },
    format: "jwk",
  });
  assert(
    verify(null, Buffer.from(payload), key, Buffer.from(signature, "hex")),
    "Bad channel signature",
  );
  const p = JSON.parse(payload);
  assert.equal(p.product, "net.basicbit.selecta.desktop");
  assert.equal(p.target, "windows-x86_64");
  assert(version.test(p.release.app));
  assert(Number.isInteger(p.bytes) && p.bytes > 0 && p.bytes <= 512 * 2 ** 20);
  assert(digest.test(p.archive) && digest.test(p.index));
  return p;
}

async function open(source, name) {
  if (!/^https?:/.test(source)) return createReadStream(join(source, name));
  const res = await fetch(new URL(name, source), {
    signal: AbortSignal.timeout(900000),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw Error(name + " returned HTTP " + res.status);
  }
  return res.body;
}

export async function checkFeed(source, key = releaseChannel().key) {
  const chunks = [];
  for await (const b of await open(source, "channel.json")) chunks.push(b);
  const p = inspect(Buffer.concat(chunks).toString("utf8"), key);
  return checkArchive(source, p);
}

export async function checkArchive(source, p) {
  const hash = createHash("sha256");
  let n = 0;
  for await (const b of await open(source, zip)) {
    n += b.byteLength;
    assert(n <= p.bytes, "The archive is larger than signed");
    hash.update(b);
  }
  assert.equal(n, p.bytes, "The archive size differs from the notice");
  assert.equal(hash.digest("hex"), p.archive, "The archive hash differs");
  return p;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const [arg = releaseChannel().feed] = process.argv.slice(2);
  const source = /^https?:/.test(arg) ? arg : resolve(arg);
  try {
    const p = await checkFeed(source);
    console.log("Signed release", p.release.app, p.bytes, "bytes", p.archive);
  } catch (e) {
    console.error("Feed check failed.", e.message);
    process.exitCode = 1;
  }
}
