// Verify only the stored, synthetic player evidence. No app launch or personal profile.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const eq = assert.deepEqual;

export const trials = {
  "auto-library": {
    report: "library.json",
    pictures: ["connected", "current", "empty", "library"],
  },
  tempo: {
    report: "results.json",
    pictures: [
      "deck-defaults",
      "grid",
      "automatic-cues",
      "other-key",
      "mix",
      "output",
      "headphones",
      "saved-cues",
    ],
  },
  tracklist: {
    report: "proof.json",
    pictures: ["edit-labels", "review-labels"],
  },
  "wave-pixels": { report: "pixel-report.json", pictures: [] },
  faders: {
    report: "travel.json",
    pictures: [
      "1280-720-100",
      "1700-1125-125",
      "1920-1080-100",
      "1920-1080-125",
      "1920-1080-150",
      "2560-1440-125",
      "3840-2160-150",
      "3840-2160-200",
    ],
  },
  "library-resize": {
    report: "library-resize.json",
    pictures: [
      "desktop",
      "full-hd",
      "large",
      "locked",
      "more-tracks",
      "more-waves",
      "quad",
      "rows",
      "small",
    ],
  },
  "midi-learn": {
    report: "midi-learn.json",
    pictures: [
      "assign",
      "choose",
      "compact",
      "conflict",
      "edit",
      "large",
      "listen",
      "saved",
    ],
  },
  diagnostics: {
    report: "results.json",
    pictures: ["connections", "listener", "report"],
  },
  services: {
    report: "results.json",
    pictures: [
      "connect",
      "event",
      "incompatible",
      "linked",
      "local-beatport",
      "my-sets",
      "playlist",
      "profile",
      "unresolved",
    ],
  },
  group: {
    report: "group-results.json",
    pictures: ["group-preview", "group-ready"],
  },
  updates: {
    report: "results.json",
    pictures: ["available", "installed", "ready"],
  },
  motion: {
    report: "motion.json",
    pictures: [],
  },
  pressure: {
    report: "pressure.json",
    pictures: [],
  },
  "clock-rates": {
    report: "clock-rates.json",
    pictures: [],
  },
};

function inspectLayout(suite) {
  const travel = suite.faders;
  eq(travel.moves.length, 47);
  eq(travel.synced, Array(6).fill(174));
  for (const side of [1, 2, 3, 4]) {
    for (const move of ["fader 0", "fader 1", "pitch 0.01", "pitch 0"]) {
      assert(travel.moves.includes(side + " " + move));
    }
  }
  eq(Object.keys(travel.layout).length, 8);
  for (const row of Object.values(travel.layout)) {
    for (const kind of ["tempo", "channel"]) {
      const heights = row[kind];
      eq(heights.length, 4);
      assert(Math.min(...heights) >= (kind === "channel" ? 68 : 90));
      assert(Math.max(...heights) - Math.min(...heights) < 1);
      eq(row[kind + "Misses"], []);
      assert(row[kind + "Offset"] < 1);
    }
  }
  const full = travel.layout["1920-1080-100"];
  assert(full.tracks >= 15 && full.tempo[0] >= 120 && full.channel[0] >= 100);
  const resize = suite["library-resize"],
    c = resize.cases;
  assert(resize.locked_after_restart);
  eq(c.quad.tracks.length, 4);
  eq(c.rows.tracks.length, 2);
  eq(c["more-waves"].decks, c["more-tracks"].decks);
  assert(
    c["more-waves"].waves > c.desktop.waves &&
      c.desktop.waves > c["more-tracks"].waves,
  );
  assert(c["more-tracks"].tracks[0] > c["more-waves"].tracks[0]);
  const library = suite["auto-library"];
  eq(
    [
      library.records,
      library.lists,
      library.folders,
      library.references,
      library.cues,
    ],
    [18539, 581, 13, 40997, 17787],
  );
  assert(
    library.sourceUntouched && library.mockedReader && library.empty.empty,
  );
  for (const screen of [library.first, library.restart]) {
    assert(screen.ok && screen.firstVisible >= 8 && screen.domRows < 120);
    eq(screen.index.records, library.records);
  }
  const [first, other, repeat] = library.restart.copy;
  assert(first === repeat && first !== other && library.first.first === first);
  return { full_hd: full, auto_library_rows: library.records };
}

