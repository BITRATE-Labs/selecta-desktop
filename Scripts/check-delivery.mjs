// Offline cross-check for the evidence folder, independent of a developer profile.
// Run from the repository root after Scripts/evidence.mjs has staged the results.
import assert from "node:assert/strict";
import { compareMasters } from "../Tests/aligned-masters.mjs";
import { partsReel } from "../Tests/parts-reel.mjs";
import { checkReels } from "../Tests/effect-reels.mjs";
import {
  controllerEvidence,
  checkControllerPair,
} from "../Tests/controller.mjs";
import { plusEvidence } from "../Tests/controller-plus.mjs";
import { checkPacing, checkPress } from "../Tests/controller-timing.mjs";
import { roomEvidence } from "../Tests/controller-room.mjs";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const out = path.resolve(process.argv[2] ?? "outputs/v0.4"),
  app = path.join(out, "Selecta"),
  evidence = path.join(out, "Evidence");
const bytes = (p) => fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "");
const read = (p) => JSON.parse(bytes(p));
const report = (...parts) => read(path.join(evidence, ...parts));
const digest = async (f) => {
  const h = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(f, { highWaterMark: 4194304 }))
    h.update(chunk);
  return h.digest("hex");
};
const hash = async (f) => digest(path.join(out, f));
const zip = await hash("Selecta-win-x64.zip");
assert.equal(
  zip,
  bytes(path.join(out, "Selecta-win-x64.sha256")).split(/\s+/)[0].toLowerCase(),
);
const archive = report("Checks", "archive.json");
assert.equal(archive.sha256.toLowerCase(), zip);
assert.equal(
  archive.zipBytes,
  fs.statSync(path.join(out, "Selecta-win-x64.zip")).size,
);
assert.equal(archive.extraProfiles, 0);
assert.equal(archive.matchedEntries, 23);
assert.equal(archive.manifest, 22);
const exe = await hash("Selecta/Selecta.exe");
const fileList = bytes(path.join(app, "SHA256SUMS.txt")).trim().split(/\r?\n/);
assert.equal(fileList.length, 22);
for (const f of fileList) {
  const [h, name] = f.split("  ");
  assert.match(name, /^[A-Za-z0-9 ._/-]+$/);
  assert(!name.includes("..") && !name.startsWith("/"));
  assert.equal(await digest(path.join(app, name)), h.toLowerCase(), name);
}
const kit = await hash("FLX10-checks.zip");
assert.equal(
  kit,
  bytes(path.join(out, "FLX10-checks.sha256")).split(/\s+/)[0].toLowerCase(),
);
const equipment = bytes(path.join(out, "Equipment", "SHA256SUMS.txt"))
  .trim()
  .split(/\r?\n/);
assert.equal(equipment.length, 10);
const equipmentNames = new Set();
for (const line of equipment) {
  const [h, file] = line.split("  ");
  assert.match(file, /^[A-Za-z0-9 ._/-]+$/);
  assert(!file.includes("..") && !equipmentNames.has(file));
  equipmentNames.add(file);
  assert.equal(await hash("Equipment/" + file), h.toLowerCase(), file);
}
const padReader = report("Checks", "pad-log.json");
assert(
  padReader.simulated && padReader.unchanged && padReader.truncated_rejected,
);
assert.deepEqual(
  [
    padReader.clean,
    padReader.checked,
    padReader.single_grid,
    padReader.detected.length,
  ],
  [128, 128, 8, 15],
);
const meter = report("Checks", "meter.json");
assert(meter.simulated && meter.physical === null && meter.rejectsOverwrite);
assert.equal(meter.executable, await hash("Equipment/SelectaMeasure.exe"));
assert.equal(meter.tone, await hash("Equipment/Probe/Cue test.wav"));
assert.deepEqual(
  meter.tested.map((row) => [row.rate, row.status ?? "truncated"]),
  [
    [48000, 0],
    [44100, 0],
    [96000, 0],
    [48000, 2],
    [48000, 2],
    [48000, "truncated"],
  ],
);
assert(
  meter.tested.at(-1).truncatedRejected &&
    meter.tested.slice(0, 5).every((row) => row.inputIntact),
);
assert.deepEqual(
  Object.keys(meter.tested[4].issues).map(Number),
  [3, 9, 19, 22, 42, 81, 95],
);
const crate = read(path.join(app, "Crate", "crate.json"));
assert.equal(new Set(crate.map((c) => c.id)).size, 4);
for (const c of crate) {
  assert.equal(c.marks.bpm, 174);
  assert.equal(await digest(path.join(app, "Crate", c.path)), c.id);
}
for (const file of [
  "take.json",
  "levels.jsonl",
  "moves.jsonl",
  "display.jsonl",
  "master.wav",
  "timeline.csv",
  "timeline.entries.csv",
  "timeline.actions.csv",
]) {
  assert.equal(
    await digest(path.join(app, "Example", file)),
    await digest(path.join(evidence, "DoubleFriend", "Friend", file)),
    file,
  );
}
const exact = [
  [2118621, 2648276],
  [2913103, 3177931],
];
const timeline = report("Screen", "timeline-match.json");
assert.deepEqual(timeline.entries, exact);
assert.equal(timeline.heard, 794483);
assert.equal(timeline.played, 2118621);
assert.equal(timeline.measured_rows, 6625);
assert(timeline.worst_rounding < 2e-7);
const stage = report("Screen", "comparison.json");
assert(
  stage.stalled_video_frames > 2 &&
    stage.latency_ms > 600 &&
    Math.abs(stage.frame_difference_ms) < 200,
);
for (const mode of ["fresh", "resume"])
  assert(report("Screen", mode + ".json").ok);
