import test from "node:test";
import assert from "node:assert/strict";
import { monitorSize, PreviewPerformance } from "../src/stage-resolution.ts";
test("a direct stream at 30 after Spout at 60 retains full resolution", () => {
  const p = new PreviewPerformance(60);
  p.tick(0);
  p.setRate(30);
  for (let i = 1; i <= 360; i++) p.tick((i * 1000) / 30);
  assert.equal(p.scale, 1);
  p.setRate(60);
  for (let i = 361; i <= 720; i++) p.tick((i * 1000) / 30);
  assert.equal(p.scale, 0.5, "a genuine sustained slowdown can still adapt");
  p.setRate(30);
  assert.equal(p.scale, 1);
});
test("fit monitors without upscaling or distorting the packed output", () => {
  assert.deepEqual(monitorSize(1920, 1080, 320, 200, 1), [320, 180]);
  assert.deepEqual(monitorSize(1280, 720, 600, 180, 1), [320, 180]);
  assert.deepEqual(monitorSize(1280, 720, 2400, 1400, 2), [1280, 720]);
  assert.deepEqual(monitorSize(1920, 1080, 600, 500, 2), [900, 506]);
});
test("a layer returning after being hidden is not a frozen clip", () => {
  const p = new PreviewPerformance(30);
  const video = {};
  for (let i = 0; i < 60; i++) {
    const t = (i * 1000) / 30;
    p.tick(t);
    if (i < 10 || i > 45) p.picture(video, i, t);
  }
  assert.equal(p.tick(2000).gap, 33);
});
test("steady redraws still report a clip held for eight frames", () => {
  const p = new PreviewPerformance(30);
  const video = {};
  for (let i = 0; i < 60; i++) {
    p.tick((i * 1000) / 30);
    p.picture(video, Math.floor(i / 8), (i * 1000) / 30);
  }
  const result = p.tick(2000);
  assert.equal(result.rate, 30);
  assert.equal(result.gap, 267);
  assert.equal(result.scale, 1);
});
test("lower preview resolution only after sustained load and recover slowly", () => {
  const p = new PreviewPerformance(60);
  let t = 0;
  p.tick(t);
  function run(fps) {
    for (let i = 1; i < 2 * fps; i++) p.tick(t + (i * 1000) / fps);
    t += 2000;
    return p.tick(t);
  }
  assert.equal(run(30).scale, 1);
  assert.equal(run(30).scale, 0.75);
  for (let i = 0; i < 6; i++) run(25);
  assert.equal(p.scale, 0.5);
  for (let i = 0; i < 4; i++) run(60);
  assert.equal(p.scale, 0.5);
  assert.equal(run(60).scale, 0.75);
  p.reset();
  assert.equal(p.tick(t + 30000), undefined);
  assert.equal(p.scale, 1);
});
