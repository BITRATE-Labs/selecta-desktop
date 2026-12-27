import assert from "node:assert/strict";
import test from "node:test";
import { stereo, wav } from "../src/record-pcm.ts";
import { hearRecording } from "../src/record-monitor.ts";

test("recording monitor follows the announced pair only and leaves the master tap clean", () => {
  const stereo = () => [new Float32Array(2), new Float32Array(2)];
  const input = [Float32Array.of(0.5, -0.25), Float32Array.of(-0.5, 0.25)];
  const main = stereo(),
    cue = stereo(),
    clean = stereo();
  const outputs = [main, cue, clean];
  assert.ok(hearRecording(input, outputs, false, 0.5));
  assert.deepEqual(main, [
    Float32Array.of(0.25, -0.125),
    Float32Array.of(-0.25, 0.125),
  ]);
  assert.deepEqual(cue, stereo());
  assert.deepEqual(clean, stereo());
  // A short event can reach just one sample on the other channel, even
  // with a muted local output. Reject the entire quantum.
  main.forEach((x) => x.fill(0));
  clean[1][1] = 0.125;
  assert.equal(hearRecording(input, outputs, false, 1), false);
  assert.deepEqual(main, stereo());
  assert.equal(hearRecording(input, outputs, true, -1), false);
  assert.deepEqual(cue, stereo());
  assert.ok(hearRecording(input, outputs, true, 1));
  assert.deepEqual(cue, input);
  assert.deepEqual(main, stereo());
  assert.deepEqual(clean, [Float32Array.of(0, 0), Float32Array.of(0, 0.125)]);
});

test("master PCM preserves stereo order, clipping and partial blocks in a seekable WAV", async () => {
  const bytes = new DataView(new ArrayBuffer(12));
  const offset = stereo(
    bytes,
    0,
    Float32Array.of(-2, 0.5),
    Float32Array.of(1.1, -0.25),
  );
  assert.equal(
    stereo(bytes, offset, Float32Array.of(0), Float32Array.of(0.25)),
    12,
  );
  const file = wav(44100, [
    new Blob([bytes.buffer.slice(0, 8)]),
    new Blob([bytes.buffer.slice(8)]),
  ]);
  const data = new DataView(await file.arrayBuffer());
  assert.equal(data.getUint32(4, true), file.size - 8);
  assert.equal(data.getUint32(24, true), 44100);
  assert.equal(data.getUint32(28, true), 44100 * 4);
  assert.equal(data.getUint32(40, true), 12);
  assert.deepEqual(
    Array.from({ length: 6 }, (_, i) => data.getInt16(44 + 2 * i, true)),
    [-32768, 32767, 16384, -8192, 0, 8192],
  );
});
