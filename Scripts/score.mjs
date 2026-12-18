// Render the supplied 48-bar take directly from its independent four-channel capture.
import { buildRoot } from "./release-path.mjs";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const root = path.resolve(
  process.argv[2] ?? buildRoot + "/Evidence/DoubleFriend",
);
const read = (file) => fs.readFileSync(path.join(root, file));
const lines = (file) =>
  read(file)
    .toString()
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
const events = lines("Friend/moves.jsonl");
const proof = JSON.parse(read("Friend/verified.json"));
const raw = read("Friend.f32");
const capture = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
assert.equal(capture.length, proof.frames * 4);
const at = (side, op, value) =>
  events.find(
    (e) =>
      e.change.side === side &&
      e.change.op === op &&
      e.at > 0 &&
      (value === undefined || e.change.value === value),
  ).at;
const play = at(1, "play"),
  swap = at(0, "low", 0),
  cut = at(1, "fader", 0),
  end = at(1, "pause");
const [[start, stop], [back, finish]] = proof.B_passages;
assert.equal(swap, at(1, "low", 1));
assert.equal(start, swap);
assert.equal(stop, cut);
assert.equal(end, finish);
assert.equal(finish, proof.frames);
assert.equal(proof.B_first_headphone_samples[0].frame, play);
const hz = 48000;

// Only the generated double has a four-channel test tap. The player and its
// recordings never write the listener's headphone signal.
if (!process.argv[2]) {
  const template = fs.readFileSync(
    new URL("./Listen.html", import.meta.url),
    "utf8",
  );
  const points = [0, play, start, stop, back, finish];
  assert(
    template.includes(
      "const points=" + JSON.stringify(points) + ", rate=" + hz,
    ),
  );
  const master = read("Friend/master.wav");
  const offset = master.indexOf("data") + 8;
  assert(offset > 8 && master.readUInt16LE(22) === 2);
  assert.equal(master.readUInt32LE(24), hz);
  assert.equal(master.readUInt16LE(34), 32);
  assert.equal(master.length, offset + finish * 8);
  const cue = Buffer.from(master.subarray(0, offset));
  const stereo = Buffer.alloc(finish * 8);
  for (let i = 0; i < finish; i++) {
    stereo.writeFloatLE(capture[4 * i + 2], 8 * i);
    stereo.writeFloatLE(capture[4 * i + 3], 8 * i + 4);
  }
  assert.equal(
    stereo.readFloatLE(play * 8 + 4),
    proof.B_first_headphone_samples[0].value,
  );
  fs.writeFileSync(
    path.join(root, "Headphone-test.wav"),
    Buffer.concat([cue, stereo]),
  );
  fs.writeFileSync(path.join(root, "Listen.html"), template);
}
const time = (f) =>
  [
    Math.floor(f / hz / 60)
      .toString()
      .padStart(2, "0"),
    ((f / hz) % 60).toFixed(3).padStart(6, "0"),
  ].join(":");
const chalk = "#f3f6fa",
  muted = "#acbdd0",
  faint = "#36404c",
  teal = "#55dbe1",
  orange = "#ffaa6a",
  gold = "#f4cb7b";
const startX = 230,
  W = 1056,
  length = proof.frames;
const x = (f) => startX + Math.round((f * W) / length);
const svg = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="1350" height="690" viewBox="0 0 1350 690" role="img">',
  "<title>Orchard and Wire. Deck 2 plays for 32 bars and reaches the master for 12.</title>",
  "<desc>The first kick on deck 2 is private. At " +
    time(swap) +
    " the low EQ changes on both decks. Deck 2 is on the master for eight bars, closes for four bars, and returns for the last four bars. Deck 1 continues throughout.</desc>",
  '<rect width="1350" height="690" fill="#10151d"/>',
  '<g font-family="Segoe UI,Arial,sans-serif">',
];
const txt = (
  x,
  y,
  body,
  size,
  color = chalk,
  weight = 500,
  anchor = "start",
) => {
  svg.push(
    '<text x="' +
      x +
      '" y="' +
      y +
      '" fill="' +
      color +
      '" font-size="' +
      size +
      '" font-weight="' +
      weight +
      '" text-anchor="' +
      anchor +
      '">' +
      body +
      "</text>",
  );
};
const line = (a, b, c, d, color = faint, width = 1, dash = "") =>
  svg.push(
    '<path d="M' +
      a +
      " " +
      b +
      " L" +
      c +
      " " +
      d +
      '" fill="none" stroke="' +
      color +
      '" stroke-width="' +
      width +
      '" stroke-dasharray="' +
      (dash || "none") +
      '"/>',
  );
