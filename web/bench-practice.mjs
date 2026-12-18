// Audio-thread cost of the practice desk, per 128-frame render quantum, in
// Node (V8, as in Chrome and Edge) on the built wasm: two demo decks with
// key lock on, tempo +4% and -3%, for 20 seconds.
//
//   node web/bench-practice.mjs [path/to/listener.wasm]
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { PracticeDesk } from "./src/practice-wasm.ts";

const file =
  process.argv[2] ?? new URL("./public/listener.wasm", import.meta.url);
const module = new WebAssembly.Module(readFileSync(file));
const desk = new PracticeDesk(
  module,
  crypto.getRandomValues(new Uint8Array(32)),
);
const text = (b) => new TextDecoder().decode(b);
const json = (o) => new TextEncoder().encode(JSON.stringify(o));
let t = performance.now();
const opened = desk.open(new Uint8Array(), new Uint8Array());
if (!opened.ok) throw Error(text(opened.data));
const openMs = performance.now() - t;
const request = (o) => {
  const r = desk.request(json(o));
  if (!r.ok) throw Error(text(r.data));
  return JSON.parse(text(r.data));
};
const { demos } = request({ cmd: "library" });
const change = (side, op, value, d = { id: demos[side], rev: 1 }) =>
  request({
    cmd: "control",
    change: { op, side, value, id: d.id, rev: d.rev, next_beat: false },
  });
for (const side of [0, 1])
  change(side, "select", 0, { id: demos[side], rev: 0 });
desk.render(128);
for (const [side, pitch] of [
  [0, 4],
  [1, -3],
]) {
  change(side, "lock", 1);
  change(side, "pitch", pitch);
  change(side, "fader", 1);
  change(side, "play", 1);
}
desk.render(128);
const s = request({ cmd: "snapshot" });
const decks = s.view.board.decks.slice(0, 2);
if (!decks.every((d) => d.playing && d.lock && d.pitch)) throw Error("Not set");
const n = 375 * 20;
const times = new Float64Array(n);
for (let i = 0; i < n; i++) {
  t = performance.now();
  desk.render(128);
  times[i] = performance.now() - t;
}
times.sort();
const quantum = (128 / 48000) * 1000;
const at = (q) => times[Math.floor(n * q)];
const mean = times.reduce((a, b) => a + b) / n;
console.log(
  JSON.stringify(
    {
      open_ms: Math.round(openMs),
      quanta: n,
      quantum_ms: quantum,
      mean_ms: mean,
      p99_ms: at(0.99),
      max_ms: times[n - 1],
      load_mean: mean / quantum,
      load_p99: at(0.99) / quantum,
      load_max: times[n - 1] / quantum,
    },
    null,
    2,
  ),
);
