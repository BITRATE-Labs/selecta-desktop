// A ready reply and a selection on another deck can race before the first
// gesture. Preserve both receipts. Require an exact match after preparation.
import { buildRoot } from "../Scripts/release-path.mjs";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const tag = process.argv[2];
assert(tag && /^[A-Za-z0-9_-]+$/.test(tag));
const run = path.resolve("work", tag);
const evidence = path.resolve(buildRoot + "/Evidence");
const prior = path.join(evidence, "DoubleFriend");
const out = path.join(evidence, "Repeat");
fs.mkdirSync(out, { recursive: true });
const hash = async (f) => {
  const h = crypto.createHash("sha256");
  for await (const bytes of fs.createReadStream(f, { highWaterMark: 1048576 }))
    h.update(bytes);
  return h.digest("hex");
};
const rows = (f) => fs.readFileSync(f, "utf8").trim().split(/\r?\n/);
const results = [];
for (const role of ["Host", "Friend"]) {
  const target = path.join(out, role);
  fs.mkdirSync(target, { recursive: true });
  const a = path.join(prior, role);
  const b = path.join(run, role);
  const r = JSON.parse(fs.readFileSync(path.join(b, "run.json")));
  assert.equal(r.clock_multiplier, 1);
  assert.equal(r.late, 0);
  const exact = {};
  for (const name of [
    "levels.jsonl",
    "display.jsonl",
    "master.wav",
    "take.json",
    "timeline.csv",
    "timeline.entries.csv",
  ]) {
    exact[name] = await hash(path.join(b, name));
    assert.equal(await hash(path.join(a, name)), exact[name], name);
  }
  const capture = await hash(path.join(run, role + ".f32"));
  assert.equal(capture, await hash(path.join(prior, role + ".f32")));
  const from = (p) =>
    rows(path.join(p, "moves.jsonl")).map((line) => JSON.parse(line));
  const old = from(a),
    current = from(b);
  assert.equal(old.length, current.length);
  const preparation = (events) => {
    assert.deepEqual(
      events.slice(0, 5).map((e) => e.at),
      [0, 0, 0, 0, 0],
    );
    assert.equal(events[0].change.op, "resume");
    for (const i of [0, 1]) {
      const pair = events.slice(1, 5).filter((e) => e.change.side === i);
      assert.deepEqual(
        pair.map((e) => e.change.op),
        ["select", "ready"],
      );
    }
    return events
      .slice(1, 5)
      .map((e) => ({ who: e.who, change: e.change }))
      .sort((a, b) => a.change.side - b.change.side);
  };
  assert.deepEqual(preparation(old), preparation(current));
  assert.deepEqual(old[0], current[0]);
  assert.deepEqual(old[4].board, current[4].board);
  assert.deepEqual(old.slice(5), current.slice(5));
  const actions = (p) => rows(path.join(p, "timeline.actions.csv"));
  assert.deepEqual(actions(a).slice(6), actions(b).slice(6));
  const perDeck = (p) =>
    actions(p)
      .slice(2, 6)
      .map((row) =>
        row
          .split(",")
          .filter((_, i) => i !== 2)
          .join(","),
      )
      .sort();
  assert.deepEqual(perDeck(a), perDeck(b));
  const marks = (events) =>
    events
      .slice(1, 5)
      .map((e) => [e.seq, e.at, e.who, e.change.side + 1, e.change.op]);
  const source = [
    "moves.jsonl",
    "timeline.actions.csv",
    "run.json",
    "verified.json",
    "replayed.json",
  ];
  for (const file of source)
    fs.copyFileSync(path.join(b, file), path.join(target, file));
  const replay = JSON.parse(
    fs.readFileSync(path.join(target, "replayed.json")),
  );
  assert.equal(replay.worst_absolute_sample_difference, 0);
  results.push({
    role,
    exact,
    capture,
    original: marks(old),
    repeat: marks(current),
    all_after_preparation_identical: true,
    master_difference: 0,
  });
}
fs.copyFileSync(
  path.join(run, "harness.sha256"),
  path.join(out, "harness.sha256"),
);
const report = {
  description:
    "Setup rows show sequence, frame, actor, deck and action. Both independent local capture files, WAVs, levels, display histories, timeline and entry CSVs must match byte for byte. At frame 0 the two computers can prepare different decks concurrently. The per-deck selection and ready messages must match in order, and the full mixer state must match before the first fader move. Every subsequent event and state must be identical.",
  results,
};
fs.writeFileSync(
  path.join(out, "comparison.json"),
  JSON.stringify(report, null, 2),
);
console.log(
  "PASS both repeated recordings and every event after prep",
  results[0].repeat,
);
