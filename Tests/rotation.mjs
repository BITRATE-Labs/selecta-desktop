// Independent direct sum of generated stereo PCM, at the actual desktop
// action frames. This exercise uses neutral EQ, straight speed and center cross.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import { startLines } from "./start-lines.mjs";
import { logText } from "./take-log.mjs";
const [crate, take, role, bars, mode = "manual"] = process.argv.slice(2);
const read = (f) => fs.readFileSync(path.join(take, f));
const rows = (f) => {
  const file = path.join(take, f + ".gz");
  const input = fs.existsSync(file)
    ? fs.createReadStream(file).pipe(createGunzip())
    : fs.createReadStream(path.join(take, f));
  return createInterface({ input, crlfDelay: Infinity });
};
const songs = JSON.parse(fs.readFileSync(path.join(crate, "crate.json")));
const hz = 48000,
  bar = (hz * 240) / 174;
const long = bars === "870",
  cycles = long ? 12 : 3,
  stride = long ? 72 : 18;
const meta = JSON.parse(read("take.json"));
const shared = role !== "solo";
const split = meta.actor.startsWith("dj-");
const actor = split ? (role === "host" ? "dj-1" : "dj-2") : role;
assert(meta.wav && meta.replay && meta.actor === actor && meta.version === 5);
assert(!("judge" in meta));
const pcm = songs.map((song) => {
  const data = fs.readFileSync(path.join(crate, song.path));
  assert.equal(crypto.createHash("sha256").update(data).digest("hex"), song.id);
  assert.equal(data.readUInt16LE(22), 2);
  assert.equal(data.readUInt32LE(24), hz);
  const first = data.indexOf("data") + 8;
  return new Int16Array(
    data.buffer,
    data.byteOffset + first,
    (data.length - first) / 2,
  );
});
const wav = read("master.wav");
const start = wav.indexOf("data") + 8;
const output = new Float32Array(
  wav.buffer,
  wav.byteOffset + start,
  (wav.length - start) / 4,
);
assert.equal(output.length, meta.frames * 2);
const events = logText(path.join(take, "moves.jsonl"))
  .trim()
  .split(/\r?\n/)
  .map((line) => JSON.parse(line));
const origin = events.find((e) => e.change.op === "play").at;
assert(meta.frames - origin >= Math.round(Number(bars) * bar));
assert(meta.frames - origin < Number(bars) * bar + hz * 2);
const expected = [[], [], [], []];
for (let n = 0; n < cycles; n++) {
  const a = n % 2 ? 2 : 0,
    b = a + 1,
    c = a ^ 2,
    d = c + 1;
  const add = (i, at, op, value = 0) =>
    expected[i].push({ bar: n * stride + at, op, value });
  add(a, 0, "play");
  add(b, 2, "play");
  add(b, 4, "fader", 0.5);
  if (n === 0) add(c, 5, "fader", 0.8);
  else {
    add(d, 6, "fader", 0);
    add(c, 7, "fader", 0);
    add(c, 7.5, "pause");
    add(d, 7.5, "pause");
    if (n + 1 < cycles) {
      for (const i of [c, d]) {
        add(
          i,
          11,
          "select",
          (i + (split ? 2 : 1) * Math.floor((n + 1) / 2)) % 4,
        );
        add(i, 11, "ready");
      }
      add(c, 11, "fader", 0.8);
    }
  }
  if (long) {
    add(a, 27, "fader", 0.5);
    add(b, 32, "fader", 1);
    add(b, 40, "fader", 0);
    add(b, 44, "fader", 0.6);
    add(a, 48, "fader", 0.85);
  }
}
const idx = [0, 1, 2, 3],
  pos = songs.map((s) => s.marks.cue),
  playing = [false, false, false, false],
  ready = [true, true, true, true];
const gains = [1, 0, 0, 0],
  starts = [0, 0, 0, 0],
  loadCounts = [0, 0, 0, 0],
  entries = [0, 0, 0, 0],
  air = [0, 0, 0, 0];
