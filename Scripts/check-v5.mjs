// Verify the delivered rehearsal evidence offline. No live devices or local media.
import { buildRoot } from "./release-path.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { controllerEvidence } from "../Tests/controller.mjs";
import { plusEvidence } from "../Tests/controller-plus.mjs";
import { roomEvidence } from "../Tests/controller-room.mjs";
import { checkPacing, checkPress } from "../Tests/controller-timing.mjs";

import { panels } from "../Tests/panels.mjs";

const out = path.resolve(buildRoot);
const app = path.join(out, "Selecta");
const proof = path.join(out, "Evidence");
const read = (file) => fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
const json = (file) => JSON.parse(read(file));
const report = (...names) => json(path.join(proof, ...names));
const equal = assert.deepEqual;
async function hash(file) {
  const sha = createHash("sha256");
  for await (const b of fs.createReadStream(file, {
    highWaterMark: 4 * 1024 * 1024,
  }))
    sha.update(b);
  return sha.digest("hex");
}

const rooms = JSON.parse(
  execFileSync(process.execPath, ["Tests/room.mjs"], {
    encoding: "utf8",
    windowsHide: true,
  }),
);
const exe = await hash(path.join(app, "Selecta.exe"));
const cli = await hash(path.join(app, "SelectaTool.exe"));
const setup = report("Checks", "setup.json");
const setupName = "Selecta-" + setup.version + "-x64-Setup.exe";
equal(setup.exe, exe);
equal(setup.version, json("package.json").version);
equal(setup.files[setupName], await hash(path.join(out, setupName)));
equal(
  read(path.join(out, setupName + ".sha256"))
    .trim()
    .toLowerCase(),
  (setup.files[setupName] + "  " + setupName).toLowerCase(),
);
assert(
  setup.busy_refused &&
    setup.profile_kept &&
    setup.shortcut &&
    setup.duplicate_refused &&
    setup.downgrade_refused &&
    setup.prior_kept &&
    setup.unrelated_file_kept,
);
const payload = report("Checks", "payload.json");
equal(payload.version, setup.version);
equal(payload.installer, setup.files[setupName]);
equal(payload.archive, await hash(path.join(out, "Selecta-win-x64.zip")));
equal(payload.app, exe);
equal(payload.matched, 58);
const upgrade = report("Checks", "upgrade.json");
equal(upgrade.exe, exe);
assert.match(upgrade.before, /^[0-9a-f]{64}$/);
assert.notEqual(upgrade.before, exe);
assert(upgrade.recordings >= 2 && upgrade.replayFiles >= 4);
equal(upgrade.startFrame, 6000);
assert(upgrade.entries.length === 2 && upgrade.entries[0] < upgrade.entries[1]);
assert(upgrade.layout.lockedAfterRestart);
equal(upgrade.collection.verified, ["playlist", "changed XML", "local cues"]);
for (const saved of [upgrade.flx10, upgrade.plus]) {
  assert(saved.originalFilesUnchanged >= 4);
  assert(saved.verified.includes("reviewLocked"));
}
assert(upgrade.flx10.verified.includes("nativeRestored"));
assert(upgrade.plus.verified.includes("faderRemembered"));
assert(upgrade.plus.verified.includes("audioDisarmed"));
// The personal comparison is optional. Synthetic checks run on every package.
const bridgeFile = path.join(proof, "Formats", "reader.json");
const bridge = fs.existsSync(bridgeFile) ? json(bridgeFile) : null;
if (bridge) {
  equal(bridge.reader_sha256, await hash(path.join(app, "LibraryReader.exe")));
  assert(
    bridge.source_stamps_unchanged &&
      bridge.grids_checked > 0 &&
      bridge.local_grids >= bridge.grids_checked,
  );
}
equal(rooms.exe_sha256, exe);
equal(rooms.doubles.pcm_sha256, rooms.RoomDouble.pcm_sha256);
// Re-run the independent stereo measurement on the twelve delivered
// WAVs. Moving both clients by the same amount would pass a null test.
let checkedMasters = 0;
for (const mode of ["RoomDouble", "RoomButtons", "RoomFLX10"]) {
  for (const firstRecorder of ["host", "friend"]) {
    if (mode === "RoomDouble") {
      equal(rooms[mode].gestures[firstRecorder], {
        drop_frames: 0,
        bass_swap_frames: 0,
        worst_target_frames: 0,
      });
    }
    for (const role of ["host", "friend"]) {
      execFileSync(
        process.execPath,
        [
          "Tests/listen.mjs",
          path.join(app, "Crate"),
          path.join(proof, mode, firstRecorder + "-first", role),
          role,
          firstRecorder,
          mode === "RoomDouble" ? "beat" : "manual",
          "room",
          "--check-only",
        ],
        { windowsHide: true },
      );
      checkedMasters++;
    }
  }
}
const examples = path.join(proof, "DoubleFriend", "Friend");
for (const file of [
  "take.json",
  "master.wav",
  "moves.jsonl",
  "levels.jsonl",
  "display.jsonl",
  "timeline.csv",
  "timeline.entries.csv",
  "timeline.actions.csv",
]) {
  equal(
    await hash(path.join(app, "Example", file)),
    await hash(path.join(examples, file)),
  );
}
const songs = json(path.join(app, "Crate", "crate.json"));
equal(new Set(songs.map((t) => t.id)).size, 4);
for (const t of songs) {
  equal(t.marks.bpm, 174);
  equal(t.id, await hash(path.join(app, "Crate", t.path)));
}
const exact = [
  [2118621, 2648276],
  [2913103, 3177931],
];
const display = report("Screen", "comparison.json");
assert(
  display.stalled_video_frames > 2 &&
    display.latency_ms > 600 &&
    Math.abs(display.frame_difference_ms) < 200,
);
const timeline = report("Screen", "timeline-match.json");
equal(timeline.entries, exact);
equal(timeline.played, 2118621);
equal(timeline.heard, 794483);
assert(timeline.worst_rounding < 2e-7);
const fresh = report("Screen", "fresh.json");
const resumed = report("Screen", "resume.json");
assert(fresh.ok && resumed.ok);
equal(fresh.quickLoads.last, fresh.quickLoads.previous + 2);
assert(
  resumed.saved.length >= 2 &&
    resumed.saved.every((t) => t.info.replay && !t.info.wav),
);
const wasapi = report("Screen", "paused-wasapi.json");
assert(wasapi.running && !wasapi.separate && !wasapi.playing.some(Boolean));
const [a, b] = ["host", "friend"].map((role) =>
  report("WindowsPair", role + ".json"),
);
assert(a.sameTitle !== b.sameTitle && b.blocked && b.readyButton);
for (const endpoint of [a, b]) {
  equal(endpoint.edits, [songs[0].id, songs[3].id]);
  equal(endpoint.starts, [1, 1]);
  assert(endpoint.ok && !endpoint.missed && endpoint.reconnects >= 1);
  assert(endpoint.after.every((n, i) => n > endpoint.before[i]));
  const fault = endpoint.faultFramesFromFirstObservedPlay;
  assert(fault.restored > fault.offline);
}
const ui = report("Design", "four.json");
equal(ui.independent, report("Design", "restore.json").restored);
for (const scenario of [
  "small",
  "fx",
  "preview",
  "instruments",
  "importxml",
  "relink",
])
  assert(report("Design", scenario + ".json").ok);