const rapid = report("Screen", "fresh.json").quickLoads;
assert.equal(rapid.last, rapid.previous + 2);
assert.equal(rapid.selected, crate[0].id);
const probe = report("Screen", "paused-wasapi.json");
assert(probe.running && !probe.separate && !probe.playing.some(Boolean));
const rehearsal = (folder) =>
  bytes(path.join(evidence, folder, "harness.sha256"))
    .trim()
    .toLowerCase();
const currentHarness = rehearsal("Repeat");
assert.match(currentHarness, /^[a-f0-9]{64}$/);
const captures = [];
for (const kind of [
  "DoubleSolo",
  "DoubleFriend",
  "Solo20",
  "Host20",
  "Friend20",
]) {
  assert.equal(rehearsal(kind), currentHarness);
  const summary = report(kind, "captures.json");
  const compact = kind.startsWith("Double");
  assert.equal(summary.results.length, summary.reference === "Solo" ? 1 : 2);
  if (!compact)
    assert.equal(
      new Set(summary.results.map((d) => d.pid)).size,
      summary.results.length,
    );
  for (const item of summary.results) {
    const where = path.join(evidence, kind, item.role);
    const proof = read(path.join(where, "verified.json"));
    const replay = read(path.join(where, "replayed.json"));
    const run = read(path.join(where, "run.json"));
    assert.equal(proof.frames, compact ? 3177931 : 57600000);
    assert.equal(proof.frames, replay.duration_frames);
    assert.equal(item.masterSHA256, summary.results[0].masterSHA256);
    assert.equal(item.teeSHA256, summary.results[0].teeSHA256);
    assert.equal(proof.reference, summary.reference.toLowerCase());
    assert.equal(run.late, 0);
    assert.equal(run.clock_multiplier, 1);
    assert.equal(proof.B_first_headphone_samples.length, compact ? 1 : 12);
    assert.equal(proof.B_passages.length, compact ? 2 : 24);
    assert.equal(
      proof.B_master_seconds,
      compact ? 794483 / 48000 : 9533793 / 48000,
    );
    if (compact) assert.deepEqual(proof.B_passages, exact);
    assert.equal(replay.worst_absolute_sample_difference, 0);
    assert.deepEqual(
      replay.entry_jumps_ABCD,
      compact ? [1, 2, 0, 0] : [12, 24, 0, 0],
    );
    if (item.masterIncluded) {
      assert.equal(
        await digest(path.join(where, "master.wav")),
        item.masterSHA256,
      );
      assert.equal(read(path.join(where, "take.json")).version, 2);
    }
    if (item.rawIncluded)
      assert.equal(
        await digest(path.join(evidence, kind, item.role + ".f32")),
        item.teeSHA256,
      );
  }
  captures.push([kind, summary.reference, summary.results[0].masterSHA256]);
}
assert.equal(new Set(captures.slice(2).map((c) => c[2])).size, 1);
for (const actor of ["Solo", "Host", "Friend"]) {
  const v = report("Four", actor, "four-check.json");
  assert(
    v.simultaneous_frames >= 24000 &&
      v.worst_sample < 2e-6 &&
      v.worst_level < 2e-6,
  );
  const player = report("Four", actor, "replayed.json");
  assert.equal(player.worst_absolute_sample_difference, 0);
  assert.deepEqual(
    player.entry_jumps_ABCD,
    actor === "Solo" ? [1, 1, 2, 1] : [1, 1, 1, 1],
  );
  if (actor !== "Solo") {
    const r = report("Four", actor, "trial.json");
    assert.deepEqual(r.before, ["host", "friend", "host", "friend"]);
    assert.deepEqual(r.after, ["host", "friend", "host", "host"]);
    assert.deepEqual(r.starts, [1, 1, 1, 1]);
  }
}
const view = report("Design", "four.json"),
  restart = report("Design", "restored.json"),
  small = report("Design", "small.json");
