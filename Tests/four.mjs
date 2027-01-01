// Independent PCM model for the four-deck desktop score.
// Only the original stereo samples, actual move timestamps and requested gains
// feed this sum. Mixer output and replay are never used as signal inputs.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { logText } from "./take-log.mjs";
const [crate, dir, actor = "solo"] = process.argv.slice(2);
const db = (p) => fs.readFileSync(path.join(dir, p));
const meta = JSON.parse(db("take.json"));
const lines = (p) =>
  logText(path.join(dir, p))
    .trim()
    .split(/\r?\n/)
    .map((s) => JSON.parse(s));
const moves = lines("moves.jsonl"),
  blocks = lines("levels.jsonl");
const labels = "abcd";
assert(meta.wav && meta.replay && meta.actor === actor);
const shared = actor !== "solo";
assert(!("judge" in meta));
const set = JSON.parse(fs.readFileSync(path.join(crate, "crate.json")));
assert.equal(set.length, 4);
const pcm = set.map((song, i) => {
  const data = fs.readFileSync(path.join(crate, song.path));
  assert.equal(crypto.createHash("sha256").update(data).digest("hex"), song.id);
  assert.equal(data.readUInt32LE(24), 48000);
  assert.equal(data.readUInt16LE(22), 2);
  const from = data.indexOf("data") + 8;
  const deck = moves[0].board.decks[i];
  assert.equal(deck.id, song.id);
  assert.equal(deck.pos, song.marks.cue);
  assert.equal(deck.fader, i === 0 ? 1 : 0);
  const plays = moves.filter(
    (m) => m.change.side === i && m.change.op === "play",
  );
  assert.equal(plays.length, 1, "One Play on " + labels[i]);
  assert.equal(plays[0].who, shared ? (i % 2 ? "friend" : "host") : "solo");
  assert.equal(plays[0].board.decks[i].pos, song.marks.cue);
  const cuts = moves.filter(
    (m) => m.change.side === i && m.change.op === "fader",
  );
  assert.deepEqual(
    cuts.map((m) => m.change.value),
    (shared
      ? [[], [0.5], [0.75], [0.25, 0.625]]
      : [[], [0.5], [0.75, 0, 0.75], [0.25]])[i],
  );
  if (shared && i === 3)
    assert.deepEqual(
      cuts.map((m) => m.who),
      ["friend", "host"],
    );
  return new Int16Array(
    data.buffer,
    data.byteOffset + from,
    (data.length - from) / 2,
  );
});
const wav = db("master.wav"),
  start = wav.indexOf("data") + 8;
const output = new Float32Array(
  wav.buffer,
  wav.byteOffset + start,
  (wav.length - start) / 4,
);
assert.equal(output.length, 2 * meta.frames);
const pos = set.map((s) => s.marks.cue),
  gains = [1, 0, 0, 0],
  playing = [false, false, false, false];
let next = 0,
  frame = 0,
  together = 0,
  isolated = 0,
  maxDiff = 0,
  maxMeter = 0;
const first = [],
  passages = [[], [], [], []],
  cue = actor === "friend" ? 3 : 2;
for (const row of blocks) {
  assert.equal(row.at, frame, "discontinuous audio data");
  while (next < moves.length && moves[next].at <= frame) {
    const event = moves[next++],
      { op, side, value } = event.change;
    assert.equal(event.at, frame, "move splitting");
    if (op === "play") {
      playing[side] = true;
      first[side] = frame;
    }
    if (op === "pause") playing[side] = false;
    if (op === "fader") gains[side] = value;
  }
  // The score has four channels. The recording also carries the four empty
  // slots, which must stay parked and silent for the whole take.
  assert.deepEqual(
    row.pos,
    [...pos, 0, 0, 0, 0],
    "source positions at " + frame,
  );
  assert.deepEqual(row.play, [...playing, false, false, false, false]);
  assert.deepEqual(row.phones.cue.slice(4), [false, false, false, false]);
  const peaks = [0, 0, 0, 0, 0, 0];
  if (playing.every(Boolean) && gains.every(Boolean)) together += row.n;
  if (playing[cue] && !gains[cue] && row.phones.cue[cue]) isolated += row.n;
  for (let j = 0; j < row.n; j++, frame++) {
    for (let side = 0; side < 2; side++) {
      let sum = 0,
        phones = 0;
      for (let i = 0; i < 4; i++) {
        if (!playing[i]) continue;
        const raw = pcm[i][pos[i] * 2 + side] / 32768;
        assert(Number.isFinite(raw), "source range");
        if (row.phones.cue[i]) {
          assert.equal(cue, i);
          phones += raw;
        }
        const channel = raw * gains[i];
        peaks[i] = Math.max(peaks[i], Math.abs(channel));
        sum += channel;
        if (side) pos[i]++;
      }
      const master = Math.max(-1, Math.min(1, sum * 0.8));
      maxDiff = Math.max(maxDiff, Math.abs(master - output[2 * frame + side]));
      if (maxDiff > 2e-6) throw Error("master disagreement at frame " + frame);
      peaks[4] = Math.max(peaks[4], Math.abs(master));
      peaks[5] = Math.max(peaks[5], Math.abs(phones * 0.7));
    }
  }
  for (let i = 0; i < 4; i++)
    if (peaks[i] > 0) {
      const spans = passages[i];
      if (spans.at(-1)?.[1] !== row.at) spans.push([row.at, row.at]);
      spans.at(-1)[1] = frame;
    }
  for (const [i, key] of ["a", "b", "c", "d", "master", "phones"].entries())
    maxMeter = Math.max(maxMeter, Math.abs(peaks[i] - row.levels[key]));
}
assert.equal(frame, meta.frames);
assert(maxDiff < 2e-6 && maxMeter < 2e-6, "unexpected signal");
assert(together > 24000, "need all four channels");
assert(estimatedStarts() === 4);
function estimatedStarts() {
  return first.filter(Number.isFinite).length;
}
assert.deepEqual(
  passages.map((p) => p.length),
  shared ? [1, 1, 1, 1] : [1, 1, 2, 1],
);
if (!shared) {
  assert(isolated > 24000, "C isolation");
  const pauses = moves.filter((m) => m.change.op === "pause");
  assert.deepEqual(pauses.map((m) => m.change.side).sort(), [0, 1, 2, 3]);
  const stop = pauses[0].at;
  assert(
    pauses.every((m) => m.at === stop),
    "Stop all split across frames",
  );
  assert(
    stop < frame && playing.every((v) => !v),
    "Mix still playing after Stop all",
  );
}
const result = {
  actor,
  first,
  frames: frame,
  simultaneous_frames: together,
  isolated_monitor_frames: isolated,
  passages,
  blocks: blocks.length,
  worst_sample: maxDiff,
  worst_level: maxMeter,
};
fs.writeFileSync(
  path.join(dir, "four-check.json"),
  JSON.stringify(result, null, 2),
);
console.log("PASS", JSON.stringify(result));
