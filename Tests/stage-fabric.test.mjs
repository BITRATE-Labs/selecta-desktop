import assert from "node:assert/strict";
import test from "node:test";
import { music } from "../src/stage-music.ts";

async function fixture(t) {
  const gradient = () => ({ addColorStop() {} });
  let clock = 0,
    duration = 0,
    strokes = 0;
  let crop;
  const context = new Proxy(
    {
      createLinearGradient: gradient,
      createRadialGradient: gradient,
      stroke() {
        strokes++;
      },
      drawImage(image, ...args) {
        clock += duration; // Rasterization can be deferred until this copy.
        crop = args;
      },
    },
    { get: (target, key) => target[key] ?? (() => {}) },
  );
  const surface = { getContext: () => context };
  const previous = globalThis.document;
  globalThis.document = { createElement: () => surface };
  t.after(() => {
    if (previous) globalThis.document = previous;
    else delete globalThis.document;
  });
  t.mock.method(performance, "now", () => clock);
  const { fabric } = await import(
    "../src/stage-fabric.ts?" + encodeURIComponent(t.name)
  );
  return (time, ms, style = "simple") => {
    duration = ms;
    strokes = 0;
    fabric(context, time, style === "pillar" ? 180 : 480, 360, style, 1);
    const { width, height } = surface;
    return { width, height, crop, strokes };
  };
}

test("short stalls and extra views cannot lower the backdrop detail", async (t) => {
  const draw = await fixture(t);
  for (let i = 0; i < 16; i++) {
    const frame = draw(i, i % 4 === 3 ? 2 : 90);
    assert.equal(frame.width, 1280);
    assert.equal(frame.strokes, 99);
    for (const style of ["front", "pillar", "mirror"]) {
      const copy = draw(i, 90, style);
      assert.equal(copy.width, 1280);
      assert.equal(copy.strokes, 0);
    }
  }
});

test("slow copies reduce only the backdrop on the following frame, keeping all crops aligned", async (t) => {
  const draw = await fixture(t);
  const styles = ["front", "pillar", "mirror"];
  const full = styles.map((s) => draw(0, 85, s));
  for (let i = 1; i < 4; i++) draw(i, 85);
  assert.equal(draw(3, 85, "front").width, 1280);
  for (const [i, s] of styles.entries()) {
    const frame = draw(4, 16, s);
    assert.equal(frame.width, 640);
    assert.equal(frame.height, 360);
    assert.deepEqual(
      frame.crop.slice(0, 4).map((x) => x * 2),
      full[i].crop.slice(0, 4),
    );
    assert.deepEqual(frame.crop.slice(4), full[i].crop.slice(4));
  }
  assert.equal(draw(5, 16).strokes, 40);
});

test("sustained slow frames reach a floor, then sustained headroom restores full detail", async (t) => {
  const draw = await fixture(t);
  const before = music.sinceDrop;
  t.after(() => {
    music.sinceDrop = before;
  });
  music.sinceDrop = 1;
  const full = draw(0, 90);
  assert.equal(full.strokes, 99 + 3 * 28);
  for (let t = 1; t < 16; t++) draw(t, 90);
  const reduced = draw(16, 18);
  assert.equal(reduced.width, 480);
  assert.equal(reduced.strokes, 28 + 3 * 10);
  for (let i = 17; i < 166; i++) draw(i, 2);
  assert.equal(draw(166, 2).width, 480);
  assert.equal(draw(167, 2).width, 640);
  for (let i = 168; i < 317; i++) draw(i, 2);
  assert.deepEqual(draw(317, 2), full);
});