function inspectInputs(suite, base) {
  const midi = suite["midi-learn"];
  assert(midi.simulated && midi.restored && midi.controls >= 300);
  for (const trial of Object.values(midi.cases)) {
    eq(trial.blocked, []);
    eq(trial.overflow, []);
    assert(trial.targets >= 130);
  }
  eq(midi.proof.assigned, ["a.play", "b.fader", "c.padhold1"]);
  for (const key of [
    "heldPreview",
    "oldMuted",
    "oneStart",
    "sameCC",
    "staleBlocked",
  ])
    assert(midi.proof[key]);
  const d = suite.diagnostics;
  assert(
    d.simulated &&
      d.preview_matched &&
      d.messages === 216 &&
      d.retained === 128,
  );
  eq(d.protection, { afterClose: 0, blocked: true, stale: true, starts: 1 });
  const raw = fs.readFileSync(
    path.join(base, "diagnostics", "diagnostic.json"),
  );
  eq(hash(raw), d.report_sha256);
  const check = JSON.parse(raw);
  assert(
    check.test_profile &&
      check.audio.simulated &&
      check.session.kind === "solo",
  );
  eq(check.midi.events.length, 128);
  eq(check.midi.dropped_from_report, 88);
  return {
    learn_targets: midi.cases.choose.targets,
    assignable_actions: midi.controls,
  };
}

function inspectServices(suite, app) {
  const updates = suite.updates;
  for (const k of [
    "fixture",
    "prepared",
    "canceled",
    "disabled",
    "profile_kept",
    "staged_exe_started",
  ])
    assert(updates[k]);
  eq(updates.matched, 58);
  eq(updates.local_signature, "Ed25519");
  eq(
    updates.zip_sha256,
    hash(fs.readFileSync(path.join(app, "..", "Selecta-win-x64.zip"))),
  );
  const ux = suite.services;
  assert(ux.fixtures && ux.staleBlocked && ux.removed && ux.incompatible);
  eq(ux.restart, ux.playlist);
  eq(ux.setReview, {
    matchedEventLink: true,
    observation: false,
    sharedRows: 1,
    staleRejected: 4,
  });
  eq(ux.beatport, { afterLink: 4, afterUnlink: 3, afterChoosingExisting: 4 });
  eq(ux.build, updates.release);
  eq(ux.build.network, ux.room.network);
  assert(
    ux.room.profile.slug && ux.room.width === 64 && ux.lineup.includes("b2b"),
  );
  const group = suite.group;
  // These isolated windows finish independently. Check both failure modes.
  eq(group.blocked.toSorted(), ["damaged", "revoked"]);
  eq(group.playlist, [group.local_private_file, group.local_private_file]);
  eq(group.offline_frames, 288000);
  eq(group.copies, 1);
  return {
    service_fixtures: true,
    build: ux.build,
    update_files: updates.matched,
  };
}

