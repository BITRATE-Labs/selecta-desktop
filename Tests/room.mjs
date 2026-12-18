// Portable checks of the original-signal recordings, without opening any devices.
// The rehearsal labor is done by the packaged test runs. This code independently
// reads their saved files and checks the shared sample intervals.
import { buildRoot } from "../Scripts/release-path.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { compareMasters } from "./aligned-masters.mjs";
import { checkRoomAudio } from "./room-audio.mjs";
import { checkHandoffs } from "./membership.mjs";
import { startLines } from "./start-lines.mjs";
import { checkRoomLoad } from "./player.mjs";

const read = (file) =>
  JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const sum = (file) => sha(fs.readFileSync(file));
const app = path.resolve(buildRoot + "/Selecta");
const root = path.resolve(buildRoot + "/Evidence");
const appHashes = {
  exe_sha256: sum(path.join(app, "Selecta.exe")),
  clock_sha256: sum(path.join(app, "SelectaClock.exe")),
};
const readLog = (file) =>
  fs
    .readFileSync(file, "utf8")
    .trim()
    .split(/\r?\n/)
    .map((row) => JSON.parse(row));

function capture(dir) {
  const book = read(path.join(dir, "room.json"));
  const meta = read(path.join(dir, "take.json"));
  assert.equal(meta.room_frame, book.origin);
  assert(!("judge" in meta || "references" in book));
  const raw = fs.readFileSync(path.join(dir, "master.wav"));
  assert.equal(raw.toString("ascii", 0, 4), "RIFF");
  assert.equal(raw.toString("ascii", 8, 16), "WAVEfmt ");
  assert.equal(raw.readUInt16LE(22), 2);
  assert.equal(raw.readUInt32LE(24), 48000);
  assert.equal(raw.readUInt16LE(34), 32);
  assert.equal(raw.toString("ascii", 60, 64), "data");
  assert.equal(raw.readUInt32LE(64), meta.frames * 8);
  assert.equal(raw.length, meta.frames * 8 + 68);
  assert(!fs.existsSync(path.join(dir, "output-holds.json")));
  return {
    origin: book.origin,
    end: book.origin + meta.frames,
    body: raw.subarray(68),
    meta,
    book,
  };
}

function aligned(wavs, expected) {
  const start = Math.max(...wavs.map((w) => w.origin));
  const end = Math.min(...wavs.map((w) => w.end));
  const frames = end - start;
  assert(frames > 96000);
  const bodies = wavs.map((w) =>
    w.body.subarray((start - w.origin) * 8, (end - w.origin) * 8),
  );
  assert(
    bodies[0].some((v) => v !== 0),
    "Silent masters",
  );
  for (const body of bodies.slice(1))
    assert(body.equals(bodies[0]), "Mismatch between room master samples");
  const digest = sha(bodies[0]);
  assert.equal(expected.frames, frames);
  assert.equal(expected.sha256, digest);
  assert.equal(expected.start ?? expected.origin, start);
  return frames;
}

