// Build independent reference data only after closing the four isolated
// desktops. Decoding the generated files elsewhere cannot make a room ready.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const members = ["one", "two", "three", "four"];
const formats = ["aiff", "flac", "m4a", "webm"];
const digest = (data) => createHash("sha256").update(data).digest("hex");
const json = (p) =>
  JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
const rows = (p) =>
  fs
    .readFileSync(p, "utf8")
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
const save = (p, v) => fs.writeFileSync(p, JSON.stringify(v, null, 2));
const floats = (buf) =>
  new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
const run = (executable, args) =>
  execFileSync(executable, args, {
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
  });

function correlation(a, b, ch) {
  let aa = 0,
    ab = 0,
    bb = 0;
  for (let i = ch; i < Math.min(a.length, b.length); i += 2) {
    aa += a[i] * a[i];
    ab += a[i] * b[i];
    bb += b[i] * b[i];
  }
  return ab / Math.sqrt(aa * bb);
}

function prepare(root, app) {
  const runName = process.argv[4] ?? "Reference";
  assert(/^[a-zA-Z0-9_-]+$/.test(runName));
  const reference = path.join(root, runName);
  fs.mkdirSync(reference);
  const dirs = [];
  const entries = [];
  const ids = [];
  for (const [i, role] of members.entries()) {
    const home = path.join(root, role);
    const trial = json(path.join(home, "circle-" + role + ".json"));
    assert(trial.ok && /^take-[a-z0-9-]+$/.test(trial.take));
    dirs.push(path.join(home, "Takes", trial.take));
    const file = "Same title." + formats[i];
    const source = path.join(home, "Input", i === 3 ? "Nested" : "", file);
    const raw = fs.readFileSync(source);
    assert.equal(digest(raw), trial.id);
    const entry = json(path.join(home, "collection.json")).entries.find(
      (e) => e.id === trial.id,
    );
    assert.equal(entry.title, "Same title");
    entries.push({ ...entry, path: file });
    ids.push(trial.id);
    fs.writeFileSync(path.join(reference, file), raw);
  }
  assert.equal(new Set(ids).size, 4);
  const decoded = JSON.parse(
    run("target/release/format-check.exe", [reference]),
  );
  const sources = entries.map((track, i) => {
    const file = path.join(reference, track.path);
    const info = decoded.find((x) => x.file === track.path);
    assert(info.ended && info.frames === 1440000, JSON.stringify(info));
    const raw = fs.readFileSync(file + ".f32");
    const actual = floats(raw);
    assert.equal(actual.length, info.frames * 2);
    const other = run("ffmpeg", [
      "-v",
      "error",
      "-nostdin",
      "-i",
      file,
      "-map",
      "0:a:0",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-f",
      "f32le",
      "-",
    ]);
    const independent = floats(other);
    const channels = [0, 1].map((ch) => correlation(actual, independent, ch));
    console.log(formats[i], info.frames, independent.length / 2, channels);
    assert(
      Math.min(...channels) > 0.99,
      "Independent audio alignment on " + track.path,
    );
    return {
      format: formats[i],
      id: track.id,
      frames: info.frames,
      pcm: digest(raw),
      comparison_frames: independent.length / 2,
      correlation: channels,
    };
  });
  // A superseded demo may have reached Ready before the new selection.
  // Only original local test files are present in this temporary crate.
  const crate = path.join(app, "Crate");
  const demos = json(path.join(crate, "crate.json"));
  for (const d of demos) {
    assert.equal(path.basename(d.path), d.path);
    d.path = path.resolve(crate, d.path);
  }
  save(path.join(reference, "crate.json"), [...entries, ...demos]);
  for (const [i, dir] of dirs.entries()) {
    const out = path.join(reference, members[i] + "-replay.json");
    run("target/release/replay-check.exe", [reference, dir, out]);
    const replay = json(out);
    assert.equal(replay.worst_absolute_sample_difference, 0);
    assert.equal(
      replay.duration_frames,
      json(path.join(dir, "take.json")).frames,
    );
  }
  save(path.join(reference, "sources.json"), sources);
  save(path.join(reference, "mix.json"), examine(reference, dirs[1]));
}