const controls = report("Controls", "release.json");
assert(
  controls.ok &&
    controls.peakMaster === 0 &&
    controls.virtualPointer.upper.length === 100,
);
assert(report("Controller", "flx10.json").simultaneousEdits);
assert(report("Controller", "flx10-resume.json").restored);
const official = report("Controller", "e1-audit.json");
equal(official.deviceTested, false);
for (const [kind, n] of [
  ["inputs", 1611],
  ["outputs", 1423],
]) {
  equal(official[kind].listed, n);
  equal(official[kind].observed, n);
  equal(official[kind].outsideTable, []);
  equal(official[kind].unavailable, []);
}
equal(
  read(path.join(proof, "Controller", "executable.sha256"))
    .trim()
    .toLowerCase(),
  exe,
);
equal(
  controllerEvidence(path.join(proof, "Controller")),
  report("Controller", "verified.json"),
);
equal(
  plusEvidence(path.join(proof, "ControllerPlus"), path.join(app, "Crate")),
  report("ControllerPlus", "verified.json"),
);
equal(
  roomEvidence(path.join(proof, "ControllerRoom"), app),
  report("ControllerRoom", "verified.json"),
);
const presses = checkPress(report("Controller", "software-press.json"));
const pacing = checkPacing(report("Parts", "paced.json"));
assert.equal(pacing.extra.length, 4);
equal(pacing, report("Controller", "timing.json").pacing);
const padLog = report("Checks", "pad-log.json");
assert(padLog.simulated && padLog.checked === 128 && padLog.clean === 128);
assert(
  padLog.single_grid === 8 &&
    padLog.truncated_rejected &&
    padLog.unchanged &&
    padLog.detected.length >= 5,
);
const meter = report("Checks", "meter.json");
assert(meter.simulated && meter.physical === null && meter.rejectsOverwrite);
equal(
  meter.tested
    .filter((x) => x.fixture === "ok" && x.status === 0 && x.inputIntact)
    .map((x) => x.rate),
  [48000, 44100, 96000],
);
equal(
  meter.tested
    .filter((x) => x.status === 2 && x.inputIntact)
    .map((x) => x.fixture),
  ["slow", "bad"],
);
assert(meter.tested.some((x) => x.truncatedRejected));
const commands = report("LocalTool", "checks.json");
const scale = report("LocalTool", "large-playlist.json");
const collection = report("LocalTool", "collection-size.json");
equal(collection.tool_sha256, cli);
// Reconcile the anonymous header totals with the generated playback tests.
// This check never needs access to the original music folder.
const library = report("Formats", "library.json");
const sumCounts = (counts) => Object.values(counts).reduce((a, b) => a + b, 0);
const playback = report("Formats", "formats.json");
const extensions = new Set(
  playback
    .filter((r) => r.ok && r.ended)
    .map((r) => path.extname(r.file).slice(1).toLowerCase()),
);
equal(library.recognized, library.audio);
equal(library.audio, collection.edits);
equal(library.read_errors, 0);
equal(library.header_errors, {});
equal(library.over_limit, 0);
equal(library.media_probe.errors, 0);
equal(sumCounts(library.by_extension), library.audio);
equal(sumCounts(library.by_codec), library.audio);
equal(sumCounts(library.wav_type_depth), library.by_extension.wav);
equal(
  sumCounts(library.aiff_bits),
  library.by_extension.aiff + library.by_extension.aif,
);
equal(library.aiff_chunks.COMM, sumCounts(library.aiff_bits));
equal(
  library.playlist_links.matched_under_music_root,
  library.playlist_links.rows,
);
equal(library.playlist_links.playlists_imported, 0);
for (const ext of Object.keys(library.by_extension)) {
  assert(extensions.has(ext), "Missing generated playback case for ." + ext);
}
assert(
  collection.generated_metadata_only &&
    collection.edits === 23047 &&
    collection.order_verified,
);
assert(
  collection.exact_title === 2 &&
    collection.by_id === 1 &&
    collection.distinct_titles === 11524,
);
assert(
  collection.successful_concurrent_writes === 1 &&
    collection.delayed_retry_rejected &&
    collection.invalid_edit_rejected &&
    collection.note_and_favorite_unchanged,
);
const desktop = report("LocalTool", "collection-window.json");
equal(desktop.exe_sha256, exe);
equal(desktop.collection_edits, collection.edits);
equal(desktop.playlist_entries, collection.edits);
assert(desktop.external_ui && desktop.generated_metadata_only);
assert(desktop.order_verified && desktop.restored);
assert(
  desktop.launches_ms.length === 2 && desktop.launches_ms.every((ms) => ms > 0),
);
equal(
  desktop.searches.map((x) => [x.pane, x.matches.length]),
  [
    [1, 2],
    [2, 1],
    [3, 1],
    [4, 1],
  ],
);
equal(desktop.searches[2].matches, ["Reflection 2047 · Lumière"]);
equal(desktop.searches[3].matches, ["Reflection 2039 · 朝露"]);
const positions = report("LocalTool", "shared-positions.json");
const identities = report("LocalTool", "room-history.json");
for (const r of [commands, scale, positions, identities])
  equal(r.tool_sha256, cli);
