import assert from "node:assert/strict";
import test from "node:test";
import { videoMatte } from "../src/stage-matte.ts";

test("mask uploads follow video frames and hold only the same source across a gap", (t) => {
  const uploads = [],
    flips = [];
  let mipmaps = 0;
  const gl = new Proxy(
    {
      texImage2D: (...args) => uploads.push(args.at(-1)),
      uniform1i: (_, flip) => flips.push(flip),
      generateMipmap: () => mipmaps++,
    },
    { get: (target, key) => target[key] ?? (() => true) },
  );
  const canvas = { getContext: () => gl };
  const before = globalThis.document;
  t.after(() => {
    globalThis.document = before;
  });
  globalThis.document = { createElement: () => canvas };
  let present;
  const a = {
    videoWidth: 960,
    videoHeight: 540,
    readyState: 4,
    currentTime: 1,
    requestVideoFrameCallback: (cb) => {
      present = cb;
    },
    getVideoPlaybackQuality: () => ({ totalVideoFrames: 12 }),
  };
  const b = { ...a };
  assert.equal(videoMatte(a, false), canvas);
  videoMatte(a, true);
  assert.deepEqual(flips, [0, 1]);
  videoMatte(a, false, 0, 0, 480, 270);
  assert.deepEqual([canvas.width, canvas.height], [480, 270]);
  videoMatte(a, false);
  assert.deepEqual([canvas.width, canvas.height], [960, 540]);
  assert.equal(uploads.length, 1);
  assert.equal(mipmaps, 0);
  videoMatte(a, false, 0.5, 0.1);
  videoMatte(a, false, 0.8, -0.1);
  assert.equal(mipmaps, 1);
  assert.equal(uploads.length, 1);
  a.readyState = 1;
  assert.equal(videoMatte(a, false), canvas);
  assert.equal(videoMatte({ ...a }, false), undefined);
  a.readyState = 4;
  a.currentTime += 1 / 30;
  present();
  videoMatte(a, false);
  videoMatte(b, false);
  assert.equal(uploads.length, 3);
  assert.equal(uploads[2], b);
  b.videoWidth = 480;
  videoMatte(b, false);
  assert.equal(uploads.length, 4);
});