// This mirror uses only the four mono/stereo source signals, separate action
// times and the neutral mixer settings from the test. No room DSP is called.
function examine(reference, take) {
  const sources = json(path.join(reference, "sources.json"));
  assert.deepEqual(
    sources.map((x) => x.format),
    formats,
  );
  const data = sources.map((t) => {
    const file = path.join(reference, "Same title." + t.format);
    assert.equal(t.id, digest(fs.readFileSync(file)));
    const raw = fs.readFileSync(file + ".f32");
    assert.equal(digest(raw), t.pcm);
    assert(Math.min(...t.correlation) > 0.99);
    return floats(raw);
  });
  const clicks = rows(path.join(take, "moves.jsonl"));
  const meters = rows(path.join(take, "levels.jsonl"));
  const raw = fs.readFileSync(path.join(take, "master.wav"));
  assert.equal(raw.toString("ascii", 60, 64), "data");
  const audio = floats(raw.subarray(68));
  const check = (changes = {}) =>
    measure({ sources, data, clicks, meters, audio, ...changes });
  const result = check();
  // A null between recorders alone cannot catch a shared error. Exercise
  // the oracle with in-memory copies, leaving every capture intact.
  const wrong = [];
  const reject = (name, changes, why) => {
    assert.throws(() => check(changes), why);
    wrong.push(name);
  };
  const event = (op, side) =>
    clicks.find(
      (x) =>
        x.change.op === op &&
        x.change.side === side &&
        (op !== "fader" || x.change.value > 0),
    );
  const cue = event("play", 1);
  const error = /Incorrect master sample at/;
  const leak = audio.slice();
  leak[2 * cue.at] = 0.25;
  reject("private kick on master", { audio: leak }, error);
  const mute = audio.slice();
  const open = event("fader", 1).at;
  mute.fill(0, open * 2, (open + 960) * 2);
  reject("missing attack", { audio: mute }, error);
  reject("second start", { clicks: [...clicks, cue] }, /Play count/);
  const swapped = clicks.map((x) =>
    x === cue ? { ...x, change: { ...x.change, id: sources[0].id } } : x,
  );
  reject("wrong edit, same title", { clicks: swapped }, /Edit identity/);
  const shifted = data.slice();
  shifted[2] = data[2].subarray(4800 * 2);
  reject("deck 3 off by 100 ms", { data: shifted }, error);
  return { ...result, rejected: wrong };
}
const fourFormats = {
  positions: [0, 0, 720000, 0],
  faders: [0.45, 0.74, 0.45, 0.45],
  lowCut: [0, 1],
  privateEntrance: true,
};
export function measure(
  { sources, data, clicks, meters, audio },
  plan = fourFormats,
) {
  const moves = (op, deck) =>
    clicks.filter((e) => e.change.op === op && e.change.side === deck);
  const starts = sources.map((t, i) => {
    const hits = moves("play", i);
    assert.equal(hits.length, 1, "Play count on deck " + (i + 1));
    assert.equal(hits[0].change.id, t.id, "Edit identity on deck " + (i + 1));
    const pos = plan.positions[i];
    assert.equal(hits[0].board.decks[i].pos, pos);
    return { at: hits[0].at, position: pos };
  });
  const oneMove = (op, i, value) => {
    const matches = moves(op, i).filter((e) => e.change.value === value);
    assert.equal(matches.length, 1);
    return matches[0].at;
  };
  const on = members.map((_, i) => oneMove("fader", i, plan.faders[i]));
  const cut = members.map((_, i) =>
    plan.lowCut.includes(i) ? oneMove("low", i, 0) : Infinity,
  );
  const alpha = 1 - Math.exp((-2 * Math.PI * 160) / 48000);
  const bass = new Float64Array(8);
  const expected = new Float64Array(6);
  const keys = ["a", "b", "c", "d", "master", "phones"];
  let frame = 0,
    four = 0,
    soloCue = 0,
    maxSample = 0,
    maxLevel = 0;
  for (const row of meters) {
    assert.equal(row.at, frame);
    expected.fill(0);
    for (let end = frame + row.n; frame < end; frame++) {
      if (frame >= starts[1].at && frame < on[1]) soloCue++;
      if (starts.every((s) => frame >= s.at)) four++;
      for (let ch = 0; ch < 2; ch++) {
        let sum = 0;
        for (let i = 0; i < 4; i++) {
          const delta = frame - starts[i].at;
          if (delta < 0) continue;
          const x = data[i][2 * (starts[i].position + delta) + ch];
          const j = 2 * i + ch;
          bass[j] += alpha * (x - bass[j]);
          const eq = x - (frame >= cut[i] ? bass[j] : 0);
          if (i === 1) expected[5] = Math.max(expected[5], 0.7 * Math.abs(eq));
          const post = frame < on[i] ? 0 : eq * plan.faders[i];
          expected[i] = Math.max(expected[i], Math.abs(post));
          sum += post;
        }
        const master = Math.min(1, Math.max(-1, 0.8 * sum));
        expected[4] = Math.max(expected[4], Math.abs(master));
        const error = Math.abs(master - audio[2 * frame + ch]);
        if (!(error < 0.000035))
          throw Error(
            "Incorrect master sample at " +
              frame +
              " ch " +
              ch +
              " error " +
              error,
          );
        maxSample = Math.max(maxSample, error);
      }
    }
    for (const [i, key] of keys.entries()) {
      const error = Math.abs(expected[i] - row.levels[key]);
      if (!(error < 0.000035))
        throw Error(
          "Unexpected " + key + " meter at " + row.at + " error " + error,
        );
      maxLevel = Math.max(maxLevel, error);
    }
  }
  assert.equal(frame * 2, audio.length);
  assert(plan.privateEntrance ? soloCue > 12000 : soloCue === 0);
  assert(four > 24000);
  return {
    frames: frame,
    starts,
    soloCue,
    four,
    meterBlocks: meters.length,
    maxSample,
    maxLevel,
  };
}

export function checkRoomAudio(room) {
  const reference = path.join(room, "Reference");
  for (const role of members) {
    const r = json(path.join(reference, role + "-replay.json"));
    assert.equal(r.worst_absolute_sample_difference, 0);
    assert.equal(
      r.duration_frames,
      json(path.join(room, role, "take.json")).frames,
    );
    assert.equal(r.actor, json(path.join(room, role, "trial.json")).role);
  }
  const result = examine(reference, path.join(room, "two"));
  assert.deepEqual(result, json(path.join(reference, "mix.json")));
  return result;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  prepare(path.resolve(process.argv[2]), path.resolve(process.argv[3]));
}
