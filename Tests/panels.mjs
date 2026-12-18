// Recheck the stored data against the actual package, without launching a window.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { player } from "./player.mjs";
import { sampleOracle } from "./sampler.mjs";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const read = (...p) => JSON.parse(fs.readFileSync(path.join(...p), "utf8"));

export function panels(app, proof) {
  const exe = hash(fs.readFileSync(path.join(app, "Selecta.exe")));
  const checks = {};
  const open = (name) => {
    const folder = path.join(proof, name);
    const data = read(folder, "results.json");
    assert.equal(data.exe_sha256, exe);
    return [folder, data];
  };
  const [samples, cuts] = open("Sampler");
  assert.equal(
    cuts.clock_sha256,
    hash(fs.readFileSync(path.join(app, "SelectaClock.exe"))),
  );
  const masters = {};
  for (const who of ["one", "host", "friend"]) {
    const folder = path.join(samples, who);
    const trial = read(folder, "trial.json");
    const measured = sampleOracle(
      folder,
      path.join(app, "Crate"),
      who !== "one",
    );
    assert.deepEqual(measured, cuts.measured[who]);
    assert.equal(
      read(folder, "replayed.json").worst_absolute_sample_difference,
      0,
    );
    assert.equal(trial.late, 0);
    assert.deepEqual(trial.pad.cut, measured.cut);
    if (who !== "friend")
      assert.deepEqual(
        trial.zoom.map((z) => z.step),
        [64, 16, 4, 1],
      );
    if (who === "friend") assert(!trial.local.includes(measured.cut.source));
    if (who !== "one") {
      const start = read(folder, "take.json").room_frame;
      assert.equal(start, read(folder, "room.json").origin);
      assert.equal(trial.transfer, cuts.handoff);
      assert(
        measured.events[0] < cuts.handoff && cuts.handoff < measured.events[1],
      );
      masters[who] = {
        start,
        end: start + measured.frames,
        pcm: fs.readFileSync(path.join(folder, "master.wav")).subarray(68),
      };
    }
  }
  assert.deepEqual(cuts.measured.host.events, cuts.measured.friend.events);
  const { host, friend } = masters;
  const start = Math.max(host.start, friend.start),
    end = Math.min(host.end, friend.end);
  assert(end > start);
  const span = (track) =>
    track.pcm.subarray(8 * (start - track.start), 8 * (end - track.start));
  assert(span(host).equals(span(friend)));
  assert.deepEqual(cuts.common_master, {
    start,
    frames: end - start,
    sha256: hash(span(host)),
  });
  const restart = read(samples, "replay-only", "restart.json");
  assert(restart.readOnly);
  assert.deepEqual(restart.cut, cuts.measured.one.cut);
  assert.deepEqual(restart.cut, cuts.replay_after_reset);
  assert(!fs.existsSync(path.join(samples, "replay-only", "master.wav")));
  assert(
    fs
      .readFileSync(path.join(samples, "replay-only", "actions.csv"), "utf8")
      .includes(restart.cut.source),
  );
  checks.sampler_stereo_frames = end - start;
  const [vr, headset] = open("Headset");
  assert.equal(
    headset.openvr_sha256,
    hash(fs.readFileSync(path.join(app, "OpenVR", "openvr_api.dll"))),
  );
  assert.equal(headset.physical_headset, "unverified");
  assert.equal(headset.pose_count, 2);
  assert(
    headset.stall.audioFrames > 46000 &&
      headset.stall.draws > 8 &&
      headset.stall.ms >= 1100,
  );
  assert.equal(headset.reconstructed.worst_absolute_sample_difference, 0);
  const pcm = fs.readFileSync(path.join(vr, "master.wav")).subarray(68);
  assert.equal(headset.master_sha256, hash(pcm));
  assert.equal(headset.master_frames, pcm.length / 8);
  assert.deepEqual(headset.reconstructed, read(vr, "replayed.json"));
  checks.preview_stall = headset.stall;
  const [displays, monitor] = open("Displays");
  assert.deepEqual(monitor.failed, []);
  const matrix = read("Tests", "display-cases.json");
  const measures = read(displays, "measurements.json");
  const cases = new Map(matrix.map((c) => [c.join("-"), c]));
  cases.set("quad", [1920, 1080, 125, 125]);
  assert.equal(cases.size, matrix.length + 1);
  assert.equal(Object.keys(monitor.cases).length, cases.size);
  for (const [name, [w, h, dpi, text]] of cases) {
    const row = monitor.cases[name];
    const raw = name === "quad" ? measures.quad : measures.cases[name];
    assert.deepEqual(row.issues, []);
    assert.deepEqual(row.area, [w, h]);
    assert.equal(row.text, text);
    assert(
      Math.abs(raw.points.dpr - dpi / 100) < 0.003 &&
        Math.abs(raw.label.root - text / 10) < 0.02,
    );
    assert.equal(raw.buttons, 32);
    assert.equal(raw.rows.length, name === "quad" ? 4 : 2);
    assert.deepEqual(row.visibleRowPixels, raw.rows);
    assert(
      Math.min(...raw.rows) >= 12 &&
        row.dividerDelta >= 0 &&
        row.dividerDelta <= 5,
    );
    assert(!raw.view.error);
    for (const key of [
      raw.view.overflow,
      raw.view.obscured,
      raw.cuts,
      raw.clipped,
    ])
      assert.deepEqual(key, []);
    const bytes = fs.readFileSync(path.join(displays, name + ".png"));
    assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [w, h]);
    assert.equal(hash(bytes), row.png);
  }
  checks.display_captures = cases.size;
  const [controls, deck] = open("Decks");
  assert.deepEqual(deck.starts, [1, 1, 1, 0]);
  assert.deepEqual(deck.failed, {});
  assert.equal(deck.positions.starts, 0);
  assert(deck.positions.cue < deck.positions.drop);
  assert(
    Math.abs(deck.positions.nudgeFrames - (0.04 * 60 * 48000) / 174) < 1e-4,
  );
  assert.equal(deck.sync.starts, 0);
  assert.deepEqual(deck.liveSwitch, [2, 0]);
  assert.equal(deck.sync.chosen, 2);
  assert.equal(deck.sync.switched, 0);
  assert.equal(deck.sync.leaderBpm, deck.sync.bpmAfter);
  assert(
    deck.sources.length === 3 && deck.sources.every((s) => s.includes("BPM")),
  );
  assert(deck.hint.includes("Go to drop"));
  for (const name of [
    "empty",
    "source",
    "time",
    "hint",
    "pads",
    "small-pads",
    "small-time",
    "large-time",
    "large-pads",
    "expanded",
    "no-bank",
  ]) {
    const bytes = fs.readFileSync(path.join(controls, name + ".png"));
    assert.equal(hash(bytes), deck.images[name]);
    if (["empty", "source", "hint"].includes(name)) continue;
    const raw = deck.cases[name];
    assert(!raw.view.error);
    for (const key of [
      raw.view.overflow,
      raw.view.obscured,
      raw.cuts,
      raw.clipped,
    ])
      assert.deepEqual(key, []);
  }
  checks.deck_control_layouts = Object.keys(deck.cases).length;
  checks.player = player(app, proof);
  return checks;
}