function inspectTiming(folder, trial) {
  const trace = read(path.join(folder, "trace.json"));
  const re = read(path.join(folder, "replayed.json"));
  const master = fs.readFileSync(path.join(folder, "master.wav")).subarray(68);
  eq(hash(master), trial.audio_digest);
  eq(master.length / 8, trial.audio_frames);
  eq(re.duration_frames, trial.audio_frames);
  eq(re.worst_absolute_sample_difference, 0);
  assert(re.entry_jumps_ABCD.slice(-2).every((n) => n >= 3));
  assert(trial.simulated_audio && trace.ok && trace.looped && trace.late === 0);
  eq(trace.stop[0], trace.stop[1]);
  eq(trace.replacements, trial.replacements);
  eq(new Set(trace.replacements.map((t) => t.id)).size, 4);
  for (const row of trace.replacements)
    assert(
      row.ms > 0 && row.bytes > 0 && row.bytes % 4 === 0 && row.bytes <= 256000,
    );
  eq(trace.stalls.length, 5);
  const draws = trace.stalls.map(([a, b]) => {
    assert(b - a >= 95);
    return trace.frames.filter(([t, n]) => a < t && t < b && n === 4).length;
  });
  eq(draws, trial.draws_during_window_stall);
  assert(draws.every((n) => n > 0));
  for (const [phase, [a, b]] of Object.entries(trace.phases)) {
    const row = trial.cases[phase];
    const frames = trace.frames.filter(
      ([at, n]) => a <= at && at <= b && n > 0,
    );
    const times = trace.screen.filter((t) => t >= a && t <= b);
    for (const [stamps, check] of [
      [frames.map((f) => f[0]), row.worker],
      [times, row.window],
    ]) {
      eq(check.count, stamps.length);
      const hz = (1000 * (stamps.length - 1)) / (stamps.at(-1) - stamps[0]);
      assert(Math.abs(hz - check.hz) < 0.051);
    }
    eq(
      row.tasks_over_50ms,
      trace.tasks.filter(([t]) => a <= t && t <= b).length,
    );
    assert(
      row.motion_error_p95_ms < 3 &&
        row.layout_median_ms < 8 &&
        row.worker.hz >= 0.8 * row.window.hz,
    );
  }
  eq(trace.blocks.length, trial.render.blocks);
  const timings = trace.blocks.map(([frame, a, b], i) => {
    if (i > 0) eq(frame - trace.blocks[i - 1][0], 240);
    return (b - a) / 1000;
  });
  eq(Math.max(...timings), trial.render.work_ms_max);
  eq(timings.filter((t) => t >= 5).length, trial.render.work_over_period);
  assert(trial.render.work_ms_p99 < 2.5 && timings.length > 1600);
  if (trial.browser) {
    eq([trial.browser.records, trial.browser.playlists], [18539, 581]);
    eq(trace.browser.times.length, 24);
    eq(trace.browser.sorts.length, 3);
    assert(
      trial.webgl.draws >= 45 &&
        trial.encoder.frames >= 240 &&
        trial.loopback.megabits_per_second > 10,
    );
  }
  return {
    worst_render_ms: trial.render.work_ms_max,
    worker_during_stall: draws,
    browse_hz: trial.cases.browse?.worker.hz,
    replay_frames: re.duration_frames,
  };
}

// A busy run only counts if it was busy from launch through the last write.
// The graphics worker also has a timeout, independent of the wall-clock trace.
export function checkRoomLoad(load, exe) {
  eq(load.exe, exe);
  assert(
    load.from_ms <= load.launch_ms &&
      load.launch_ms < load.flushed_ms &&
      load.flushed_ms <= load.to_ms,
    "Room capture outside the workload",
  );
  assert(
    load.webgl.ms >= load.to_ms - load.from_ms,
    "Graphics workload too short",
  );
  assert(load.encoder.frames >= 240 && load.loopback.megabits_per_second >= 60);
  assert(load.webgl.draws >= 45);
  eq([load.browser.records, load.browser.playlists], [18539, 581]);
}

