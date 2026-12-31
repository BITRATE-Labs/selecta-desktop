// This independent checker imports no mixer, crate generator or replay code.
// It measures a downstream raw capture and the separate float WAV writer.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { logText } from "./take-log.mjs";

const [crate, root, role] = process.argv.slice(2);
const dir = path.join(root, role);
const read = (d, f) => fs.readFileSync(path.join(d, f));
const get = (file) => JSON.parse(read(dir, file));
const info = get("take.json"),
  total = info.frames;
const bars = (x) => Math.round((x * 48000 * 60 * 4) / 174);
const cycles = [48, 150, 870].map(bars).indexOf(total);
assert(cycles >= 0);
const count = [1, 2, 12][cycles];
const crateInfo = JSON.parse(read(crate, "crate.json"));
const songs = crateInfo.map((e, i) => {
  const wav = read(crate, e.path);
  assert.equal(crypto.createHash("sha256").update(wav).digest("hex"), e.id);
  assert.equal(wav.readUInt32LE(24), 48000);
  const at = wav.indexOf("data") + 8;
  const pcm = new Int16Array(
    wav.buffer,
    wav.byteOffset + at,
    (wav.length - at) / 2,
  );
  for (let j = 0; j < pcm.length; j += 2)
    assert.equal(pcm[j + (i % 2)], pcm[j + (1 - (i % 2))] * 2);
  return pcm;
});
const lines = (f) =>
  logText(path.join(dir, f))
    .trim()
    .split(/\r?\n/)
    .map((x) => JSON.parse(x));
const moves = lines("moves.jsonl");
const levels = lines("levels.jsonl");
const master = fs.openSync(path.join(dir, "master.wav"), "r");
const witness = fs.openSync(path.join(root, role + ".f32"), "r");
const hdr = Buffer.alloc(128);
fs.readSync(master, hdr, 0, hdr.length, 0);
const start = hdr.indexOf("data") + 8;
assert.equal(hdr.readUInt32LE(24), 48000);
assert.equal(hdr.readUInt16LE(34), 32);
assert.equal(fs.fstatSync(master).size, total * 8 + start);
assert.equal(fs.fstatSync(witness).size, total * 16);
const plays = moves.filter((e) => e.change.op === "play");
assert.equal(plays.length, 2 * count);
for (let j = 0; j < plays.length; j++) {
  const e = plays[j],
    side = j % 2,
    cycle = Math.floor(j / 2);
  assert.equal(
    e.who,
    role === "Solo" ? "solo" : side === 0 ? "host" : "friend",
  );
  assert.equal(e.at, bars(cycle * 72 + 16 * side));
  assert.equal(e.board.decks[side].id, crateInfo[2 * (cycle % 2) + side].id);
  assert.equal(e.board.decks[side].starts, 1);
}
const bStops = moves.filter(
  (e) => e.change.op === "pause" && e.change.side === 1,
);
assert.equal(bStops.length, count, "Missing B stop");
for (let j = 0; j < count; j++) {
  assert.equal(bStops[j].at, bars(j * 72 + 48));
  assert.equal(bStops[j].board.decks[1].playing, false);
  assert.equal(bStops[j].board.decks[0].playing, true);
  assert.equal(bStops[j].who, role === "Solo" ? "solo" : "friend");
}
const cap = 32768;
const raw = Buffer.alloc(16 * cap),
  wav = Buffer.alloc(8 * cap);
const r = new Float32Array(raw.buffer, raw.byteOffset, 4 * cap);
const w = new Float32Array(wav.buffer, wav.byteOffset, 2 * cap);
let cycle = 0,
  air = 0,
  blocks = 0,
  aLow = 0,
  bLow = 0,
  peakA = 0,
  peakB = 0,
  peakM = 0,
  peakH = 0,
  worst = 0,
  worstMeter = 0,
  played = 0;
let cueAt = [],
  passages = [],
  open = false;
const alpha = 1 - Math.exp((-2 * Math.PI * 160) / 48000);
const abs = Math.abs,
  max = Math.max;