assert(commands.passed && commands.noMedia && commands.calls >= 40);
assert(
  scale.edits === 4096 &&
    scale.order_verified &&
    scale.successful_concurrent_writes === 1 &&
    scale.delayed_retry_rejected,
);
assert(
  identities.without_audio &&
    !identities.remote_imported &&
    identities.doubles === 2,
);
equal(commands.delayed, { rendered: 1, displayed: 0 });
const query = report("LocalTool", "shared-query.json");
assert(
  positions.ok &&
    positions.plays === 24 &&
    positions.sourcePositions === 2 * positions.pairIntervals,
);
equal(query.info.actor, "dj-2");
equal(query.entries.length, 36);
equal(query.doubles.length, positions.pairIntervals);
equal(query.review.favorite, positions.reviewAt);
const table = read(path.join(proof, "LocalTool", "overlaps.csv"))
  .trim()
  .split(/\r?\n/);
equal(table.length, query.doubles.length + 1);
for (const [i, pair] of query.doubles.entries()) {
  const cells = table[i + 1].slice(1, -1).split('","');
  equal([+cells[0], +cells[1]], [pair.start, pair.end]);
  for (const [n, offset] of [6, 13].entries()) {
    const x = pair.sections[0].sources[n].from;
    equal(
      [
        cells[offset + 1],
        +cells[offset + 3],
        +cells[offset + 4],
        +cells[offset + 5],
      ],
      [pair.ids[n], x.frame, x.bar, x.beat],
    );
  }
}

