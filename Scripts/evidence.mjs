// Publish only local test artifacts into outputs. No browser data, credentials,
// device lists or collection paths are included.
import { buildRoot } from "./release-path.mjs";
import { savePlayer } from "./player-evidence.mjs";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { compareMasters } from "../Tests/aligned-masters.mjs";
import {
  controllerEvidence,
  checkControllerPair,
} from "../Tests/controller.mjs";
import { plusEvidence } from "../Tests/controller-plus.mjs";
import { roomEvidence } from "../Tests/controller-room.mjs";
const out = path.resolve(buildRoot + "/Evidence");
const from = path.resolve("work");
const install = path.resolve(buildRoot + "/Selecta");
const read = (p) =>
  JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
const save = (p, val) => fs.writeFileSync(p, JSON.stringify(val, null, 2));
const dir = (...parts) => {
  const d = path.join(out, ...parts);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const copy = (src, dst, files) => {
  for (const file of files) {
    const fromFile = path.join(src, file),
      toFile = path.join(dst, file);
    // Avoid a second multi-gigabyte set of immutable captures. Each endpoint
    // still writes its own WAV and tap. Portable and Practice use real copies.
    if (
      ["master.wav", "levels.jsonl", "display.jsonl"].includes(file) &&
      fs.statSync(fromFile).size >= 32 * 1024 * 1024
    ) {
      if (!fs.existsSync(toFile)) {
        try {
          fs.linkSync(fromFile, toFile);
          continue;
        } catch (e) {
          if (!["EXDEV", "EPERM", "ENOTSUP", "EACCES"].includes(e.code))
            throw e;
        }
      } else {
        const a = fs.statSync(fromFile, { bigint: true }),
          b = fs.statSync(toFile, { bigint: true });
        if (a.ino === b.ino && a.dev === b.dev) continue;
        if (b.nlink > 1n)
          throw Error("Choose a fresh evidence directory for " + file);
      }
    }
    fs.copyFileSync(fromFile, toFile);
  }
};
const digest = async (p) => {
  const h = crypto.createHash("sha256");
  for await (const block of fs.createReadStream(p, { highWaterMark: 4194304 }))
    h.update(block);
  return h.digest("hex");
};
const clean = (text) =>
  text
    .replaceAll(process.cwd(), "[project]")
    .replaceAll(process.cwd().replaceAll("\\", "\\\\"), "[project]");
const cleanReport = (text) => JSON.parse(clean(JSON.stringify(text)));
const log = (p, dest) =>
  fs.writeFileSync(dest, clean(fs.readFileSync(p, "utf8")));
const [task, run, label, option] = process.argv.slice(2);
assert(/^[\w-]+(?:\/[\w-]+)?$/.test(run));
if (label)
  assert(
    (task === "formats" ? /^[\w-]+(?:\/[\w-]+)?$/ : /^[\w-]+$/).test(label),
  );
const src = path.join(from, run);
if (task === "player") {
  await savePlayer(src, label, { copy, save, dir, read, digest, install });
} else if (task === "music-folders") {
  const details = read(path.join(src, "results.json"));
  const first = read(path.join(src, "one", "beatport-index-one.json"));
  const again = read(path.join(src, "one", "beatport-index-review.json"));
  assert(first.ok && again.ok && again.stopped);
  assert.equal(details.app, await digest(path.join(install, "Selecta.exe")));
  assert.equal(details.loaded, details.verified_local);
  assert.equal(details.use_original, details.lower_quality);
  assert.notEqual(details.lower_quality, details.verified_local);
  assert.equal(again.loaded, details.verified_local);
  assert.equal(again.restart.progress.compared, 0);
  assert.deepEqual(first.ids.slice(0, 3), [
    details.loaded,
    details.via_tags,
    details.loaded,
  ]);
  assert.equal(first.arrival, details.automatic_arrival);
  assert.equal(again.newOne, details.on_restart);
  assert(details.unchanged >= 10 && details.reused >= 7);
  assert(!/[a-z]:[\\/]|https?:\/\//i.test(JSON.stringify(details)));
  copy(src, dir("Music"), [
    "results.json",
    "music-empty.png",
    "music-folders.png",
    "music-copy.png",
    "music-beatport.png",
    "music-playing.png",
  ]);
} else if (task === "beatport") {
  assert(label, "Include the large library run");
  const large = path.join(from, label);
  const small = read(path.join(src, "beatport-results.json"));
  const scale = read(path.join(large, "size-test.json"));
  const exe = await digest(path.join(install, "Selecta.exe"));
  assert.equal(small.desktop, exe);
  assert.equal(scale.exe_sha256, exe);
  assert(small.offline_fixture && scale.source_index_unchanged);
  assert(small.cancelled && small.paused && small.retried === 8);
  assert.equal(small.downloads, 2);
  assert.equal(small.errors.length, 9);
  assert.equal(scale.generated.provider_tracks, scale.first.tracks);
  assert.equal(scale.first.tracks, scale.restored.tracks);
  assert.deepEqual(small.offline_lists, scale.offline_lists);
  for (const report of [small, scale]) {
    assert(report.watch_stopped && report.offline_links.wrongHostRejected);
    assert(report.direct_load.fullIgnored && report.audition.stopped);
    assert.deepEqual(report.direct_load.starts, [1, 1, 1, 0]);
    assert.equal(report.direct_load.purchase, report.browser_purchase);
    assert(
      !/access_token|refresh_token|[a-z]:[\\/]|https?:\/\//i.test(
        JSON.stringify(report),
      ),
    );
  }
  const dest = dir("Beatport");
  copy(src, dest, [
    "beatport-results.json",
    "bp-different.png",
    "bp-small.png",
    "bp-fault.png",
    "bp-listen.png",
    "bp-paused.png",
    "bp-queue.png",
    "bp-purchases.png",
    "bp-search.png",
    "bp-list.png",
    "bp-settings.png",
  ]);
  copy(large, dest, [
    "size-test.json",
    "bp-saved.png",
    "bp-library.png",
    "bp-direct.png",
    "bp-local-link.png",
    "bp-options.png",
    "bp-restart.png",
  ]);
} else if (task === "recovery") {
  const run = read(path.join(src, "desktop.json"));
  assert.equal(run.scenario, "setroompilot-beat-recovery-");
  assert.equal(run.exe_sha256, await digest(path.join(install, "Selecta.exe")));
  assert.equal(
    run.clock_sha256,
    await digest(path.join(install, "SelectaClock.exe")),
  );
  const target = dir("Recorder");
  const clients = read(path.join(src, "faults.json")).clients;
  assert.equal(clients.host.holds.length, 2);
  assert.equal(clients.friend.holds.length, 0);
  for (const role of ["host", "friend"]) {
    const r = read(path.join(src, role, run.scenario + role + ".json"));
    assert(r.ok && !r.missed && !r.late && !clients[role].launches_off_target);
    assert(/^take-[0-9]+-[a-f0-9]+$/.test(r.take));
    copy(path.join(src, role, "Takes", r.take), dir("Recorder", role), [
      "master.wav",
      "moves.jsonl",
      "take.json",
      "writer.json",
      "rotation.json",
      "replayed.json",
      ...(role === "host" ? ["output-holds.json", "output-recovery.json"] : []),
    ]);
  }
  copy(src, target, [
    "desktop.json",
    "recovery.json",
    "action-clock.json",
    "faults.json",
    "workload.json",
  ]);
} else if (task === "setup") {
  const log = fs.readFileSync(src + ".log", "utf8");
  const old =
    /Rehearsed (\d+\.\d+\.\d+) to (\d+\.\d+\.\d+), busy file, preserved previous files, duplicate setup and downgrade refusal\./.exec(
      log,
    );
  assert(
    old &&
      log.includes(
        "Removed just the rehearsed installation. Unrelated file kept.",
      ),
  );
  assert(
    log.includes("Shortcut verified to ") &&
      log.includes("All 57 package files match SHA-256."),
  );
  const [, before, version] = old;
  const files = {};
  for (const [folder, name] of [
    [src, "DryRunSeed.exe"],
    [src, "DryRunSetup.exe"],
    [path.dirname(install), "Selecta-" + version + "-x64-Setup.exe"],
  ]) {
    files[name] = await digest(path.join(folder, name));
    assert(
      log.toLowerCase().includes((name + " " + files[name]).toLowerCase()),
    );
  }
  const exe = await digest(path.join(install, "Selecta.exe"));
  assert(log.toLowerCase().includes("sha256 " + exe));
  const locks = {};
  if (log.includes("Folder lock ")) {
    for (const [phase, code] of [
      ["current", 6],
      ["pending", 6],
      ["temporary", 0],
    ]) {
      assert(log.includes(`Folder lock ${phase} passed (${code})`));
      locks[phase] = code;
    }
  }
  save(path.join(dir("Checks"), "setup.json"), {
    before,
    version,
    exe,
    files,
    scope:
      "The project-only build installed, upgraded and uninstalled inside the test folder. The separate Windows setup was built and hashed.",
    ...(Object.keys(locks).length && { folder_lock_exit_codes: locks }),
    busy_refused: true,
    prior_kept: true,
    profile_kept: true,
    shortcut: true,
    duplicate_refused: true,
    downgrade_refused: true,
    unrelated_file_kept: true,
  });
} else if (task === "upgrade") {
  const retry = read(path.join(src, "upgrade.json"));
  const controls = read(path.join(from, label, "results.json"));
  const exe = await digest(path.join(install, "Selecta.exe"));
  const before = retry.previous.toLowerCase();
  assert.match(before, /^[0-9a-f]{64}$/);
  assert.notEqual(before, exe);
  assert.equal(retry.current.toLowerCase(), exe);
  assert.equal(controls.previous, before);
  assert.equal(controls.current, exe);
  const ui = read(path.join(src, "resume.json"));
  assert(ui.ok && ui.first.audible === 1 && ui.first.shown === 0);
  assert.equal(ui.retry[0][1], retry.startFrame);
  assert.deepEqual(retry.entries, [ui.first.at, ui.second]);
  const { collection, flx10, "flx10-plus": plus, layout } = controls.cases;
  save(path.join(dir("Checks"), "upgrade.json"), {
    before,
    exe,
    recordings: retry.recordings,
    startFrame: retry.startFrame,
    entries: retry.entries,
    replayFiles: retry.originalFilesUnchanged,
    collection,
    flx10,
    plus,
    layout,
  });
} else if (task === "reader") {
  // Only numeric totals from a separately authorized, read-only check.
  const lines = fs.readFileSync(src + ".log", "utf8").split(/\r?\n/);
  const source = JSON.parse(lines.find((l) => l.startsWith('{"records":')));
  const fields = [
    "records",
    "references",
    "local_grids",
    "grid_refs",
    "playlists",
    "folders",
    "missing_refs",
    "without_local_path",
    "cues",
    "bytes",
    "seconds",
  ];
  const totals = Object.fromEntries(fields.map((k) => [k, source[k]]));
  assert(fields.every((k) => Number.isFinite(totals[k]) && totals[k] >= 0));
  const match = /Verified first beat, BPM and time in (\d+) grids\./.exec(
    lines.join("\n"),
  );
  assert(
    match && lines.includes("Original timestamps and sizes unchanged True"),
  );
  save(path.join(dir("Formats"), "reader.json"), {
    scope:
      "One local library snapshot. No music, filenames or playlist names in this report.",
    reader_sha256: await digest(path.join(install, "LibraryReader.exe")),
    source_stamps_unchanged: true,
    grids_checked: Number(match[1]),
    ...totals,
  });
} else if (task === "check") {
  assert(["initial", "loaded-check", "warm", "warm-repeat"].includes(label));
  const content = clean(fs.readFileSync(src + ".log", "utf8")).replaceAll(
    "\\",
    "/",
  );
  assert(
    /Formatting, TypeScript, lint and audio checks passed in [0-9.]+s/.test(
      content,
    ),
  );
  assert(content.includes("Injected cue leak rejected"));
  assert(!/[A-Za-z]:\/Users\//i.test(content));
  fs.writeFileSync(path.join(dir("Checks"), label + ".log"), content);
  console.log("PASS", label, content.trim().split("\n").at(-1));
} else if (task === "controller" || task === "controller-plus") {
  const plus = task === "controller-plus";
  const name = plus ? "flx10-plus" : "flx10";
  const dest = plus ? "ControllerPlus" : "Controller";
  const p = path.join(src, name),
    d = dir(dest),
    a = read(path.join(p, name + ".json"));
  assert(/^take-[0-9]+-[a-f0-9]+$/.test(a.take));
  const t = path.join(p, "Takes", a.take);
  for (const file of [
    name + ".json",
    plus ? "flx10-restart.json" : "flx10-resume.json",
    name + "-pictures.json",
  ]) {
    save(path.join(d, file), cleanReport(read(path.join(p, file))));
  }
  copy(t, d, [
    "take.json",
    "master.wav",
    "moves.jsonl",
    "display.jsonl",
    "levels.jsonl",
    "replayed.json",
  ]);
  for (const suffix of [".csv", ".actions.csv", ".entries.csv"]) {
    fs.copyFileSync(
      path.join(p, "Exports", a.take + suffix),
      path.join(d, "timeline" + suffix),
    );
  }
  if (plus) {
    copy(p, d, ["flx10-restart-pictures.json"]);
    const folder = path.join(p, "Checks");
    const logs = fs
      .readdirSync(folder)
      .filter((f) => /^FLX10-[0-9]+\.json$/.test(f));
    assert.equal(logs.length, 1);
    const capture = read(path.join(folder, logs[0]));
    assert(capture.simulated);
    save(path.join(dir(dest, "Checks"), "FLX10-1.json"), capture);
  }
  const pictures = plus
    ? [
        "Routing",
        "Mic",
        "FaderStart",
        "TrackParts",
        "PartEffects",
        "DualDeck",
        "CheckControls",
        "TapCheck",
        "PartHistory",
        "MidiPorts",
      ]
    : [
        "Calibration",
        "FLX10",
        "BeatFX",
        "Kit",
        "ReplaceFader",
        "SecondPage",
        "ShiftJump",
      ];
  copy(
    path.join(src, "Pictures"),
    dir(dest, "Pictures"),
    pictures.map((name) => name + ".png"),
  );
  const summary = plus
    ? plusEvidence(d, path.join(install, "Crate"))
    : controllerEvidence(d);
  save(path.join(d, "verified.json"), summary);
  console.log("PASS", task, summary);
} else if (task === "controller-room") {
  const d = dir("ControllerRoom");
  const verified = roomEvidence(src, install);
  copy(src, d, ["processes.json"]);
  for (const who of ["host", "friend"]) {
    const p = path.join(src, who);
    const dest = dir("ControllerRoom", who);
    const file = "duet-flx10-parts-" + who + ".json";
    const a = read(path.join(p, file));
    save(path.join(dest, file), cleanReport(a));
    copy(path.join(p, "Takes", a.take), dest, [
      "moves.jsonl",
      "levels.jsonl",
      "display.jsonl",
      "master.wav",
      "replayed.json",
      "take.json",
    ]);
  }
  assert.deepEqual(roomEvidence(d, install), verified);
  save(path.join(d, "verified.json"), verified);
} else if (task === "room-tool") {
  const details = read(path.join(src, "history.json"));
  assert.equal(
    details.tool_sha256,
    await digest(path.join(install, "SelectaTool.exe")),
  );
  assert(
    details.without_audio &&
      details.unavailable_playlist_refused &&
      !details.remote_imported,
  );
  assert.equal(details.doubles, 2);
  save(path.join(dir("LocalTool"), "room-history.json"), details);
} else if (task === "controller-extra") {
  const top = dir("Controller");
  const audit = read(path.join(src, "e1-audit.json"));
  assert(!audit.deviceTested);
  assert.equal(
    audit.sha256,
    "c6fbe89c909bdabed911d315a35fc6c00c5af45ec4dd66ef20f49e86e90ac26c",
  );
  assert.equal(
    fs
      .readFileSync(path.join(src, "executable.sha256"), "utf8")
      .trim()
      .toLowerCase(),
    await digest(path.join(install, "Selecta.exe")),
  );
  const writer = dir("Parts");
  for (const name of [
    "e1-audit.json",
    "executable.sha256",
    "jumps.log",
    "timing.json",
    "software-press.json",
  ]) {
    log(path.join(src, name), path.join(top, name));
  }
  for (const file of fs.readdirSync(path.join(src, "Parts"))) {
    if (/^[\w.-]+\.(wav|json)$/.test(file))
      copy(path.join(src, "Parts"), writer, [file]);
  }
} else if (task === "tool") {
  const proof = read(path.join(src, "checks.json"));
  assert(proof.passed && proof.noMedia && proof.calls >= 40);
  assert.equal(
    proof.tool_sha256,
    await digest(path.join(install, "SelectaTool.exe")),
  );
  copy(src, dir("LocalTool"), ["checks.json", "overlaps.json"]);
} else if (task === "scale") {
  const file = "large-playlist.json";
  const proof = read(path.join(src, file));
  assert.equal(
    proof.tool_sha256,
    await digest(path.join(install, "SelectaTool.exe")),
  );
  assert(proof.generated_metadata_only && proof.order_verified);
  assert.equal(proof.edits, label === "collection" ? 23047 : 4096);
  assert.equal(proof.successful_concurrent_writes, 1);
  assert(proof.delayed_retry_rejected && proof.invalid_edit_rejected);
  save(
    path.join(
      dir("LocalTool"),
      label === "collection" ? "collection-size.json" : file,
    ),
    proof,
  );
  console.log("PASS", task, proof.edits, "generated records");
} else if (task === "collection-window") {
  const proof = read(path.join(src, "collection-window.json"));
  assert.equal(
    proof.exe_sha256,
    await digest(path.join(install, "Selecta.exe")),
  );
  assert(proof.external_ui && proof.restored && proof.generated_metadata_only);
  assert.equal(proof.collection_edits, 23047);
  assert.equal(proof.playlist_entries, 23047);
  assert(proof.order_verified && proof.searches.length === 4);
  save(path.join(dir("LocalTool"), "collection-window.json"), proof);
  console.log("PASS", task, proof.collection_edits, "generated records");
} else if (task === "ordinary") {
  assert(["Example", "Shared", "Solo", "Friend20", "Practice"].includes(label));
  const proof = read(path.join(src, "reopened.json"));
  assert(
    proof.external_ui && proof.saved && proof.restored && proof.case === label,
  );
  assert.equal(
    proof.exe_sha256,
    await digest(path.join(install, "Selecta.exe")),
  );
  const target = dir("Ordinary");
  assert(!option || option === "repeat");
  const basename = option ? label + "-repeat" : label;
  save(path.join(target, basename + ".json"), cleanReport(proof));
  log(src + ".log", path.join(target, basename + ".log"));
} else if (task === "loadfault") {
  const proof = read(path.join(src, "fresh.json"));
  assert(!proof.ok && proof.error.includes("pair ready"));
  const target = dir("Faults", label);
  save(path.join(target, "failure.json"), cleanReport(proof));
  copy(src, target, ["fresh.mp4", "fresh-frames.json"]);
  fs.writeFileSync(
    path.join(target, "README.md"),
    "# Two loads before one refresh\n\n" +
      "After the import test, deck 1 kept the last stopped MP3 while deck 2 loaded its demo. The WebView had reused the last painted selection number. No track started. Each new local choice now receives its number in the Rust coordinator before transmission, so a delayed UI or reply cannot reuse it. The test issues a number key and clicks Demo pair in one task. Both edits must be the expected hashes, paused with no starts. The first deck must advance by two revisions.\n\n" +
      "Rerun from the repository in PowerShell with `./Scripts/ui.ps1 -RunName quick-load-check -App " +
      buildRoot +
      "/Selecta -Probe`. The new check reports `quickLoads` in `work/quick-load-check/fresh.json`.\n",
  );
} else if (task === "trial-fault") {
  const target = dir("Faults", run);
  const result = read(path.join(src, "host", "setroompilot-host.json"));
  assert(!result.ok && result.error.includes("fader 1 to 0.8"));
  const row = read(path.join(src, "friend", "setroompilot-friend.json"));
  assert(!row.ok && row.error.includes("bar 41"));
  for (const side of ["host", "friend"]) {
    const folder = path.join(src, side, "Takes");
    const [take] = fs.readdirSync(folder);
    copy(path.join(folder, take), dir("Faults", run, side), ["moves.jsonl"]);
  }
  const pilot = read(path.join(from, label, "action-clock.json"));
  assert(!pilot.differences.length && pilot.actions === 23);
  save(path.join(target, "trial.json"), {
    problem:
      "Slider input during replacement of a stopped edit was still bound to the previous edit revision.",
    first_bar: 29,
    beat: 116,
    host_zero: result.zero,
    host_error: result.error,
    friend_error: row.error,
    delay_ms: { host: 13, friend: 47 },
    rerun:
      "python -B Tests/long-set.py work/short-rerun " +
      buildRoot +
      "/Selecta --room --pilot",
    after_fix: pilot,
  });
} else if (task === "capture-fault") {
  const target = dir("Faults", run);
  const tr = read(path.join(src, "host", "gesture-clock.json"));
  assert(tr.quantized && !tr.misses.length);
  const folder = path.join(src, "host", "host");
  const trial = read(path.join(folder, "duet-room-beat-host.json"));
  const take = path.join(folder, "Takes", trial.take);
  const moves = fs
    .readFileSync(path.join(take, "moves.jsonl"), "utf8")
    .trim()
    .split(/\r?\n/)
    .map((v) => JSON.parse(v));
  const play = moves.find((m) => m.change.op === "play");
  assert(!play.change.next_beat);
  save(path.join(target, "why.json"), {
    first_beat: 0,
    at: play.at,
    problem:
      "The room applied beat timing but did not preserve the setting on the recorded moves.",
    rerun: tr.rerun,
  });
  copy(take, target, ["moves.jsonl", "live.json"]);
  copy(path.join(src, "host"), target, ["gesture-clock.json"]);
} else if (task === "fault") {
  for (const firstRecorder of ["host", "friend"]) {
    const folder = path.join(src, firstRecorder);
    if (!fs.existsSync(path.join(folder, "gesture-clock.json"))) continue;
    const traces = read(path.join(folder, "gesture-clock.json"));
    if (!traces.misses.length && !traces.offsets.length) continue;
    const root = dir("Faults", run, firstRecorder);
    copy(folder, root, ["action-clock.json", "gesture-clock.json"]);
    for (const actor of ["host", "friend"]) {
      const key =
        (firstRecorder === "host" ? "duet-" : "flip-") +
        (traces.disjoint_collections ? "room-" : "") +
        (traces.quantized
          ? "beat-"
          : traces.input === "simulated FLX10 MIDI"
            ? "flx10-"
            : "") +
        actor;
      const target = dir("Faults", run, firstRecorder, actor);
      const trial = read(path.join(folder, actor, key + ".json"));
      save(path.join(target, "trial.json"), cleanReport(trial));
      const take = path.join(folder, actor, "Takes", trial.take);
      copy(take, target, ["moves.jsonl", "take.json"]);
      if (traces.disjoint_collections) copy(take, target, ["room.json"]);
      else copy(take, target, ["master.wav"]);
      if (fs.existsSync(path.join(take, "live.json")))
        copy(take, target, ["live.json"]);
    }
    console.log(
      "Preserved",
      run,
      firstRecorder,
      traces.offsets.length,
      "differences and",
      traces.misses.length,
      "off-grid moves",
    );
  }
} else if (task === "set") {
  const root = dir(label);
  const results = [];
  const short = label.startsWith("Double");
  assert(["solo", "room"].includes(option));
  for (const role of option === "solo" ? ["Solo"] : ["Host", "Friend"]) {
    const p = path.join(src, role);
    const target = dir(label, role);
    const v = read(path.join(p, "verified.json"));
    const replay = read(path.join(p, "replayed.json"));
    const run = read(path.join(p, "run.json"));
    assert.equal(v.actor, role.toLowerCase());
    assert.equal(v.frames, short ? 3177931 : 57600000);
    assert.equal(v.B_passages.length, short ? 2 : 24);
    assert.equal(v.B_stops.length, short ? 1 : 12);
    assert.equal(replay.worst_absolute_sample_difference, 0);
    assert.equal(run.late, 0);
    assert.equal(run.clock_multiplier, label === "DoubleFriend" ? 8 : 1);
    copy(p, target, ["run.json", "verified.json", "replayed.json"]);
    {
      copy(p, target, [
        "master.wav",
        "levels.jsonl",
        "display.jsonl",
        "moves.jsonl",
        "take.json",
      ]);
      if (short) {
        copy(p, target, [
          "timeline.csv",
          "timeline.actions.csv",
          "timeline.entries.csv",
        ]);
        copy(src, root, [role + ".f32"]);
      }
    }
    const master = await digest(path.join(p, "master.wav"));
    const raw = await digest(path.join(src, role + ".f32"));
    assert.equal(master, await digest(path.join(target, "master.wav")));
    if (results.length) {
      assert.equal(results[0].masterSHA256, master);
      assert.equal(results[0].teeSHA256, raw);
    }
    results.push({
      role,
      pid: run.pid,
      clockMultiplier: run.clock_multiplier,
      frames: v.frames,
      late: run.late,
      starts: v.starts,
      B_on_air: v.B_master_seconds,
      entries: v.B_passages.length,
      masterSHA256: master,
      teeSHA256: raw,
      masterIncluded: true,
      rawIncluded: short,
    });
  }
  copy(src, root, ["harness.sha256"]);
  log(path.join(src, "run.log"), path.join(root, "run.log"));
  save(path.join(root, "captures.json"), {
    mode: results.length === 1 ? "solo" : "room",
    results,
  });
  console.log("PASS", label, results);
} else if (task === "membership") {
  const extra = label === "extra";
  const group = extra ? "MembershipExtra" : "Membership";
  const top = dir(group);
  const summary = read(path.join(src, "results.json"));
  assert.equal(summary.buffer_ms, extra ? 40 : 20);
  assert.equal(summary.participants, 5);
  assert.equal(
    summary.exe_sha256,
    await digest(path.join(install, "Selecta.exe")),
  );
  assert.equal(
    summary.clock_sha256,
    await digest(path.join(install, "SelectaClock.exe")),
  );
  assert(summary.creator_process_exited);
  assert.equal(summary.clock_handoffs.length, 3);
  for (const n of ["one", "two", "three", "four", "five"]) {
    const dest = dir(group, n);
    const report = read(path.join(src, n, "roles-" + n + ".json"));
    assert(report.ok && /^take-[a-z0-9-]+$/.test(report.take));
    assert.deepEqual(report.starts, [1, 1, 1, 1]);
    const take = path.join(src, n, "Takes", report.take);
    assert(!fs.existsSync(path.join(take, "output-holds.json")));
    if (n === "four") {
      for (const key of ["wavOnly", "replayOnly"]) {
        assert(/^take-[a-z0-9-]+$/.test(report[key]));
        const folder = path.join(src, n, "Takes", report[key]);
        assert.equal(
          fs.existsSync(path.join(folder, "master.wav")),
          key === "wavOnly",
        );
        assert.equal(
          fs.existsSync(path.join(folder, "room.json")),
          key === "replayOnly",
        );
        assert(!fs.existsSync(path.join(folder, "output-holds.json")));
        copy(folder, dir(group, n, key), [
          "take.json",
          ...(key === "wavOnly"
            ? ["master.wav"]
            : ["room.json", "moves.jsonl", "levels.jsonl", "display.jsonl"]),
        ]);
      }
    }
    const { role, cuts, starts, timing, progress, removed } = report;
    save(path.join(dest, "trial.json"), {
      role,
      cuts,
      starts,
      timing,
      progress,
      removed: !!removed,
    });
    copy(take, dest, [
      "take.json",
      "room.json",
      "master.wav",
      "moves.jsonl",
      "levels.jsonl",
      "display.jsonl",
      "overviews.json",
    ]);
  }
  copy(src, top, [
    "room.png",
    "actions.png",
    "accept.png",
    "recording.png",
    "leave.png",
    "vote.png",
    "removed.png",
    ...(extra ? ["buffer.png"] : []),
  ]);
  save(path.join(top, "results.json"), cleanReport(summary));
  console.log(summary.common_master.all_changes);
} else if (task === "lead") {
  const handoff = read(src + ".json");
  assert(
    handoff.ok &&
      [576, 960, 1920].includes(handoff.buffer_frames) &&
      handoff.unreachable?.old_clock_preserved,
  );
  save(
    path.join(
      dir("Membership"),
      {
        576: "handoff-short.json",
        960: "handoff.json",
        1920: "handoff-extra.json",
      }[handoff.buffer_frames],
    ),
    cleanReport(handoff),
  );
  console.log(handoff.cut_frames);
} else if (["sampler", "headset", "displays", "deck-tools"].includes(task)) {
  const section = {
    sampler: "Sampler",
    headset: "Headset",
    displays: "Displays",
    "deck-tools": "Decks",
  }[task];
  const dest = dir(section);
  const summary = read(path.join(src, "results.json"));
  assert.equal(
    summary.exe_sha256,
    await digest(path.join(install, "Selecta.exe")),
  );
  const takeFiles = [
    "master.wav",
    "replayed.json",
    "take.json",
    "moves.jsonl",
    "levels.jsonl",
    "display.jsonl",
  ];
  const takeDir = (who, name) => {
    assert(/^take-[a-z0-9-]+$/.test(name));
    const folder = path.join(src, who, "Takes", name);
    assert(!fs.existsSync(path.join(folder, "output-holds.json")));
    return folder;
  };
  if (task === "sampler") {
    assert.equal(
      summary.clock_sha256,
      await digest(path.join(install, "SelectaClock.exe")),
    );
    for (const who of ["one", "host", "friend"]) {
      const trial = read(path.join(src, who, "cuts-" + who + ".json"));
      const target = dir(section, who);
      const folder = takeDir(who, trial.take);
      assert(trial.ok && !trial.late);
      const { pad, late, local, zoom, transfer, sent, received } = trial;
      save(path.join(target, "trial.json"), {
        pad,
        late,
        local,
        zoom,
        transfer,
        sent,
        received,
      });
      copy(
        folder,
        target,
        who === "one" ? takeFiles : [...takeFiles, "room.json"],
      );
      if (who === "one") {
        const review = read(path.join(src, who, "cuts-review.json"));
        const previous = takeDir(who, trial.replay);
        assert(
          review.ok &&
            review.readOnly &&
            review.replay === trial.replay &&
            !fs.existsSync(path.join(previous, "master.wav")),
        );
        assert.deepEqual(review.reviewCut, review.reopened.cut);
        const saved = dir(section, "replay-only");
        copy(previous, saved, takeFiles.slice(2));
        fs.copyFileSync(
          path.join(src, who, "Exports", trial.replay + ".actions.csv"),
          path.join(saved, "actions.csv"),
        );
        save(path.join(saved, "restart.json"), {
          cut: review.reviewCut,
          readOnly: review.readOnly,
        });
      }
    }
    copy(src, dest, ["editor.png", "private-cut.png", "pads.png"]);
  } else if (task === "headset") {
    const trial = read(path.join(src, "one", "monitor-one.json"));
    assert(
      trial.ok &&
        !trial.late &&
        trial.graphics.active &&
        trial.graphics.simulated,
    );
    copy(takeDir("one", trial.take), dest, takeFiles);
    copy(src, dest, [
      "monitor.png",
      "empty.png",
      "pair.png",
      "desk.png",
      "headset.png",
    ]);
  } else if (task === "deck-tools") {
    assert.deepEqual(summary.failed, {});
    assert.deepEqual(summary.starts, [1, 1, 1, 0]);
    const shots = Object.keys(summary.images);
    assert(shots.every((name) => /^[a-z-]+$/.test(name)));
    copy(
      src,
      dest,
      shots.map((k) => k + ".png"),
    );
  } else {
    assert.deepEqual(summary.failed, []);
    const names = read("Tests/display-cases.json").map((c) => c.join("-"));
    copy(
      src,
      dest,
      [...names, "quad", "text-options"].map((k) => k + ".png"),
    );
    const run = read(path.join(src, "one", "displays-one.json"));
    assert(run.ok);
    save(path.join(dest, "measurements.json"), {
      cases: run.cases,
      quad: run.quad,
    });
  }
  save(path.join(dest, "results.json"), cleanReport(summary));
  console.log("PASS", section);
} else if (task === "usage") {
  const report = read(path.join(src, "results.json"));
  assert.equal(
    report.exe_sha256,
    await digest(path.join(install, "Selecta.exe")),
  );
  assert.deepEqual(
    report.cases.map((x) => x.after.status),
    ["isolated", "off", "off"],
  );
  save(path.join(dir("Usage"), "results.json"), cleanReport(report));
  copy(src, dir("Usage"), ["settings.png"]);
  console.log("Usage settings verified with network delivery disabled");
} else if (task === "room") {
  assert(label === undefined || label === "loaded");
  const folder = label === "loaded" ? "BusyRoom" : "Room";
  const top = dir(folder);
  const room = read(path.join(src, "results.json"));
  assert.equal(Boolean(room.load), label === "loaded");
  if (room.load) assert.deepEqual(room.load, read(path.join(src, "load.json")));
  assert.equal(room.participants, 4);
  assert.equal(
    room.exe_sha256,
    await digest(path.join(install, "Selecta.exe")),
  );
  assert.equal(
    room.clock_sha256,
    await digest(path.join(install, "SelectaClock.exe")),
  );
  assert(room.protected && room.m3u8 && room.replay_after_restart);
  for (const n of ["one", "two", "three", "four"]) {
    const dest = dir(folder, n);
    const trial = read(path.join(src, n, "circle-" + n + ".json"));
    assert(
      trial.ok &&
        trial.starts.join(",") === "1,1,1,1" &&
        !trial.misses &&
        !trial.late &&
        !trial.duringPlay,
    );
    const take = path.join(src, n, "Takes", trial.take);
    assert(!fs.existsSync(path.join(take, "output-holds.json")));
    save(path.join(dest, "trial.json"), cleanReport(trial));
    copy(take, dest, [
      "take.json",
      "room.json",
      "overviews.json",
      "master.wav",
      "display.jsonl",
      "levels.jsonl",
      "moves.jsonl",
    ]);
    if (n === "one") {
      const review = read(path.join(src, n, "circle-review.json"));
      assert(
        review.ok &&
          review.favorite &&
          review.masterPlayback &&
          review.missingRetryRefused,
      );
      save(path.join(top, "review.json"), cleanReport(review));
      for (const suffix of ["room.json", "csv", "actions.csv", "entries.csv"]) {
        const file = path.join(src, n, "Exports", trial.take + "." + suffix);
        if (fs.existsSync(file))
          log(file, path.join(top, "timeline." + suffix));
      }
    }
  }
  copy(path.join(src, "Reference"), dir(folder, "Reference"), [
    "sources.json",
    "mix.json",
    ...["one", "two", "three", "four"].map((t) => t + "-replay.json"),
    ...["aiff", "flac", "m4a", "webm"].flatMap((ext) => [
      "Same title." + ext,
      "Same title." + ext + ".f32",
    ]),
  ]);
  copy(src, top, [
    "folder.png",
    "picture.png",
    "restored.png",
    "passMenu.png",
    "passChoice.png",
  ]);
  save(path.join(top, "results.json"), cleanReport(room));
  console.log("PASS room", run, room.common_master);
} else if (task === "listeners") {
  const report = read(src + ".json");
  assert(
    report.ok &&
      report.private_cue &&
      report.blocked_early &&
      report.participants >= 20 &&
      report.extra_play_ms >= 30000,
  );
  save(path.join(dir("Room"), "participants.json"), report);
} else if (task === "room-presses") {
  const data = read(src + ".json");
  assert.equal(data.cases.length, 3);
  assert(data.cases.every((r) => r.presses.length === 100));
  const frames = { short: 576, extra: 1920, standard: 960 }[
    label || "standard"
  ];
  assert(frames && data.buffer_frames === frames);
  save(
    path.join(dir("Room"), label ? label + "-presses.json" : "presses.json"),
    data,
  );
} else if (task === "sample-rate") {
  const data = read(path.join(src, "sample-rate.json"));
  assert(data.length === 14);
  if (label === "before") {
    assert(data.some((t) => !t.ok));
    save(path.join(dir("Faults"), "sample-rate-before.json"), data);
  } else {
    assert(!label && data.every((t) => t.ok));
    save(path.join(dir("Formats"), "sample-rate.json"), data);
  }
} else if (task === "formats") {
  const cases = read(path.join(src, "formats.json"));
  assert(cases.length >= 39 && cases.every((c) => c.ok && c.ended));
  const long = read(path.join(from, label, "results.json"));
  const top = dir("Formats");
  save(path.join(top, "formats.json"), cases);
  save(path.join(top, "long.json"), long);
} else if (["desktop", "manual-set", "short-set", "extra-set"].includes(task)) {
  const stamp = read(path.join(src, "desktop.json"));
  const shared = label === "Shared";
  assert(shared || label === "Solo");
  const custom = task === "short-set" || task === "extra-set";
  if (custom) assert(shared);
  const buffer = task === "short-set" ? 12 : task === "extra-set" ? 40 : 20;
  const onBeat = stamp.scenario.endsWith("-beat-");
  assert.equal(
    stamp.scenario,
    (shared ? "setroom20-" : "set20-") +
      (onBeat ? "beat-" : custom ? task.replace(/set$/, "") : ""),
  );
  assert.equal(onBeat, task === "desktop");
  if (shared)
    assert.equal(
      stamp.clock_sha256,
      await digest(path.join(install, "SelectaClock.exe")),
    );
  assert.equal(
    stamp.exe_sha256,
    await digest(path.join(install, "Selecta.exe")),
  );
  assert.deepEqual(
    stamp.actors,
    label === "Solo" ? ["solo"] : ["host", "friend"],
  );
  assert(stamp.elapsed_s >= 1200);
  const group = {
    "short-set": "Short20",
    "extra-set": "Extra20",
    "manual-set": "Manual20",
    desktop: "Desktop20",
  }[task];
  const top = dir(group, label);
  save(path.join(top, "desktop.json"), stamp);
  if (label === "Shared") {
    const clocks = read(path.join(src, "action-clock.json"));
    assert.equal(clocks.max_offset_ms, 0);
    assert.equal(clocks.differences.length, 0);
    save(path.join(top, "action-clock.json"), clocks);
  }
  for (const side of stamp.actors) {
    const report = read(path.join(src, side, stamp.scenario + side + ".json"));
    assert(
      report.ok &&
        report.bars === 870 &&
        report.role === side &&
        !report.missed &&
        !report.late,
    );
    const p = path.join(src, side, "Takes", report.take);
    if (shared) {
      assert.equal(report.bufferMs, buffer);
      assert.equal(report.actor, side === "host" ? "dj-1" : "dj-2");
      assert.equal(report.local.length, 2);
      const other = read(
        path.join(
          src,
          side === "host" ? "friend" : "host",
          stamp.scenario + (side === "host" ? "friend" : "host") + ".json",
        ),
      );
      assert(report.local.every((id) => !other.local.includes(id)));
      assert(report.sent > 0 && report.received > 0);
      assert(
        !report.unprepared &&
          !report.holds &&
          !report.held &&
          !fs.existsSync(path.join(p, "output-holds.json")),
      );
    }
    const signal = read(path.join(p, "rotation.json"));
    const replay = read(path.join(p, "replayed.json"));
    if (onBeat) {
      assert(report.onBeat);
      assert.equal(signal.timing.queued, 23);
      assert.equal(signal.timing.worstAnchorFrames, 0);
      assert(signal.timing.worstPairFrames <= 1);
    }
    assert.deepEqual(signal.entries, [6, 12, 6, 12]);
    assert.deepEqual(signal.starts, [6, 6, 6, 6]);
    assert.deepEqual(signal.loadCounts, [5, 5, 5, 5]);
    assert.deepEqual(replay.entry_jumps_ABCD, signal.entries);
    assert.equal(replay.worst_absolute_sample_difference, 0);
    assert.equal(signal.masterSHA256, await digest(path.join(p, "master.wav")));
    assert.equal(signal.frames, report.frames);
    const writer = read(path.join(p, "writer.json"));
    assert(report.stallMs === 15000 && report.stallBar === 754);
    assert(
      report.backlogVisible &&
        report.drained &&
        report.pendingFrames > 8 * 48000,
    );
    assert(
      writer.frames === signal.frames &&
        writer.peak_pending_frames >= 14 * 48000,
    );
    assert(writer.peak_notes < writer.note_limit);
    assert(!fs.existsSync(path.join(p, "incomplete.json")));
    const dst = dir(group, label, side);
    save(path.join(dst, "writer.json"), writer);
    if (shared) copy(p, dst, ["room.json", "overviews.json"]);
    save(path.join(dst, "trial.json"), cleanReport(report));
    copy(p, dst, [
      "take.json",
      "levels.jsonl",
      "display.jsonl",
      "moves.jsonl",
      "master.wav",
      "rotation.json",
      "replayed.json",
    ]);
    assert.equal(
      signal.masterSHA256,
      await digest(path.join(dst, "master.wav")),
    );
    console.log("PASS packaged set", side, signal.frames);
  }
  if (label === "Shared")
    save(path.join(top, "aligned.json"), compareMasters(top));
} else if (task === "layout") {
  const design = dir("Design"),
    solo = dir("Four", "Solo");
  const four = read(path.join(src, "four", "four.json"));
  const restored = read(path.join(src, "four", "restore.json"));
  const small = read(path.join(src, "small", "small.json"));
  const preview = read(path.join(src, "preview", "preview.json"));
  assert(four.ok && restored.ok && small.ok && preview.ok);
  assert.equal(four.focus.deck, "3");
  assert.deepEqual(restored.restored, four.independent);
  assert.deepEqual(four.switchedPanes, [4, 2, 3, 1]);
  assert.equal(four.cueBurst, true);
  assert.equal(four.dragUpdates, 102);
  assert.equal(four.paired.length, 2);
  assert.equal(restored.cueCD.length, 2);
  const points = read(path.join(src, "four", "collection.json")).moments[
    restored.original
  ];
  assert.deepEqual(
    points.map((m) => m.at),
    restored.moments,
  );
  assert(points.every((m) => m.favorite && m.note.length > 10));
  save(path.join(design, "moments.json"), points);
  for (const boxes of [
    four.opening,
    four.reset,
    four.loaded,
    small.opening,
    small.compact,
  ]) {
    assert.equal(boxes.overflow.length + boxes.obscured.length, 0);
    assert.equal(boxes.fillOffset, 0);
  }
  const ids = [
    "four-Empty",
    "Panes",
    "Tiled",
    "Compact",
    "FourPlaying",
    "FourReplay",
    "ReplayNotes",
    "Customize",
    "Browse",
    "Split",
    "Performance",
    "FiveKnobs",
    "SharedKnobs",
    "QuietKnobs",
    "SliderNames",
    "FullKnobs",
    "FourBanks",
    "LoopPads",
    "JumpSetup",
    "ImportXML",
    "Columns",
    "PlayCounts",
    "CueLayers",
    "Refresh",
    "RefreshedCues",
    "LinkedPads",
  ];
  const fx = read(path.join(src, "fx", "fx.json"));
  assert.equal(fx.rows.length, 4);
  assert.deepEqual(fx.labels.QuietKnobs, [0, 0]);
  assert.deepEqual(fx.labels.FullKnobs, [20, 0]);
  assert.equal(fx.labels.SharedKnobs[1], 2);
  assert(fx.privateCue.phones > 0 && fx.privateCue.master === 0);
  const signals = [
    "off",
    "filter",
    "space",
    "dub_echo",
    "crush",
    "pitch",
    "noise",
  ];
  assert.deepEqual(
    fx.stages.map((s) => s.fx),
    signals,
  );
  const compare = path.join(src, "fx", "Takes", fx.take);
  const checkFx = read(path.join(compare, "replayed.json"));
  assert(
    checkFx.interior_effect_seeks >= 3 &&
      checkFx.worst_absolute_sample_difference < 1e-6,
  );
  copy(compare, dir("Color", "Solo"), [
    "take.json",
    "moves.jsonl",
    "levels.jsonl",
    "display.jsonl",
    "readers.jsonl",
    "master.wav",
    "replayed.json",
  ]);
  const banks = read(path.join(src, "instruments", "instruments.json"));
  const xml = read(path.join(src, "collection", "importxml.json"));
  const refresh = read(path.join(src, "collection", "relink.json"));
  for (const [name, details] of Object.entries({
    fx,
    instruments: banks,
    importxml: xml,
    relink: refresh,
  })) {
    assert(details.ok);
    save(path.join(design, name + ".json"), cleanReport(details));
    const folder = ["instruments", "fx"].includes(name) ? name : "collection";
    copy(path.join(src, folder), design, [
      name + ".mp4",
      name + "-pictures.json",
      name + "-sources.json",
    ]);
  }
  assert.equal(xml.plays, "43");
  assert.equal(refresh.plays, "52");
  assert.deepEqual(banks.beats, [1, 2, 3, 4, 1]);

  copy(
    path.join(src, "Pictures"),
    design,
    ids.map((id) => id + ".png"),
  );
  for (const [name, report] of Object.entries({
    four,
    restore: restored,
    small,
    preview,
  })) {
    save(path.join(design, name + ".json"), cleanReport(report));
  }
  copy(path.join(src, "four"), design, [
    "four.mp4",
    "restore.mp4",
    "four-pictures.json",
    "restore-pictures.json",
  ]);
  const take = path.join(src, "four", "Takes", four.take);
  const proof = read(path.join(take, "four-check.json"));
  const replay = read(path.join(take, "replayed.json"));
  assert.equal(replay.worst_absolute_sample_difference, 0);
  assert.deepEqual(replay.entry_jumps_ABCD, [1, 1, 2, 1]);
  assert(
    proof.isolated_monitor_frames > 24000 && proof.simultaneous_frames > 24000,
  );
  copy(take, solo, [
    "take.json",
    "levels.jsonl",
    "display.jsonl",
    "moves.jsonl",
    "master.wav",
    "four-check.json",
    "replayed.json",
  ]);
  for (const ext of [".csv", ".entries.csv", ".actions.csv"]) {
    fs.copyFileSync(
      path.join(src, "four", "Exports", four.take + ext),
      path.join(solo, "timeline" + ext),
    );
  }
  console.log("PASS layout, solo and restore", run);
} else if (task === "fourroom") {
  for (const side of ["host", "friend"]) {
    const folder = path.join(src, side);
    const r = read(path.join(folder, "quad-" + side + ".json"));
    assert(r.ok && r.starts.join(",") === "1,1,1,1");
    assert.deepEqual(r.before, ["host", "friend", "host", "friend"]);
    assert.deepEqual(r.after, ["host", "friend", "host", "host"]);
    assert.deepEqual(r.cue, [false, false, side === "host", side === "friend"]);
    const take = path.join(folder, "Takes", r.take);
    const target = dir("Four", side === "host" ? "Host" : "Friend");
    const fx = path.join(folder, "Takes", r.fxTake);
    const proof = read(path.join(fx, "replayed.json"));
    assert(
      proof.interior_effect_seeks >= 2 &&
        proof.worst_absolute_sample_difference < 1e-6,
    );
    copy(fx, dir("Color", side === "host" ? "Host" : "Friend"), [
      "take.json",
      "moves.jsonl",
      "levels.jsonl",
      "display.jsonl",
      "readers.jsonl",
      "master.wav",
      "replayed.json",
    ]);
    const replay = read(path.join(take, "replayed.json"));
    assert.equal(replay.worst_absolute_sample_difference, 0);
    assert.deepEqual(replay.entry_jumps_ABCD, [1, 1, 1, 1]);
    save(path.join(target, "trial.json"), cleanReport(r));
    copy(take, target, [
      "take.json",
      "levels.jsonl",
      "display.jsonl",
      "moves.jsonl",
      "master.wav",
      "four-check.json",
      "replayed.json",
    ]);
  }
  console.log("PASS four channel handoff", run);
} else if (task === "ui" || task === "screen") {
  const target = dir("Screen");
  copy(src, target, [
    "fresh.mp4",
    "resume.mp4",
    "comparison.json",
    "timeline-match.json",
    "fresh-clock.txt",
    "resume-clock.txt",
    "fresh-sources.json",
    "resume-sources.json",
    "fresh-frames.json",
    "resume-frames.json",
  ]);
  for (const mode of ["fresh", "resume"]) {
    const v = read(path.join(src, mode + ".json"));
    assert(v.ok);
    save(path.join(target, mode + ".json"), cleanReport(v));
  }
  const rows = read(path.join(src, "resume.json")).saved;
  for (const r of rows) {
    const old = path.join(src, "Takes", r.name);
    assert(
      !r.info.wav &&
        r.info.replay &&
        !fs.existsSync(path.join(old, "master.wav")),
    );
    copy(old, dir("Screen", "Takes", r.name), [
      "take.json",
      "display.jsonl",
      "moves.jsonl",
      "levels.jsonl",
    ]);
    if (fs.existsSync(path.join(old, "readers.jsonl")))
      copy(old, dir("Screen", "Takes", r.name), ["readers.jsonl"]);
  }
  const e = path.join(src, "Exports");
  for (const name of [
    "example.csv",
    "example.entries.csv",
    "example.actions.csv",
  ]) {
    assert.equal(
      await digest(path.join(e, name)),
      await digest(
        path.join(install, "Example", name.replace("example", "timeline")),
      ),
    );
  }
  if (task === "ui") {
    const probed = read(path.join(src, "silent-probe", "probe.json"));
    const { running, detail, separate } = probed.loaded.audio;
    const playing = probed.loaded.view.board.decks.map((x) => x.playing);
    assert(probed.ok && running && !separate && !playing.some(Boolean));
    save(path.join(target, "paused-wasapi.json"), {
      running,
      detail,
      separate,
      playing,
      clock_frame: probed.loaded.view.at,
    });
  } else {
    const upgrade = read(path.join(src, "upgrade.json"));
    const exe = await digest(path.join(install, "Selecta.exe"));
    assert.equal(upgrade.current.toLowerCase(), exe);
    assert(!fs.existsSync(path.join(target, "paused-wasapi.json")));
    save(path.join(target, "upgrade.json"), upgrade);
  }
  console.log("PASS", task, run);
} else if (task === "pair") {
  for (const side of ["host", "friend"]) {
    const result = read(path.join(src, side, side + ".json"));
    assert(result.ok && result.missed === 0);
    save(path.join(dir("WindowsPair"), side + ".json"), cleanReport(result));
  }
  console.log("PASS", task, run);
} else if (task === "response") {
  const r = read(path.join(src, "response", "response.json"));
  const c = read(path.join(src, "controls", "controls.json"));
  assert(r.ok && c.ok && r.milliseconds.length === 100);
  save(path.join(dir("Controls"), label + ".json"), cleanReport(r));
  save(path.join(dir("Controls"), "controls.json"), cleanReport(c));
  console.log("PASS", r.within20, r.worst);
} else if (task === "live") {
  const room = label?.startsWith("Room");
  const mode = room ? label.slice(4) : label;
  const dest = room
    ? label
    : mode === "Beat"
      ? "BeatWindows"
      : mode === "FLX10"
        ? "ControllerWindows"
        : "LiveWindows";
  if (room) {
    assert(["Double", "Buttons", "FLX10"].includes(mode));
    const hashes = {};
    for (const file of ["Selecta.exe", "SelectaClock.exe"]) {
      hashes[file] = await digest(path.join(install, file));
      for (const role of ["host", "friend"])
        assert.equal(
          await digest(path.join(src, "app-" + role, file)),
          hashes[file],
        );
    }
    save(path.join(dir(dest), "binaries.json"), hashes);
  }
  for (const firstRecorder of ["host", "friend"]) {
    const folder = path.join(src, firstRecorder);
    const sync = read(path.join(folder, "gesture-clock.json"));
    assert.equal(sync.misses.length + sync.offsets.length, 0);
    if (room) {
      const result = read(path.join(folder, "aligned.json"));
      assert(result.matching_stereo && result.frames > 69 * 48000);
      assert.equal(result.firstRecorder, firstRecorder);
      copy(folder, dir(dest, firstRecorder + "-first"), ["aligned.json"]);
    }
    copy(folder, dir(dest, firstRecorder + "-first"), [
      "gesture-clock.json",
      "action-clock.json",
    ]);
    for (const side of ["host", "friend"]) {
      const role =
        (firstRecorder === "host" ? "duet-" : "flip-") +
        (room ? "room-" : "") +
        (mode === "Beat" || mode === "Double"
          ? "beat-"
          : mode === "FLX10"
            ? "flx10-"
            : "") +
        side;
      const p = path.join(src, firstRecorder, side);
      const r = read(path.join(p, role + ".json"));
      assert(r.ok);
      const target = dir(dest, firstRecorder + "-first", side);
      assert(!r.missed && r.starts.join(",") === "1,1");
      if (mode === "FLX10") checkControllerPair(side, r);
      if (room) {
        assert.equal(r.firstRecorder, firstRecorder);
        assert.equal(r.actor, side === "host" ? "dj-1" : "dj-2");
        assert(
          !r.duringPlay && !r.misses && !r.late && r.sent > 0 && r.received > 0,
        );
        const t = path.join(p, "Takes", r.take);
        assert(!fs.existsSync(path.join(t, "output-holds.json")));
        copy(t, target, ["room.json", "overviews.json"]);
      }
      if (mode === "Beat" || mode === "Double") {
        const proof = read(path.join(p, "Takes", r.take, "live.json"));
        assert.equal(proof.timing, "beat");
        assert.equal(r.late, 0);
        assert.equal(proof.bMasterSeconds, 794483 / 48000);
      }
      save(path.join(target, "trial.json"), cleanReport(r));
      copy(path.join(p, "Takes", r.take), target, [
        "live.json",
        "take.json",
        "master.wav",
        "display.jsonl",
        "moves.jsonl",
        "levels.jsonl",
        "replayed.json",
      ]);
    }
  }
  console.log("PASS", task, run);
} else
  throw Error(
    "Expected check, controller, controller-plus, set, desktop, layout, fourroom, ui, screen, recovery, pair, live, fault, loadfault, ordinary, tool, scale or response",
  );
