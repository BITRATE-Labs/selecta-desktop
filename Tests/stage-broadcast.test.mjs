import test from "node:test";
import assert from "node:assert/strict";
import { connectStream } from "../src/stage-broadcast.ts";
import { frameGate } from "../src/stage-delivery.ts";

function capture(t) {
  const encoders = [],
    messages = [],
    frames = [];
  let receive;
  class Encoder {
    constructor(init) {
      Object.assign(this, init);
      encoders.push(this);
      this.encodeQueueSize = 0;
      this.calls = [];
    }
    configure(config) {
      this.config = config;
      this.state = "configured";
    }
    close() {
      this.state = "closed";
    }
    encode(frame, options) {
      this.calls.push({ frame, options });
    }
    finish(index = this.calls.length - 1) {
      const { frame, options } = this.calls[index];
      this.output(
        {
          timestamp: frame.timestamp,
          type: options.keyFrame ? "key" : "delta",
          byteLength: 3,
          copyTo: (dest) => dest.set([0, 128, 255]),
        },
        index === 0
          ? { decoderConfig: { description: Uint8Array.of(1, 2, 3).buffer } }
          : {},
      );
    }
  }
  class Frame {
    constructor(_, init) {
      this.timestamp = init.timestamp;
      frames.push(this);
    }
    close() {
      this.closed = true;
    }
  }
  const old = [globalThis.VideoEncoder, globalThis.VideoFrame];
  [globalThis.VideoEncoder, globalThis.VideoFrame] = [Encoder, Frame];
  t.after(() => {
    [globalThis.VideoEncoder, globalThis.VideoFrame] = old;
  });
  const drawing = [];
  const paint = connectStream(
    {
      addEventListener(type, fn) {
        assert.equal(type, "message");
        receive = fn;
      },
      postMessage(text) {
        messages.push(text);
      },
    },
    60,
    (rate, clear) => drawing.push([rate, clear]),
  );
  return {
    drawing,
    frames,
    encoders,
    messages,
    paint: (now) => paint({}, now),
    tell: (data) => receive({ data }),
  };
}

test("the 3000 kbps profile sends 720p30 H.264 with a keyframe every second", (t) => {
  const s = capture(t);
  s.tell("cast 3 3000");
  const keys = [];
  for (let i = 0; i < 90; i++) {
    s.paint((i * 1000) / 30);
    const [encoder] = s.encoders;
    assert.ok(encoder);
    if (encoder.calls.at(-1).options.keyFrame) keys.push(i);
    encoder.finish();
    s.tell("ack 3 " + s.frames.at(-1).timestamp + " 0");
  }
  const [{ config }] = s.encoders;
  assert.equal(config.width, 1280);
  assert.equal(config.height, 720);
  assert.equal(config.framerate, 30);
  assert.equal(config.bitrate, 3000000);
  assert.equal(config.bitrateMode, "constant");
  assert.match(config.codec, /^avc1\./);
  assert.equal(keys[0], 0);
  assert.ok(keys.length >= 3);
  for (let i = 1; i < keys.length; i++)
    assert.ok([28, 29, 30].includes(keys[i] - keys[i - 1]));
});

for (const fps of [15, 20, 24, 25, 30]) {
  test(`a ${fps} fps profile keeps capture time and keyframes as Spout changes`, (t) => {
    const s = capture(t);
    s.tell(`render ${fps} 0`);
    s.tell(`cast 6 5000 ${fps}`);
    let now = 0;
    for (const source of [fps, 60, 30, fps]) {
      s.tell(`render ${source} 0`);
      assert.deepEqual(s.drawing.at(-1), [source, false]);
      const draw = frameGate(source);
      const before = s.frames.length;
      for (let i = 0; i < 180; i++) {
        const time = (now++ * 1000) / 60;
        if (!draw(time)) continue;
        const count = s.frames.length;
        s.paint(time);
        if (count === s.frames.length) continue;
        const stamp = s.frames.at(-1).timestamp;
        assert.equal(stamp, Math.round(time * 1000));
        s.encoders[0].finish();
        s.tell(`ack 6 ${stamp} 0`);
      }
      assert.equal(s.frames.length - before, 3 * fps);
    }
    assert.equal(s.encoders.length, 1);
    const [encoder] = s.encoders;
    assert.equal(encoder.config.framerate, fps);
    assert.equal(encoder.config.bitrate, 5000000);
    const keys = encoder.calls
      .filter((call) => call.options.keyFrame)
      .map((call) => call.frame.timestamp);
    assert.equal(keys[0], 0);
    assert.ok(keys.length >= 12);
    for (let i = 1; i < keys.length; i++) {
      const gap = keys[i] - keys[i - 1];
      assert.ok(gap >= 930000 && gap <= 1000000, `keyframe gap ${gap}`);
    }
  });
}