function membership(extra = false) {
  const top = path.join(root, extra ? "MembershipExtra" : "Membership");
  const proof = read(path.join(top, "results.json"));
  assert.equal(proof.buffer_ms, extra ? 40 : 20);
  for (const [k, h] of Object.entries(appHashes)) assert.equal(proof[k], h);
  assert.equal(proof.participants, 5);
  assert.deepEqual(proof.delays_ms, [13, 47, 5, 9, 11]);
  const jumps = proof.clock_handoffs;
  assert(
    proof.creator_process_exited &&
      jumps.length === 3 &&
      jumps[0] < jumps[1] &&
      jumps[1] < jumps[2],
  );
  assert.deepEqual(proof.leadership, ["dj-1", "dj-3", "dj-2", "dj-3"]);
  const names = ["one", "two", "three", "four", "five"];
  const recordings = names.map((n, i) => {
    const folder = path.join(top, n);
    const t = read(path.join(folder, "trial.json"));
    const recording = capture(folder);
    assert.deepEqual(t.starts, [1, 1, 1, 1]);
    assert.equal(t.role, "dj-" + (i + 1));
    assert.equal(t.role, recording.meta.actor);
    assert.equal(t.removed, i > 2);
    assert.deepEqual(t.cuts, jumps.slice(0, [1, 3, 3, 2, 0][i]));
    assert.deepEqual(t.timing, proof.checks[n]);
    for (const v of ["misses", "during", "late", "reconnects"])
      assert.equal(t.timing[v], 0);
    const { book, origin } = recording;
    if (!i)
      assert(t.progress.total > 0 && t.progress.available === t.progress.total);
    if (i !== 4) {
      assert.deepEqual(
        book.leaders.map(([, who]) => who),
        proof.leadership.slice(0, t.cuts.length + 1),
      );
      assert.deepEqual(
        book.leaders.slice(1).map(([at]) => at + origin),
        t.cuts,
      );
    }
    if (i === 1) {
      assert.deepEqual(
        checkHandoffs(folder, path.join(app, "Crate"), t),
        proof.oracle,
      );
      assert.equal(proof.oracle.deliberately_shifted_rejected, 6);
    }
    return recording;
  });
  for (const kind of ["replayOnly", "wavOnly"]) {
    const folder = path.join(top, "four", kind);
    const meta = read(path.join(folder, "take.json"));
    assert.deepEqual(meta, proof.independent[kind]);
    assert.equal(meta.actor, "dj-4");
    assert.equal(meta.replay, kind === "replayOnly");
    assert.equal(meta.wav, !meta.replay);
    assert.equal(fs.existsSync(path.join(folder, "master.wav")), meta.wav);
    assert.equal(fs.existsSync(path.join(folder, "moves.jsonl")), meta.replay);
    if (meta.replay) {
      assert.equal(
        meta.room_frame,
        read(path.join(folder, "room.json")).origin,
      );
      assert(meta.frames > 0);
    } else {
      const audio = fs
        .readFileSync(path.join(folder, "master.wav"))
        .subarray(68);
      assert(
        audio.length === 8 * meta.frames &&
          meta.frames > 48000 &&
          audio.some((n) => n),
      );
      for (const p of recordings.slice(0, 3)) {
        const start = (meta.room_frame - p.origin) * 8;
        assert(
          start > 0 &&
            p.body.subarray(start, start + audio.length).equals(audio),
        );
      }
    }
  }
  const shared = proof.common_master;
  aligned(recordings.slice(0, 4), shared.first);
  const all = aligned(recordings.slice(1, 3), shared.all_changes);
  aligned(recordings.slice(1, 4), shared.after_creator_quit);
  const late = aligned(recordings.slice(1), shared.late_arrival);
  assert(
    shared.all_changes.start < jumps[0] &&
      shared.all_changes.start + all > jumps[2],
  );
  assert(recordings[0].end < jumps[1] && recordings[4].origin > jumps[1]);
  for (const [file, buffer] of [
    ["handoff", 960],
    ["handoff-short", 576],
    ["handoff-extra", 1920],
  ]) {
    if (extra !== (buffer === 1920)) continue;
    const trial = read(path.join(root, "Membership", file + ".json"));
    assert.equal(trial.buffer_frames, buffer);
    assert(
      trial.ok &&
        trial.original_clock_exited &&
        trial.preserved_private_cue &&
        trial.access_checks &&
        trial.independent_roles &&
        trial.declined,
    );
    assert(
      trial.direct_removal &&
        trial.vote_removal &&
        trial.retired_invites === 2 &&
        trial.vote_threshold === 2,
    );
    assert(trial.partially_shared_tracks > 0);
    assert(
      trial.unreachable.old_clock_preserved &&
        trial.unreachable.stale_accept_rejected &&
        trial.unreachable.recovered_at > trial.unreachable.failed_at,
    );
    assert.deepEqual(trial.starts, [1, 1, 1, 1]);
    for (const row of [
      ...trial.handoff,
      ...trial.late_arrival,
      ...trial.after_vote,
    ]) {
      assert(
        row.frames > 0 &&
          row.during_play === 0 &&
          row.late === 0 &&
          row.unprepared === 0,
      );
    }
  }
  return {
    handoffs: jumps,
    matchedFrames: all,
    newArrival: late,
    unreachable: true,
  };
}
function usage() {
  const data = read(path.join(root, "Usage", "results.json"));
  assert.equal(data.exe_sha256, appHashes.exe_sha256);
  const cases = data.cases;
  assert.deepEqual(
    cases.map((t) => t.before.status),
    ["off", "isolated", "off"],
  );
  assert.deepEqual(
    cases.map((t) => t.after.status),
    ["isolated", "off", "off"],
  );
  assert.deepEqual(
    cases.map((t) => t.after.enabled),
    [true, false, false],
  );
  assert.deepEqual(
    cases.map((t) => t.after.configured),
    [true, false, false],
  );
  assert.equal(cases[1].before.region, "eu");
  assert(!JSON.stringify(data).includes("phc_"));
  return "Local preferences and two restarts. Test networking disabled.";
}
function group(loaded = false) {
  const top = path.join(root, loaded ? "BusyRoom" : "Room");
  const summary = read(path.join(top, "results.json"));
  for (const [k, h] of Object.entries(appHashes)) assert.equal(summary[k], h);
  assert.equal(Boolean(summary.load), loaded);
  if (loaded) checkRoomLoad(summary.load, appHashes.exe_sha256);
  assert.equal(summary.participants, 4);
  assert.equal(summary.reconnects, 1);
  assert(summary.protected && summary.m3u8 && summary.replay_after_restart);
  const clients = ["one", "two", "three", "four"];
  const ids = clients.map((n) => read(path.join(top, n, "trial.json")).id);
  assert.equal(new Set(ids).size, 4);
  const audio = checkRoomAudio(top);
  assert.equal(audio.soloCue, summary.cue_only_frames);
  assert.deepEqual(
    read(path.join(top, "Reference", "sources.json")).map((t) => t.id),
    ids,
  );
  const waves = clients.map((n) => {
    const dir = path.join(top, n);
    const p = read(path.join(dir, "trial.json"));
    const wave = capture(dir);
    assert.equal(wave.meta.actor, p.role);
    assert.equal(p.starts.join(","), "1,1,1,1");
    assert.deepEqual(p.edits, ids);
    assert(!p.late && !p.misses && !p.duringPlay);
    for (const id of ids) assert(wave.book.tracks.some((t) => t.id === id));
    const aiff = wave.book.tracks.find((t) => t.id === ids[0]);
    assert.deepEqual(
      [aiff.title, aiff.artist, aiff.key],
      ["Same title", "Signal one", "Dm"],
    );
    const pressed = readLog(path.join(dir, "moves.jsonl")).find(
      (e) => e.change.op === "play" && e.change.side === 0,
    );
    assert.equal(pressed.board.decks[0].marks.bpm, 174);
    assert.equal(wave.book.people.length, 4);
    assert(!JSON.stringify(wave.book).includes("selecta2/"));
    if (n === "one") assert(p.privateProtected);
    else assert(p.independentClock);
    if (n === "two") assert(p.hover);
    if (n === "four") {
      assert.equal(p.reconnected, 1);
      assert.deepEqual(p.playlist, [ids[3], ids[3]]);
    }
    return wave;
  });
  const full = aligned(waves, summary.common_master);
  aligned(waves.slice(0, 3), summary.including_first_play);
  const moves = readLog(path.join(top, "two", "moves.jsonl"));
  const kicks = moves.filter((e) => e.change.op === "play");
  assert.equal(kicks.length, 4);
  assert.equal(kicks[0].change.side, 1);
  const opened = moves.find(
    (x) => x.change.op === "fader" && x.change.side === 1 && x.change.value > 0,
  ).at;
  assert.equal(opened - kicks[0].at, summary.cue_only_frames);
  assert(summary.cue_only_frames > 12000);
  assert(!waves[1].body.subarray(0, opened * 8).some(Boolean));
  assert(
    waves[1].body.subarray(opened * 8, opened * 8 + 960 * 8).some(Boolean),
  );
  const reopened = read(path.join(top, "review.json"));
  assert(
    reopened.favorite &&
      reopened.masterPlayback &&
      reopened.missingRetryRefused,
  );
  return full;
}

