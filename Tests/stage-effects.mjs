import assert from "node:assert/strict";
import test from "node:test";
import {
  drawMedia,
  effectMotion,
  flashEnvelope,
} from "../src/stage-effects.ts";

const zone = { effects: "pulse", intensity: 1, flashes: false };
const music = {
  playing: true,
  lead: 0,
  decks: [{ bar: 0.02, advance: 0.1 }],
  showBeat: 3,
  bass: 0.8,
  mid: 0.6,
  high: 0.7,
  pulse: 0.9,
  tension: 0,
  release: 0,
  sinceDrop: NaN,
  calm: 0,
};

test("unprocessed media keeps its original crop and makes one draw", () => {
  const rect = [-2368, 0, 4736, 84];
  const source = {};
  for (const z of [
    {},
    { ...zone, intensity: 0 },
    { ...zone, effects: "off", flashes: true },
  ]) {
    const calls = [];
    drawMedia(
      { drawImage: (...args) => calls.push(args) },
      source,
      rect,
      z,
      music,
      0,
    );
    assert.deepEqual(calls, [[source, ...rect]]);
  }
  assert.equal(effectMotion(zone, { ...music, playing: false }), undefined);
});

test("bass pushes the lens, mids move it, highs split color, drops throw an echo", () => {
  const motion = (changes, effects = "pulse") =>
    effectMotion({ ...zone, effects }, { ...music, ...changes });
  assert.ok(motion({}).zoom > motion({ bass: 0 }).zoom);
  assert.ok(motion({}).zoom > motion({ pulse: 0 }).zoom);
  assert.notEqual(motion({}).pan, motion({ mid: 0 }).pan);
  assert.ok(motion({}, "prism").split > motion({ high: 0 }, "prism").split);
  assert.ok(motion({ tension: 1 }, "impact").zoom > motion({}, "impact").zoom);
  assert.ok(
    motion({ release: 1, sinceDrop: 0 }, "impact").echo >
      motion({}, "impact").echo,
  );
  assert.ok(motion({ calm: 1 }).zoom < motion({}).zoom);
});

test("the whole ribbon moves around one center across both UV tiles", () => {
  const draw = (x) => {
    let call;
    drawMedia(
      { drawImage: (...args) => (call = args) },
      {},
      [x, -2, 2368, 100],
      zone,
      music,
      0,
    );
    return call;
  };
  const left = draw(0),
    right = draw(-1184);
  assert.equal(left[1] - right[1], 1184);
  assert.deepEqual(left.slice(2), right.slice(2));
});

test("accent needs a crossing, is shared across tiles and has a one-second lockout", () => {
  const flash = flashEnvelope();
  const idle = { ...music, decks: [{ bar: 0, advance: 0 }] };
  assert.equal(flash(idle, 0), 0);
  const hit = flash(music, 10);
  assert.ok(hit > 0 && hit <= 0.3);
  assert.equal(flash(music, 10), hit);
  assert.equal(flash(music, 9), 0);
  assert.ok(flash(music, 100) < hit);
  assert.equal(flash({ ...music, sinceDrop: 0 }, 600), 0);
  assert.equal(flash(music, 1009), 0);
  assert.equal(flash(music, 1010), 0);
  assert.ok(flash({ ...music, showBeat: 7 }, 1010) > 0);
  assert.equal(flash({ ...music, playing: false }, 1011), 0);
});

test("Prism shares channels across tiles and retains still images across frames", () => {
  const original = globalThis.OffscreenCanvas;
  let layers = 0,
    tints = 0;
  globalThis.OffscreenCanvas = class {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      layers++;
    }
    getContext() {
      return {
        canvas: this,
        drawImage() {},
        fillRect() {
          tints++;
        },
      };
    }
  };
  try {
    const ctx = { drawImage() {} };
    for (const content of ["image", "clip"]) {
      const source = { width: 3840, height: 2160 };
      const z = { ...zone, effects: "prism", content };
      for (const t of [100, 150])
        for (let i = 0; i < 16; i++)
          drawMedia(ctx, source, [0, 0, 300, 150], z, music, t);
    }
    assert.equal(layers, 4);
    assert.equal(tints, 6);
    assert.equal(ctx.globalCompositeOperation, "source-over");
  } finally {
    if (original) globalThis.OffscreenCanvas = original;
    else delete globalThis.OffscreenCanvas;
  }
});
