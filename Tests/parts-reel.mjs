// Inspect both files independently. The crate is PCM16 and the listening
// comparison stores float32. Neither sample reader calls the Rust mixer.
import { buildRoot } from "../Scripts/release-path.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

function wav(file, bytes) {
  const raw = fs.readFileSync(file);
  assert.equal(raw.toString("ascii", 0, 4), "RIFF");
  assert.equal(raw.toString("ascii", 8, 12), "WAVE");
  assert.equal(raw.readUInt16LE(22), 2);
  assert.equal(raw.readUInt32LE(24), 48000);
  assert.equal(raw.readUInt16LE(34), bytes * 8);
  let i = 12;
  while (i < raw.length - 8) {
    const n = raw.readUInt32LE(i + 4);
    if (raw.toString("ascii", i, i + 4) === "data") {
      const pcm = raw.subarray(i + 8, i + 8 + n);
      assert.equal(pcm.length, n);
      return {
        frames: pcm.length / bytes / 2,
        at: (frame, k) =>
          bytes === 4
            ? pcm.readFloatLE((frame * 2 + k) * 4)
            : pcm.readInt16LE((frame * 2 + k) * 2) / 32768,
      };
    }
    i += 8 + n + (n & 1);
  }
  throw Error("Missing WAV data " + file);
}
export function partsReel(folder, crate) {
  const json = (dir, name) =>
    JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
  const edit = json(crate, "crate.json").find(
    (x) => x.title === "Glass Orchard",
  );
  const recording = wav(path.join(folder, "Parts.wav"), 4);
  const source = wav(path.join(crate, edit.path), 2);
  const { segments, drop, gain, source: id } = json(folder, "parts.json");
  assert.equal(id, edit.id);
  assert.equal(drop, edit.marks.drop);
  assert.equal(gain, 0.75);
  const len = Math.round(((48000 * 60) / 174) * 8);
  assert.equal(recording.frames, 5 * len);
  assert.deepEqual(
    segments.map((s) => s.start),
    [0, len, 2 * len, 3 * len, 4 * len],
  );
  const rms = [0, 0, 0, 0, 0];
  let sumError = 0,
    rejoinedError = 0;
  for (let i = 0; i < len; i++)
    for (let k = 0; k < 2; k++) {
      const ref = source.at(i + drop, k) * 0.75;
      const [dry, drums, vocal, other, combined] = segments.map(
        ({ start }, j) => {
          const value = recording.at(start + i, k);
          assert(Number.isFinite(value) && Math.abs(value) < 1);
          rms[j] += value ** 2;
          return value;
        },
      );
      assert(Math.abs(ref - dry) < 1e-6);
      sumError = Math.max(sumError, Math.abs(drums + vocal + other - ref));
      rejoinedError = Math.max(rejoinedError, Math.abs(combined - ref));
    }
  assert(sumError < 1e-6 && rejoinedError < 1e-6);
  assert(rms.every((v) => v > 0.001) && new Set(rms.slice(1, 4)).size === 3);
  const timings = json(folder, "processing.json");
  assert.deepEqual(
    timings.map((x) => [x.decks, x.parts]),
    [
      [4, false],
      [1, true],
      [2, true],
      [4, true],
    ],
  );
  for (const row of timings) {
    assert.equal(row.frames, 48000 * 12);
    assert.equal(row.blockFrames, 240);
    assert(
      row.p95Ms >= row.medianMs &&
        row.p99Ms >= row.p95Ms &&
        row.maxMs >= row.p99Ms &&
        row.speed > 1,
    );
  }
  return {
    frames: recording.frames,
    sourceFrames: len,
    sumError,
    rejoinedError,
    rms: rms.map((v) => Math.sqrt(v / (2 * len))),
    timings,
  };
}
if (fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const folder = process.argv[2];
  const result = partsReel(
    folder,
    process.argv[3] ?? buildRoot + "/Selecta/Crate",
  );
  fs.writeFileSync(
    path.join(folder, "verified.json"),
    JSON.stringify(result, null, 2),
  );
  console.log("PASS", JSON.stringify(result));
}
