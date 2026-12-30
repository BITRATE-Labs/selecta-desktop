import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  DEFAULT_DMX,
  DMX_CONTROLS,
  DMX_PROFILE,
  drawDmx,
  encodeDmx,
  parseDmx,
  supportsDmx,
} from "../src/dmx.ts";
import { parseLayout } from "../src/stage-layout.ts";

const on = { ...DEFAULT_DMX, enabled: true };
const black = new Uint8Array(13);

test("the video profile accounts for all 13 cells and every setting", () => {
  const patch = JSON.parse(JSON.stringify(DMX_PROFILE));
  const cells = [
    ...patch.guards.map((g) => g.cell),
    ...patch.heartbeat.cells,
    ...patch.controls.map((c) => c.cell),
  ];
  assert.deepEqual(
    cells.sort((a, b) => a - b),
    Array.from({ length: 13 }, (_, i) => i + 1),
  );
  assert.deepEqual(
    patch.controls.map(({ key, cell }) => [key, cell]),
    [
      ["room", 5],
      ["motion", 6],
      ["split", 7],
      ["theme", 8],
      ["beats", 9],
      ["roomLevel", 10],
      ["laserLevel", 11],
    ],
  );
  assert.deepEqual(
    patch.palettes.map((p) => p.label),
    patch.controls[3].options,
  );
  assert.deepEqual(patch.defaults, DEFAULT_DMX);
  assert.deepEqual(
    patch.controls.map((c) => c.levels),
    [
      [43, 128, 213],
      [26, 77, 128, 179, 230],
      [43, 128, 213],
      [21, 64, 106, 149, 191, 234],
      [43, 128, 213],
      undefined,
      undefined,
    ],
  );
  assert.equal(DEFAULT_DMX.enabled, false);
  assert.equal(DEFAULT_DMX.laserLevel, 0);
  assert.deepEqual(encodeDmx(DEFAULT_DMX, 250), black);
  assert.deepEqual(
    [...encodeDmx(on, 0)],
    [204, 51, 24, 231, 43, 26, 43, 21, 43, 255, 0, 102, 153],
  );
});

test("the settings boundary rejects bad controls and the renderer fails dark", () => {
  const parsed = parseDmx(on);
  assert.deepEqual(parsed, on);
  assert.notEqual(parsed, on);
  const invalid = [
    null,
    undefined,
    true,
    "on",
    [],
    {},
    Object.create(on),
    { ...on, enabled: 1 },
    { ...on, extra: 0 },
  ];
  for (const { key, options } of DMX_CONTROLS) {
    const partial = { ...on };
    delete partial[key];
    invalid.push(partial);
    for (const v of [
      -1,
      0.2,
      options?.length ?? 256,
      null,
      "0",
      true,
      NaN,
      Infinity,
    ])
      invalid.push({ ...on, [key]: v });
  }
  for (const value of invalid) {
    assert.throws(() => parseDmx(value), /Invalid DMX/);
    assert.deepEqual(encodeDmx(value, 0), black);
  }
  for (const t of [-1, NaN, Infinity, "100"])
    assert.deepEqual(encodeDmx(on, t), black);
});

// Model the reader independently of the sender's control definitions.
function readSelectors(bytes, delta = 0) {
  return [3, 5, 3, 6, 3].map((n, i) =>
    Math.min(n - 1, Math.floor(((bytes[4 + i] + delta) / 255) * n)),
  );
}

test("all 810 looks decode even with a 15-step brightness error", () => {
  for (let i = 0; i < 810; i++) {
    const room = i % 3;
    const motion = Math.floor(i / 3) % 5;
    const split = Math.floor(i / 15) % 3;
    const theme = Math.floor(i / 45) % 6;
    const beats = Math.floor(i / 270);
    const bytes = encodeDmx({ ...on, room, motion, split, theme, beats }, i);
    for (const delta of [-15, 0, 15])
      assert.deepEqual(readSelectors(bytes, delta), [
        room,
        motion,
        split,
        theme,
        beats,
      ]);
  }
});

test("room and laser gains use the full independent byte range", () => {
  for (let n = 0; n < 256; n++) {
    const bytes = encodeDmx({ ...on, roomLevel: n, laserLevel: 255 - n }, 0);
    assert.equal(bytes[9], n);
    assert.equal(bytes[10], 255 - n);
  }
});

function receiver() {
  let last,
    expires = 0,
    changes = 0;
  return (bytes, now) => {
    const [a, b, tick, inverse, , , , , , , , c, d] = Array.from(
      bytes,
      (v) => v / 255,
    );
    const bad =
      Math.abs(a - 0.8) > 0.045 ||
      Math.abs(b - 0.2) > 0.045 ||
      Math.abs(c - 0.4) > 0.045 ||
      Math.abs(d - 0.6) > 0.045 ||
      Math.abs(tick + inverse - 1) > 0.07 ||
      Math.abs(tick - 0.5) < 0.25;
    if (bad || now > expires) {
      last = undefined;
      changes = 0;
      if (bad) return false;
    }
    const high = tick > 0.5;
    if (last !== high) {
      if (last !== undefined) changes++;
      last = high;
      expires = now + 1250;
    }
    return changes >= 2;
  };
}

