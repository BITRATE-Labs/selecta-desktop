import assert from "node:assert/strict";
import test from "node:test";
import { stereo, wav } from "../src/record-pcm.ts";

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