assert(view.ok && restart.ok && small.ok);
assert.deepEqual(view.independent, restart.restored);
const marks = report("Design", "moments.json");
assert.equal(marks.length, 2);
assert(
  marks[1].at > marks[0].at &&
    marks.every((m) => m.favorite && m.note.length > 10),
);
assert.deepEqual(
  marks.map((m) => m.at),
  restart.moments,
);
assert.equal(view.focus.deck, "3");
const banks = report("Design", "instruments.json"),
  xml = report("Design", "importxml.json"),
  linked = report("Design", "relink.json");
assert(banks.ok && xml.ok && linked.ok);
const fx = report("Design", "fx.json");
assert(fx.ok && fx.rows.length === 4 && fx.rows.every((d) => d.length === 5));
assert(fx.privateCue.phones > 0 && fx.privateCue.master === 0);
assert.deepEqual(
  fx.stages.map((s) => s.fx),
  ["off", "filter", "space", "dub_echo", "crush", "pitch", "noise"],
);
assert.equal(fx.labels.SharedKnobs[1], 2);
assert.deepEqual(fx.labels.QuietKnobs, [0, 0]);
assert.deepEqual(fx.labels.FullKnobs, [20, 0]);
const listening = checkReels(
  path.join(app, "Crate"),
  path.join(evidence, "Color"),
);
for (const actor of ["Solo", "Host", "Friend"]) {
  const replay = report("Color", actor, "replayed.json");
  assert(
    replay.interior_effect_seeks >= 2 &&
      replay.worst_absolute_sample_difference < 1e-6,
  );
  assert(
    fs.statSync(path.join(evidence, "Color", actor, "readers.jsonl")).size > 0,
  );
}
assert.deepEqual(banks.beats, [1, 2, 3, 4, 1]);
assert.deepEqual(
  banks.distances.map(Math.round),
  [-1, 1, -4, 4, -16, 16, -64, 64],
);
assert.equal(banks.bands.length, 4);
assert(banks.bands.every((row) => row.every((n) => n > 5)));
assert.equal(banks.assignment[0], -8);
assert.equal(xml.plays, "43");
assert.equal(linked.plays, "52");
assert.deepEqual(xml.metadata, {
  artist: "Frost & Light",
  key: "Dm",
  cue: 72000,
});
assert.deepEqual(linked.metadata, {
  artist: "Frost & Light ensemble",
  key: "Am",
  cue: 72000,
});
assert.deepEqual(linked.overlay.pinned, ["cue"]);
assert.equal(xml.overlay.cues[0].key, linked.overlay.cues[0].key);
assert.deepEqual(linked.overlay.hidden, ["hot-1"]);
assert(linked.cues.some((c) => c.name === "New point"));
const clock = report("Desktop20", "Shared", "action-clock.json");
assert.equal(clock.max_offset_ms, 0);
const aligned = compareMasters(path.join(evidence, "Desktop20", "Shared"));
assert.deepEqual(aligned, report("Desktop20", "Shared", "aligned.json"));
assert.equal(aligned.host.first, clock.host_start);
assert.equal(aligned.friend.first, clock.friend_start);
assert.equal(aligned.differingFrames, 0);
assert.equal(
  clock.host_late + clock.friend_late + clock.host_missed + clock.friend_missed,
  0,
);
for (const box of [view.loaded, view.opening, view.reset, small.compact])
  assert.equal(
    box.overflow.length + box.obscured.length + Math.abs(box.fillOffset),
    0,
  );
