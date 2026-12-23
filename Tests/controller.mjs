// Read the actual packet capture and audio, without importing the decoder,
// mixer or any UI constants. Hex addresses refer to the E1 hardware table.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

export function controllerEvidence(root) {
  const raw = fs.existsSync(path.join(root, "Takes"));
  const exercise = JSON.parse(
    fs.readFileSync(path.join(root, "flx10.json"), "utf8"),
  );
  assert(/^take-[0-9]+-[a-f0-9]+$/.test(exercise.take));
  const file = (name) => {
    if (!raw || name.startsWith("flx10")) return path.join(root, name);
    if (name.startsWith("timeline."))
      return path.join(root, "Exports", exercise.take + name.slice(8));
    return path.join(root, "Takes", exercise.take, name);
  };
  const read = (name) => fs.readFileSync(file(name), "utf8").trim();
  const rows = (name) => read(name).split(/\r?\n/);
  const opened = (name) => JSON.parse(read(name + ".json"));
  const csv = (name) => {
    const [header, ...data] = rows(name + ".csv"),
      keys = header.split(",");
    assert.equal(new Set(keys).size, keys.length);
    return data.map((line) => {
      const fields = line.split(",");
      assert.equal(fields.length, keys.length);
      return Object.fromEntries(keys.map((key, i) => [key, fields[i]]));
    });
  };
  const a = exercise,
    b = opened("flx10-resume"),
    r = opened("replayed");
  assert(a.ok && b.ok && b.restored && b.reviewLocked && b.nativeRestored);
  assert(
    a.layerRelease &&
      a.learning &&
      a.restartPending &&
      a.lastControl &&
      a.shiftLegends,
  );
  assert.equal(a.take, b.original);
  assert.deepEqual(a.deckLayers, [1, 2, 3, 4]);
  assert.equal(new Set(a.picks).size, 4);
  assert(Math.abs(a.scratchFrames - 72) < 0.001);
  assert.equal(a.calibration.ticks, 2400);
  const packets = a.wire.flatMap((x) => x.packets);
  assert.equal(a.packets, packets.length);
  assert.deepEqual(a.masterPath, [1, 1, 2, 2, 4, 1]);
  const masterHits = packets.filter(
    ([s, n, v]) => s >= 0x90 && s <= 0x93 && n === 92 && v > 0,
  );
  assert.deepEqual(
    masterHits.map(([s]) => s - 0x90 + 1),
    a.masterPath.slice(1),
  );
  const lights = new Map();
  for (const [status, n, v] of a.feedback) {
    assert(n >= 0 && n <= 127 && v >= 0 && v <= 127);
    assert(
      (status >= 0x90 && status <= 0x9f) || (status >= 0xb0 && status <= 0xbf),
    );
    const key = status * 128 + n;
    assert(!lights.has(key), "duplicate output in a full refresh");
    lights.set(key, v);
  }
  const get = (s, n) => lights.get(s * 128 + n);
  const wide = (n) => 128 * get(0xbf, n) + get(0xbf, n + 32);
  assert.equal(lights.size, a.screenCommands);
  assert.equal(
    get(0x96, 99),
    0,
    "Master Cue is off in the initial monitor mix",
  );
  assert.equal(get(0x96, 5), 127, "Filter light");
  assert.equal(get(0x94, 71), 127, "Beat FX light");
  assert.equal(get(0x9f, 91), 127, "Camelot format");
  for (let i = 0; i < 4; i++) {
    assert.equal(wide(0x14 + i), 1740, "BPM");
    assert.equal(wide(0x18 + i), 5000, "speed");
    assert(wide(0x10 + i) < 360 && wide(0x1c + i) < 360);
    assert.equal(get(0x9f, 0x14 + i), 127, "remaining time");
    assert(get(0xbf, 0x42 + 2 * i) <= 99 && get(0xbf, 0x43 + 2 * i) < 60);
    assert.equal(get(0x90 + i, 11), i === 0 ? 127 : 0, "Play lamp");
    for (const [n, mirror] of [
      [26, 101],
      [75, 27],
      [76, 20],
      [77, 20],
      [80, 20],
      [96, 65],
      [120, 88],
    ]) {
      const value = get(0x90 + i, n);
      assert([0, 127].includes(value));
      assert.equal(value, get(0x90 + i, mirror));
    }
    for (let n = 0; n < 6; n++) {
      assert.equal(get(0x96, 8 + n), n === 5 ? 127 : 0);
    }
    assert.equal(get(0xbf, 9 + i), i === 0 ? 1 : 0, "ring");
    assert.equal(get(0xb0 + i, 0x4a), i === 3 ? 16 : 13, "key shift");
    assert(get(0xb0 + i, 2) <= 127);
    const status = 0x97 + 2 * i;
    assert.equal(a.feedback.filter((p) => p[0] === status).length, 8);
    assert.equal(a.feedback.filter((p) => p[0] === status + 1).length, 8);
  }
  for (const state of [a.private, a.samplerPrivate]) {
    assert(state.phones > 0);
    assert.equal(state.master, 0);
  }
  assert(a.samplerPublic.sampler > 0 && a.samplerPublic.master > 0);
  const names = [
    "Low Cut Echo",
    "Echo",
    "MT Delay",
    "Spiral",
    "Reverb",
    "Trans",
    "Enigma Jet",
    "Flanger",
    "Phaser",
    "Stretch",
    "Slip Roll",
    "Roll",
    "Mobius Saw",
    "Mobius Tri",
  ];
  const events = rows("moves.jsonl").map(JSON.parse);
  const blocks = rows("levels.jsonl").map(JSON.parse);
  const samples = fs.readFileSync(file("master.wav"));
  const start = samples.indexOf("data") + 8;
  assert.equal(samples.length - start, r.duration_frames * 8);
  assert.equal(samples.readUInt32LE(24), 48000);
  const changes = csv("timeline.actions");
  const timeline = csv("timeline");
  assert.equal(timeline.length, blocks.length);
  assert.equal(events.length, changes.length);
  assert.equal(changes.filter((m) => m.control === "Play").length, 1);
  const cue = events.find((m) => m.change.op === "cue_on");
  const play = events.find((m) => m.change.op === "play");
  assert(cue.at < play.at && cue.board.decks[0].holding);
  assert(!play.board.decks[0].holding);
  assert(
    events.every((m) => m.board.decks[0].starts <= 1),
    "duplicate attack",
  );
  assert.deepEqual(
    changes.filter((m) => m.control === "BeatSelect").map((m) => m.beat_fx),
    names,
  );
  assert.deepEqual(
    packets
      .filter(([s, n, v]) => s === 0x94 && n >= 32 && n <= 45 && v)
      .map((p) => p[1] - 32),
    names.map((_, i) => i),
  );
  assert(changes.some((m) => m.control === "PadFx" && m.fx_pad === "7"));
  assert(changes.some((m) => m.control === "Reverse" && m.reverse === "true"));
  assert(
    changes.some(
      (m) =>
        m.control === "Sample" &&
        m.beat_target === "Sampler" &&
        m.sampler_mask === "16384",
    ),
  );
  // Echo starts enabled before the selector sweep. Count sound only for
  // the control change that explicitly selected each position.
  const selectors = new Map(
    changes
      .filter((m) => m.control === "BeatSelect")
      .map((m) => [m.change_id, m.beat_fx]),
  );
  const tested = new Set();
  let samplePeak = 0,
    mutedFrames = 0,
    privateKitFrames = 0,
    frame = 0;
  for (const [i, block] of blocks.entries()) {
    const row = timeline[i];
    assert.equal(Number(row.frame_48000), frame);
    assert.equal(block.at, frame);
    let peak = 0;
    for (let j = 0; j < block.n; j++, frame++) {
      const left = samples.readFloatLE(start + frame * 8);
      const right = samples.readFloatLE(start + frame * 8 + 4);
      peak = Math.max(peak, Math.abs(left), Math.abs(right));
    }
    assert(
      Math.abs(peak - block.levels.master) < 1e-7 &&
        Math.abs(peak - Number(row.master_peak)) < 1e-7,
      "recording and export must agree",
    );
    assert(
      Math.abs(Number(row.sampler_peak_post) - (block.levels.sampler ?? 0)) <
        1e-7,
    );
    samplePeak = Math.max(samplePeak, Number(row.sampler_peak_post));
    if (selectors.has(row.change_id) && peak > 0) {
      assert.equal(row.beat_enabled, "true");
      assert.equal(row.beat_target, "1");
      assert.equal(row.beat_fx, selectors.get(row.change_id));
      tested.add(row.beat_fx);
    }
    if (
      +row.sampler_level === 0 &&
      +row.sampler_mask &&
      block.levels.phones > 0
    ) {
      assert.equal(peak, 0, "private sample reached the WAV");
      privateKitFrames += block.n;
    }
    if (frame <= play.at && block.levels.phones > 0) {
      assert.equal(peak, 0, "cue reached the WAV");
      mutedFrames += block.n;
    }
  }
  assert.deepEqual([...tested], names);
  assert(
    frame === r.duration_frames &&
      samplePeak > 0 &&
      mutedFrames > 0 &&
      privateKitFrames > 0,
  );
  assert.equal(r.worst_absolute_sample_difference, 0);
  assert(r.interior_effect_seeks > 0);
  return {
    masterPath: a.masterPath,
    inputPackets: packets.length,
    outputPackets: lights.size,
    effectsWithSignal: tested.size,
    masterFrames: frame,
    privateCueFrames: mutedFrames,
    privateKitFrames,
    interiorSeeks: r.interior_effect_seeks,
    replayedStereoFrames: r.stereo_frames_compared,
    worstSampleError: r.worst_absolute_sample_difference,
    hardwareVerified: false,
  };
}

export function checkControllerPair(role, trial) {
  const turns = trial.hardware.map((x) => x.packets);
  const button = (s, n) => [
    [s, n, 127],
    [s, n, 0],
  ];
  const control = (s, n, x) => [
    [s, n, x >> 7],
    [s, n + 32, x & 127],
  ];
  const home = button(0x90, 11),
    other = button(0x91, 11);
  assert.deepEqual(
    turns,
    role === "host"
      ? [home, control(0xb0, 15, 0), home]
      : [
          [...button(0x91, 84), ...control(0xb1, 15, 0)],
          other,
          [...control(0xb1, 19, 16383), ...control(0xb1, 15, 8192)],
          control(0xb1, 19, 0),
          control(0xb1, 19, 16383),
          other,
        ],
  );
}

if (import.meta.main) {
  const proof = controllerEvidence(path.resolve(process.argv[2]));
  console.log("PASS controller", JSON.stringify(proof));
}
