import test from "node:test";
import assert from "node:assert/strict";

// Exercise the same processor loaded into AudioWorkletGlobalScope. Only the
// browser's two ports and sample clock are provided by this harness.
type Block = { samples: Float32Array; at: number; frames: number };
class FakePort {
  messages: (Block | string)[] = [];
  onmessage?: (event: { data: unknown }) => void;
  postMessage(message: Block | string, transfer: ArrayBuffer[] = []) {
    this.messages.push(structuredClone(message, { transfer }));
  }
  receive(data: unknown) {
    this.onmessage?.({ data });
  }
}

let Capture: new () => {
  port: FakePort;
  process(inputs: Float32Array[][]): boolean;
};
Object.assign(globalThis, {
  AudioWorkletProcessor: class {
    port = new FakePort();
  },
  registerProcessor: (name: string, processor: typeof Capture) => {
    assert.equal(name, "selecta-program-master");
    Capture = processor;
  },
});
await import("../src/encode-worklet.ts");

function setup(epoch: number) {
  const tap = new Capture();
  const feed = new FakePort();
  tap.port.receive({ epoch, port: feed });
  function add(start: number, size = 128) {
    Object.assign(globalThis, { currentFrame: start });
    const left = Float32Array.from({ length: size }, (_, i) => start + i);
    return tap.process([[left, left.map((x) => -x)]]);
  }
  return { tap, feed, add };
}

test("An audio render quantum that predates Go live cannot leak or make timestamps negative", () => {
  const { tap, feed, add } = setup(3329);
  add(0);
  add(3328, 512);
  add(3840, 640);
  tap.port.receive("stop");
  assert.equal(feed.messages.length, 3);
  const first = feed.messages[0] as Block;
  assert.equal(first.at, 0);
  assert.equal(first.frames, 1024);
  assert.deepEqual([...first.samples.slice(0, 4)], [3329, -3329, 3330, -3330]);
  const last = feed.messages[1] as Block;
  assert.equal(last.at, 1024);
  assert.equal(last.frames, 127);
  assert.deepEqual([...last.samples.slice(0, 2)], [4353, -4353]);
  assert.equal(feed.messages[2], "end");
  assert.equal(add(4480), false);
  tap.port.receive("stop");
  assert.equal(feed.messages.length, 3);
});

test("Recycled stereo buffers leave a partial block intact and keep a single sample clock", () => {
  const { feed, add } = setup(0);
  for (let i = 0; i < 30; i++) {
    const start = 1024 * i;
    assert.equal(add(start, 512), true);
    const recycled = feed.messages[i - 1] as Block | undefined;
    if (recycled) feed.receive(recycled.samples);
    assert.equal(add(start + 512, 512), true);
    const block = feed.messages[i] as Block;
    assert.equal(block.at, start);
    assert.equal(block.samples[0], start);
    assert.equal(block.samples[2047], -(start + 1023));
  }
});

test("A stalled encoder gets a bounded number of blocks and an explicit overrun", () => {
  const { feed, add } = setup(0);
  for (let i = 0; i < 12; i++) assert.equal(add(i * 1024, 1024), true);
  assert.equal(add(12288), false);
  assert.equal(feed.messages.at(-1), "overrun");
  assert.equal(feed.messages.length, 13);
});
