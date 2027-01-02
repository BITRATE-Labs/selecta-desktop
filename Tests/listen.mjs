// In the desktop trial each side has its own clock. Use actual control timestamps,
// then decompose each final WAV independently with the two known source pans.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { logText } from "./take-log.mjs";
const [crate, take, role, firstRecorder, timing = "manual", mode] =
  process.argv.slice(2);
const read = (p) => fs.readFileSync(path.join(take, p), "utf8");
const meta = JSON.parse(read("take.json"));
const actor = (value) =>
  mode === "room" ? (value === "host" ? "dj-1" : "dj-2") : value;
assert(
  meta.replay &&
    meta.wav &&
    meta.actor === actor(role) &&
    !("judge" in meta) &&
    ["host", "friend"].includes(firstRecorder),
);
const records = (p) =>
  logText(path.join(take, p))
    .trim()
    .split(/\r?\n/)
    .map((row) => JSON.parse(row));
const moves = records("moves.jsonl");
const levels = records("levels.jsonl");
// Measure each marked drop from the edit's own integer cue. A rounded
// 32-bar position minus a rounded 16-bar position can differ from the
// directly rounded 16-bar cue by one frame.
const marks = [];
const clips = JSON.parse(
  fs.readFileSync(path.join(crate, "crate.json"), "utf8"),
)
  .slice(0, 2)
  .map((c, i) => {
    const buf = fs.readFileSync(path.join(crate, c.path));
    assert.equal(crypto.createHash("sha256").update(buf).digest("hex"), c.id);
    assert.equal(c.id, moves[0].board.decks[i].id);
    assert.equal(c.marks.cue, i ? 1059310 : 0);
    assert.equal(c.marks.drop, 2118621);
    assert.deepEqual(moves[0].board.decks[i].marks, c.marks);
    marks.push(c.marks);
    return new Int16Array(
      buf.buffer,
      buf.byteOffset + buf.indexOf("data") + 8,
      (buf.length - buf.indexOf("data") - 8) / 2,
    );
  });
const file = fs.readFileSync(path.join(take, "master.wav"));
const from = file.indexOf("data") + 8;
const audio = new Float32Array(
  file.buffer,
  file.byteOffset + from,
  (file.length - from) / 4,
);
assert.equal(audio.length, meta.frames * 2);
const acts = (i, op) =>
  moves.filter((m) => m.change.side === i && m.change.op === op);
if (timing === "beat") {
  // Quantize starts the second track between two samples. Its place shows
  // whether both play on the beat. The manual run compares the sound.
  const plays = [0, 1].flatMap((i) => acts(i, "play"));
  assert.equal(plays.length, 2);
  assert(plays.every((m) => m.change.next_beat));
  const [one, two] = plays[1].board.decks.map(
    (d) => (d.pos - d.marks.grid) / ((48000 * 60) / d.marks.bpm),
  );
  const apart = one - two - Math.round(one - two);
  assert(Math.abs(apart) < 1 / 16551, "Off the beat by " + apart);
  console.log("PASS", JSON.stringify({ timing, role, firstRecorder, apart }));
  process.exit();
}
const first = (i, op) => {
  const list = acts(i, op);
  assert.equal(list.length, 1, op + " on deck " + i);
  assert.equal(list[0].who, actor(i ? "friend" : "host"));
  return list[0].at;
};
const a = first(0, "play"),
  b = first(1, "play"),
  endA = first(0, "pause"),
  endB = first(1, "pause");
const lowA = first(0, "low"),
  lowB = first(1, "low");
const faders = acts(1, "fader");
assert.deepEqual(
  faders.map((x) => x.change.value),
  [1, 0, 1],
);
const [open, cut, back] = faders.map((x) => x.at);
assert(
  a < b && b < open && open < cut && cut < back && back < endB && endB < endA,
);
assert.equal(acts(0, "low")[0].change.value, 0);
assert.equal(acts(1, "low")[0].change.value, 1);
assert.equal(moves[0].board.decks[1].low, 0);
assert.equal(moves[0].board.decks[1].fader, 0);
assert(Math.abs(moves[0].board.master - 0.8) < 1e-6);
const alpha = 1 - Math.exp((-2 * Math.PI * 160) / 48000);
let worst = 0,
  worstMeter = 0,
  block = 0,
  pa = 0,
  pb = 0,
  pm = 0,
  pc = 0,
  low1 = 0,
  low2 = 0;
