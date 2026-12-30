// Audio-thread cost of the practice desk, per 128-frame render quantum, in
// Node (V8, as in Chrome and Edge) on the built wasm: two demo decks with
// key lock on, tempo +4% and -3%, for 20 seconds.
//
//   node web/bench-practice.mjs [path/to/listener.wasm] [--drop]
// Add --drop to audition another pair of key-locked voices in headphones.
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { PracticeDesk } from "./src/practice-wasm.ts";
import { run } from "./src/decode-worker.ts";

const drop = process.argv.includes("--drop");
const file =
  process.argv.slice(2).find((v) => v !== "--drop") ??
  new URL("./public/listener.wasm", import.meta.url);
const module = new WebAssembly.Module(readFileSync(file));
const desk = new PracticeDesk(
  module,
  crypto.getRandomValues(new Uint8Array(32)),
);
const text = (b) => new TextDecoder().decode(b);
const json = (o) => new TextEncoder().encode(JSON.stringify(o));
const studies = [];
for (const n of [0, 1]) {
  const study = await run(module, { kind: "study", n });
  if (!study.ok) throw Error(study.error);
  studies.push(study);
}
const none = new Uint8Array();
let t = performance.now();
const opened = desk.open(
  none,
  none,
  none,
  json(studies.map((s) => s.info.row)),
);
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
let frame = 0;
const render = () => desk.render(128, (frame++ * 128) / 48);
render();
for (const { info, wave, data } of studies) {
  if (!desk.clipBegin(data.length / 2)) throw Error("Out of clip space");
  for (let at = 0; at < data.length; at += 1 << 19) {
    if (!desk.clipFill(data.subarray(at, at + (1 << 19))))
      throw Error("Clip transfer failed");
    render();
  }
  const result = desk.clipEnd(
    new TextEncoder().encode(info.row.id),
    wave,
    json(info.analysis ?? null),
  );
  if (!result.ok) throw Error(text(result.data));
  render();
}
request({ cmd: "cue_route", separate: true });
for (const [side, pitch] of [
  [0, 4],
  [1, -3],
]) {
  change(side, "lock", 1);
  change(side, "pitch", pitch);
  change(side, "fader", 1);
  change(side, "play", 1);
}
render();
const s = request({ cmd: "snapshot" });
const decks = s.view.board.decks.slice(0, 2);
if (!decks.every((d) => d.playing && d.lock && d.pitch)) throw Error("Not set");
const n = 375 * 20;
if (drop) {
  const point = ({ id, marks }) => ({ id, at: marks.drop, bpm: marks.bpm });
  const a = request({ cmd: "drop_open", id: demos[0] });
  const b = request({ cmd: "drop_open", id: demos[1] });
  const plan = request({
    cmd: "drop_listen",
    preview: {
      side: 0,
      rev: decks[0].rev,
      token: 1,
      reference: point(a),
      candidate: point(b),
      tempo: 168,
      lead: 8,
      gain: 1,
      blend: 0.5,
    },
  });
  if (plan.frames <= n * 128) throw Error("Short audition");
}
const times = new Float64Array(n);
let audible = false;
for (let i = 0; i < n; i++) {
  if (drop && i % 75 === 0) {
    const status = request({ cmd: "drop_status", token: 1 });
    if (status.position !== i * 128) throw Error("Audition lost position");
  }
  t = performance.now();
  const block = render();
  times[i] = performance.now() - t;
  if (drop && Math.abs(block[256]) > 0.01) audible = true;
}
if (drop && !audible) throw Error("Silent audition");
times.sort();
const quantum = (128 / 48000) * 1000;
const at = (q) => times[Math.floor(n * q)];
const mean = times.reduce((a, b) => a + b) / n;
console.log(
  JSON.stringify(
    {
      open_ms: Math.round(openMs),
      drop,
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
