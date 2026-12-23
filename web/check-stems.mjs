// Run after web/build.mjs --wasm-only. Exercise real stereo output through
// the same decoder and 128-frame mixer callbacks the browser uses.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PracticeDesk } from "./src/practice-wasm.ts";
const module = new WebAssembly.Module(
  readFileSync(
    process.argv[2] ?? new URL("./public/listener.wasm", import.meta.url),
  ),
);
const worker = new WebAssembly.Instance(module).exports;
const bytes = () =>
  new Uint8Array(
    worker.memory.buffer,
    worker.out_ptr(),
    worker.out_len(),
  ).slice();
const text = (data) => new TextDecoder().decode(data);
const encode = (s) => new TextEncoder().encode(s);
const json = (o) => encode(JSON.stringify(o));
assert.equal(worker.work_study(1), 0);
const { row, frames, analysis } = JSON.parse(text(bytes()));
const samples = new Float32Array(
  worker.memory.buffer,
  worker.work_samples(),
  frames * 2,
).slice();
worker.work_peaks();
const peaks = bytes();
const ok = (r) => {
  assert.ok(r.ok, text(r.data));
  return r.data;
};
const desk = new PracticeDesk(
  module,
  crypto.getRandomValues(new Uint8Array(32)),
);
const empty = new Uint8Array();
ok(desk.open(empty, empty, empty, json([row])));
const request = (o) => JSON.parse(text(ok(desk.request(json(o)))));
const deck = () => request({ cmd: "snapshot" }).view.board.decks[0];
let frame = 0;
function render(blocks) {
  let sum = 0;
  for (let i = 0; i < blocks; i++) {
    const audio = desk.render(128, frame / 48).subarray(0, 256);
    frame += 128;
    for (const x of audio) sum += x * x;
  }
  const rms = Math.sqrt(sum / (blocks * 256));
  assert.ok(Number.isFinite(rms));
  return rms;
}
function change(op, value, rev = deck().rev) {
  request({
    cmd: "control",
    change: { op, value, side: 0, id: row.id, rev, next_beat: false },
  });
  render(50);
}
change("select", 0, 0);
assert.ok(desk.clipBegin(frames));
assert.ok(desk.clipFill(samples));
ok(desk.clipEnd(encode(row.id), peaks, json(analysis)));
render(100);
assert.equal(deck().id, row.id);
change("fader", 1);
change("play", 1);
assert.ok(render(150) > 0);
for (const bit of [1, 2, 4]) {
  change("parts", bit);
  assert.equal(deck().parts, bit);
  assert.ok(render(150) > 0, "silent solo " + bit);
  change("toggle_part", bit);
  assert.equal(deck().parts, 0);
  assert.equal(render(150), 0, "muted parts must silence the deck");
  change("parts", 7);
  assert.equal(deck().parts ?? 7, 7);
  assert.ok(render(150) > 0, "silent restore");
}
change("toggle_part_eq", 0);
assert.ok(deck().part_eq);
assert.ok(render(150) > 0);
console.log(
  "Browser Instant parts passed: drums, vocal, instruments, mute, restore and Part EQ.",
);