function example() {
  const wav = fs.readFileSync(path.join(app, "Example", "master.wav"));
  assert.equal(wav.toString("ascii", 60, 64), "data");
  const body = wav.subarray(68);
  assert.equal(body.length, 3177931 * 8);
  return body;
}

function doubles() {
  const expected = example();
  const hash = sha(expected);
  let masters = 0;
  for (const [dir, mode, rate] of [
    ["DoubleFriend", "room", 8],
    ["DoubleSolo", "solo", 1],
    ["DoubleRoom", "room", 1],
  ]) {
    const p = path.join(root, dir);
    const captures = read(path.join(p, "captures.json"));
    assert.equal(captures.mode, mode);
    assert.equal(captures.results.length, mode === "solo" ? 1 : 2);
    for (const result of captures.results) {
      const sub = path.join(p, result.role);
      const capture = fs.readFileSync(path.join(sub, "master.wav"));
      assert.equal(result.clockMultiplier, rate);
      assert.equal(result.masterSHA256, sha(capture));
      assert.equal(result.teeSHA256, sum(path.join(p, result.role + ".f32")));
      assert(capture.subarray(68).equals(expected));
      const analysis = read(path.join(sub, "verified.json"));
      assert.equal(analysis.actor, result.role.toLowerCase());
      assert.deepEqual(analysis.B_passages, [
        [2118621, 2648276],
        [2913103, 3177931],
      ]);
      assert.equal(analysis.B_master_seconds, 794483 / 48000);
      assert.equal(
        read(path.join(sub, "replayed.json")).worst_absolute_sample_difference,
        0,
      );
      masters++;
    }
  }
  return { masters, stereoFrames: expected.length / 8, pcm_sha256: hash };
}