for (let f = 0; f < meta.frames; f++) {
  const av = f >= a && f < endA ? clips[0][(f - a) * 2] / 32768 : 0;
  const bv =
    f >= b && f < endB ? clips[1][(1059310 + f - b) * 2 + 1] / 32768 : 0;
  low1 += alpha * (av - low1);
  low2 += alpha * (bv - low2);
  const air = (f >= open && f < cut) || (f >= back && f < endB);
  const expectA = f < lowA || f >= endA ? av : av - low1;
  const expectB = air ? (f < lowB ? bv - low2 : bv) : 0;
  const cue =
    role === "friend" && f >= b && f < endB
      ? 0.7 * (f < lowB ? bv - low2 : bv)
      : 0;
  const l = audio[2 * f],
    r = audio[2 * f + 1];
  const aa = (l - r * 0.5) / 0.6,
    bb = (r - l * 0.5) / 0.6;
  const error = Math.max(Math.abs(aa - expectA), Math.abs(bb - expectB));
  if (!(error < 0.000035))
    throw Error(
      "Signal differs at frame " +
        f +
        ", beat " +
        (f * 174) / 2880000 +
        ", error " +
        error,
    );
  if (!air && Math.abs(bb) > 1e-7) throw Error("Cue leak at frame " + f);
  worst = Math.max(worst, error);
  pa = Math.max(pa, Math.abs(aa));
  pb = Math.max(pb, Math.abs(bb));
  pm = Math.max(pm, Math.abs(l), Math.abs(r));
  pc = Math.max(pc, Math.abs(cue));
  const row = levels[block];
  if (f + 1 === row.at + row.n) {
    const q = row.levels;
    const mismatch = Math.max(
      Math.abs(pa - q.a),
      Math.abs(pb - q.b),
      Math.abs(pm - q.master),
      Math.abs(pc - q.phones),
    );
    if (!(mismatch < 0.000035))
      throw Error("Level disagreement at " + f + " " + mismatch);
    worstMeter = Math.max(worstMeter, mismatch);
    assert.equal(row.phones.cue[1], role === "friend");
    block++;
    pa = pb = pm = pc = 0;
  }
}
assert.equal(block, levels.length);
const kickRow = levels.find((x) => x.at === b);
assert(kickRow && kickRow.levels.b === 0);
assert.equal(kickRow.levels.phones > 0, role === "friend");
const report = {
  timing,
  role,
  firstRecorder,
  frames: meta.frames,
  aStart: a,
  bStart: b,
  dropDifferenceMs:
    (b + marks[1].drop - marks[1].cue - (a + marks[0].drop - marks[0].cue)) /
    48,
  bassChangeDifferenceMs: (lowB - lowA) / 48,
  bEntries: [
    [open, cut],
    [back, endB],
  ],
  bPlaySeconds: (endB - b) / 48000,
  bMasterSeconds: (cut - open + endB - back) / 48000,
  firstBBlock: kickRow.levels,
  worstSignalError: worst,
  worstMeterError: worstMeter,
  method:
    "Isolated desktop clocks. Actual Play and fader events, full downstream WAV, independently unmixed signals, source PCM and analytic filter against every sample. Local phones checked from captured block levels.",
};
assert.equal(timing, "manual");
assert(
  moves.every((m) => !m.change.next_beat),
  "unexpected snapping in manual test",
);
if (process.argv.includes("--check-only")) {
  assert.deepEqual(JSON.parse(read("live.json")), report);
} else {
  fs.writeFileSync(
    path.join(take, "live.json"),
    JSON.stringify(report, null, 2),
  );
}
console.log("PASS", JSON.stringify(report));