const owner = (i) =>
  split
    ? i % 2
      ? "dj-2"
      : "dj-1"
    : shared
      ? i % 2
        ? "friend"
        : "host"
      : "solo";
const initial = events[0];
assert.equal(initial.change.op, "resume");
assert.equal(initial.at, 0);
for (let i = 0; i < 4; i++) {
  const d = initial.board.decks[i];
  assert.equal(d.id, songs[i].id);
  assert.equal(d.owner, owner(i));
  assert.equal(d.pos, pos[i]);
  assert.equal(d.fader, gains[i]);
  assert(!d.playing && !d.starts);
}
let next = 1,
  frame = 0,
  worstSample = 0,
  worstLevel = 0,
  worstAction = 0,
  fourFrames = 0,
  overlaps = 0,
  preview = 0,
  blocks = 0,
  wasTogether = false;
const last = [-1, -1, -1, -1];
const attacks = [];
const peakKeys = ["a", "b", "c", "d", "master", "phones"];
const context = () =>
  role +
  " frame " +
  frame +
  " beat " +
  (((frame - origin) * 174) / (60 * hz)).toFixed(4);
const peaks = new Float64Array(6);
for await (const line of rows("levels.jsonl")) {
  const r = JSON.parse(line);
  blocks++;
  if (r.at !== frame) throw Error("missing audio block at " + context());
  while (next < events.length && events[next].at <= frame) {
    const e = events[next++],
      { op, side: i, value, id } = e.change;
    const want = expected[i].shift();
    assert.equal(frame, e.at, "event boundary " + context());
    assert.equal(
      want?.op,
      op,
      "unexpected " + op + " on " + i + " " + context(),
    );
    assert.equal(
      e.who,
      op === "ready" ? "system" : owner(i),
      "wrong actor " + context(),
    );
    const off = Math.abs(frame - origin - want.bar * bar) / 48;
    if (!["select", "ready"].includes(op))
      worstAction = Math.max(worstAction, off);
    assert(
      off < (want.bar % stride === 11 ? 5000 : 1600),
      "move out of window at " + context(),
    );
    if (op === "select") {
      assert(!playing[i] && !gains[i], "replaced live deck " + context());
      idx[i] = want.value;
      pos[i] = 0;
      ready[i] = false;
      loadCounts[i]++;
    }
    const song = songs[idx[i]];
    assert.equal(id, song.id, "changed edit " + context());
    if (op === "ready") {
      pos[i] = song.marks.cue;
      ready[i] = true;
    }
    if (op === "play") {
      assert(
        ready[i] && !playing[i] && pos[i] === song.marks.cue,
        "start away from the first attack " + context(),
      );
      // A and C enter on the master. B and D start privately on the
      // owner's side, then reach the master two bars later.
      const privateStart = i % 2 === 1;
      const local = privateStart && role !== "host";
      assert.equal(gains[i] === 0, privateStart, "start fader " + context());
      assert.deepEqual(
        r.phones.cue,
        [0, 1, 2, 3].map((j) => local && j === i),
        "first cue routing " + context(),
      );
      assert.equal(r.levels.phones > 0, local, "headphone attack " + context());
      assert.equal(
        r.levels[peakKeys[i]] === 0,
        privateStart,
        "master attack " + context(),
      );
      const first = Array.from(
        pcm[idx[i]].subarray(2 * pos[i], 2 * pos[i] + 2),
      );
      assert(
        first.every((v) => v !== 0),
        "silent source at cue " + context(),
      );
      attacks.push({
        frame,
        side: i,
        owner: e.who,
        edit: song.id,
        cue: pos[i],
        first,
        channelPeak: r.levels[peakKeys[i]],
        phonesPeak: r.levels.phones,
      });
      playing[i] = true;
      starts[i]++;
    }
    if (op === "pause") {
      assert(playing[i]);
      playing[i] = false;
    }
    if (op === "fader") {
      assert.equal(value, want.value);
      gains[i] = value;
    }
    assert.equal(e.board.decks[i].pos, pos[i], "transport " + context());
  }
  const p = r.phones.cue;
  let active = 0;
  for (let i = 0; i < 4; i++) {
    if (r.pos[i] !== pos[i] || r.play[i] !== playing[i])
      throw Error(
        "wrong position on " +
          i +
          " at " +
          context() +
          " got " +
          r.pos[i] +
          " expected " +
          pos[i],
      );
    if (playing[i] && gains[i] > 0) active++;
    if (p[i] && (i % 2 === 0 || role === "host"))
      throw Error("private routing " + context());
    if (playing[i] && !gains[i] && p[i]) preview += r.n;
  }
  if (active === 4) {
    fourFrames += r.n;
    if (!wasTogether) overlaps++;
  }
  wasTogether = active === 4;
  if (frame >= origin && !active)
    throw Error("all channels closed at " + context());
  peaks.fill(0);
  for (let j = 0; j < r.n; j++, frame++) {
    for (let k = 0; k < 2; k++) {
      let sum = 0,
        phones = 0;
      for (let i = 0; i < 4; i++) {
        if (!playing[i]) continue;
        const raw = pcm[idx[i]][2 * pos[i] + k] / 32768;
        const v = raw * gains[i];
        peaks[i] = Math.max(peaks[i], Math.abs(v));
        sum += v;
        if (p[i]) phones += raw;
        if (k) pos[i]++;
      }
      const master = Math.max(-1, Math.min(1, sum * 0.8));
      const delta = Math.abs(master - output[frame * 2 + k]);
      if (!(delta < 2e-6))
        throw Error("wrong sample at " + context() + " delta " + delta);
      worstSample = Math.max(worstSample, delta);
      peaks[4] = Math.max(peaks[4], Math.abs(master));
      peaks[5] = Math.max(peaks[5], Math.abs(phones * 0.7));
    }
  }
  for (let i = 0; i < 6; i++) {
    const diff = Math.abs(peaks[i] - r.levels[peakKeys[i]]);
    if (!(diff < 2e-6))
      throw Error(
        "wrong level on " + peakKeys[i] + " " + context() + " delta " + diff,
      );
    worstLevel = Math.max(worstLevel, diff);
    if (i < 4 && peaks[i] > 0) {
      air[i] += r.n;
      if (last[i] !== r.at) entries[i]++;
      last[i] = frame;
    }
  }
}
assert.equal(frame, meta.frames);
assert.equal(next, events.length);
assert(
  expected.every((a) => !a.length),
  "missing actions",
);
assert.equal(overlaps, cycles - 1);
assert(fourFrames > (cycles - 1) * hz);
assert(role === "host" ? preview === 0 : preview > cycles * hz);
const expectedStarts = long ? [6, 6, 6, 6] : [2, 2, 1, 1];
assert.deepEqual(starts, expectedStarts);
assert.deepEqual(entries, long ? [6, 12, 6, 12] : expectedStarts);
let displayed = 0,
  lastPaint = 0,
  maxGap = 0;
for await (const line of rows("display.jsonl")) {
  const { at } = JSON.parse(line);
  assert(at >= lastPaint);
  maxGap = Math.max(maxGap, at - lastPaint);
  lastPaint = at;
  displayed++;
}
assert(displayed > meta.frames / hz);
const result = {
  role,
  frames: frame,
  seconds: frame / hz,
  origin,
  blocks,
  attacks,
  starts,
  entries,
  loadCounts,
  overlaps,
  fourFrames,
  air,
  preview,
  displayed,
  maxPaintGapMs: maxGap / 48,
  worstSample,
  worstLevel,
  worstActionMs: worstAction,
  timing: startLines(events, long, mode),
  masterSHA256: crypto.createHash("sha256").update(wav).digest("hex"),
};
fs.writeFileSync(
  path.join(take, "rotation.json"),
  JSON.stringify(result, null, 2),
);
console.log("PASS", JSON.stringify(result));