// Read the raw float bus independently of the timing observations in the
// captured report. Shared frames are compared only by their saved origins.
function inspectRates(folder, trial) {
  eq(trial.source_rates, [44100, 48000]);
  eq(trial.room_hz, 48000);
  assert(trial.simulated_devices);
  const checks = [];
  for (const scenario of ["rates-44", "rates-48"]) {
    const result = trial.results[scenario];
    const load = read(path.join(folder, scenario, "load.json"));
    eq(load, result.load);
    checkRoomLoad(load, trial.exe);
    const programs = [];
    for (const [side, name] of ["host", "friend"].entries()) {
      const row = result[name],
        prefix = path.join(folder, scenario, name);
      const raw = read(path.join(prefix, scenario + "-" + name + ".json"));
      const rate = (scenario === "rates-44") === (side === 0) ? 44100 : 48000;
      eq(row.rate, rate);
      eq(raw.rate, rate);
      eq(
        raw.edit,
        hash(fs.readFileSync(path.join(prefix, "Input", "Calibrate.wav"))),
      );
      eq(raw.starts, [1, 1]);
      assert(
        raw.ok &&
          raw.bytes > 0 &&
          raw.late === 0 &&
          raw.duringPlay === 0 &&
          raw.misses === 0,
      );
      const block = read(path.join(prefix, "device-blocks.json"));
      const device = fs.readFileSync(path.join(prefix, "device.f32"));
      eq(hash(device), row.device_sha);
      eq(device.length, 16 * row.device_frames);
      eq(
        block.reduce((n, [size]) => n + size, 0),
        row.device_frames,
      );
      eq(
        [...new Set(block.map(([size]) => size))].sort(),
        rate === 44100 ? [220, 221] : [240],
      );
      const take = path.join(prefix, "Takes", raw.take);
      const master = fs
        .readFileSync(path.join(take, "master.wav"))
        .subarray(68);
      eq(hash(master), row.recorder_sha);
      const start = read(path.join(take, "room.json")).origin;
      programs.push({ start, end: start + master.length / 8, master });
      const moves = fs
        .readFileSync(path.join(take, "moves.jsonl"), "utf8")
        .trim()
        .split(/\r?\n/)
        .map(JSON.parse);
      const starts = moves
        .filter((e) => e.change.op === "play")
        .map((e) => start + e.at);
      eq(starts, row.start_frames);
      for (const deck of [0, 1]) {
        const stops = moves.filter(
          (e) => e.change.side === deck && e.change.op === "pause",
        );
        eq(
          stops.map((e) => start + e.at),
          [row.stop_frame],
        );
        eq(raw.stopped[deck], row.stop_frame - starts[deck]);
        eq(
          row.beats[deck] * 24000,
          row.stop_frame - (deck ? row.entry_frame : starts[0]),
        );
      }
      assert(row.stop_frame - starts[0] < 16 * 48000);
      assert(starts[0] < starts[1] && starts[1] < row.entry_frame);
      assert(
        row.playback_worst_pair_skew_us < 250 &&
          row.master_worst_pair_skew_us < 200,
      );
      const other = 3 - side;
      let max = 0;
      for (let i = 0; i < row.device_frames; i++) {
        eq(
          device.readFloatLE(i * 16 + other * 4) === 0,
          true,
          "unexpected remote cue signal",
        );
        max = Math.max(
          max,
          Math.abs(device.readFloatLE(i * 16 + (2 + side) * 4)),
        );
      }
      assert(max > 0.1);
      eq(row.monitor_beats, row.beats[side] + row.cue_only_beats);
      if (side) assert(row.cue_only_beats > 0);
    }
    eq(result.host.start_frames, result.friend.start_frames);
    eq(result.host.entry_frame, result.friend.entry_frame);
    eq(result.host.stop_frame, result.friend.stop_frame);
    const start = Math.max(...programs.map((p) => p.start)),
      end = Math.min(...programs.map((p) => p.end));
    const joint = programs.map((p) =>
      p.master.subarray((start - p.start) * 8, (end - p.start) * 8),
    );
    assert(joint[0].equals(joint[1]) && end - start > 48000 * 8);
    eq(result.identical, {
      start,
      frames: end - start,
      sha256: hash(joint[0]),
    });
    checks.push({
      frames: end - start,
      skew_us: Math.max(
        result.host.playback_worst_pair_skew_us,
        result.friend.playback_worst_pair_skew_us,
      ),
    });
  }
  return checks;
}