const a = report("WindowsPair", "host.json"),
  b = report("WindowsPair", "friend.json");
assert.notEqual(a.sameTitle, b.sameTitle);
assert.deepEqual(a.edits, b.edits);
assert.deepEqual(a.edits, [crate[0].id, crate[3].id]);
assert(b.blocked && b.readyButton);
for (const d of [a, b]) {
  assert(d.ok && !d.missed && d.reconnects >= 1 && d.judge === "friend");
  assert.deepEqual(d.starts, [1, 1]);
  assert(d.after.every((x, i) => x > d.before[i]));
  assert(
    d.faultFramesFromFirstObservedPlay.restored >
      d.faultFramesFromFirstObservedPlay.offline,
  );
}
const parts = partsReel(path.join(evidence, "Parts"), path.join(app, "Crate"));
assert.deepEqual(parts, report("Parts", "verified.json"));
const controller = controllerEvidence(path.join(evidence, "Controller"));
const official = report("Controller", "e1-audit.json");
assert.equal(official.deviceTested, false);
assert.equal(
  official.sha256,
  "c6fbe89c909bdabed911d315a35fc6c00c5af45ec4dd66ef20f49e86e90ac26c",
);
assert.equal(
  bytes(path.join(evidence, "Controller", "executable.sha256"))
    .trim()
    .toLowerCase(),
  exe,
);
const softwareTiming = ["-initial", ""].map((suffix) => ({
  trial: suffix ? "initial" : "repeat",
  presses: checkPress(
    report("Controller", "software-press" + suffix + ".json"),
  ),
  pacing: checkPacing(report("Parts", "paced" + suffix + ".json")),
}));
for (const [dir, total] of [
  ["inputs", 1611],
  ["outputs", 1423],
]) {
  assert.equal(official[dir].listed, total);
  assert.equal(official[dir].observed, total);
  assert.equal(official[dir].listedPads, 1024);
  assert.deepEqual(official[dir].unavailable, []);
  assert.deepEqual(official[dir].outsideTable, []);
}
for (const [action, total] of Object.entries({
  drums: 4,
  vocal: 4,
  inst: 4,
  splitdrums: 4,
  splitinst: 4,
  splitvocal: 4,
  parteq: 4,
  dual: 2,
  repeatleft: 4,
  repeatright: 4,
  input: 12,
  mic: 3,
  booth: 2,
  faderplay: 4,
})) {
  assert.equal(official.inputs.actionCounts[action], total, action);
}
const controllerPlus = plusEvidence(
  path.join(evidence, "ControllerPlus"),
  path.join(app, "Crate"),
);
assert.deepEqual(controllerPlus, report("ControllerPlus", "verified.json"));
const controllerRoom = roomEvidence(path.join(evidence, "ControllerRoom"), app);
assert.deepEqual(controllerRoom, report("ControllerRoom", "verified.json"));
assert.deepEqual(listening, report("Color", "verified.json"));
assert.match(
  bytes(path.join(evidence, "Controller", "jumps.log")),
  /160 changes and no starts/,
);
assert.deepEqual(controller, report("Controller", "verified.json"));
const live = [];
for (const test of ["LiveWindows", "BeatWindows", "ControllerWindows"])
  for (const judge of ["host", "friend"])
    for (const role of ["host", "friend"]) {
      const location = [test, judge + "-reference", role];
      const gestures = report(test, judge + "-reference", "gesture-clock.json");
      assert.equal(gestures.misses.length + gestures.offsets.length, 0);
      assert.equal(
        gestures.target,
        test === "BeatWindows" ? "exact sample" : "nearest beat",
      );
      assert.equal(gestures.buttons[role].applied.length, 9);
      for (const action of gestures.buttons[role].applied) {
        assert(Math.abs(action.offset_beats) < 0.5);
        if (test === "BeatWindows") assert.equal(action.offset_ms, 0);
      }
      const take = report(...location, "live.json");
      const trial = report(...location, "trial.json");
      if (test === "ControllerWindows") checkControllerPair(role, trial);
      assert(trial.ok && !trial.missed && !trial.late);
      assert.equal(take.role, role);
      assert.equal(take.judge, judge);
      assert.equal(take.bEntries.length, 2);
      assert(take.bEntries[0][1] < take.bEntries[1][0]);
      assert.equal(take.firstBBlock.b, 0);
      assert.equal(take.firstBBlock.phones > 0, role === "friend");
      assert.equal(
        report(...location, "replayed.json").worst_absolute_sample_difference,
        0,
      );
      if (test === "BeatWindows") {
        assert.equal(take.bMasterSeconds, 794483 / 48000);
        assert.equal(trial.late, 0);
      }
      live.push({
        mode: test === "ControllerWindows" ? "FLX10 packets" : take.timing,
        judge,
        role,
        seconds: take.bMasterSeconds,
        dropMs: take.dropDifferenceMs,
        bassMs: take.bassChangeDifferenceMs,
        worstAbsoluteMs: gestures.worst_absolute_ms,
        late: trial.late,
      });
    }
