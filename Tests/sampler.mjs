// Independent PCM oracle. Never call the mixer or align by correlation.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { logText } from "./take-log.mjs";
const hash = (b) => createHash("sha256").update(b).digest("hex");
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
export function sampleOracle(folder, crate, room) {
  const [entry] = read(path.join(crate, "crate.json"));
  const source = fs.readFileSync(path.join(crate, entry.path));
  assert.equal(hash(source), entry.id);
  const offset = source.indexOf("data") + 8;
  assert(
    offset > 8 &&
      source.readUInt16LE(22) === 2 &&
      source.readUInt32LE(24) === 48000 &&
      source.readUInt16LE(34) === 16,
  );
  const body = fs.readFileSync(path.join(folder, "master.wav")).subarray(68);
  const meta = read(path.join(folder, "take.json"));
  assert.equal(body.length, 8 * meta.frames);
  const events = logText(path.join(folder, "moves.jsonl"))
    .trim()
    .split(/\r?\n/)
    .map(JSON.parse);
  const hits = events.filter((e) => e.change.op === "sample");
  assert.deepEqual(
    hits.map((e) => e.change.value),
    [9, 9, -9],
  );
  assert.deepEqual(
    hits.map((e) => e.who),
    room ? ["dj-1", "dj-2", "dj-2"] : ["solo", "solo", "solo"],
  );
  const start = Math.round((16 * 48000 * 60) / 174),
    end = Math.round((32 * 48000 * 60) / 174);
  for (const e of hits.slice(0, 2)) {
    assert.deepEqual(e.change.cut, { source: entry.id, start, end });
    assert.equal(e.board.sampler.mask, 256);
    assert(e.board.decks.every((d) => !d.playing && !d.length));
  }
  const expected = Buffer.alloc(body.length);
  for (let i = 0; i < 2; i++) {
    const { at, board } = hits[i],
      until = hits[i + 1].at;
    assert(until > at && until - at < end - start);
    const gain = Math.fround(board.sampler.level);
    assert(gain > 0);
    for (let n = at; n < until; n++) {
      for (let channel = 0; channel < 2; channel++) {
        const v =
          source.readInt16LE(offset + 4 * (n - at + start) + channel * 2) /
          32768;
        const post = Math.fround(v * gain);
        expected.writeFloatLE(
          Math.fround(post * Math.fround(board.master)),
          n * 8 + channel * 4,
        );
      }
    }
  }
  const mismatch = (audio) => {
    if (audio.equals(expected)) return -1;
    return Math.floor(audio.findIndex((b, n) => b !== expected[n]) / 8);
  };
  assert.equal(mismatch(body), -1, "First mismatching frame");
  assert(!body.subarray(0, 8 * hits[0].at).some(Boolean));
  assert(body.some(Boolean));
  const contaminated = Buffer.from(body);
  contaminated.writeFloatLE(0.1, 8 * (hits[0].at - 1));
  assert.equal(mismatch(contaminated), hits[0].at - 1);
  const stale = Buffer.from(body);
  stale.copyWithin(8 * hits[1].at, 8 * hits[1].at + 8, 8 * hits[1].at + 8 * 32);
  assert(mismatch(stale) >= hits[1].at);
  return {
    cut: { source: entry.id, start, end },
    frames: meta.frames,
    events: hits.map((e) => e.at + (meta.room_frame ?? 0)),
    sha256: hash(body),
    rejected_leak: true,
    rejected_shift: true,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(
    JSON.stringify(
      sampleOracle(
        process.argv[2],
        process.argv[3],
        process.argv[4] === "room",
      ),
    ),
  );
