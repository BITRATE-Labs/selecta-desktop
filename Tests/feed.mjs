// A signed feed served in the GitHub Releases layout, redirects included,
// verifies. A changed notice, archive or key is rejected.
import assert from "node:assert/strict";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { checkFeed } from "../Scripts/check-feed.mjs";

const committed = JSON.parse(
  readFileSync("src-tauri/update-channel.json", "utf8"),
);
assert.equal(
  committed.feed,
  "https://github.com/BITRATE-Labs/selecta-desktop/releases/latest/download/channel.json",
);
assert.match(committed.key, /^[0-9a-f]{64}$/);

const sha = (b) => createHash("sha256").update(b).digest("hex");
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const key = Buffer.from(
  publicKey.export({ format: "jwk" }).x,
  "base64url",
).toString("hex");
const archive = randomBytes(300000);
const notice = (fields = {}) => {
  const payload = JSON.stringify({
    product: "net.basicbit.selecta.desktop",
    target: "windows-x86_64",
    release: { app: "0.7.0", network: { major: 2, minor: 8, min_minor: 8 } },
    bytes: archive.length,
    archive: sha(archive),
    index: sha("file list"),
    notes: "Test release",
    ...fields,
  });
  return JSON.stringify({
    payload,
    signature: sign(null, Buffer.from(payload), privateKey).toString("hex"),
  });
};
const assets = new Map([
  ["channel.json", Buffer.from(notice())],
  ["Selecta-win-x64.zip", archive],
]);
// latest/download -> download/<tag> -> asset host, as GitHub answers.
const server = createServer((req, res) => {
  const latest = req.url.match(/^\/o\/r\/releases\/latest\/download\/(.+)$/);
  const tagged = req.url.match(/^\/o\/r\/releases\/download\/v0\.7\.0\/(.+)$/);
  const asset = req.url.match(/^\/assets\/(.+)\?sig=1$/);
  if (latest)
    res
      .writeHead(302, {
        location: "/o/r/releases/download/v0.7.0/" + latest[1],
      })
      .end();
  else if (tagged)
    res.writeHead(302, { location: "/assets/" + tagged[1] + "?sig=1" }).end();
  else if (asset && assets.has(asset[1])) res.end(assets.get(asset[1]));
  else res.writeHead(404).end();
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const feed =
  "http://127.0.0.1:" +
  server.address().port +
  "/o/r/releases/latest/download/channel.json";
try {
  assert.equal((await checkFeed(feed, key)).release.app, "0.7.0");
  await assert.rejects(checkFeed(feed, committed.key), /signature/);
  const signed = assets.get("channel.json");
  const forged = JSON.parse(signed);
  forged.payload = forged.payload.replace("0.7.0", "0.7.1");
  assets.set("channel.json", Buffer.from(JSON.stringify(forged)));
  await assert.rejects(checkFeed(feed, key), /signature/);
  assets.set("channel.json", signed);
  const damaged = Buffer.from(archive);
  damaged[1000] ^= 1;
  assets.set("Selecta-win-x64.zip", damaged);
  await assert.rejects(checkFeed(feed, key), /hash/);
  assets.set("Selecta-win-x64.zip", archive.subarray(1));
  await assert.rejects(checkFeed(feed, key), /size/);
  assets.delete("Selecta-win-x64.zip");
  await assert.rejects(checkFeed(feed, key), /404/);
} finally {
  server.close();
}
console.log(
  "PASS public feed through GitHub-style redirects; forged notice, wrong key, damaged, short and missing archives rejected",
);
