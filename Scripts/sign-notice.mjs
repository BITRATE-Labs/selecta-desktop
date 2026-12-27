// Sign notice.json for the ZIP beside it and write channel.json. This is the
// only script that opens the release key. It starts no program from the build.
import assert from "node:assert/strict";
import { sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { publicHex, signingKey } from "./channel-credentials.mjs";
import { checkArchive, inspect } from "./check-feed.mjs";
import { releaseChannel } from "./update-channel.mjs";
import { verifyBuild } from "./notes.mjs";

const [dir] = process.argv.slice(2);
assert(dir, "Choose the folder with notice.json and the ZIP");
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const payload = readFileSync(join(dir, "notice.json"), "utf8");
const notice = JSON.parse(payload);
assert.equal(notice.release.app, version, "Another version");
const review = verifyBuild(dir, notice.archive);
assert.equal(
  notice.notes,
  review.line,
  "Update notice differs from the reviewed text",
);
await checkArchive(resolve(dir), notice);
const key = signingKey();
assert.equal(
  publicHex(key),
  releaseChannel().key,
  "The key does not match the public key in this version",
);
const channel = JSON.stringify({
  payload,
  signature: sign(null, Buffer.from(payload), key).toString("hex"),
});
const checked = inspect(channel, releaseChannel().key);
writeFileSync(join(dir, "channel.json"), channel);
console.log("Signed " + checked.release.app + " " + checked.archive);