const long = [];
for (const name of ["Solo", "Shared"]) {
  const run = report("Desktop20", name, "desktop.json");
  assert.equal(run.exe_sha256, exe);
  assert(run.elapsed_s >= 1200);
  for (const actor of run.actors) {
    const folder = ["Desktop20", name, actor];
    const mix = report(...folder, "rotation.json"),
      player = report(...folder, "replayed.json");
    assert.deepEqual(mix.starts, [6, 6, 6, 6]);
    assert.deepEqual(mix.entries, [6, 12, 6, 12]);
    assert.equal(mix.attacks.length, 24);
    for (const [n, hit] of mix.attacks.entries()) {
      const side = n % 4;
      const track = crate[(side + Math.floor(n / 4)) % 4];
      assert.equal(hit.side, side);
      assert.equal(hit.edit, track.id);
      assert.equal(hit.cue, track.marks.cue);
      assert.equal(hit.channelPeak > 0, side % 2 === 0);
      assert.equal(hit.phonesPeak > 0, side % 2 === 1 && actor !== "host");
    }
    assert.deepEqual(mix.loadCounts, [5, 5, 5, 5]);
    assert.deepEqual(mix.entries, player.entry_jumps_ABCD);
    assert.equal(player.worst_absolute_sample_difference, 0);
    assert.equal(player.duration_frames, mix.frames);
    assert.equal(mix.overlaps, 11);
    assert(mix.worstSample < 2e-6 && mix.worstLevel < 2e-6);
    assert.equal(
      await digest(path.join(evidence, ...folder, "master.wav")),
      mix.masterSHA256,
    );
    long.push({
      actor,
      frames: mix.frames,
      seconds: mix.seconds,
      overlaps: mix.overlaps,
      displayed: mix.displayed,
      worstSample: mix.worstSample,
      worstLevel: mix.worstLevel,
    });
  }
}
const clicks = report("Controls", "release.json");
assert.equal(clicks.milliseconds.length, 100);
assert.equal(clicks.peakMaster, 0);
assert.equal(clicks.virtualPointer.upper.length, 100);
assert.equal(
  clicks.virtualPointer.upper.filter((ms) => ms <= 20).length,
  clicks.virtualPointer.under20,
);
const localTool = report("LocalTool", "checks.json");
assert.equal(localTool.tool_sha256, await hash("Selecta/SelectaTool.exe"));
assert(
  localTool.passed && localTool.noMedia && localTool.rejectedStaleAndLinked,
);
assert(localTool.calls >= 40);
const scale = report("LocalTool", "large-playlist.json");
assert.equal(scale.tool_sha256, localTool.tool_sha256);
assert(scale.generated_metadata_only && scale.note_and_favorite_unchanged);
assert.equal(scale.edits, 4096);
assert.equal(scale.distinct_titles, 2048);
assert.deepEqual([scale.candidates, scale.exact_title, scale.by_id], [9, 2, 1]);
assert(scale.preview_bytes > 250000 && scale.order_verified);
assert.equal(scale.successful_concurrent_writes, 1);
assert(scale.delayed_retry_rejected && scale.invalid_edit_rejected);
assert.deepEqual(localTool.noteHistory.moments, marks);
assert.deepEqual(localTool.delayed, { rendered: 1, displayed: 0 });
const query = report("LocalTool", "overlaps.json");
assert.deepEqual(
  query.doubles.map((m) => [m.start, m.end]),
  exact,
);
assert.deepEqual(
  query.doubles.map((m) => m.ids),
  [0, 1].map(() => crate.slice(0, 2).map((t) => t.id)),
);
assert.deepEqual(
  query.doubles.map((m) =>
    m.sections[0].sources.map((s) => [s.from.bar, s.from.beat]),
  ),
  [
    [
      [33, 1],
      [33, 1],
    ],
    [
      [45, 1],
      [45, 1],
    ],
  ],
);
const repeat = report("Repeat", "comparison.json");
assert.deepEqual(
  repeat.results.map((r) => r.role),
  ["Host", "Friend"],
);
for (const rec of repeat.results) {
  assert(rec.all_after_preparation_identical && rec.master_difference === 0);
  assert.equal(
    rec.capture,
    await digest(path.join(evidence, "DoubleFriend", rec.role + ".f32")),
  );
  for (const [file, h] of Object.entries(rec.exact)) {
    assert(!file.includes("/") && !file.includes("\\") && !file.includes(".."));
    assert.equal(
      h,
      await digest(path.join(evidence, "DoubleFriend", rec.role, file)),
    );
  }
  const events = (kind) =>
    bytes(path.join(evidence, kind, rec.role, "moves.jsonl"))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
  const again = events("Repeat"),
    original = events("DoubleFriend");
  assert.deepEqual(again[0], original[0]);
  assert.deepEqual(again[4].board, original[4].board);
  assert.deepEqual(again.slice(5), original.slice(5));
  for (const side of [0, 1]) {
    const ready = (all) =>
      all
        .slice(1, 5)
        .filter((e) => e.change.side === side)
        .map((e) => [e.at, e.who, e.change]);
    assert.deepEqual(ready(again), ready(original));
  }
}
const observed = report("LocalTool", "shared-positions.json");
assert(observed.ok && observed.tool_sha256 === localTool.tool_sha256);
assert.equal(observed.plays, 24);
assert.deepEqual(observed.deckEntries, [6, 12, 6, 12]);
const historyQuery = report("LocalTool", "shared-query.json");
assert.equal(historyQuery.doubles.length, observed.pairIntervals);
assert.equal(historyQuery.entries.length, 36);
assert.equal(historyQuery.info.frames, observed.frames);
assert.equal(historyQuery.review.favorite, observed.reviewAt);
assert.equal(observed.sourcePositions, observed.pairIntervals * 2);
assert.equal(observed.pairIntervals, 68);
const pairsCSV = bytes(path.join(evidence, "LocalTool", "overlaps.csv"))
  .trim()
  .split(/\r?\n/);
