import assert from "node:assert/strict";
import test from "node:test";
import { watchAudio } from "../src/watch-audio.ts";
import { WatchClock, type WatchTick } from "../src/watch-clock.ts";

function pulse(elapsed: number, frame = 0): WatchTick {
  return { type: "watch-tick", frame, elapsed };
}

test("a blocked listener advances one room clock, then follows only device frames", () => {
  const clock = new WatchClock();
  for (let elapsed = 32; elapsed <= 6400; elapsed += 32) {
    assert.equal(clock.tick(pulse(elapsed), 0, 0), elapsed);
    assert.equal(
      clock.now(0),
      elapsed,
      "an arriving packet sees the same time",
    );
  }
  for (const elapsed of [6390, 6400, Infinity, NaN])
    assert.equal(clock.tick(pulse(elapsed), 0, 0), undefined);
  assert.equal(clock.render(0, 0), 6400);
  assert.equal(clock.tick(pulse(6432), 0, 0), undefined);
  assert.equal(clock.tick(pulse(6464), 128, 128 / 48000), undefined);
  assert.equal(clock.render(128, 128 / 48000), 6400 + 128 / 48);
  assert.equal(clock.render(48000, 1), 7400);
  // A second suspension adds its own elapsed time once, even after a delay.
  assert.equal(clock.tick(pulse(32, 96000), 96000, 2), 8432);
  assert.equal(clock.tick(pulse(1200, 96000), 96000, 2), 9600);
  assert.equal(clock.render(96000, 2), 9600);
  assert.equal(clock.render(144000, 3), 10600);
});

test("suspended polling waits for its reply and stops immediately on activation", (t) => {
  const sent: WatchTick[] = [];
  const timers = new Map<number, () => void>();
  let serial = 0,
    resumes = 0;
  const page = Object.assign(new EventTarget(), {
    setTimeout(callback: () => void) {
      timers.set(++serial, callback);
      return serial;
    },
    clearTimeout(id: number) {
      timers.delete(id);
    },
  });
  const button = {
    dataset: {} as Record<string, string>,
    isConnected: false,
    onclick: () => {},
    remove() {
      this.isConnected = false;
    },
  };
  const doc = {
    hidden: false,
    createElement: () => button,
    body: {
      append() {
        button.isConnected = true;
      },
    },
  };
  Object.assign(globalThis, { window: page, document: doc });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "document");
  });
  const audio = Object.assign(new EventTarget(), {
    state: "suspended",
    sampleRate: 48000,
    currentTime: 0,
    async resume() {
      resumes++;
    },
  });
  const port = Object.assign(new EventTarget(), {
    postMessage: (m: WatchTick) => sent.push(m),
  });
  const acknowledge = (frame: number) =>
    port.dispatchEvent(
      new MessageEvent("message", { data: { type: "watch-ticked", frame } }),
    );
  const tick = () => {
    assert.equal(timers.size, 1);
    const [[id, callback]] = timers;
    timers.delete(id);
    callback();
  };
  const stop = watchAudio(
    audio as unknown as AudioContext,
    port as unknown as MessagePort,
  );
  assert.equal(button.isConnected, false);
  tick();
  assert.equal(sent[0].type, "watch-tick");
  assert.equal(
    timers.size,
    0,
    "the worklet can never accumulate a timer backlog",
  );
  acknowledge(1);
  assert.equal(timers.size, 0);
  acknowledge(0);
  acknowledge(0);
  assert.equal(timers.size, 1, "a duplicate reply cannot start another loop");
  page.dispatchEvent(new Event("selecta-watch-ready"));
  assert.equal(sent.at(-1)?.type, "watch-ready");
  assert.equal(button.dataset.id, "enable-sound");
  assert.equal(button.isConnected, true);
  button.onclick();
  assert.equal(resumes, 2);
  tick();
  audio.state = "running";
  audio.dispatchEvent(new Event("statechange"));
  acknowledge(0);
  assert.equal(timers.size, 0);
  assert.equal(button.isConnected, false);
  audio.currentTime = 2;
  audio.state = "suspended";
  audio.dispatchEvent(new Event("statechange"));
  tick();
  assert.equal(sent.at(-1)?.frame, 96000);
  assert.equal(button.isConnected, true);
  acknowledge(96000);
  stop();
  assert.equal(timers.size, 0);
  assert.equal(button.isConnected, false);
});
