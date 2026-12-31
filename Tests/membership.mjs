// Reconstruct the entire master of a DJ present during all handoffs using
// the original PCM16 samples. The app and the clock are closed at this point.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { measure } from "./room-audio.mjs";
import { logText } from "./take-log.mjs";

const json = (p) =>
  JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
const lines = (p) =>
  logText(p)
    .trim()
    .split(/\r?\n/)
    .map((l) => JSON.parse(l));

export function checkHandoffs(take, crate, trial) {
  const sources = json(path.join(crate, "crate.json")).slice(0, 4);
  assert.equal(sources.length, 4);
  const data = sources.map((track) => {
    assert.equal(path.basename(track.path), track.path);
    const wave = fs.readFileSync(path.join(crate, track.path));
    assert.equal(createHash("sha256").update(wave).digest("hex"), track.id);
    assert.equal(wave.toString("ascii", 36, 40), "data");
    assert.equal(wave.readUInt32LE(24), 48000);
    assert.equal(wave.readUInt16LE(34), 16);
    return Float32Array.from(
      new Int16Array(wave.buffer, wave.byteOffset + 44, (wave.length - 44) / 2),
      (x) => x / 32768,
    );
  });
  const events = lines(path.join(take, "moves.jsonl"));
  const meters = lines(path.join(take, "levels.jsonl"));
  const wav = fs.readFileSync(path.join(take, "master.wav"));
  assert.equal(wav.toString("ascii", 60, 64), "data");
  const audio = new Float32Array(
    wav.buffer,
    wav.byteOffset + 68,
    (wav.length - 68) / 4,
  );
  const book = json(path.join(take, "room.json"));
  assert.deepEqual(
    book.leaders.map(([, dj]) => dj),
    ["dj-1", "dj-3", "dj-2", "dj-3"],
  );
  const cuts = book.leaders.slice(1).map(([at]) => at);
  assert.deepEqual(
    cuts.map((at) => at + book.origin),
    trial.cuts,
  );
  const plan = {
    positions: sources.map((t) => t.marks.cue),
    faders: [0.4, 0.4, 0.4, 0.4],
    lowCut: [1, 2],
    privateEntrance: false,
  };
  const result = measure(
    { sources, data, clicks: events, meters, audio },
    plan,
  );
  assert(result.starts.every((s) => s.at < cuts[0]));
  // Attempt to hide an extra or missing frame precisely at each change.
  // Every corruption must fail the independent sample comparison.
  for (const at of cuts) {
    assert(at > 0 && at + 480 < result.frames);
    for (const delta of [-2, 2]) {
      const shifted = audio.slice();
      shifted.copyWithin(2 * at, 2 * at + delta, 2 * at + delta + 960);
      assert.throws(
        () =>
          measure(
            { sources, data, clicks: events, meters, audio: shifted },
            plan,
          ),
        /Incorrect master sample/,
      );
    }
  }
  return { ...result, deliberately_shifted_rejected: cuts.length * 2 };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const root = path.resolve(process.argv[2]);
  const app = path.resolve(process.argv[3]);
  const report = json(path.join(root, "two", "roles-two.json"));
  assert.match(report.take, /^take-[0-9a-z-]+$/);
  const result = checkHandoffs(
    path.join(root, "two", "Takes", report.take),
    path.join(app, "Crate"),
    report,
  );
  fs.writeFileSync(
    path.join(root, "mix.json"),
    JSON.stringify(result, null, 2),
  );
}