function inspectDesk(suite, base) {
  const s = suite.tempo;
  assert(
    s.restoredWindow &&
      s.minimized &&
      s.originalUnchanged &&
      s.manualPhraseAndMemory,
  );
  assert(s.idleFolderAnalysis && s.heldWhilePlaying && s.wroteBoth);
  eq(s.storedTab, "loop");
  const beat = (60 * 48000) / 174;
  const phrase = Math.round(s.freshGrid.grid + 120 * beat),
    bass = Math.round(s.freshGrid.grid + 128 * beat);
  eq(s.cueTiming.phrase, phrase);
  eq(s.cueTiming.bass, bass);
  eq(s.cueTiming.otherDeck, bass);
  eq(s.saved, [
    { at: phrase, name: "Drop phrase" },
    { at: bass, name: "Bass" },
  ]);
  eq(s.recordedPreviewPeak, 0);
  assert(s.previewRange[1] - s.previewRange[0] >= 4800);
  eq(s.headphones.low, 4);
  assert(s.master.compressor && s.master.eq.mid === 2);
  assert(Math.abs(s.freshGrid.grid - 10224) < 480 && s.freshGrid.bpm === 174);
  eq(
    s.moved.map((m) => [m.mode, m.deck]),
    [
      ["detail", 1],
      ["detail", 2],
      ["overview", 1],
      ["overview", 2],
    ],
  );
  assert(s.moved.every((m) => Math.abs(m.phaseErrorBeats) < 1e-5));
  const match = read(path.join(base, "tempo", "compare.json"));
  eq(match.duration_frames, s.frames);
  eq(match.worst_absolute_sample_difference, 0);
  const t = suite.tracklist;
  const file = fs.readFileSync(path.join(base, "tracklist", "Tracklist.json"));
  eq(hash(file), t.export_sha256);
  assert(t.unchanged && t.private_omitted);
  eq(JSON.parse(file), t.export);
  eq(t.export, {
    version: 1,
    sampleRate: 48000,
    frames: 3177931,
    entries: [
      { label: "Night Tide", start: 0, end: 3177931 },
      { label: "Signal Blue", start: 2118621, end: 2648276 },
      { label: "Signal Blue", start: 2913103, end: 3177931 },
    ],
  });
  eq(t.trim.frames, 3028000);
  eq(t.trim.entries, [
    { label: "Night Tide", start: 0, end: 3028000 },
    { label: "Signal Blue", start: 2841103, end: 3028000 },
  ]);
  const px = suite["wave-pixels"];
  eq(px.expected, 348);
  const samples = read(path.join(base, "wave-pixels", "pixels.json"));
  assert(samples.length >= 170);
  const video = path.join(base, "wave-pixels", "lanes.mp4");
  eq(hash(fs.readFileSync(video)), px.video_sha256);
  for (const scenario of ["steady", "window", "sliders"]) {
    const v = px.scenarios[scenario];
    assert(
      Math.abs(v.pixelsPerSecond / px.expected - 1) < 0.1 &&
        v.maxChangeGapMs < 90,
    );
  }
  eq(px.stalls.length, 5);
  assert(px.stalls.every((v) => v.different >= 2 && v.pixels > 8));
  return {
    wave_pixels_hz: px.scenarios.steady.captureHz,
    tracklist_frames: t.export.frames,
    auto_grid: s.freshGrid,
    restored_phase: s.moved,
    replay_error: match.worst_absolute_sample_difference,
  };
}

export function player(app, proof) {
  const base = path.join(proof, "Player");
  const exe = hash(fs.readFileSync(path.join(app, "Selecta.exe")));
  const suite = {};
  let captures = 0;
  for (const [name, { report, pictures }] of Object.entries(trials)) {
    const folder = path.join(base, name);
    const trial = read(path.join(folder, report));
    eq(trial.exe || trial.exe_sha256 || trial.app, exe);
    suite[name] = trial;
    if (!pictures.length) continue;
    const index = read(path.join(folder, "images.json"));
    eq(Object.keys(index).sort(), pictures.slice().sort());
    for (const tag of pictures) {
      const b = fs.readFileSync(path.join(folder, tag + ".png"));
      eq(b.readUInt32BE(0), 0x89504e47);
      const actual = hash(b);
      eq(actual, index[tag]);
      if (trial.photos) eq(actual, trial.photos[tag]);
      if (name === "faders")
        eq(
          [b.readUInt32BE(16), b.readUInt32BE(20)],
          tag.split("-").slice(0, 2).map(Number),
        );
      captures++;
    }
  }
  return {
    captures,
    ...inspectDesk(suite, base),
    ...inspectLayout(suite),
    ...inspectInputs(suite, base),
    ...inspectServices(suite, app),
    motion: inspectTiming(path.join(base, "motion"), suite.motion),
    pressure: inspectTiming(path.join(base, "pressure"), suite.pressure),
    device_rates: inspectRates(
      path.join(base, "clock-rates"),
      suite["clock-rates"],
    ),
  };
}