assert.equal(pairsCSV.length, observed.pairIntervals + 1);
assert.equal(pairsCSV.filter((line) => line.includes('"true"')).length, 1);
for (const [i, d] of historyQuery.doubles.entries()) {
  const cells = pairsCSV[i + 1].slice(1, -1).split('","');
  assert.equal(+cells[0], d.start);
  assert.equal(+cells[1], d.end);
  for (const [k, slot] of [6, 13].entries()) {
    const from = d.sections[0].sources[k].from;
    assert.equal(+cells[slot], d.decks[k]);
    assert.equal(cells[slot + 1], d.ids[k]);
    assert.equal(+cells[slot + 3], from.frame);
    assert.equal(+cells[slot + 4], from.bar);
    assert.equal(+cells[slot + 5], from.beat);
  }
}
assert.equal(report("Desktop20", "Shared", "action-clock.json").actions, 191);
const plot = fs.readFileSync(path.join(evidence, "LocalTool", "set-map.png"));
assert.equal(plot.readUInt32BE(16), 1440);
assert.equal(plot.readUInt32BE(20), 940);
assert.equal(report("Ordinary", "Shared.json").expected, observed.reviewAt);
const ordinary = [];
for (const [kind, location, count, total] of [
  ["Example", ["DoubleFriend", "Friend"], 2, 3],
  ["Solo", ["Desktop20", "Solo", "solo"], 12, 36],
  ["Shared", ["Desktop20", "Shared", "friend"], 12, 36],
  ["Practice", ["Desktop20", "Shared", "friend"], 12, 36],
]) {
  const result = report("Ordinary", kind + ".json");
  assert(result.external_ui && result.saved && result.restored);
  assert.equal(result.exe_sha256, exe);
  assert.equal(result.case, kind);
  if (kind === "Example" || kind === "Shared") {
    const second = report("Ordinary", kind + "-repeat.json");
    assert(second.saved && second.restored && second.external_ui);
    assert.notEqual(second.retry, result.retry);
    for (const field of [
      "case",
      "exe_sha256",
      "frames",
      "expected",
      "entries_B",
      "exported",
      "retry_cues",
      "preserved",
    ]) {
      assert.deepEqual(second[field], result[field]);
    }
  }
  if (kind === "Example") {
    assert(result.refused_live_edit && result.playlist_opened);
    assert.deepEqual(result.playlist_order, [
      "Glass Orchard · Selecta Lab",
      "Daybreak Wire · Selecta Lab",
    ]);
    assert.equal(result.cli_sha256, localTool.tool_sha256);
    assert.deepEqual(
      result.playlist.ids,
      crate.slice(0, 2).map((t) => t.id),
    );
  }
  if (kind === "Practice") {
    const published = read(path.join(out, "Practice", "sets.json"));
    assert.equal(published.exe_sha256, exe);
    assert.equal(published.favorite, observed.reviewAt);
    assert.equal(result.expected, observed.reviewAt);
    assert.equal(result.listed, 4);
    const partTake = published.runs.Parts;
    const paired = bytes(
      path.join(evidence, "ControllerRoom", "friend", "moves.jsonl"),
    )
      .trim()
      .split(/\r?\n/)
      .map((s) => JSON.parse(s));
    const transitions = paired.filter(
      (e) =>
        e.change.op === "split" ||
        (e.change.op === "fader" &&
          e.change.side === 3 &&
          e.change.value === 1) ||
        e.change.op === "beat_jump",
    );
    assert.equal(transitions.length, 3);
    const [split, join, jump] = transitions;
    assert.deepEqual(
      [split.board.decks[1].parts, split.board.decks[3].parts],
      [6, 1],
    );
    assert.deepEqual(
      [split.board.decks[1].fader, split.board.decks[3].fader],
      [0, 0],
    );
    assert.deepEqual(
      [join.board.decks[1].fader, join.board.decks[3].fader],
      [1, 1],
    );
    assert(
      jump.change.partner && jump.change.value === 4 && jump.change.side === 1,
    );
    assert.deepEqual(
      partTake.notes.map((m) => m.at),
      transitions.map((e) => e.at),
    );
    assert.deepEqual(
      result.partTargets,
      transitions.map((e) => e.at),
    );
    assert.equal(
      partTake.frames,
      report("ControllerRoom", "friend", "take.json").frames,
    );
    assert.equal(
      partTake.take,
      report("ControllerRoom", "friend", "duet-flx10-parts-friend.json").take,
    );
    for (const file of [
      "master.wav",
      "moves.jsonl",
      "levels.jsonl",
      "display.jsonl",
      "take.json",
    ]) {
      assert.equal(
        partTake.hashes[file],
        await digest(path.join(evidence, "ControllerRoom", "friend", file)),
      );
      assert.equal(
        partTake.hashes[file],
        await hash("Practice/Selecta/Data/Takes/" + partTake.take + "/" + file),
      );
    }
    assert(result.playlist_opened);
    assert.deepEqual(result.playlist_order, [
      "Daybreak Wire · Selecta Lab",
      "Thread the Rain · Selecta Lab",
    ]);
    const pair = historyQuery.doubles.find(
      (d) => d.start === observed.reviewAt,
    );
    assert.deepEqual(published.playlist.ids, pair.ids);
    assert.deepEqual(published.moments, result.notes);
    assert.equal(result.notes.length, 3);
    assert.equal(result.notes[0].at, pair.start);
    assert.equal(result.notes[2].at, pair.end);
    assert.deepEqual(
      result.notes.map((m) => m.favorite),
      [true, false, false],
    );
    for (const [i, count] of [2, 4, 3].entries()) {
      const at = result.notes[i].at;
      const heard = historyQuery.entries.filter(
        (d) => d.start <= at && at < d.end,
      );
      assert.equal(heard.length, count);
    }
    for (const [name, actor] of [
      ["Solo", "solo"],
      ["Shared", "friend"],
    ]) {
      const set = published.runs[name];
      const dir = path.join(evidence, "Desktop20", name, actor);
      assert.equal(set.frames, read(path.join(dir, "take.json")).frames);
      for (const file of [
        "master.wav",
        "moves.jsonl",
        "levels.jsonl",
        "display.jsonl",
        "take.json",
      ]) {
        assert.equal(set.hashes[file], await digest(path.join(dir, file)));
      }
    }
  }
  assert.equal(result.entries_B, count);
  assert.equal(result.exported, total);
  assert.equal(result.launches.length, 2);
  assert(
    result.launches.every(
      (launch) => Math.abs(launch.readback - result.expected) <= 3,
    ),
  );
  assert(result.retry_frames > 0);
  assert.equal(result.retry_cues.length, 4);
  const source = path.join(evidence, ...location);
  assert.equal(result.frames, read(path.join(source, "take.json")).frames);
  const last = bytes(path.join(source, "moves.jsonl"))
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line))
    .filter((e) => e.at <= result.expected)
    .at(-1);
  assert.deepEqual(
    result.retry_cues,
    last.board.decks.map((d) => ({ id: d.id, position: d.marks.cue })),
  );
  for (const name of [
    "take.json",
    "moves.jsonl",
    "display.jsonl",
    "levels.jsonl",
    "master.wav",
  ]) {
    assert.equal(
      await digest(path.join(source, name)),
      result.preserved[name].toLowerCase(),
    );
  }
  ordinary.push({
    kind,
    bookmark: result.expected,
    partTargets: result.partTargets,
    entries: total,
    retry: result.retry,
  });
}
const checks = ["initial", "loaded-check", "warm", "warm-repeat"].map((run) => {
  const trace = bytes(path.join(evidence, "Checks", run + ".log"));
  const suites = [
    ...trace.matchAll(
      /test result: ok\. (\d+) passed; 0 failed; (\d+) ignored/g,
    ),
  ];
  const passed = suites.reduce((sum, m) => sum + Number(m[1]), 0);
  const separatelyTimed = suites.reduce((sum, m) => sum + Number(m[2]), 0);
  const seconds = Number(
    trace.match(
      /Formatting, TypeScript, lint and audio checks passed in ([.\d]+)s/,
    )?.[1],
  );
  assert(seconds > 0 && passed >= 74 && separatelyTimed === 2);
  assert(
    trace.includes("Injected cue leak rejected") &&
      trace.includes("160 changes and no starts"),
  );
  for (const name of [
    "cargo fmt",
    "cargo clippy",
    "cargo test",
    "typescript",
    "eslint",
    "prettier",
  ])
    assert(trace.includes(name + " finished in "));
  return { run, passed, separatelyTimed, seconds, contaminationDetected: true };
});
const summary = {
  checks,
  softwareTiming,
  equipment: {
    kit,
    files: equipment.length,
    pads: padReader.clean,
    deliberateFaults: padReader.detected.length,
    recordingTrials: meter.tested.length,
    physical: meter.physical,
  },
  controller,
  controllerPlus,
  controllerRoom,
  parts,
  bindings: {
    source: official.document,
    inputs: [official.inputs.observed, official.inputs.listed],
    outputs: [official.outputs.observed, official.outputs.listed],
    perDirectionPadAddresses: official.inputs.listedPads,
    addressesMissing:
      official.inputs.unavailable.length + official.outputs.unavailable.length,
    hardwareConfirmed: official.deviceTested,
  },
  listening,
  localCommands: localTool.calls,
  playlistScaleChecks: scale.calls,
  largestPlaylist: scale.edits,
  archiveMembers: archive.matchedEntries,
  currentHarness,
  bundledScoreHarness: rehearsal("DoubleFriend"),
  aligned,
  longPairs: observed.pairIntervals,
  notes: marks.length,
  rapid,
  ordinary,
  exe,
  zip,
  checksums: fileList.length,
  captures,
  live,
  long,
  virtualCue: {
    within20: clicks.virtualPointer.under20,
    worstBound: clicks.virtualPointer.worstUpper,
    includingSetup: clicks.within20,
    worstIncludingSetup: clicks.worst,
  },
};
console.log(JSON.stringify(summary, null, 2));
