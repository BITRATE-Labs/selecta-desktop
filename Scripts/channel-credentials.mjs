// Provision a private Windows release channel. Only the public verification key
// and the two access-token hashes leave this Windows account.
import { spawnSync } from "node:child_process";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
} from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const publisher = () =>
  join(process.env.LOCALAPPDATA, "Selecta Desktop Publisher", "stable");
const access = () => join(process.env.LOCALAPPDATA, "Selecta", "UpdateAccess");
const hash = (data) => createHash("sha256").update(data).digest("hex");
const signingContext = "selecta-desktop/publisher/v1/sign";
const publishingContext = "selecta-desktop/publisher/v1/upload";

// Keep the plaintext off the command line, the environment and the filesystem.
function protect(bytes, context, seal) {
  assert.equal(process.platform, "win32");
  const command = [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.Security.Cryptography.ProtectedData",
    "$inputBytes=[IO.MemoryStream]::new()",
    "[Console]::OpenStandardInput().CopyTo($inputBytes)",
    "$entropy=[Convert]::FromBase64String('" +
      Buffer.from(context).toString("base64") +
      "')",
    "$outBytes=[Security.Cryptography.ProtectedData]::" +
      (seal ? "Protect" : "Unprotect") +
      "($inputBytes.ToArray(),$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)",
    "[Console]::OpenStandardOutput().Write($outBytes,0,$outBytes.Length)",
  ].join("; ");
  const result = spawnSync(
    "pwsh.exe",
    ["-NoProfile", "-NonInteractive", "-Command", command],
    {
      windowsHide: true,
      input: bytes,
      timeout: 20000,
    },
  );
  if (result.status !== 0 || !result.stdout?.length)
    throw new Error(
      "Windows could not " +
        (seal ? "protect" : "unlock") +
        " the release credential for this account.",
    );
  return result.stdout;
}

export function signingKey(path) {
  const raw = readFileSync(path);
  const sealed = path.endsWith(".dpapi");
  const bytes = sealed ? protect(raw, signingContext, false) : raw;
  try {
    return createPrivateKey(
      sealed ? { key: bytes, format: "der", type: "pkcs8" } : bytes,
    );
  } finally {
    bytes.fill(0);
  }
}
const publicHex = (key) =>
  Buffer.from(
    createPublicKey(key).export({ format: "jwk" }).x,
    "base64url",
  ).toString("hex");
const tokenPath = (key) => join(access(), key + ".dpapi");
const readContext = (feed, key) =>
  "selecta-desktop/updates/v1/" + feed + "#" + key;
const save = (path, bytes, context) => {
  const protectedBytes = protect(bytes, context, true);
  writeFileSync(path, protectedBytes, { flag: "wx" });
  bytes.fill(0);
};
export function publisherConfig() {
  const dir = publisher();
  const config = JSON.parse(readFileSync(join(dir, "channel.json"), "utf8"));
  const path = join(dir, "signing.dpapi");
  assert.equal(
    config.key,
    publicHex(signingKey(path)),
    "Different signing identity",
  );
  return { ...config, path };
}
export function downloadToken(config) {
  return protect(
    readFileSync(tokenPath(config.key)),
    readContext(config.feed, config.key),
    false,
  );
}
export function uploadToken() {
  return protect(
    readFileSync(join(publisher(), "upload.dpapi")),
    publishingContext,
    false,
  );
}
function provision(url) {
  const feed = new URL(url);
  assert(
    feed.protocol === "https:" &&
      !feed.port &&
      !feed.username &&
      !feed.password &&
      !feed.search &&
      !feed.hash &&
      feed.pathname === "/stable/channel.json",
  );
  const dir = publisher();
  assert(
    !existsSync(dir),
    "Publisher already provisioned. Use inspect to reuse it.",
  );
  const signing = generateKeyPairSync("ed25519").privateKey;
  const key = publicHex(signing);
  assert(!existsSync(tokenPath(key)));
  mkdirSync(dir, { recursive: true });
  mkdirSync(access(), { recursive: true });
  save(
    join(dir, "signing.dpapi"),
    signing.export({ format: "der", type: "pkcs8" }),
    signingContext,
  );
  save(join(dir, "upload.dpapi"), randomBytes(32), publishingContext);
  save(tokenPath(key), randomBytes(32), readContext(feed.href, key));
  writeFileSync(
    join(dir, "channel.json"),
    JSON.stringify({ feed: feed.href, key }) + "\n",
    { flag: "wx" },
  );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const [action, feed] = process.argv.slice(2);
  if (action === "init") provision(feed);
  else assert.equal(action, "inspect");
  const config = publisherConfig();
  const reader = downloadToken(config),
    writer = uploadToken();
  assert(
    reader.length === 32 && writer.length === 32 && !reader.equals(writer),
  );
  console.log(
    JSON.stringify({
      ...config,
      readHash: hash(reader),
      writeHash: hash(writer),
    }),
  );
  reader.fill(0);
  writer.fill(0);
}
