import assert from "node:assert/strict";
import test from "node:test";
import { composite } from "../src/stage-layers.ts";

// Scratch canvases survive frames just as they do in the renderer.
let calls;
function render(change, sound, mask) {
  calls = [];
  const context = () => ({
    canvas: {},
    resetTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    translate() {},
    rotate(angle) {
      calls.push({ angle });
    },
    drawImage(image, ...args) {
      calls.push({
        image,
        args,
        alpha: this.globalAlpha,
        blend: this.globalCompositeOperation,
      });
    },
  });
  const out = context();
  const zone = {
    opacity: 1,
    opacityBand: "off",
    opacityDepth: 0.75,
    blend: "normal",
    stack: [],
    ...change,
  };
  const music = {
    playing: true,
    bass: 0,
    mid: 0,
    high: 0,
    energy: 0,
    pulse: 0,
    showBeat: 1,
    ...sound,
  };
  const before = globalThis.document;
  try {
    globalThis.document = { createElement: () => ({ getContext: context }) };
    composite(out, zone, 640, 360, music, mask, (c) =>
      calls.push({ direct: c === out }),
    );
    return calls;
  } finally {
    if (before === undefined) delete globalThis.document;
    else globalThis.document = before;
  }
}

test("linked opacity follows its band between a floor and the layer maximum", () => {
  assert.deepEqual(render({}, {}), [{ direct: true }]);
  for (const band of ["bass", "mid", "high", "energy"]) {
    const z = { opacity: 0.8, opacityBand: band, opacityDepth: 0.75 };
    assert.equal(render(z, {}).at(-1).alpha, 0.2);
    assert.equal(render(z, { [band]: 1 }).at(-1).alpha, 0.8);
    assert.equal(render(z, { [band]: 0.5 }).at(-1).alpha, 0.5);
    assert.deepEqual(render({ ...z, opacityDepth: 1 }, {}), []);
  }
});
test("a masked spiral rotates and expands with bass before one final layer blend", () => {
  const mask = {};
  const z = {
    stack: ["spiral"],
    mask: "mask.webm",
    blend: "screen",
    opacityBand: "mid",
  };
  assert.deepEqual(render(z, { mid: 1 }), []);
  const quiet = render(z, { mid: 0.5 }, mask);
  const loud = render(z, { bass: 1, mid: 0.5 }, mask);
  assert.equal(loud.at(-2).image, mask);
  assert.equal(loud.at(-2).blend, "destination-in");
  assert.equal(loud.at(-1).blend, "screen");
  assert.equal(loud.at(-1).alpha, 0.625);
  assert.ok(loud.filter((x) => x.angle != null).length > 1);
  assert.ok(
    Math.abs(loud.find((x) => x.angle).angle) >
      Math.abs(quiet.find((x) => x.angle).angle),
  );
  assert.ok(loud.at(-3).args[2] > quiet.at(-3).args[2]);
});