test("services other than VRCDN get a keyframe every two seconds", (t) => {
  const s = capture(t);
  s.tell("cast 3 3500 30 2000");
  for (let i = 0; i < 180; i++) {
    s.paint((i * 1000) / 30);
    s.encoders[0].finish();
    s.tell("ack 3 " + s.frames.at(-1).timestamp + " 0");
  }
  const keys = s.encoders[0].calls.flatMap((c, i) =>
    c.options.keyFrame ? [i] : [],
  );
  assert.equal(keys.length, 4);
  for (let i = 1; i < keys.length; i++)
    assert.ok([58, 59, 60].includes(keys[i] - keys[i - 1]));
});

test("unknown stream frame rates cannot start an encoder", (t) => {
  const s = capture(t);
  for (const rate of [0, 1, 31, 60, "no"]) {
    s.tell(`cast 8 3000 ${rate}`);
    s.paint(0);
  }
  assert.equal(s.encoders.length, 0);
});

test("changing Spout rate or background never restarts a live encoder", (t) => {
  const s = capture(t);
  s.tell("render 7 2");
  s.tell("render 30 0");
  s.tell("cast 4 3500");
  function paint(t) {
    const n = s.frames.length;
    s.paint(t);
    if (s.frames.length > n) {
      s.encoders.at(-1).finish();
      s.tell("ack 4 " + s.frames.at(-1).timestamp + " 0");
    }
  }
  for (let i = 0; i < 30; i++) paint((i * 1000) / 30);
  s.tell("render 60 1");
  for (let i = 0; i < 60; i++) paint(1000 + (i * 1000) / 60);
  s.tell("render 30 0");
  for (let i = 0; i < 30; i++) paint(2000 + (i * 1000) / 30);
  assert.deepEqual(s.drawing, [
    [30, false],
    [60, true],
    [30, false],
  ]);
  assert.equal(s.frames.length, 90);
  assert.equal(s.encoders.length, 1);
  assert.equal(s.encoders[0].state, "configured");
});

test("Spout alone encodes nothing, dual output samples one picture at 30 fps", (t) => {
  const s = capture(t);
  s.paint(0);
  assert.equal(s.encoders.length, 0);
  s.tell("cast 8 3500");
  for (let i = 0; i < 360; i++) {
    const n = s.frames.length;
    s.paint(5 + (i * 1000) / 60);
    if (s.frames.length > n) {
      s.encoders[0].finish();
      s.tell("ack 8 " + s.frames.at(-1).timestamp + " 0");
    }
  }
  const [encoder] = s.encoders;
  assert.equal(s.encoders.length, 1);
  assert.equal(encoder.config.width, 1280);
  assert.equal(encoder.config.height, 720);
  assert.equal(encoder.config.bitrate, 3500000);
  assert.equal(encoder.config.hardwareAcceleration, "prefer-hardware");
  assert.equal(encoder.config.avc.format, "avc");
  assert.equal(encoder.config.latencyMode, "realtime");
  assert.equal(s.frames.length, 180);
  assert.ok(s.frames.every((f) => f.closed));
  assert.deepEqual(s.messages.slice(0, 2), [
    "video 8 config 0 0 AQID",
    "video 8 key 5000 0 AID/",
  ]);
  const keys = encoder.calls
    .filter((c) => c.options.keyFrame)
    .map((c) => c.frame.timestamp);
  assert.ok(keys.length >= 6 && keys.length <= 8);
  assert.ok(keys.slice(1).every((k, i) => k - keys[i] <= 1000000));
  s.tell("cast 0 0");
  s.paint(7000);
  assert.equal(encoder.state, "closed");
  assert.equal(s.frames.length, 180);
});

test("a blocked bridge has bounded work, an old page cannot resume a new stream", (t) => {
  const s = capture(t);
  s.tell("cast 20 5000");
  for (let i = 0; i < 20; i++) s.paint(100 + i * 34);
  const [first] = s.encoders;
  assert.equal(first.config.width, 1920);
  assert.ok(first.calls.length > 0 && first.calls.length <= 3);
  first.finish(0);
  s.tell("ack 20 100000 1");
  s.paint(800);
  assert.equal(first.calls.at(-1).options.keyFrame, true);
  s.tell("cast 21 2500");
  assert.equal(first.state, "closed");
  const count = s.messages.length;
  first.finish();
  assert.equal(s.messages.length, count);
  s.paint(860);
  assert.equal(s.encoders.at(-1).config.bitrate, 2500000);
  assert.equal(s.encoders.at(-1).calls.length, 1);
  assert.ok(s.encoders.at(-1).calls[0].options.keyFrame);
  s.tell("ack 20 860000 1");
  s.paint(895);
  assert.equal(s.encoders.at(-1).calls[1].options.keyFrame, false);
});

