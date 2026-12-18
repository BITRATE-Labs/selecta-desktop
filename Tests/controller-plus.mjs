// Independent checks. This verifier reads byte captures, timeline rows,
// the final master and the original 16-bit demo. It does not import a mixer.
import { buildRoot } from "../Scripts/release-path.mjs";
import fs from "node:fs";
import process from "node:process";
import console from "node:console";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
// At normal speed a beat jump can leave the needle between PCM frames. The
// v4 playback contract uses a 48-sample Blackman-windowed sinc at that point.
// Evaluate it directly in double precision, with no phase table or DSP code.
// Old recordings used the straight line between the two adjacent frames.
function expectedSource(wav, start, at, channel, version) {
  const left = Math.floor(at);
  const fraction = at - left;
  const last = (wav.length - start) / 4 - 1;
  const readAt = (i) =>
    wav.readInt16LE(start + Math.max(0, Math.min(last, i)) * 4 + channel * 2) /
    32768;
  if (!fraction) return readAt(left);
  if (version < 4)
    return readAt(left) * (1 - fraction) + readAt(left + 1) * fraction;
  let total = 0,
    value = 0;
  for (let frame = left - 23; frame <= left + 24; frame++) {
    const z = (at - frame) * Math.PI;
    const window = 0.42 + 0.5 * Math.cos(z / 24) + 0.08 * Math.cos(z / 12);
    const weight = (window * Math.sin(z)) / z;
    total += weight;
    value += weight * readAt(frame);
  }
  return value / total;
}
export function plusEvidence(root, crate) {
  const read = (name) =>
    fs
      .readFileSync(path.join(root, name), "utf8")
      .replace(/^\uFEFF/, "")
      .trim();
  const report = (name) => JSON.parse(read(name + ".json"));
  const first = report("flx10-plus"),
    restart = report("flx10-restart");
  assert(
    first.ok &&
      restart.ok &&
      first.take === restart.original &&
      restart.retry !== restart.original,
  );
  assert(
    first.faderDefaultOff &&
      first.oneStart &&
      restart.faderRemembered &&
      restart.outputsRemembered &&
      restart.audioDisarmed &&
      restart.partHistory &&
      restart.reviewLocked,
  );
  assert.match(first.take, /^take-[0-9]+-[a-f0-9]+$/);
  const raw = fs.existsSync(path.join(root, "Takes"));
  assert(
    first.disconnectMuted && first.portIsolation && restart.portRemembered,
  );
  assert(first.paneSwitch && first.customJumpLights && restart.marksRemembered);
  const logs = fs
    .readdirSync(path.join(root, "Checks"))
    .filter((name) => /^FLX10-[0-9]+\.json$/.test(name));
  assert.equal(logs.length, 1);
  const checked = JSON.parse(read(path.join("Checks", logs[0])));
  assert(checked.simulated && checked.count === 267 && checked.dropped === 0);
  assert.match(first.activeInputGuard, /inputs/);
  assert.equal(checked.jumps.afterMessage, 11);
  assert.equal(checked.jumps.cards.length, 16);
  assert.equal(checked.rows[9].target, null);
  assert.equal(checked.rows.length, checked.count);
  for (const [idx, card] of checked.jumps.cards.entries()) {
    const layer = 1 + Math.floor(idx / 4),
      shifted = !!(idx & 2),
      page = 1 + (idx % 2);
    assert.deepEqual(
      [card.deck, card.shift, card.page],
      [layer, shifted, page],
    );
    assert.deepEqual(
      card.beats,
      [-1, 1, -4, 4, -16, 16, -64, 64].map(
        (n) => n * page * (shifted ? -1 : 1),
      ),
    );
    assert.equal(card.taps.length, 8);
    for (const [slot, tap] of card.taps.entries()) {
      assert.deepEqual(tap, {
        presses: 1,
        releases: 1,
        held: false,
        suppressed: 0,
        interrupted: 0,
        unmatched: 0,
      });
      const status = 151 + 2 * (layer - 1) + Number(shifted);
      const note = 32 + 8 * (page - 1) + slot;
      const row = checked.rows
        .slice(11)
        .find((r) => r.bytes[0] === status && r.bytes[1] === note && r.down);
      assert.deepEqual(row.bank, [2, page - 1]);
      assert.equal(
        row.target,
        "abcd"[layer - 1] + "." + (shifted ? "shiftpad" : "pad") + (slot + 1),
      );
    }
  }
  assert.deepEqual(
    checked.rows.slice(0, 8).map((r) => r.bytes),
    [
      [144, 11, 127],
      [144, 11, 0],
      [151, 41, 127],
      [151, 41, 0],
      [176, 19, 1],
      [176, 51, 1],
      [182, 9, 64],
      [182, 41, 1],
    ],
  );
  assert.equal(checked.rows[0].target, "a.play");
  assert.deepEqual(checked.rows[2].bank, [2, 1]);
  assert.equal(checked.rows[5].target, "a.fader");
  assert.equal(checked.rows[7].target, "mix.booth");
  assert.equal(checked.rows[7].value, 8193 / 16383);
  assert.deepEqual(first.check.capture.last, checked.rows[7]);
  assert.deepEqual(
    first.check.illuminated,
    [144, 145, 146, 147].map((s) => [s, 11, 127]),
  );
  const sub = raw ? path.join("Takes", first.take) + path.sep : "";
  const exp = raw ? path.join("Exports", first.take) : "timeline";
  const actions = (name) => {
    const [headers, ...data] = read(exp + name + ".csv").split(/\r?\n/);
    const keys = headers.split(",");
    assert.equal(keys.length, new Set(keys).size);
    return data.map((row) => {
      const fields = row.split(",");
      assert.equal(fields.length, keys.length);
      return Object.fromEntries(keys.map((k, i) => [k, fields[i]]));
    });
  };
  const moves = actions(".actions"),
    levels = actions("");
  const jsonl = (file) =>
    read(sub + file + ".jsonl")
      .split(/\r?\n/)
      .map(JSON.parse);
  const events = jsonl("moves"),
    blocks = jsonl("levels");
  const replay = report(sub + "replayed");
  const version = report(sub + "take").version;
  assert(
    Number.isInteger(version) && version >= 1 && version <= 4,
    "Unknown playback version",
  );
  assert(
    replay.worst_absolute_sample_difference < 1e-6 &&
      replay.interior_effect_seeks > 0,
  );
  assert.equal(moves.length, events.length);
  assert.equal(levels.length, blocks.length);
  const traffic = first.wire.flatMap((e) => e.packets);
  assert.equal(first.packets, traffic.length);
  const pressed = (s, n) =>
    traffic.some(
      ([channel, note, v]) => s === channel && n === note && v === 127,
    );
  for (const n of [13, 14, 15, 57, 82, 93, 102, 112, 113, 120])
    assert(pressed(0x90, n), "missing " + n);
  for (const n of [27, 28, 29, 30, 31, 32, 36, 106, 107, 108, 124, 125])
    assert(pressed(0x96, n), "missing " + n);
  assert(pressed(0x92, 114) && pressed(0x92, 70) && pressed(0x94, 21));
  for (const [channel, note, value] of [
    [0x90, 13, 0],
    [0x90, 14, 127],
    [0x90, 15, 127],
    [0x92, 13, 127],
    [0x92, 14, 0],
    [0x92, 15, 0],
    [0x96, 36, 127],
    [0x96, 27, 127],
    [0x96, 28, 127],
    [0x96, 29, 127],
  ]) {
    assert(
      first.feedback.some(
        ([s, n, v]) => channel === s && note === n && value === v,
      ),
    );
  }
  for (const [where, level, gain, only] of [
    ["inputBus", 0, 1, false],
    ["micBus", (0.6 * 9) / 32, 1, false],
    ["ducked", (0.6 * 9) / 32, 0.25, false],
    ["pcBack", 0, 0, true],
  ]) {
    const left = gain / 32 + level,
      right = (gain * 2) / 32 + level;
    const expected = [
      left,
      right,
      left * 0.8,
      right * 0.8,
      0,
      0,
      3 / 32,
      4 / 32,
    ];
    const actual = first[where];
    assert.equal(actual.length, 8);
    for (let k = 0; k < 8; k++) {
      assert(Math.abs(actual[k] - expected[k]) < 1e-5, where + " output " + k);
      if (only && k < 6) assert.equal(actual[k], 0, "private signal leaked");
    }
  }
  const split = moves.filter((m) => m.control === "Split");
  assert.equal(split.length, 1);
  assert.equal(split[0].side, "1");
  assert.equal(split[0].paired_side, "3");
  assert.equal(split[0].SHA256, split[0].paired_SHA256);
  assert.equal(split[0].paired_parts, "1");
  assert.equal(split[0].parts, "6");
  assert.equal(first.liveGuard.current, first.liveGuard.original);
  assert.match(first.liveGuard.reason, /live/i);
  const dual = moves.filter((m) => m.paired_side && m.control !== "Split");
  assert.deepEqual(
    dual.map((m) => m.control),
    ["Pause", "BeatJump", "Loop", "Loop", "Play"],
  );
  assert(
    Math.abs(first.dual.after - first.dual.before - 4 * first.dual.beat) < 0.05,
  );
  const pcm = fs.readFileSync(path.join(root, sub, "master.wav"));
  const off = pcm.indexOf("data") + 8;
  assert.equal(pcm.length - off, 8 * replay.duration_frames);
  const edit = JSON.parse(
    fs.readFileSync(path.join(crate, "crate.json"), "utf8"),
  ).find((d) => d.id === split[0].SHA256);
  assert(edit && path.basename(edit.path) === edit.path);
  const original = fs.readFileSync(path.join(crate, edit.path));
  assert.equal(original.readUInt16LE(34), 16);
  assert.equal(original.readUInt32LE(24), 48000);
  const start = original.indexOf("data") + 8;
  const bySeq = new Map(events.map((e) => [e.seq, e]));
  const attack = events.find((e) => e.change.op === "play");
  const cue = events.find((e) => e.change.op === "return_cue");
  assert(attack.at < cue.at && cue.board.decks[0].starts === 1);
  assert.deepEqual(
    events
      .filter((e) => e.change.op === "play" && e.change.side === 0)
      .map((e) => e.board.decks[0].starts),
    [1, 2, 3],
  );
  let seen = 0,
    fractional = 0,
    silent = 0,
    summed = 0,
    worst = 0;
  for (const [i, row] of levels.entries()) {
    const b = blocks[i];
    const event = bySeq.get(b.seq);
    const d = event.board.decks;
    assert.equal(b.at, seen);
    assert.equal(+row.frame_48000, seen);
    assert.equal(+row.Deck1_parts, d[0].parts ?? 7);
    assert.equal(+row.Deck3_parts, d[2].parts ?? 7);
    assert.equal(+row.fx_parts, event.board.beat_fx?.parts ?? 7);
    const joined =
      d[0].playing &&
      d[2].playing &&
      d[0].id === d[2].id &&
      d[0].parts === 6 &&
      d[2].parts === 1 &&
      d[0].fader === 1 &&
      d[2].fader === 1;
    const mute = d[0].parts === 0 && !d[2].playing;
    let peak = 0;
    if (joined) {
      assert.equal(d[0].pos, d[2].pos);
      assert.equal(d[0].pitch, 0);
      assert.equal(d[0].trim, 1);
      assert(!d[0].part_eq && !d[0].sync);
    }
    for (let t = 0; t < b.n; t++, seen++) {
      for (let k = 0; k < 2; k++) {
        const actual = pcm.readFloatLE(off + seen * 8 + k * 4);
        peak = Math.max(peak, Math.abs(actual));
        if (mute) assert.equal(Math.abs(actual), 0);
        if (joined) {
          const at = d[0].pos + seen - event.at;
          if (k === 0 && !Number.isInteger(at)) fractional++;
          const wanted = expectedSource(original, start, at, k, version) * 0.8;
          worst = Math.max(worst, Math.abs(wanted - actual));
        }
      }
      if (joined) summed++;
      if (mute) silent++;
    }
    assert(Math.abs(peak - Number(row.master_peak)) < 1e-7);
  }
  assert(
    summed > 4800 && silent > 0 && worst < 1e-6,
    JSON.stringify({ summed, silent, worst }),
  );
  return {
    inputPackets: first.packets + restart.packets,
    isolatedMessages: checked.count,
    tapChecks: checked.jumps.cards.length * 8,
    lightChecks: first.check.illuminated.length,
    disconnectMuted: first.disconnectMuted,
    portSelection: first.portIsolation && restart.portRemembered,
    jumpDirectionLamps: first.customJumpLights,
    savedMarks: restart.marksRemembered,
    feedback: first.feedback.length,
    startsBeforeCue: 1,
    dualMoves: dual.length,
    partHistory: restart.partHistory,
    splitRecombinedFrames: summed,
    betweenSourceFrames: fractional,
    peakErrorFromOriginal: worst,
    allMutedFrames: silent,
    masterFrames: seen,
    replayFrames: replay.stereo_frames_compared,
    worstReplayError: replay.worst_absolute_sample_difference,
    outputRecall: restart.outputsRemembered && restart.audioDisarmed,
    simulatedOutputChannels: 8,
    hardwareVerified: false,
  };
}
if (fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(
    "Verified FLX10 extension",
    plusEvidence(
      path.resolve(process.argv[2]),
      path.resolve(process.argv[3] ?? buildRoot + "/Selecta/Crate"),
    ),
  );
}
