// Build a self-contained, file:// listening test. No server or runtime required.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
const dir = path.resolve(process.argv[2] ?? "outputs/Development/TempoReview");
const clips = [
  "DoubleBefore",
  "DoubleAfter",
  "DoubleNatural",
  "Before",
  "After",
  "Natural",
].map((name) => {
  const wav = fs.readFileSync(path.join(dir, name + ".wav"));
  const data = wav.indexOf("data") + 8;
  assert.equal(wav.readUInt16LE(22), 2);
  assert.equal(wav.readUInt32LE(24), 48000);
  assert.equal(wav.readUInt16LE(34), 24);
  assert.equal(wav.length - data, 8 * 48000 * 6);
  return wav.toString("base64");
});
const template = fs.readFileSync(
  new URL("tempo-compare.html", import.meta.url),
  "utf8",
);
fs.writeFileSync(
  path.join(dir, "Listen.html"),
  template.replace("/* stereo */[]", JSON.stringify(clips)),
);
console.log("Built an offline player for six synchronized stereo renders.");
