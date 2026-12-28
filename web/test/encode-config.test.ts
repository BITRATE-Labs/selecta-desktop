import test from "node:test";
import assert from "node:assert/strict";
import { encoderSupport, selectCodecs } from "../src/encode-config.ts";
import { Cadence, keyDue, pictureTime } from "../src/encode-pacing.ts";

const settings = {
  width: 1280,
  height: 720,
  fps: 30,
  videoKbps: 3000,
  audioKbps: 320,
};
const requested: number[] = [];
function capabilities(ceiling: number) {
  requested.length = 0;
  Object.assign(globalThis, {
    Worker: class {},
    VideoFrame: class {},
    AudioWorkletNode: class {},
    AudioData: class {},
    VideoEncoder: {
      isConfigSupported: async (v: VideoEncoderConfig) => ({
        supported: !v.codec.startsWith("avc1.6400"),
      }),
    },
    AudioEncoder: {
      isConfigSupported: async (a: AudioEncoderConfig) => {
        requested.push(a.bitrate!);
        return { supported: a.bitrate! <= ceiling };
      },
    },
  });
}

test("The review and encoder agree on AAC rate, GOP, profile and codec format", async () => {
  capabilities(192000);
  assert.deepEqual(await encoderSupport(settings), {
    audioKbps: 192,
    videoCodec: "avc1.4d001f",
  });
  assert.deepEqual(requested, [320000, 256000, 192000]);
  const normal = await selectCodecs(settings);
  assert.equal(normal.gop, 1);
  assert.equal(normal.adaptive, true);
  assert.equal(normal.audio.sampleRate, 48000);
  assert.equal(normal.audio.numberOfChannels, 2);
  assert.equal(normal.audio.bitrate, 192000);
  assert.equal(normal.video.latencyMode, "realtime");
  assert.equal(normal.video.avc?.format, "avc");
  assert.equal(normal.video.bitrate, 3000000);
  capabilities(320000);
  const hd = await selectCodecs({
    ...settings,
    width: 1920,
    height: 1080,
    fps: 60,
    quality: "quality",
    keyframeSeconds: 4,
    adaptive: false,
  });
  assert.equal(hd.gop, 4);
  assert.equal(hd.adaptive, false);
  assert.equal(hd.video.codec, "avc1.4d002a");
  assert.equal(hd.audio.bitrate, 320000);
  const fast = await selectCodecs({
    ...settings,
    audioKbps: 128,
    quality: "speed",
  });
  assert.equal(fast.audio.bitrate, 128000);
  assert.equal(fast.video.codec, "avc1.42e01f");
});

test("Unsupported formats and nonsensical settings fail before starting live output", async () => {
  capabilities(0);
  await assert.rejects(encoderSupport(settings), /AAC/);
  await assert.rejects(encoderSupport({ ...settings, fps: 0 }), /rate/);
  await assert.rejects(encoderSupport({ ...settings, width: 1279 }), /size/);
  await assert.rejects(
    encoderSupport({ ...settings, audioKbps: -1 }),
    /bitrate/,
  );
  await assert.rejects(
    encoderSupport({ ...settings, keyframeSeconds: NaN }),
    /keyframes/,
  );
  Object.assign(globalThis, { VideoEncoder: undefined });
  await assert.rejects(encoderSupport(settings), /H.264/);
});

test("Only one capture may be outstanding and late video never builds a backlog", () => {
  const gate = new Cadence(30, false, 0);
  assert.equal(gate.request(0, false), true);
  assert.equal(gate.request(1, false), false);
  assert.equal(gate.request(34, false), false);
  gate.waiting = false;
  assert.equal(gate.request(67, true), false);
  assert.equal(gate.request(100, false), true);
  assert.equal(gate.dropped, 2);
  assert.equal(gate.fps, 30);
});

test("Warm-up skips do not reduce fps. Sustained overload slows and recovers within limits", () => {
  const gate = new Cadence(60, true, 0);
  function second(n: number, misses: number) {
    gate.skip(misses);
    gate.waiting = false;
    return gate.request(1000 * n, false);
  }
  second(1, 8);
  assert.equal(gate.fps, 60);
  second(2, 7);
  assert.equal(gate.fps, 30);
  for (let i = 3; i <= 6; i++) second(i, 5);
  assert.equal(gate.fps, 15);
  for (let i = 7; i <= 9; i++) second(i, 0);
  assert.equal(gate.fps, 30);
  for (let i = 10; i <= 14; i++) second(i, 0);
  assert.equal(gate.fps, 60);
});

test("Keyframes follow media time, even when the capture rate changes", () => {
  assert.equal(keyDue(0, -Infinity, 2, 30), true);
  assert.equal(keyDue(1900000, 0, 2, 15), false);
  assert.equal(keyDue(1990000, 0, 2, 30), true);
  assert.equal(keyDue(4200000, 1990000, 2, 60), true);
});
test("Audio clock jitter rounds to absolute video slots without drift or catch-up bursts", () => {
  assert.equal(pictureTime(0.031, 30, 0), 33333);
  assert.equal(pictureTime(0.065, 30, 33333), 66667);
  assert.equal(pictureTime(0.12, 30, 33333), 133333);
  assert.equal(pictureTime(3600.004, 60, 0), 3600000000);
  assert.equal(pictureTime(0, 60, 0), 0);
  let last = 0;
  for (let i = 1; i <= 3600; i++) {
    last = pictureTime(Math.floor((i * 100) / 60) / 100, 60, last);
    assert.equal(last, Math.round((i * 1_000_000) / 60));
  }
});
