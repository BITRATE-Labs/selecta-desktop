// Read the recorded WebView pixels, with the original client capture timestamps.
// Regions come from the window geometry before the stall. Infer the values only from the captured dial pointer and the fader thumb.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { logText } from "./take-log.mjs";
const dir = process.argv[2];
const text = (p) => fs.readFileSync(path.join(dir, p), "utf8");
const read = (p) => JSON.parse(text(p));
const fresh = read("fresh.json"),
  resume = read("resume.json");
const start = Number(text("fresh-clock.txt"));
const rows = (name) =>
  logText(path.join(dir, "Takes", fresh.saved.name, name + ".jsonl"))
    .trim()
    .split(/\r?\n/)
    .map((x) => JSON.parse(x));
const moves = rows("moves"),
  screen = rows("display");
const audio = moves.find(
  (m) => m.change.op === "fader" && m.change.value === 1,
).at;
const shown = screen.find((x) => x.board.decks[1].fader === 1).at;
const samples = read("fresh-frames.json");
const { lowBox: low, faderBox: rail } = fresh;
const [wide, tall] = fresh.screen;
const left = Math.floor(low.x) - 4,
  top = Math.floor(low.y) - 4;
const width = Math.ceil(rail.x + rail.width) - left + 4,
  height = Math.ceil(rail.y + rail.height) - top + 5;
assert(width > 0 && height > 0 && left > 0 && top > 0);
const video = spawnSync(
  "ffmpeg",
  [
    "-loglevel",
    "error",
    "-i",
    path.join(dir, "fresh.mp4"),
    "-vf",
    "scale=" +
      wide +
      ":" +
      tall +
      ":flags=area,format=rgb24,crop=" +
      width +
      ":" +
      height +
      ":" +
      left +
      ":" +
      top,
    "-pix_fmt",
    "rgb24",
    "-f",
    "rawvideo",
    "pipe:1",
  ],
  { maxBuffer: 64 * 1024 * 1024 },
);
assert.equal(video.status, 0);
const size = width * height * 3;
assert.equal(video.stdout.length, size * samples.length);
const examined = [];
for (const [n, begin, end] of samples) {
  const frame = Math.round(((begin + end) / 2 - start) * 48);
  if (frame < audio - 18000 || frame > shown + 18000) continue;
  const img = video.stdout.subarray(n * size, (n + 1) * size);
  function white(x0, y0, x1, y1) {
    let total = 0;
    for (let y = Math.floor(y0); y < Math.ceil(y1); y++) {
      for (let x = Math.floor(x0); x < Math.ceil(x1); x++) {
        const k = 3 * ((y - top) * width + (x - left));
        if (img[k] > 153 && img[k + 1] > 161 && img[k + 2] > 166) total++;
      }
    }
    return total;
  }
  const pointer = white(
    low.x + 0.4 * low.width,
    low.y + 0.12 * low.height,
    low.x + 0.6 * low.width,
    low.y + 0.445 * low.height,
  );
  const cap = (y) =>
    white(rail.x + 0.12 * rail.width, y - 3, rail.x + 0.88 * rail.width, y + 3);
  const up = cap(rail.y),
    down = cap(rail.y + rail.height);
  const a = pointer >= 4 ? 1 : 0,
    b = up > down && up >= 8 ? 1 : down > up && down >= 8 ? 0 : null;
  const visible = screen.filter((s) => s.at <= frame).at(-1)?.board.decks;
  examined.push({
    n,
    frame,
    ms: Math.round(frame / 48),
    capture_ms: Math.round(end - begin),
    a,
    b,
    pointer,
    up,
    down,
    loggedA: visible?.[0].low,
    loggedB: visible?.[1].fader,
  });
}
console.table(examined);
const final = examined.find((x) => x.b === 1 && x.a === 0);
assert(final, "no screen change");
const stallFrames = examined.filter(
  (x) => x.frame > audio + 4800 && x.frame < shown - 4800,
);
assert(stallFrames.length >= 3);
assert(
  stallFrames.every(
    (x) => x.a === 1 && x.b === 0 && x.loggedB === 0 && x.loggedA === 1,
  ),
);
assert(Math.abs(final.frame - shown) < 0.2 * 48000);
assert.equal(resume.first.at, audio);
assert.equal(resume.first.shown, 0);
assert.equal(resume.first.audible, 1);
const output = {
  audio,
  shown,
  first_changed_video_frame: final.n,
  latency_ms: (shown - audio) / 48,
  stalled_video_frames: stallFrames.length,
  frame_difference_ms: (final.frame - shown) / 48,
  method:
    "12 fps target, actual per-frame timestamps from client-only PrintWindow capture. Compare the white low EQ pointer and channel fader thumb against decoded H.264 frames. Alignment from Windows performance counter at audio attach, 200 ms tolerance for sampling plus startup and composition.",
  examined,
};
fs.writeFileSync(
  path.join(dir, "comparison.json"),
  JSON.stringify(output, null, 2),
);
console.log(
  "PASS",
  output.latency_ms,
  "ms from fader audio to displayed controls",
);
