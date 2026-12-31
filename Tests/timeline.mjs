// Compare the UI export after restart against the independent downstream audio measurements.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { logText } from "./take-log.mjs";

const [gui, verified] = process.argv.slice(2);
const read = (root, name) =>
  fs.readFileSync(path.join(root, name), "utf8").trim();
const measurement = JSON.parse(read(verified, "verified.json"));
const exportsFolder = path.join(gui, "Exports");
const csv = (file) => {
  const [header, ...data] = read(exportsFolder, file).split(/\r?\n/);
  const names = header.split(",");
  return data.map((line) => {
    const values = line.split(",");
    assert.equal(values.length, names.length);
    return Object.fromEntries(names.map((k, i) => [k, values[i]]));
  });
};
const rows = csv("example.csv"),
  actions = csv("example.actions.csv"),
  entries = csv("example.entries.csv");
const original = logText(path.join(verified, "levels.jsonl"))
  .trim()
  .split(/\r?\n/)
  .map((v) => JSON.parse(v));
const spans = entries
  .filter((row) => row.deck === "2")
  .map((row) => [+row.first_frame, +row.end_exclusive]);
assert.deepEqual(spans, measurement.B_passages);
assert.equal(rows.length, measurement.meter_blocks);
assert.equal(original.length, rows.length);
let frame = 0,
  heard = 0,
  played = 0,
  worst = 0;
const audible = [];
for (let i = 0; i < rows.length; i++) {
  const row = rows[i],
    source = original[i];
  const n = +row.frames;
  assert.equal(frame, +row.frame_48000);
  assert.equal(source.at, frame);
  assert.equal(source.n, n);
  for (const extra of ["Deck3", "Deck4"]) {
    assert.equal(row[extra + "_play"], "false");
    assert.equal(row[extra + "_on_air"], "false");
    assert.equal(+row[extra + "_peak_post"], 0);
  }
  assert.equal(row.Deck1_play, "true");
  assert.equal(row.Deck1_on_air, "true");
  assert.equal(row.Deck1_position, String((+source.pos[0]).toFixed(3)));
  assert.equal(row.Deck2_position, String((+source.pos[1]).toFixed(3)));
  worst = Math.max(
    worst,
    Math.abs(+row.Deck1_peak_post - source.levels.a),
    Math.abs(+row.Deck2_peak_post - source.levels.b),
    Math.abs(+row.master_peak - source.levels.master),
  );
  const on = spans.some(([a, b]) => a <= frame && frame < b);
  assert.equal(row.Deck2_on_air, String(on));
  assert.equal(+row.Deck2_peak_post > 0, on);
  assert.equal(row.Deck2_play, String(frame >= 1059310));
  if (on) {
    if (audible.at(-1)?.[1] !== frame) audible.push([frame, frame]);
    audible.at(-1)[1] += n;
    heard += n;
  }
  if (row.Deck2_play === "true") played += n;
  frame += n;
}
assert.equal(frame, measurement.frames);
assert.equal(played / 48000, measurement.B_play_seconds);
assert.equal(heard / 48000, measurement.B_master_seconds);
assert.deepEqual(audible, measurement.B_passages);
assert(worst < 1e-6);
const swaps = actions.filter(
  (a) => a.control === "Low" && +a.frame_48000 === 2118621,
);
assert.equal(swaps.length, 2);
assert(swaps.some((a) => a.who === "Host" && a.side === "1" && +a.value === 0));
assert(
  swaps.some((a) => a.who === "Friend" && a.side === "2" && +a.value === 1),
);
assert(
  actions.some(
    (a) =>
      a.who === "Friend" &&
      a.side === "2" &&
      a.control === "Pause" &&
      +a.frame_48000 === frame,
  ),
);
for (const row of actions.filter((a) => a.control === "Play")) {
  assert.equal(row.SHA256, rows[0]["Deck" + row.side + "_SHA256"]);
  assert.equal(+row.cue, row.side === "2" ? 1059310 : 0);
}
const report = {
  frames: frame,
  heard,
  played,
  entries: audible,
  actions: actions.length,
  measured_rows: rows.length,
  worst_rounding: worst,
  swaps,
};
fs.writeFileSync(
  path.join(gui, "timeline-match.json"),
  JSON.stringify(report, null, 2),
);
console.log(
  "PASS all",
  rows.length,
  "meter rows, two audible entries, exact edits, bass changes and deck 2 stop",
);
