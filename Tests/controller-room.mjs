// Independent loopback evidence. Reconstruct the mix directly from PCM16
// sources during cue-only, rejoined and after both linked channels stop.
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { expectedSource } from "./expected-source.mjs";
import { logText } from "./take-log.mjs";
const read = (...args) => fs.readFileSync(path.join(...args), "utf8").trim();
const json = (...args) => JSON.parse(read(...args));
const jsonl = (...args) =>
  logText(path.join(...args))
    .trim()
    .split(/\r?\n/)
    .map(JSON.parse);
export function roomEvidence(root, app) {
  const launch = json(root, "processes.json");
  assert.notEqual(launch.pids.host, launch.pids.friend);
  assert.deepEqual(launch.delay_ms, { host: 13, friend: 47 });
  const sha = createHash("sha256")
    .update(fs.readFileSync(path.join(app, "Selecta.exe")))
    .digest("hex");
  assert.equal(launch.sha256, sha);
  const catalog = json(app, "Crate", "crate.json");
  function pcm(id, version) {
    const song = catalog.find((x) => x.id === id);
    const wav = fs.readFileSync(path.join(app, "Crate", song.path));
    const start = wav.indexOf("data") + 8;
    return (n, k) => expectedSource(wav, start, n, k, version);
  }
  const results = {};
  let committed;
  for (const who of ["host", "friend"]) {
    const run = path.join(root, who);
    const report = json(run, "duet-flx10-parts-" + who + ".json");
    assert(report.ok && report.reconnects >= 1 && !report.missed);
    assert.equal(report.actor, who);
    const four = (row) => row.slice(0, 4);
    assert.deepEqual(four(report.owners), ["host", "friend", "host", "friend"]);
    assert.deepEqual(four(report.starts), [1, 1, 0, 1]);
    assert.deepEqual(four(report.cue), [
      who === "host",
      who === "friend",
      false,
      false,
    ]);
    const trace = Object.fromEntries(
      report.trace.map((x) => [x.event, x.frame]),
    );
    assert(trace.back > trace.lost && trace.lost > trace["paired jump"]);
    assert.match(report.reason, who === "host" ? /live/i : /owns/i);
    assert.match(report.take, /^take-[0-9]+-[a-f0-9]+$/);
    const take = fs.existsSync(path.join(run, "Takes"))
      ? path.join(run, "Takes", report.take)
      : run;
    const replay = json(take, "replayed.json");
    assert.equal(replay.actor, who);
    assert(replay.worst_absolute_sample_difference < 1e-6);
    const moves = jsonl(take, "moves.jsonl"),
      blocks = jsonl(take, "levels.jsonl");
    const bySeq = new Map(moves.map((e) => [e.seq, e]));
    const pairs = moves.filter((e) => e.change.partner);
    assert.deepEqual(
      pairs.map((e) => e.change.op),
      ["split", "copy_deck", "beat_jump", "pause"],
    );
    assert.deepEqual(
      pairs.map((e) => e.who),
      ["friend", "host", "friend", "friend"],
    );
    assert.equal(pairs[2].change.value, 4);
    const actions = moves.map((e) => [
      e.seq,
      e.who,
      e.change.op,
      e.change.side,
      e.change.value,
    ]);
    if (committed) assert.deepEqual(actions, committed);
    committed = actions;
    const { version } = json(take, "take.json");
    const [a, b] = report.ids.map((id) => pcm(id, version));
    const wav = fs.readFileSync(path.join(take, "master.wav"));
    const start = wav.indexOf("data") + 8;
    let frame = 0,
      peakError = 0,
      joined = 0,
      privateOnly = 0,
      unmatched = 0,
      whileOffline = 0;
    for (const block of blocks) {
      const event = bySeq.get(block.seq);
      const [one, two, three, four] = event.board.decks;
      assert.equal(frame, block.at);
      assert(!three.playing);
      if (four.playing) {
        assert(
          two.playing &&
            four.id === two.id &&
            two.parts === 6 &&
            four.parts === 1,
        );
        assert.equal(block.pos[1], block.pos[3]);
      }
      if (two.fader !== four.fader && four.playing) {
        // The two physical faders were opened separately.
        unmatched += block.n;
        frame += block.n;
        continue;
      }
      const sum = two.playing && two.fader === 1 && four.fader === 1;
      if (sum) joined += block.n;
      if (two.playing && !two.fader) privateOnly += block.n;
      if (
        frame > trace.lost - report.startFrame &&
        frame < trace.back - report.startFrame &&
        sum
      )
        whileOffline += block.n;
      for (let i = 0; i < block.n; i++, frame++) {
        for (let k = 0; k < 2; k++) {
          const v =
            (one.playing ? a(block.pos[0] + i, k) : 0) +
            (sum ? b(block.pos[1] + i, k) : 0);
          const actual = wav.readFloatLE(start + frame * 8 + k * 4);
          peakError = Math.max(
            peakError,
            Math.abs(actual - Math.max(-1, Math.min(1, 0.8 * v))),
          );
        }
      }
    }
    assert.equal(wav.length - start, frame * 8);
    assert(
      joined > 48000 && privateOnly > 4800 && peakError < 1e-6,
      JSON.stringify({ frame, joined, privateOnly, unmatched, peakError }),
    );
    assert(whileOffline > 0);
    results[who] = {
      frames: frame,
      joined,
      privateOnly,
      betweenFaders: unmatched,
      whileOffline,
      peakError,
      reconnects: report.reconnects,
      late: report.late,
      replayFrames: replay.stereo_frames_compared,
      replayError: replay.worst_absolute_sample_difference,
    };
  }
  return { hardware: false, pairedChanges: 4, results };
}
if (fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const root = process.argv[2];
  const result = roomEvidence(root, path.resolve(process.argv[3], ".."));
  fs.writeFileSync(
    path.join(root, "verified.json"),
    JSON.stringify(result, null, 2),
  );
  console.log("PASS", result);
}