// A gesture may miss its musical target even if all masters agree.
// Reconstruct each gesture from both independent logs and their clock origins.
function scoreGestures(moves, origin, proof, expected) {
  const target = new Map([
    ["0play", [0]],
    ["1play", [16]],
    ["0low", [32]],
    ["1low", [32]],
    ["1fader", [32, 40, 44]],
    ["1pause", [48]],
    ["0pause", [50]],
  ]);
  const first = moves[0].at;
  assert.equal(first, proof.aStart);
  const applied = moves.map((m, i) => {
    const { side, op, value } = m.change;
    const bar = target.get(side + op)?.shift();
    assert(bar !== undefined);
    assert.equal(m.who, "dj-" + (side + 1));
    const wanted = first + Math.round((bar * 240 * 48000) / 174);
    const error = m.at - wanted;
    const recorded = expected.applied[i];
    assert.equal(recorded.actual_frame, m.at);
    assert.equal(recorded.expected_frame, wanted);
    assert.equal(recorded.offset_ms, error / 48);
    assert(Math.abs(error) * 174 < 30 * 48000);
    return { at: m.at + origin, side, op, value, error };
  });
  for (const bars of target.values()) assert.equal(bars.length, 0);
  const mark = (side) => {
    const start = moves.find(
      (m) => m.change.side === side && m.change.op === "play",
    );
    const deck = start.board.decks[side];
    assert.equal(deck.marks.cue, deck.pos);
    assert.equal(start.at, side ? proof.bStart : proof.aStart);
    return start.at + deck.marks.drop - deck.pos;
  };
  const low = (side) =>
    applied.find((v) => v.side === side && v.op === "low").at;
  const musical = {
    drop_frames: mark(1) - mark(0),
    bass_swap_frames: low(1) - low(0),
    worst_target_frames: Math.max(...applied.map((m) => Math.abs(m.error))),
  };
  assert.equal(musical.drop_frames / 48, proof.dropDifferenceMs);
  assert.equal(musical.bass_swap_frames / 48, proof.bassChangeDifferenceMs);
  return { applied, musical };
}

