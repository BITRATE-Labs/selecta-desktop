// Compare actual master WAVs with independent record buttons and clocks.
// Read in bounded blocks. Leave the full recordings, including both tails, intact.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { logText } from "./take-log.mjs";

const sampleRate = 48000;
const bodyFrames = 20 * 60 * sampleRate;
const read = (fd, at, n) => {
  const b = Buffer.alloc(n);
  assert.equal(fs.readSync(fd, b, 0, n, at), n, "Truncated master");
  return b;
};

function take(root, actor) {
  let dir = path.join(root, actor);
  if (!fs.existsSync(path.join(dir, "master.wav"))) {
    // Each trial records its exact launch prefix, including buffer variants.
    // Guessing from file names can also pick up a different run in this folder.
    const run = JSON.parse(
      fs.readFileSync(path.join(root, "desktop.json"), "utf8"),
    );
    assert.deepEqual(run.actors, ["host", "friend"]);
    assert.match(run.scenario, /^set(?:room)?20-(?:[a-z0-9]+-)*$/);
    const file = path.join(dir, run.scenario + actor + ".json");
    const { take } = JSON.parse(fs.readFileSync(file, "utf8"));
    assert(take && path.basename(take) === take && !take.includes(".."));
    dir = path.join(dir, "Takes", take);
  }
  const fd = fs.openSync(path.join(dir, "master.wav"), "r");
  try {
    const header = read(fd, 0, 68);
    assert.equal(header.toString("ascii", 0, 4), "RIFF");
    assert.equal(header.toString("ascii", 8, 16), "WAVEfmt ");
    assert.equal(header.readUInt32LE(16), 40);
    assert.equal(header.readUInt16LE(20), 65534);
    assert.equal(header.readUInt16LE(22), 2);
    assert.equal(header.readUInt32LE(24), sampleRate);
    assert.equal(header.readUInt16LE(32), 8);
    assert.equal(header.readUInt16LE(34), 32);
    assert.equal(header.readUInt32LE(44), 3);
    assert.equal(header.toString("ascii", 60, 64), "data");
    const frames = header.readUInt32LE(64) / 8;
    assert.equal(fs.fstatSync(fd).size, 68 + frames * 8);
    const first = logText(path.join(dir, "moves.jsonl"))
      .trim()
      .split(/\r?\n/)
      .map((s) => JSON.parse(s))
      .find((e) => e.change.op === "play").at;
    const endFrames = frames - first - bodyFrames;
    assert(
      first >= 0 &&
        first <= 10 * sampleRate &&
        endFrames >= 0 &&
        endFrames < sampleRate,
    );
    const intro = read(fd, 68, first * 8);
    for (let i = 0; i < intro.length; i += 4)
      assert(intro.readFloatLE(i) === 0, "Sound before first Play");
    const startByte = 68 + first * 8;
    const attack = read(fd, startByte, 8);
    assert(
      Math.abs(attack.readFloatLE(0)) > 0 &&
        Math.abs(attack.readFloatLE(4)) > 0,
      "Missing first kick",
    );
    const tail = read(fd, startByte + bodyFrames * 8, endFrames * 8);
    let peak = 0;
    for (let i = 0; i < tail.length; i += 4)
      peak = Math.max(peak, Math.abs(tail.readFloatLE(i)));
    return {
      fd,
      startByte,
      summary: { frames, first, endFrames, endPeak: peak },
    };
  } catch (e) {
    fs.closeSync(fd);
    throw e;
  }
}
export function compareMasters(root) {
  const opened = [];
  try {
    for (const actor of ["host", "friend"]) opened.push(take(root, actor));
    const [a, b] = opened;
    const commonExtra = Math.min(a.summary.endFrames, b.summary.endFrames);
    const hash = createHash("sha256");
    for (const [start, end] of [
      [0, bodyFrames],
      [bodyFrames, bodyFrames + commonExtra],
    ]) {
      for (let at = start; at < end; at += 131072) {
        const count = 8 * Math.min(131072, end - at);
        const x = read(a.fd, a.startByte + at * 8, count);
        const y = read(b.fd, b.startByte + at * 8, count);
        if (!x.equals(y)) {
          const first = at + Math.floor(x.findIndex((n, i) => n !== y[i]) / 8);
          throw Error(
            "Master difference at relative frame " +
              first +
              ", beat " +
              ((first * 174) / (60 * sampleRate)).toFixed(4),
          );
        }
        if (at < bodyFrames) hash.update(x);
      }
    }
    return {
      method:
        "Align at first Play, require silent lead-ins, compare both floats byte for byte over all common frames. The hash covers the exact 20 minutes.",
      sampleRate,
      host: a.summary,
      friend: b.summary,
      bodyFrames,
      commonExtra,
      comparedFrames: bodyFrames + commonExtra,
      sha256: hash.digest("hex"),
      differingFrames: 0,
    };
  } finally {
    for (const row of opened) fs.closeSync(row.fd);
  }
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  console.log(JSON.stringify(compareMasters(process.argv[2]), null, 2));
}
