import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PracticeDesk } from "../src/practice-wasm.ts";

// Run the registered processor and the real WASM desk with a parked device.
class Port {
  messages: string[] = [];
  onmessage?: (event: { data: unknown }) => void;
  postMessage({ type }: { type: string }) {
    this.messages.push(type);
  }
  receive(data: unknown) {
    this.onmessage?.({ data });
  }
}

let Worklet: new (options: object) => {
  port: Port;
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
};
function device(frame: number) {
  Object.assign(globalThis, {
    currentFrame: frame,
    currentTime: frame / 48000,
  });
}
Object.assign(globalThis, {
  AudioWorkletProcessor: class {
    port = new Port();
  },
  sampleRate: 48000,
  registerProcessor(name: string, processor: typeof Worklet) {
    assert.equal(name, "selecta-practice");
    Worklet = processor;
  },
});
await import("../src/practice-worklet.ts");
const empty = new Uint8Array();
const module = new WebAssembly.Module(
  readFileSync(new URL("../public/listener.wasm", import.meta.url)),
);
function open(watchPreview: boolean) {
  device(0);
  const processor = new Worklet({
    processorOptions: {
      module,
      seed: new Uint8Array(32),
      asker: new Uint8Array(32),
      settings: empty,
      edits: empty,
      catalog: empty,
      demos: new TextEncoder().encode("[]"),
      watchPreview,
    },
  });
  const socket = new Port();
  processor.port.receive({ type: "net-port", port: socket });
  const tick = (elapsed: number) =>
    processor.port.receive({ type: "watch-tick", frame: 0, elapsed });
  function render(frame: number) {
    device(frame);
    const channels = Array.from({ length: 3 }, () => [
      new Float32Array(128),
      new Float32Array(128),
    ]);
    processor.process([[]], channels);
    return channels.flat();
  }
  return { socket, tick, render, port: processor.port };
}

test("suspended listener updates send no device samples and hand off exactly once", (t) => {
  const calls: [number, number][] = [];
  const original = PracticeDesk.prototype.render;
  t.mock.method(
    PracticeDesk.prototype,
    "render",
    function (this: PracticeDesk, n: number, at: number) {
      calls.push([n, at]);
      // A nonzero sentinel catches leaks on speakers, cue and clean output.
      return original.call(this, n, at).fill(0.25);
    },
  );
  const receive = t.mock.method(PracticeDesk.prototype, "netReceive");
  const listener = open(true);
  listener.tick(32);
  listener.tick(5200);
  listener.socket.receive({
    type: "net",
    conn: 1,
    lane: 0,
    data: new ArrayBuffer(0),
  });
  assert.equal(receive.mock.calls[0].arguments[3], 5200);
  assert.deepEqual(calls, [
    [0, 32],
    [0, 5200],
  ]);
  assert.deepEqual(listener.port.messages, [
    "open",
    "watch-ticked",
    "watch-ticked",
  ]);
  assert.ok(listener.render(0).every((c) => c.every((x) => x === 0)));
  listener.tick(5232);
  listener.port.receive({ type: "watch-ready" });
  assert.ok(listener.render(128).every((c) => c.every((x) => x === 0.25)));
  assert.deepEqual(calls.slice(2), [
    [128, 5200],
    [128, 5200 + 128 / 48],
  ]);
  assert.equal(listener.port.messages.filter((m) => m === "first").length, 1);
  assert.equal(listener.port.messages.filter((m) => m === "sound").length, 1);
  const ordinary = open(false);
  ordinary.tick(5300);
  ordinary.render(128);
  assert.deepEqual(calls.slice(4), [[128, 128 / 48]]);
});