function timed(folder) {
  const results = {};
  assert.deepEqual(read(path.join(root, folder, "binaries.json")), {
    "Selecta.exe": appHashes.exe_sha256,
    "SelectaClock.exe": appHashes.clock_sha256,
  });
  for (const ref of ["host", "friend"]) {
    const dir = path.join(root, folder, ref + "-first");
    const buttons = read(path.join(dir, "gesture-clock.json"));
    assert(
      buttons.disjoint_collections &&
        !buttons.misses.length &&
        !buttons.offsets.length,
    );
    assert.equal(buttons.quantized, folder === "RoomDouble");
    assert.equal(
      buttons.input,
      folder === "RoomFLX10" ? "simulated FLX10 MIDI" : "keyboard and mouse",
    );
    assert.deepEqual(buttons.delay_ms, { host: 13, friend: 47 });
    let scored;
    assert.equal(read(path.join(dir, "action-clock.json")).max_offset_ms, 0);
    const files = new Set();
    const waves = ["host", "friend"].map((side, i) => {
      const stem = path.join(dir, side);
      const trial = read(path.join(stem, "trial.json"));
      for (const song of trial.local) {
        assert(!files.has(song));
        files.add(song);
      }
      assert(
        trial.ok &&
          !trial.missed &&
          !trial.misses &&
          !trial.late &&
          !trial.duringPlay,
      );
      assert.equal(trial.local.length, 2);
      assert.equal(trial.firstRecorder, ref);
      assert.equal(trial.starts.join(","), "1,1");
      assert(trial.received > 0 && trial.sent > 0);
      const wave = capture(stem);
      assert.equal(wave.meta.actor, "dj-" + (i + 1));
      assert.equal(trial.actor, wave.meta.actor);
      const proof = read(path.join(stem, "live.json"));
      const moves = readLog(path.join(stem, "moves.jsonl")).filter((e) =>
        ["play", "pause", "low", "fader"].includes(e.change.op),
      );
      assert.equal(moves.length, 9);
      const check = scoreGestures(
        moves,
        wave.origin,
        proof,
        buttons.buttons[side],
      );
      if (scored)
        assert.deepEqual(check, scored, "Different room action frames");
      else scored = check;
      assert.equal(
        check.musical.worst_target_frames / 48,
        buttons.worst_absolute_ms,
      );
      assert(moves.every((e) => !!e.change.next_beat === buttons.quantized));
      assert(
        proof.worstSignalError < 0.000035 && proof.worstMeterError < 0.000035,
      );
      assert.equal(proof.firstBBlock.b, 0);
      assert.equal(proof.firstBBlock.phones > 0, i === 1);
      assert.equal(proof.bEntries.length, 2);
      assert(proof.bEntries[1][0] > proof.bEntries[0][1]);
      if (buttons.quantized) {
        const bar = (n) => proof.aStart + Math.round((n * 240 * 48000) / 174);
        assert.deepEqual(proof.bEntries, [
          [bar(32), bar(40)],
          [bar(44), bar(48)],
        ]);
        assert.equal(proof.bStart, bar(16));
        assert.equal(proof.bMasterSeconds, 794483 / 48000);
        assert.equal(proof.bPlaySeconds, (bar(48) - bar(16)) / 48000);
        assert.equal(proof.bassChangeDifferenceMs, 0);
        // The desktop starts its own recorder earlier, but the complete
        // 48 bars measured from first Play must equal the independent score.
        const take = wave.body.subarray(8 * bar(0), 8 * bar(48));
        assert(
          take.equals(example()),
          "Desktop mix differs from the offline score",
        );
        results.pcm_sha256 = sha(take);
      }
      assert.equal(
        read(path.join(stem, "replayed.json")).worst_absolute_sample_difference,
        0,
      );
      return wave;
    });
    const record = read(path.join(dir, "aligned.json"));
    assert(record.matching_stereo && record.firstRecorder === ref);
    assert.equal(buttons.firstRecorder, ref);
    assert(waves[0].origin !== waves[1].origin);
    assert.equal(waves[0].origin < waves[1].origin ? "host" : "friend", ref);
    results[ref] = aligned(waves, record);
    (results.gestures ??= {})[ref] = scored.musical;
  }
  return results;
}

function crowd() {
  const stress = read(path.join(root, "Room", "participants.json"));
  assert.equal(stress.buffer_frames, 960);
  assert(stress.ok && stress.blocked_early && stress.private_cue);
  assert(stress.participants >= 20);
  assert(stress.extra_play_ms >= 30000);
  const minimum = 48 * stress.extra_play_ms;
  assert.equal(stress.before_departure.length, stress.participants - 1);
  assert.equal(stress.after_departure.length, stress.participants - 2);
  const { available, prepared, pages, focus } = stress.first_ready;
  assert.equal(focus, stress.seek);
  assert(
    available[0] > 0 &&
      available[0] < focus &&
      available[1] > focus &&
      prepared < pages,
  );
  // One DJ joins after the initial attack.
  assert.equal(stress.press_us.length, stress.participants - 1);
  assert(stress.press_us.every((t) => t >= 0 && t < 100000));
  assert.equal(
    stress.callback_spread_us,
    Math.max(...stress.press_us) - Math.min(...stress.press_us),
  );
  for (const stage of [stress.before_departure, stress.after_departure]) {
    assert.equal(new Set(stage.map((x) => x.who)).size, stage.length);
    assert(
      stage.every(
        (x) =>
          x.frames >= minimum && x.audible_frames > 0 && x.sha256.length === 64,
      ),
    );
  }
  for (const p of [
    ...stress.before_departure,
    ...stress.after_departure,
    stress.comparison,
  ]) {
    assert(!p.during_play && !p.late && !p.unprepared);
  }
  return {
    participants: stress.participants,
    spread_us: stress.callback_spread_us,
  };
}