const sets = json(path.join(out, "Practice", "sets.json"));
equal(sets.exe_sha256, exe);
equal(sets.favorite, positions.reviewAt);
const favorite = query.doubles.find((p) => p.start === positions.reviewAt);
equal(sets.playlist.ids, favorite.ids);
const required = {
  Solo: ["Desktop20", "Solo", "solo"],
  Shared: ["Desktop20", "Shared", "friend"],
  Parts: ["ControllerRoom", "friend"],
};
for (const [name, where] of Object.entries(required)) {
  const trial = sets.runs[name];
  assert(/^take-[0-9]+-[a-z0-9]+$/.test(trial.take));
  const files = [
    "take.json",
    "display.jsonl",
    "moves.jsonl",
    "levels.jsonl",
    "master.wav",
  ];
  if (name !== "Parts") files.push("writer.json");
  if (name === "Shared") files.push("overviews.json", "room.json");
  for (const file of files) {
    equal(trial.hashes[file], await hash(path.join(proof, ...where, file)));
    equal(
      trial.hashes[file],
      await hash(
        path.join(
          out,
          "Practice",
          "Selecta",
          "Data",
          "Takes",
          trial.take,
          file,
        ),
      ),
    );
  }
}
for (const [name, where] of [
  ["Example", ["DoubleFriend", "Friend"]],
  ["Solo", required.Solo],
  ["Shared", required.Shared],
  ["Practice", required.Shared],
]) {
  const r = report("Ordinary", name + ".json");
  assert(r.external_ui && r.saved && r.restored && r.retry_frames > 0);
  equal(r.exe_sha256, exe);
  equal(r.case, name);
  equal(r.launches.length, 2);
  equal(r.exported, name === "Example" ? 3 : 36);
  const last = read(path.join(proof, ...where, "moves.jsonl"))
    .trim()
    .split(/\r?\n/)
    .map((s) => JSON.parse(s))
    .filter((e) => e.at <= r.expected)
    .at(-1);
  equal(
    r.retry_cues,
    last.board.decks.map((t) => ({ id: t.id, position: t.marks.cue })),
  );
  if (name === "Example") assert(r.refused_live_edit && r.playlist_opened);
  if (name === "Practice") {
    equal(r.notes, sets.moments);
    equal(
      r.playlist_order,
      sets.titles.map((t) => t + " · Selecta Lab"),
    );
    equal(
      r.partTargets,
      sets.runs.Parts.notes.map((e) => e.at),
    );
  }
}
const checks = ["warm", "warm-repeat"].map((run) => {
  const log = read(path.join(proof, "Checks", run + ".log"));
  assert(log.includes("Injected cue leak rejected"));
  return Number(
    /Formatting, TypeScript, lint and audio checks passed in ([0-9.]+)s/.exec(
      log,
    )[1],
  );
});
console.log(
  JSON.stringify(
    {
      ok: true,
      archive: payload.archive,
      installerFiles: payload.matched,
      setup: setup.files[setupName],
      upgrade,
      reader: bridge,
      equipment: await hash(path.join(out, "FLX10-checks.zip")),
      tool: cli,
      rooms,
      checked_masters: checkedMasters,
      panels: panels(app, proof),
      library: {
        headers: library.recognized,
        aiff: sumCounts(library.aiff_bits),
        extensions_with_playback_fixtures: Object.keys(library.by_extension),
        playlist_rows: library.playlist_links.rows,
        personal_audio_played: false,
      },
      warm_seconds: checks,
      stub_press_count: presses.within20,
      paced_buffers: pacing.callbacks,
      slow_render: pacing.overRender,
      slow_with_wake: pacing.overWall,
      overlaps: positions.pairIntervals,
      displayed_offset_ms: display.frame_difference_ms,
      physical_checks: "unverified",
    },
    null,
    2,
  ),
);