const fail = (f, what) => {
  throw new Error(
    what + " at frame " + f + " beat " + (f * 174) / (48000 * 60),
  );
};
let st, enter, drop, cut, back, stop, swap, srcA, srcB;
function section() {
  const b = 72 * cycle;
  [st, enter, drop, cut, back, stop, swap] = [0, 16, 32, 40, 44, 48, 72].map(
    (t) => bars(t + b),
  );
  if (cycle === count - 1) swap = total;
  srcA = songs[2 * (cycle % 2)];
  srcB = songs[2 * (cycle % 2) + 1];
  aLow = bLow = 0;
}
section();
for (let offset = 0; offset < total; offset += cap) {
  const n = Math.min(cap, total - offset);
  assert.equal(fs.readSync(witness, raw, 0, n * 16, offset * 16), n * 16);
  assert.equal(fs.readSync(master, wav, 0, n * 8, start + offset * 8), n * 8);
  for (let x = 0; x < n; x++) {
    const f = offset + x;
    if (f === swap) {
      cycle++;
      section();
    }
    const l = r[4 * x],
      rt = r[4 * x + 1],
      cl = r[4 * x + 2],
      cr = r[4 * x + 3];
    if (l !== w[x * 2] || rt !== w[x * 2 + 1])
      fail(f, "two recordings disagree");
    const sampleA = srcA[2 * (f - st)] / 32768;
    const playing = f >= enter && f < stop;
    const sampleB = playing ? srcB[2 * (bars(16) + f - enter) + 1] / 32768 : 0;
    if (playing) played++;
    aLow += alpha * (sampleA - aLow);
    bLow += alpha * (sampleB - bLow);
    const expectedA = sampleA - (f >= drop && f < stop ? aLow : 0);
    const expectedCue = playing ? sampleB - (f < drop ? bLow : 0) : 0;
    const live = (f >= drop && f < cut) || (f >= back && f < stop);
    const expectedB = live ? sampleB : 0;
    const a = (l - 0.5 * rt) / 0.6,
      b = (rt - 0.5 * l) / 0.6;
    const error = max(
      abs(a - expectedA),
      abs(b - expectedB),
      abs(cr - 0.7 * expectedCue),
      abs(cl - 0.35 * expectedCue),
    );
    if (!(error < 0.000035))
      fail(
        f,
        "signal " + [error, a, expectedA, b, expectedB, cr, expectedCue * 0.7],
      );
    if (!live && abs(b) > 0.0000001) fail(f, "cue leak");
    if (f === enter) {
      if (abs(cr) < 0.005) fail(f, "missing first headphone sample");
      cueAt.push({ frame: f, value: cr });
    }
    if ((f === drop || f === back) && abs(b) < 0.00001)
      fail(f, "missing entry");
    if (live) air++;
    if (live && !open) passages.push([f]);
    if (!live && open) passages.at(-1).push(f);
    open = live;
    worst = max(worst, error);
    peakA = max(peakA, abs(a));
    peakB = max(peakB, abs(b));
    peakM = max(peakM, abs(l), abs(rt));
    peakH = max(peakH, abs(cr));
    const row = levels[blocks];
    if (f + 1 === row.at + row.n) {
      const q = row.levels;
      if (q.c !== 0 || q.d !== 0 || row.play[2] || row.play[3])
        fail(f, "C or D leaked into the two-track score");
      const err = max(
        abs(peakA - q.a),
        abs(peakB - q.b),
        abs(peakM - q.master),
        abs(peakH - q.phones),
      );
      worstMeter = max(worstMeter, err);
      if (err > 1e-6) fail(f, "post-fader meter mismatch");
      blocks++;
      peakA = peakB = peakM = peakH = 0;
    }
  }
}
if (open) passages.at(-1).push(total);
assert.equal(blocks, levels.length);
assert.equal(passages.length, count * 2);
fs.closeSync(master);
fs.closeSync(witness);
const report = {
  role,
  actor: info.actor,
  frames: total,
  seconds: total / 48000,
  meter_blocks: blocks,
  worst_signal_error: worst,
  worst_meter_error: worstMeter,
  B_play_seconds: played / 48000,
  B_master_seconds: air / 48000,
  B_passages: passages,
  B_first_headphone_samples: cueAt,
  starts: plays.length,
  B_stops: bStops.map((e) => e.at),
  oracle:
    "Independent source PCM, constant-pan matrix inversion of downstream tee, analytic single-pole crossover, every sample compared to float WAV and both buses. No acoustic measurement.",
};
fs.writeFileSync(
  path.join(dir, "verified.json"),
  JSON.stringify(report, null, 2),
);
console.log(
  "PASS",
  role,
  total,
  "frames. B heard",
  air / 48000,
  "sec.",
  passages.length,
  "entries. worst",
  worst,
  worstMeter,
);