test("a cold driver gets time to start without queuing the wait as video", (t) => {
  const s = capture(t);
  s.tell("cast 9 3500");
  for (let i = 0; i < 210; i++) s.paint((i * 1000) / 30);
  assert.equal(s.encoders.length, 1);
  assert.equal(s.frames.length, 3);
  s.encoders[0].finish(0);
  assert.equal(s.messages[0], "video 9 config 0 0 AQID");
});

test("a stalled encoder is replaced at once with a fresh keyframe", (t) => {
  const s = capture(t);
  s.tell("cast 2 3500");
  s.paint(10);
  s.encoders[0].finish();
  s.tell("ack 2 10000 0");
  s.paint(45);
  s.paint(2100);
  assert.equal(s.encoders.length, 2);
  assert.equal(s.encoders[0].state, "closed");
  assert.equal(s.encoders[1].calls[0].options.keyFrame, true);
});

// Paint at 30 fps and note when each new encoder opens, and which kind.
function attempts(s, from, to, broken) {
  const opened = [];
  for (let t = from; t < to; t += 1000 / 30) {
    const before = s.encoders.length;
    const frames = s.frames.length;
    s.paint(t);
    const encoder = s.encoders.at(-1);
    if (s.encoders.length > before) {
      opened.push([Math.round(t), encoder.config.hardwareAcceleration]);
      assert.equal(encoder.calls[0].options.keyFrame, true);
      if (broken(encoder)) encoder.error(new Error("internal input ignored"));
    }
    if (encoder.state === "configured" && s.frames.length > frames) {
      encoder.finish();
      s.tell("ack 2 " + s.frames.at(-1).timestamp + " 0");
    }
  }
  return opened;
}

test("a failed encoder opens again by itself on the same stream", (t) => {
  const s = capture(t);
  s.tell("cast 2 3500");
  assert.equal(attempts(s, 0, 5000, () => false).length, 1);
  s.encoders[0].error(new Error("driver reset"));
  const [again, ...more] = attempts(s, 5000, 200000, () => false);
  assert.ok(again[0] >= 5400 && again[0] < 5600, again);
  assert.equal(again[1], "prefer-hardware");
  assert.deepEqual(more, []);
  assert.equal(s.messages.filter((m) => m.includes(" error ")).length, 1);
  assert.ok(s.messages.at(-1).startsWith("video 2 "));
  assert.ok(s.frames.every((f) => f.closed));
});

test("hardware that keeps failing gives way to the processor", (t) => {
  const s = capture(t);
  s.tell("cast 2 3500");
  const kinds = attempts(
    s,
    0,
    20000,
    (e) => e.config.hardwareAcceleration === "prefer-hardware",
  );
  assert.deepEqual(
    kinds.map(([, kind]) => kind),
    [
      "prefer-hardware",
      "prefer-hardware",
      "prefer-hardware",
      "prefer-software",
    ],
  );
  assert.ok(kinds.at(-1)[0] < 3500, kinds);
  // An explicit start tries the graphics card first again.
  s.tell("cast 3 3500");
  s.paint(20100);
  assert.equal(
    s.encoders.at(-1).config.hardwareAcceleration,
    "prefer-hardware",
  );
});

test("without any working encoder it tries every few seconds for ever", (t) => {
  const s = capture(t);
  s.tell("cast 2 3500");
  const kinds = attempts(s, 0, 60000, () => true);
  assert.ok(kinds.length > 18 && kinds.length < 26, kinds.length);
  assert.ok(kinds.slice(4).some(([, kind]) => kind === "prefer-hardware"));
  assert.ok(kinds.slice(4).some(([, kind]) => kind === "prefer-software"));
});

test("hardware that never answers is not waited for twice", (t) => {
  const s = capture(t);
  s.tell("cast 2 3500");
  for (let i = 0; i < 390; i++) s.paint((i * 1000) / 30);
  assert.deepEqual(
    s.encoders.map((e) => e.config.hardwareAcceleration),
    ["prefer-hardware", "prefer-software"],
  );
});
