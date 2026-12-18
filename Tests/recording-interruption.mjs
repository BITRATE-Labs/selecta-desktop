// Analyze a failed 20-minute or paired MIDI trial. Never turn a failed set into a pass.
// Reconstruct the longest gap in the display log directly from the generated
// crate, actual fader positions and stereo WAV. No room or replay DSP is used.
import { buildRoot } from "../Scripts/release-path.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

const name = process.argv[2];
assert(/^[a-zA-Z0-9_-]+$/.test(name) && name);
const root = path.resolve("work", name);
const evidence = path.resolve(buildRoot + "/Evidence/Faults", name);
const crate = path.resolve(buildRoot + "/Selecta/Crate");
const json = (p) =>
  JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
const hash = (v) => createHash("sha256").update(v).digest("hex");
const paired = fs.existsSync(path.join(root, "processes.json"));
const stamp = json(path.join(root, paired ? "processes.json" : "desktop.json"));
const scenario = paired ? "duet-flx10-parts-" : stamp.scenario;
const shared = scenario.startsWith("setroom20-");
if (!paired)
  assert.deepEqual(stamp.actors, shared ? ["host", "friend"] : ["solo"]);
const role = paired ? "host" : shared ? "friend" : "solo";
const report = json(path.join(root, role, scenario + role + ".json"));
assert.equal(report.ok, false);
if (!paired) assert.equal(report.bars, 870);
const [dir, ...other] = fs.readdirSync(path.join(root, role, "Takes"));
assert(/^take-[a-z0-9-]+$/.test(dir) && !other.length);
const take = path.join(root, role, "Takes", dir);
const lines = (name) =>
  createInterface({
    input: fs.createReadStream(path.join(take, name + ".jsonl")),
    crlfDelay: Infinity,
  });
const audio = fs.readFileSync(path.join(take, "master.wav"));
assert.equal(audio.toString("ascii", 60, 64), "data");
const frames = audio.readUInt32LE(64) / 8;
assert.equal(audio.length, 68 + 8 * frames);
const moves = [];
for await (const line of lines("moves")) moves.push(JSON.parse(line));
const origin = moves.find((e) => e.change.op === "play").at;
if (!paired) assert.equal(origin, report.zero);
let last = 0,
  total = 0;
for await (const line of lines("levels")) {
  const v = JSON.parse(line);
  assert.equal(v.at, last);
  last += v.n;
  total++;
}
assert.equal(frames, last);
let previous = 0,
  start = 0,
  end = 0;
for await (const line of lines("display")) {
  const { at } = JSON.parse(line);
  assert(at >= previous);
  if (at - previous > end - start) {
    start = previous;
    end = at;
  }
  previous = at;
}
const original = json(path.join(crate, "crate.json"));
const stems = new Map(
  original.map((e) => {
    assert.equal(e.path, path.basename(e.path));
    const raw = fs.readFileSync(path.join(crate, e.path));
    assert.equal(hash(raw), e.id);
    return [e.id, raw.subarray(raw.indexOf("data") + 8)];
  }),
);
let peak = 0,
  error = 0,
  segment = -1;