const panel = (left, right, y, h, fill) =>
  svg.push(
    '<rect x="' +
      left +
      '" y="' +
      y +
      '" width="' +
      (right - left) +
      '" height="' +
      h +
      '" fill="' +
      fill +
      '"/>',
  );
txt(44, 43, "SELECTA    /    THE SHARED DOUBLE", 16, teal, 700);
txt(1300, 43, "174 BPM     ·     4/4     ·     48 BARS", 16, muted, 600, "end");
txt(
  42,
  95,
  "Deck 2 plays for 32 bars. You hear it on the master for 12.",
  39,
  chalk,
  700,
);
txt(
  44,
  127,
  "Glass Orchard × Daybreak Wire     /     A friend plays deck 2 and records a local master.",
  20,
  muted,
);
line(44, 152, 1300, 152);
const labels = [
  [0, "Play 1"],
  [play, "Play 2 in headphones"],
  [swap, "Swap bass"],
  [cut, "Close 2"],
  [back, "2 returns"],
  [end, "Stop 2"],
];
for (const [i, [frame, label]] of labels.entries()) {
  const where = i === 0 ? "start" : "middle";
  const color = i === 2 ? gold : chalk;
  txt(x(frame), 186, label, 17, color, 650, where);
  txt(x(frame), 211, time(frame), 15, muted, 500, where);
}
const peaks = Array.from({ length: 4 }, () => new Float32Array(W));
const mag = Math.abs;
for (let t = 0; t < length; t++) {
  const k = Math.floor((t * W) / length),
    l = capture[t * 4],
    r = capture[t * 4 + 1],
    cue = Math.max(mag(capture[4 * t + 2]), mag(capture[4 * t + 3]));
  const a = mag((l - 0.5 * r) / 0.6),
    b = mag((r - 0.5 * l) / 0.6);
  if ((t < swap || (t >= cut && t < back)) && b > 1e-7)
    throw Error("B leaked at frame " + t);
  if (t < play && cue !== 0) throw Error("Unexpected private signal before B");
  peaks[0][k] = Math.max(peaks[0][k], a);
  peaks[1][k] = Math.max(peaks[1][k], cue);
  peaks[2][k] = Math.max(peaks[2][k], b);
  peaks[3][k] = Math.max(peaks[3][k], mag(l), mag(r));
}
const entries = [
  [0, play, "16 bars of deck 1"],
  [play, swap, "16 bars of private cue"],
  [swap, cut, "8 bars"],
  [cut, back, "4 out"],
  [back, end, "4 in"],
];
const colors = [teal, gold, orange, chalk];
const lanes = [
  ["1 on master", "Glass Orchard"],
  ["2 in phones", "Local cue mix"],
  ["2 on master", "Daybreak Wire"],
  ["Master", "Final stereo peak"],
];
for (let i = 0; i < 4; i++) {
  const y = 265 + i * 80;
  panel(startX, startX + W, y - 34, 68, "#1a2230");
  if (i === 2)
    for (const [s, e] of proof.B_passages)
      panel(x(s), x(e), y - 34, 68, "#392b25");
  line(startX, y, startX + W, y);
  txt(44, y - 2, lanes[i][0], 20, colors[i], 650);
  txt(44, y + 21, lanes[i][1], 16, muted);
  const path = [];
  for (let k = 0; k < W; k++) {
    const h = Math.round(peaks[i][k] * 54);
    if (h > 0)
      path.push("M" + (startX + k + 0.5) + " " + (y - h) + "v" + 2 * h);
  }
  svg.push(
    '<path d="' +
      path.join("") +
      '" stroke="' +
      colors[i] +
      '" stroke-width="1"/>',
  );
}
for (const [frame] of labels)
  line(
    x(frame),
    225,
    x(frame),
    545,
    frame === swap ? gold : "#8391a0",
    frame === swap ? 2 : 1,
    frame === swap ? "" : "3 4",
  );
for (const [s, e, text] of entries)
  txt(
    (x(s) + x(e)) / 2,
    568,
    text,
    16,
    s === swap || s === back ? orange : muted,
    650,
    "middle",
  );
line(44, 589, 1300, 589);
txt(
  44,
  626,
  "Bass at " + time(swap) + "    /    1 bass off, 2 bass at 0 dB",
  20,
  chalk,
  650,
);
txt(
  1300,
  626,
  "2 on master    " + proof.B_master_seconds.toFixed(3) + " s",
  20,
  orange,
  700,
  "end",
);
txt(
  44,
  660,
  "48 kHz software capture. Channels 1 and 2 are separated by their stereo balance. Each column shows the largest signal in that interval.",
  16,
  muted,
);
svg.push("</g></svg>");
fs.writeFileSync(path.join(root, "double.svg"), svg.join("\n"));
console.log(
  "Plotted",
  length,
  "frames.",
  labels.map(([t]) => time(t)),
);