function presses(mode = "standard") {
  const file = mode === "standard" ? "presses.json" : mode + "-presses.json";
  const run = read(path.join(root, "Room", file));
  assert.equal(
    run.buffer_frames,
    { short: 576, standard: 960, extra: 1920 }[mode],
  );
  assert.equal(run.rate, 48000);
  assert.deepEqual([run.cue_block, run.peer_block], [240, 192]);
  assert.deepEqual(
    run.cases.map((x) => x.injected_outbound_ms),
    [0, 13, 47],
  );
  function summary(times) {
    times.sort((a, b) => a - b);
    return {
      min_us: times[0],
      median_us: times[49],
      p95_us: times[94],
      worst_us: times[99],
      within_20ms: times.filter((x) => x <= 20000).length,
    };
  }
  return run.cases.map((r) => {
    assert.equal(r.private_warmups, 5);
    assert.equal(r.presses.length, 100);
    const v = r.comparison;
    assert(v.audible_frames > 10000 && v.sha256.length === 64);
    assert(!v.late && !v.holds && !v.unprepared && !v.reconnects);
    assert.equal(v.attacks.length, 105);
    let previous = 0,
      last = 0;
    for (const [i, h] of r.presses.entries()) {
      assert.equal(h.number, i + 1);
      assert(h.cue_frame > previous && h.press_us > last);
      assert.equal(h.cue_frame, h.peer_frame);
      assert(h.cue_us >= 0 && h.peer_us >= 0);
      const [side, begin] = v.attacks[i + 5];
      assert.equal(side, 1);
      assert(h.peer_frame >= begin && h.peer_frame < begin + run.peer_block);
      previous = h.peer_frame;
      last = h.press_us + Math.max(h.cue_us, h.peer_us);
    }
    assert.deepEqual(r.cue, summary(r.presses.map((h) => h.cue_us)));
    assert.deepEqual(r.peer, summary(r.presses.map((h) => h.peer_us)));
    assert.deepEqual(
      r.callback_spread,
      summary(r.presses.map((h) => Math.abs(h.cue_us - h.peer_us))),
    );
    return {
      outbound_ms: r.injected_outbound_ms,
      starts: r.presses.length,
      mix_frame_difference: 0,
      cue: r.cue,
      peer: r.peer,
      callback_spread: r.callback_spread,
    };
  });
}

function formats() {
  const p = path.join(root, "Formats");
  const cases = read(path.join(p, "formats.json"));
  assert(cases.length >= 39);
  assert(
    cases.every(
      (r) =>
        r.ok &&
        r.ended &&
        Math.min(...r.correlation) > 0.991 &&
        r.correct_tones === 16,
    ),
  );
  const aiff = cases.filter((r) => /\.aif[cf]?$/i.test(r.file));
  assert(aiff.length >= 6);
  assert(
    aiff.every(
      (r) => r.frames === 96000 && r.tags.bpm === 174 && r.tags.key === "Am",
    ),
  );
  const rates = read(path.join(p, "sample-rate.json"));
  assert.deepEqual(
    rates.map((r) => [r.rate, r.tone]),
    [
      [44100, 1000],
      [44100, 15000],
      [44100, 10000],
      [44100, 19000],
      [48000, 15000],
      [48000, 21000],
      [22050, 500],
      [22050, 8500],
      [32000, 5000],
      [32000, 13000],
      [96000, 18000],
      [96000, 30000],
      [192000, 32000],
      [192000, 82000],
    ],
  );
  for (const t of rates) {
    assert(t.ok && t.error_db < -60);
    assert(t.tone > 24000 ? t.output_db < -60 : Math.abs(t.output_db) < 0.01);
  }
  const extended = read(path.join(p, "long.json"));
  assert.deepEqual(
    extended.matches.map((x) => x.frames).sort((a, b) => a - b),
    [59, 68].map((m) => m * 60 * 48000),
  );
  for (const t of extended.matches) {
    assert(t.ended);
    assert.deepEqual(
      t.samples.map((s) => s.frame),
      [0, t.frames / 2, t.frames - 480],
    );
  }
  return {
    cases: cases.length,
    aiff: aiff.length,
    long: extended.matches.length,
    rate_checks: rates.length,
    peak_error_db: Math.max(...rates.map((t) => t.error_db)),
  };
}