for (let frame = start; frame < end; frame++) {
  while (segment + 1 < moves.length && moves[segment + 1].at <= frame)
    segment++;
  const current = moves[segment];
  const decks = current.board.decks;
  if (paired && decks[3].playing) {
    // Rejoined complementary parts add to exactly one copy. A partial
    // fader move cannot be checked by summing the original track.
    assert(decks[1].playing && decks[1].parts === 6 && decks[3].parts === 1);
    assert.equal(decks[1].pos, decks[3].pos);
    assert.equal(decks[1].id, decks[3].id);
    assert.equal(decks[1].fader, decks[3].fader);
  }
  const delta = frame - current.at;
  for (let side = 0; side < 2; side++) {
    let sum = 0;
    for (const d of decks)
      if (d.playing && (!paired || d !== decks[3])) {
        const track = stems.get(d.id);
        const pos = d.pos + delta,
          i = Math.floor(pos),
          frac = pos - i;
        const at = (index) => track.readInt16LE(4 * index + 2 * side) / 32768;
        const sample = frac ? at(i) * (1 - frac) + at(i + 1) * frac : at(i);
        sum += sample * d.fader;
      }
    const expected = Math.max(-1, Math.min(1, sum * 0.8));
    const observed = audio.readFloatLE(68 + 8 * frame + 4 * side);
    peak = Math.max(peak, Math.abs(observed));
    error = Math.max(error, Math.abs(expected - observed));
  }
}
assert(error < 2e-6 && peak > 0);
let affected;
if (paired) {
  assert.match(report.error, /paired jump/);
  const peer = json(path.join(root, "friend", scenario + "friend.json"));
  const otherRoot = path.join(root, "friend", "Takes");
  const entries = fs.readdirSync(otherRoot);
  assert.equal(entries.length, 1);
  const peerTake = path.join(otherRoot, entries[0]);
  const events = fs
    .readFileSync(path.join(peerTake, "moves.jsonl"), "utf8")
    .trim()
    .split(/\r?\n/)
    .map(JSON.parse);
  const first = events.find((e) => e.change.op === "play").at;
  const relative = (rows, base) =>
    rows.map((e) => [
      e.at - base,
      e.who,
      e.change.op,
      e.change.side,
      e.change.value,
    ]);
  assert.deepEqual(
    relative(moves.slice(1), origin),
    relative(events.slice(1), first),
  );
  const jump = moves.find((e) => e.change.op === "beat_jump");
  assert(jump.at > start && jump.at < end && jump.change.value === 4);
  const peerAudio = fs.readFileSync(path.join(peerTake, "master.wav"));
  const slice = (bytes, shift) =>
    bytes.subarray(68 + 8 * (start + shift), 68 + 8 * (end + shift));
  const segment = slice(audio, 0);
  assert(segment.equals(slice(peerAudio, first - origin)));
  affected = {
    jump_frame: jump.at,
    jump_beat: ((jump.at - origin) * 174) / 2880000,
    peer_error: peer.error,
    peer_trace: peer.trace,
    aligned_gap_sha256: hash(segment),
    outbound_ms: stamp.delay_ms,
  };
} else {
  const bar = Number(/near bar (\d+)/.exec(report.error)[1]);
  affected = {
    detected_near_beat: bar * 4,
    expected_frame: origin + Math.round((bar * 240 * 48000) / 174),
  };
}
const finished = fs.existsSync(path.join(take, "take.json"));
const data = {
  completed_scenario: false,
  exe: paired ? stamp.sha256 : stamp.exe_sha256,
  failure: report.error,
  ...affected,
  origin,
  captured_frames: frames,
  last_recorded_beat: ((frames - origin) * 174) / 2880000,
  elapsed_s: stamp.elapsed_s,
  contiguous_meter_rows: total,
  master_sha256: hash(audio),
  complete_file_marker: finished,
  writer: fs.existsSync(path.join(take, "writer.json"))
    ? json(path.join(take, "writer.json"))
    : null,
  longest_display_gap: {
    start,
    end,
    frames: end - start,
    ms: (end - start) / 48,
    peak,
    worst_error: error,
  },
  followup: shared
    ? json(path.join(root, "host", stamp.scenario + "host.json")).error
    : undefined,
  rerun: paired
    ? "python -B Tests/controller-room.py work/controller-room-retry " +
      buildRoot +
      "/Selecta"
    : "python -B Tests/long-set.py work/" +
      role +
      "-rerun " +
      buildRoot +
      "/Selecta " +
      (shared ? "--room" : "--solo") +
      (scenario.endsWith("-beat-")
        ? " --beats"
        : scenario.endsWith("-short-")
          ? " --short-buffer"
          : ""),
};
fs.mkdirSync(evidence, { recursive: true });
fs.writeFileSync(
  path.join(evidence, "interruption.json"),
  JSON.stringify(data, null, 2),
);
console.log(JSON.stringify(data, null, 2));
