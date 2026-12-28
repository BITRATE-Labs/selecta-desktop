import test from "node:test";
import assert from "node:assert/strict";
import { Flv } from "../src/encode-flv.ts";

const avc = Uint8Array.of(1, 100, 0, 31, 255, 225, 0, 1, 103, 1, 0, 1, 104);
const asc = Uint8Array.of(17, 144);
const pcm = Uint8Array.of(33, 16, 21);
const key = Uint8Array.of(0, 0, 0, 1, 101);
const diff = Uint8Array.of(0, 0, 0, 1, 65);
function fixture() {
  const output: Uint8Array[] = [];
  const mux = new Flv((tag) => output.push(tag));
  function read() {
    const bytes = Buffer.concat(output);
    assert.deepEqual(
      [...bytes.subarray(0, 13)],
      [70, 76, 86, 1, 5, 0, 0, 0, 9, 0, 0, 0, 0],
    );
    const rows = [];
    for (let i = 13; i < bytes.length;) {
      const size = bytes.readUIntBE(i + 1, 3);
      const ms = bytes.readUIntBE(i + 4, 3) + 2 ** 24 * bytes[i + 7];
      assert.equal(bytes.readUIntBE(i + 8, 3), 0);
      assert.equal(bytes.readUInt32BE(i + 11 + size), 11 + size);
      rows.push([bytes[i], ms, ...bytes.subarray(i + 11, i + 11 + size)]);
      i += 15 + size;
    }
    return rows;
  }
  return { mux, read, output };
}

test("FLV bootstraps AVC and raw stereo AAC, interleaves by media time and drains both tails", () => {
  const { mux, read, output } = fixture();
  mux.audio(0, pcm, asc);
  mux.audio(21333, pcm);
  assert.equal(output.length, 0);
  mux.video(0, key, true, avc);
  mux.video(33333, diff, false);
  mux.audio(42667, pcm);
  mux.video(66667, key, true, avc);
  mux.finish();
  assert.deepEqual(read(), [
    [9, 0, 23, 0, 0, 0, 0, ...avc],
    [8, 0, 175, 0, ...asc],
    [9, 0, 23, 1, 0, 0, 0, ...key],
    [8, 0, 175, 1, ...pcm],
    [8, 21, 175, 1, ...pcm],
    [9, 33, 39, 1, 0, 0, 0, ...diff],
    [8, 43, 175, 1, ...pcm],
    [9, 67, 23, 1, 0, 0, 0, ...key],
  ]);
});
test("A new AVC header precedes the next keyframe, with extended FLV timestamps", () => {
  const { mux, read } = fixture();
  mux.video(0, key, true, avc);
  mux.audio(0, pcm, asc);
  const t = 0x01020304;
  const next = avc.slice();
  next[3] = 42;
  mux.video(t * 1000, key, true, next);
  mux.audio(t * 1000, pcm);
  mux.finish();
  assert.deepEqual(read().slice(-3), [
    [9, t, 23, 0, 0, 0, 0, ...next],
    [9, t, 23, 1, 0, 0, 0, ...key],
    [8, t, 175, 1, ...pcm],
  ]);
});
test("Late audio startup uses the first picture configuration until a new keyframe", () => {
  const { mux, read } = fixture();
  const next = avc.slice();
  next[3] = 42;
  mux.video(0, key, true, avc);
  mux.video(1000000, key, true, next);
  mux.audio(0, pcm, asc);
  mux.finish();
  const tags = read();
  assert.deepEqual(tags[0], [9, 0, 23, 0, 0, 0, 0, ...avc]);
  assert.deepEqual(tags.at(-2), [9, 1000, 23, 0, 0, 0, 0, ...next]);
});
test("Missing configuration, reordered images or a stalled track cannot silently corrupt a stream", () => {
  assert.throws(() => fixture().mux.video(0, key, true), /H.264/);
  assert.throws(() => fixture().mux.video(0, diff, false, avc), /keyframe/);
  assert.throws(() => fixture().mux.audio(0, pcm), /AAC/);
  assert.throws(
    () => fixture().mux.audio(0, pcm, Uint8Array.of(17, 136)),
    /stereo/,
  );
  assert.throws(() => fixture().mux.audio(-1, pcm, asc), /order/);
  const { mux } = fixture();
  mux.video(33333, key, true, avc);
  assert.throws(() => mux.video(1234, diff, false), /order/);
  const slow = fixture().mux;
  assert.throws(() => {
    for (let i = 0; i < 1000; i++) slow.audio(i * 21333, pcm, asc);
  }, /behind/);
  const videoOnly = fixture().mux;
  videoOnly.video(0, key, true, avc);
  assert.throws(() => videoOnly.finish(), /audio and video/);
});
