import assert from "node:assert/strict";
import test from "node:test";
import { localDetail, mergeRegions, regionUpdate } from "../src/stem-bins.ts";
import { keepSwings, readWave, swingsOf } from "../src/wave-envelope.ts";

test("Studio progress only changes nearby windows, including the 100ms blends", () => {
  const key = (first, last, until) => localDetail(first, last, 600, 0, until);
  assert.deepEqual(key(600, 1200, 3), key(600, 1200, 4));
  assert.deepEqual(key(1200, 1800, 3), { from: 1, until: 3 });
  assert.deepEqual(key(1200, 1800, 4), { from: 1, until: 4 });
  assert.equal(key(1800, 2400, 3), null);
  assert.deepEqual(key(1810, 2410, 5), { from: 3, until: 5 });
  assert.deepEqual(localDetail(1190, 1801, 600, 2, 5), { from: 2, until: 4 });
});

test("a partial update preserves the last stem picture, even for silent bins", () => {
  const peaks = new Uint8Array([5, 6, 7, 8, 9, 10, 11, 12]);
  const patch = (offset, n) => ({ offset, bytes: new Uint8Array(4).fill(n) });
  const first = mergeRegions(undefined, peaks, "vocals", [
    patch(0, 2),
    patch(1, 3),
  ]);
  const next = mergeRegions(first, peaks, "vocals", [patch(1, 0)]);
  assert.deepEqual([...next.bins], [...peaks, 2, 2, 2, 2, 0, 0, 0, 0]);
  assert.equal(first.bins.at(-1), 3);
  assert.equal(mergeRegions(next, peaks, "vocals", [patch(1, 0)]), next);
  assert.equal(mergeRegions(next, peaks, "vocals", []), next);
  const drums = mergeRegions(first, peaks, "drums", [patch(1, 1)]);
  assert.deepEqual([...drums.bins], [...peaks, 0, 0, 0, 0, 1, 1, 1, 1]);
});

test("stems stay on screen while more of a room track arrives", () => {
  const patch = (offset, n) =>
    regionUpdate(offset, new Uint8Array([n, n, n, n, 128 + n, 128 - n]), 1);
  const picture = (n) => {
    const { bins } = readWave(new Uint8Array(12).fill(n).buffer);
    return bins;
  };
  const early = mergeRegions(undefined, picture(1), "vocals", [patch(0, 5)]);
  const more = picture(2);
  const next = mergeRegions(early, more, "vocals", [patch(1, 6)]);
  assert.deepEqual([...next.bins], [...more, 5, 5, 5, 5, 6, 6, 6, 6]);
  assert.deepEqual([...swingsOf(next.bins)], [2, 2, 2, 2, 133, 123, 134, 122]);
});

test("a picture says whether the room is still sending the track", () => {
  const six = [9, 8, 7, 6, 200, 60];
  const whole = readWave(new Uint8Array(six).buffer);
  assert.deepEqual([...whole.bins], six.slice(0, 4));
  assert.deepEqual([...swingsOf(whole.bins)], six.slice(4));
  assert.equal(whole.arriving, false);
  assert.equal(readWave(new Uint8Array([...six, 0]).buffer).arriving, true);
  for (const length of [0, 1, 4, 8])
    assert.throws(() => readWave(new ArrayBuffer(length)));
});

test("stems carry their own swings beside those of the full track", () => {
  const peaks = new Uint8Array(12).fill(9);
  const patch = (offset, n) =>
    regionUpdate(offset, new Uint8Array([n, n, n, n, 128 + n, 128 - n]), 1);
  assert.equal(regionUpdate(0, new Uint8Array(4), 1), undefined);
  // A track without swings keeps the old look in both layers.
  const old = mergeRegions(undefined, peaks, "vocals", [patch(0, 5)]);
  assert.equal(swingsOf(old.bins), undefined);
  const swings = [200, 60, 201, 61, 202, 62];
  keepSwings(peaks, new Uint8Array(swings));
  const first = mergeRegions(undefined, peaks, "vocals", [patch(1, 5)]);
  // Bins still being measured are silent, not full scale.
  const own = [128, 128, 133, 123, 128, 128];
  assert.deepEqual([...swingsOf(first.bins)], [...swings, ...own]);
  const next = mergeRegions(first, peaks, "vocals", [patch(2, 7)]);
  own.splice(4, 2, 135, 121);
  assert.deepEqual([...swingsOf(next.bins)], [...swings, ...own]);
  assert.equal(swingsOf(first.bins).at(-1), 128, "A drawn layer never changes");
  assert.equal(mergeRegions(next, peaks, "vocals", [patch(2, 7)]), next);
  const muted = mergeRegions(undefined, peaks, "none", []);
  assert.deepEqual([...swingsOf(muted.bins).subarray(6)], Array(6).fill(128));
});