// The two time bases stay separate. readMs and toClickMs use the window
// clock. Musical offsets come exclusively from the recorded sample times.
const playObservations = {};
function full(onBeat = true, buffer = 20) {
  const where =
    buffer === 12
      ? "Short20"
      : buffer === 40
        ? "Extra20"
        : onBeat
          ? "Desktop20"
          : "Manual20";
  const pair = path.join(root, where, "Shared");
  const measured = compareMasters(pair);
  assert.deepEqual(measured, read(path.join(pair, "aligned.json")));
  assert(measured.comparedFrames >= 57600000);
  const clock = read(path.join(pair, "action-clock.json"));
  assert(!clock.differences.length && !clock.max_offset_ms);
  for (const [role, actor] of [
    ["solo", "solo"],
    ["host", "dj-1"],
    ["friend", "dj-2"],
  ]) {
    if (buffer !== 20 && role === "solo") continue;
    const top = role === "solo" ? path.join(root, where, "Solo") : pair;
    const launch = read(path.join(top, "desktop.json"));
    assert(launch.elapsed_s >= 1200);
    assert.equal(launch.exe_sha256, appHashes.exe_sha256);
    const dir = path.join(top, role);
    const s = read(path.join(dir, "trial.json"));
    const take = read(path.join(dir, "take.json"));
    const tone = read(path.join(dir, "rotation.json"));
    const writer = read(path.join(dir, "writer.json"));
    assert(s.stallMs === 15000 && s.stallBar === 754);
    assert(s.backlogVisible && s.pendingFrames > 8 * 48000 && s.drained);
    assert(writer.frames === take.frames);
    assert(writer.peak_pending_frames >= 14 * 48000);
    assert(writer.peak_pending_frames <= writer.batch_frames * writer.batches);
    assert(writer.peak_notes < writer.note_limit);
    const events = readLog(path.join(dir, "moves.jsonl"));
    assert.equal(s.onBeat, onBeat);
    assert.equal(s.zero, events.find((e) => e.change.op === "play").at);
    const timing = startLines(events, true, onBeat ? "beat" : "manual");
    assert.deepEqual(timing, tone.timing);
    const taps = timing.checks.filter(
      (t, i) =>
        i > 0 && (role === "solo" || t.deck % 2 === (role === "host" ? 1 : 0)),
    );
    assert.deepEqual(
      s.startButtons.map((t) => [t.bar, t.deck]),
      taps.map((t) => [t.bar, t.deck]),
    );
    for (const [i, p] of s.startButtons.entries()) {
      const expected = s.zero + Math.round((p.bar * 4 * 48000 * 60) / 174);
      assert.equal(p.leftMs, (expected - p.observedFrame) / 48);
      assert(
        p.readMs >= 0 &&
          p.toClickMs >= 0 &&
          p.observedFrame <= s.zero + taps[i].at,
      );
    }
    const observations = taps.map((t, i) => ({
      bar: t.bar,
      deck: t.deck,
      viewBeforeTargetMs: s.startButtons[i].leftMs,
      readMs: s.startButtons[i].readMs,
      viewToClickMs: s.startButtons[i].toClickMs,
      offsetFrames: t.relativeToOpening,
      pairOffsetFrames: t.pairOffset,
    }));
    const sorted = observations.toSorted(
      (a, b) => Math.abs(a.offsetFrames) - Math.abs(b.offsetFrames),
    );
    const pairs = observations.filter((t) => t.pairOffsetFrames !== null);
    playObservations[where + "/" + role] = {
      starts: observations.length,
      maxReadMs: Math.max(...observations.map((t) => t.readMs)),
      maxViewToClickMs: Math.max(...observations.map((t) => t.viewToClickMs)),
      medianAbsoluteOffsetFrames: Math.abs(
        sorted[Math.floor(sorted.length / 2)].offsetFrames,
      ),
      worstTarget: sorted.at(-1),
      worstSpacing: pairs
        .sort(
          (a, b) => Math.abs(a.pairOffsetFrames) - Math.abs(b.pairOffsetFrames),
        )
        .at(-1),
    };
    if (onBeat)
      assert(s.startButtons.every((t) => t.leftMs > 0 && t.leftMs < 345));
    const during = events
      .filter((e) => e.at > s.stallAt && e.at < s.stallAt + s.stallMs * 48)
      .map((e) => [e.change.side, e.change.op, e.change.value]);
    assert.deepEqual(during, [
      [1, "fader", 0],
      [1, "fader", 0.6],
    ]);
    const replay = read(path.join(dir, "replayed.json"));
    assert(s.ok && !s.late && !s.missed);
    if (role !== "solo") {
      assert.equal(launch.clock_sha256, appHashes.clock_sha256);
      assert.equal(s.bufferMs, buffer);
      assert(!s.duringPlay && !s.holds && !s.unprepared);
      assert(s.received > 0 && s.sent > 0);
      assert.equal(s.actor, actor);
      assert.equal(s.local.length, 2);
    }
    assert.equal(take.actor, actor);
    assert.equal(tone.frames, take.frames);
    assert.equal(tone.overlaps, 11);
    assert.equal(tone.attacks.length, 24);
    assert.deepEqual(tone.loadCounts, [5, 5, 5, 5]);
    assert.deepEqual(tone.starts, [6, 6, 6, 6]);
    assert.deepEqual(tone.entries, [6, 12, 6, 12]);
    assert.equal(replay.worst_absolute_sample_difference, 0);
    const digest = crypto.createHash("sha256");
    const fd = fs.openSync(path.join(dir, "master.wav"), "r");
    try {
      const b = Buffer.alloc(4 * 1024 * 1024);
      while (true) {
        const n = fs.readSync(fd, b);
        if (!n) break;
        digest.update(b.subarray(0, n));
      }
    } finally {
      fs.closeSync(fd);
    }
    assert.equal(digest.digest("hex"), tone.masterSHA256);
  }
  return measured.comparedFrames;
}
// A recovered file and a clean physical output are different claims. In this
// rehearsal only the first receiver pauses. Both files must retain the same
// fader moves from the other participant inside each pause.
function recovery() {
  const folder = path.join(root, "Recorder");
  const load = (...parts) => read(path.join(folder, ...parts));
  const run = load("desktop.json");
  for (const [k, value] of Object.entries(appHashes))
    assert.equal(run[k], value);
  assert.equal(run.scenario, "setroompilot-beat-recovery-");
  const report = load("recovery.json");
  const timing = load("action-clock.json");
  assert(
    report.liveAudioInterrupted && report.recordingsIdenticalAfterFirstPlay,
  );
  assert.deepEqual(timing.differences, []);
  assert.equal(report.actions, timing.actions);
  assert.equal(report.sampleRate, 48000);
  const count = Math.round((54 * 4 * 60 * report.sampleRate) / 174);
  assert.equal(report.comparedStereoFrames, count);
  const gaps = load("host", "output-holds.json");
  const blocks = load("host", "output-recovery.json");
  assert.equal(gaps.length, 2);
  assert.equal(report.recovered.length, gaps.length);
  for (const name of ["output-holds.json", "output-recovery.json"]) {
    assert(!fs.existsSync(path.join(folder, "friend", name)));
  }
  let reference;
  for (const role of ["host", "friend"]) {
    const take = load(role, "take.json");
    const analysis = load(role, "rotation.json");
    const queue = load(role, "writer.json");
    const replay = load(role, "replayed.json");
    const log = readLog(path.join(folder, role, "moves.jsonl"));
    const origin = log.find((e) => e.change.op === "play").at;
    assert.equal(origin, timing[role + "_start"]);
    assert.deepEqual(analysis.timing, startLines(log, false, "beat"));
    assert.equal(replay.worst_absolute_sample_difference, 0);
    assert.equal(queue.frames, take.frames);
    assert(queue.peak_pending_frames >= 14 * 48000);
    const wav = fs.readFileSync(path.join(folder, role, "master.wav"));
    assert.equal(wav.length, 68 + 8 * take.frames);
    assert.equal(sha(wav), analysis.masterSHA256);
    const stereo = wav.subarray(68 + 8 * origin, 68 + 8 * (origin + count));
    assert.equal(stereo.length, 8 * count);
    assert.equal(sha(stereo), report.alignedSha256);
    if (reference) assert(reference.equals(stereo));
    reference = stereo;
    for (const [n, [frame, duration]] of gaps.entries()) {
      const event = report.recovered[n];
      assert.equal(event.request.ms, [185, 245][n]);
      assert.equal(frame, event.silenceAt);
      assert.equal(duration, event.deviceWaitFrames);
      const mixed = blocks
        .filter(([time]) => time >= frame && time < frame + 24000)
        .reduce((sum, [, size]) => sum + size, 0);
      assert(mixed > 0 && mixed <= duration && mixed === event.mixedAfterWait);
      const start = frame - timing.host_start;
      const faders = log.filter(
        (e) =>
          e.who === "dj-2" &&
          e.change.op === "fader" &&
          e.at - origin >= start &&
          e.at - origin < start + duration,
      );
      assert.deepEqual(
        faders.map((e) => e.at - origin),
        [event.friendFaderFrame - timing.host_start],
      );
    }
  }
  return { matchingFrames: count, deliberatePauses: gaps.length };
}

const tasks = {
  doubles,
  formats,
  recovery,
  group,
  busy: () => group(true),
  membership,
  membershipExtra: () => membership(true),
  usage,
  crowd,
  presses,
  shortPresses: () => presses("short"),
  extraPresses: () => presses("extra"),
  RoomDouble: () => timed("RoomDouble"),
  RoomButtons: () => timed("RoomButtons"),
  RoomFLX10: () => timed("RoomFLX10"),
  full,
  manual: () => full(false),
  short: () => full(false, 12),
  extra: () => full(false, 40),
};
const args = process.argv.slice(2);
const report = { ...appHashes };
for (const name of args.length ? args : Object.keys(tasks)) {
  assert(Object.hasOwn(tasks, name));
  report[name] = tasks[name]();
}
if (Object.keys(playObservations).length)
  report.playObservations = playObservations;
console.log(JSON.stringify(report, null, 2));
