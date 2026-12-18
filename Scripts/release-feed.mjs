// Build a local distribution directory from a previously verified portable
// release. No request, upload or signing key is stored by this script.
import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  constants,
} from "node:fs";
import { resolve, join } from "node:path";
import {
  createHash,
  generateKeyPairSync,
  createPublicKey,
  sign,
  verify,
} from "node:crypto";
import { execFileSync } from "node:child_process";
import { checkUpdateChannel } from "./update-channel.mjs";
import { signingKey } from "./channel-credentials.mjs";
import "../Tests/versions.mjs";
const [kind, source, output, description] = process.argv.slice(2);
assert(
  ["--fixture", "--release"].includes(kind) && source && output,
  "Choose --fixture or --release, a verified release directory, an empty destination and a one-line description.",
);
const fixture = kind === "--fixture";
const out = resolve(output);
const notes =
  description ??
  (fixture ? "Signed package test. Your library and takes stay in place." : "");
assert(
  notes.trim() && notes.length <= 500 && !/\p{Cc}/u.test(notes),
  "Supply short release notes",
);
const filename = "Selecta-win-x64.zip";
const app = join(resolve(source), "Selecta");
const read = (name) => readFileSync(join(app, name));
const hash = (data) => createHash("sha256").update(data).digest("hex");
const index = read("SHA256SUMS.txt");
const data = readFileSync(join(source, filename));
assert(data.length > 0 && data.length <= 512 * 1024 * 1024);
assert.equal(
  hash(data),
  readFileSync(join(source, "Selecta-win-x64.sha256"), "utf8")
    .slice(0, 64)
    .toLowerCase(),
);
const seen = new Set();
for (const row of index.toString("ascii").trimEnd().split(/\r?\n/)) {
  const [, digest, path] =
    row.match(/^([0-9A-F]{64})  ([A-Za-z0-9 ._/-]+)$/) ?? [];
  assert(
    path &&
      !path.includes("..") &&
      !path.startsWith("/") &&
      !seen.has(path.toLowerCase()),
  );
  assert.equal(hash(read(path)), digest.toLowerCase());
  seen.add(path.toLowerCase());
}
assert(
  seen.has("selectatool.exe") &&
    seen.has("selecta.exe") &&
    seen.has("selectaclock.exe"),
);
const { build } = JSON.parse(
  execFileSync(join(app, "SelectaTool.exe"), ["version"], {
    windowsHide: true,
    encoding: "utf8",
    cwd: app,
  }),
);
const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
assert.equal(build.app, config.version);
const { major, minor, min_minor } = build.network;
assert(
  [major, minor, min_minor].every(
    (n) => Number.isInteger(n) && n >= 0 && n < 65536,
  ) &&
    major > 0 &&
    minor >= min_minor,
);
const payload = JSON.stringify({
  product: config.identifier,
  target: "windows-x86_64",
  release: build,
  bytes: data.length,
  archive: hash(data),
  index: hash(index),
  notes,
});
if (!fixture)
  checkUpdateChannel(
    join(app, "Selecta.exe"),
    build,
    process.env.SELECTA_DESKTOP_UPDATE_FEED,
    process.env.SELECTA_DESKTOP_UPDATE_KEY,
  );
const key = fixture
  ? generateKeyPairSync("ed25519").privateKey
  : signingKey(process.env.SELECTA_DESKTOP_SIGNING_KEY_PATH);
assert.equal(key.asymmetricKeyType, "ed25519");
const publicKey = createPublicKey(key);
const hex = Buffer.from(
  publicKey.export({ format: "jwk" }).x,
  "base64url",
).toString("hex");
if (!fixture)
  assert.equal(
    hex,
    process.env.SELECTA_DESKTOP_UPDATE_KEY,
    "The public key differs from the planned release channel",
  );
const signature = sign(null, Buffer.from(payload), key);
assert(verify(null, Buffer.from(payload), publicKey, signature));
mkdirSync(out);
mkdirSync(join(out, build.app));
copyFileSync(
  join(source, filename),
  join(out, build.app, filename),
  constants.COPYFILE_EXCL,
);
writeFileSync(join(out, "public.hex"), hex, { flag: "wx" });
writeFileSync(
  join(out, "channel.json"),
  JSON.stringify({ payload, signature: signature.toString("hex") }),
  { flag: "wx" },
);
console.log(
  (fixture ? "Isolated fixture" : "Local release") +
    " signed. No files uploaded.",
);