test("two heartbeat changes acquire the reader, a frozen frame loses it", () => {
  const lock = receiver();
  const sample = (t) => lock(encodeDmx(on, t), t);
  for (const t of [0, 249.99, 250, 499.99]) assert.equal(sample(t), false);
  const frozen = encodeDmx(on, 500);
  assert.equal(lock(frozen, 500), true);
  assert.equal(lock(frozen, 1750), true);
  assert.equal(lock(frozen, 1751), false);
  assert.equal(sample(2000), false);
  assert.equal(sample(2250), false);
  assert.equal(sample(2500), true);
  assert.equal(lock(encodeDmx(DEFAULT_DMX, 2501), 2501), false);
});

test("80 ms readback tolerates small video errors and resets for each bad guard", () => {
  for (const cell of [0, 1, 2, 3, 11, 12]) {
    const lock = receiver();
    for (let t = 0; t <= 800; t += 80) {
      const bytes = encodeDmx(on, t);
      for (const i of [0, 1, 2, 3, 11, 12]) bytes[i] += t % 160 ? -8 : 8;
      assert.equal(lock(bytes, t), t >= 560);
    }
    const bad = encodeDmx(on, 880);
    bad[cell] = 128;
    assert.equal(lock(bad, 880), false);
    assert.equal(lock(encodeDmx(on, 960), 960), false);
  }
});

test("the packed layout needs its full, unobstructed black strip", () => {
  const layout = parseLayout(
    JSON.parse(
      readFileSync(new URL("../src/stage-orbit.json", import.meta.url)),
    ),
  );
  assert.ok(supportsDmx(layout));
  for (const edits of [{ w: 1280 }, { h: 720 }, { zones: [] }])
    assert.equal(supportsDmx({ ...layout, ...edits }), false);
  const strip = layout.zones.at(-1);
  for (const edits of [
    { id: "other" },
    { content: "show" },
    { color: "transparent" },
    { x: 1711 },
    { y: 1 },
    { w: 207 },
    { h: 1079 },
    { bypassed: true },
  ])
    assert.equal(
      supportsDmx({ ...layout, zones: [{ ...strip, ...edits }] }),
      false,
    );
  layout.zones[0].w = 1713;
  assert.equal(supportsDmx(layout), false);
});

test("drawing clears only the strip and writes grayscale to the top 16 pixels", () => {
  const rects = [];
  const ctx = {
    canvas: { width: 1920, height: 1080 },
    save() {
      this.saved = true;
    },
    resetTransform() {
      this.reset = true;
    },
    fillRect(x, y, w, h) {
      assert.ok(this.saved && this.reset);
      assert.equal(this.globalAlpha, 1);
      assert.equal(this.globalCompositeOperation, "source-over");
      assert.equal(this.filter, "none");
      assert.equal(this.shadowColor, "transparent");
      rects.push([x, y, w, h, this.fillStyle]);
    },
    restore() {
      this.saved = this.reset = false;
    },
  };
  const strip = [1712, 0, 208, 1080, "#000000"];
  drawDmx(ctx, { ...on, laserLevel: 127 }, 250);
  assert.equal(ctx.saved, false);
  const bytes = [204, 51, 231, 24, 43, 26, 43, 21, 43, 255, 127, 102, 153];
  assert.deepEqual(rects, [
    strip,
    ...bytes.map((v, i) => [1712 + 16 * i, 0, 16, 16, `rgb(${v},${v},${v})`]),
  ]);
  rects.length = 0;
  drawDmx(ctx, DEFAULT_DMX, 500);
  assert.deepEqual(rects, [strip]);
  rects.length = 0;
  for (const [width, height] of [
    [960, 540],
    [1920, 1079],
    [1919, 1080],
  ]) {
    ctx.canvas = { width, height };
    drawDmx(ctx, on, 750);
  }
  assert.deepEqual(rects, []);
  for (const width of [1920, 1440, 1280, 960, 640]) {
    const height = (width * 9) / 16;
    ctx.canvas = { width, height };
    drawDmx(ctx, { ...on, laserLevel: 127 }, 250, true);
    const [clear, ...row] = rects.splice(0);
    sameCellBounds(clear, row, width, height);
    assert.deepEqual(
      row.map((r) => r[4]),
      bytes.map((v) => `rgb(${v},${v},${v})`),
    );
  }
  function sameCellBounds([x, y, w, h], row, width, height) {
    assert.equal(x, Math.round((1712 * width) / 1920));
    assert.deepEqual([x + w, y, h], [width, 0, height]);
    let next = x;
    for (const [i, [left, top, span, high]] of row.entries()) {
      assert.equal(left, next);
      const middle = ((1720 + 16 * i) * width) / 1920;
      assert.ok(left < middle && middle < left + span);
      assert.equal(top, 0);
      assert.equal(high, Math.round((16 * height) / 1080));
      next += span;
    }
    assert.equal(next, width);
  }
});
