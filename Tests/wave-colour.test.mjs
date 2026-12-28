import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { runnerImport } from "vite";

globalThis.window = new EventTarget();
const { module: layout } = await runnerImport("./Tests/settings-harness.ts");
const { module: wave } = await runnerImport("./src/wave-painter.ts");

async function savedLayout(page) {
  const saved = { mode: "stack", pages: { stack: page } };
  globalThis.localStorage = {
    getItem: (key) =>
      key === "selecta-desktop.desk.2" ? JSON.stringify(saved) : null,
    setItem() {},
  };
  await layout.openSettings(async () => null);
  let result;
  renderToString(
    createElement(() => {
      result = layout.useLayout().layout;
      return null;
    }),
  );
  return result;
}

test("the old 3 bands choice becomes a waveform colour", async () => {
  const color = async (page) => (await savedLayout(page)).waveColor;
  assert.equal(await color({ frequency: false }), "deck");
  assert.equal(await color({ frequency: true }), "3band");
  assert.equal(await color({}), "3band");
  assert.equal(await color({ frequency: "no" }), "3band");
  assert.equal(await color({ waveColor: "rgb", frequency: false }), "rgb");
  for (const waveColor of ["3band", "3band-classic", "rgb", "deck"])
    assert.equal(await color({ waveColor }), waveColor);
  for (const waveColor of ["blue", "toString", 4])
    assert.equal(await color({ waveColor }), "3band");
  assert.equal("frequency" in (await savedLayout({ frequency: false })), false);
});

test("3 bands off in any saved view means Deck colour in all of them", async () => {
  const layouts = async (books, preset = null) => {
    globalThis.localStorage = {
      getItem: (key) =>
        key === "selecta-desktop.desk.2.preset"
          ? preset
          : books[key.slice("selecta-desktop.desk.2".length)] === undefined
            ? null
            : JSON.stringify(books[key.slice("selecta-desktop.desk.2".length)]),
      setItem() {},
    };
    await layout.openSettings(async () => null);
    return [false, true].map((reviewing) => {
      let result;
      renderToString(
        createElement(() => {
          result = layout.useLayout(reviewing).layout.waveColor;
          return null;
        }),
      );
      return result;
    });
  };
  const deck = ["deck", "deck"];
  const on = { frequency: true };
  const off = { frequency: false };
  // Off in a view, or a preset, other than the one in use.
  assert.deepEqual(
    await layouts({ "": { mode: "stack", pages: { stack: on, mix: off } } }),
    deck,
  );
  for (const preset of [".controller", ".practice", ".review"])
    assert.deepEqual(
      await layouts({
        "": { mode: "stack", pages: { stack: on } },
        [preset]: { mode: "mix", pages: { stack: on, browse: off } },
      }),
      deck,
      preset,
    );
  assert.deepEqual(
    await layouts(
      {
        "": { mode: "stack", pages: { stack: off } },
        ".controller": { mode: "stack", pages: { stack: on } },
      },
      "controller",
    ),
    deck,
  );
  // One damaged file does not hide the choice in another.
  assert.deepEqual(
    await layouts({ "": 4, ".review": { mode: "mix", pages: { mix: off } } }),
    deck,
  );
  // On everywhere, or a colour chosen since: that stays.
  assert.deepEqual(
    await layouts({ "": { mode: "stack", pages: { stack: on, mix: on } } }),
    ["3band", "3band"],
  );
  assert.deepEqual(
    await layouts({
      "": {
        mode: "stack",
        pages: { stack: { waveColor: "rgb" }, mix: { frequency: false } },
      },
    }),
    ["rgb", "rgb"],
  );
});

test("Rekordbox's colour is copied once, over a colour nobody chose", () => {
  const start = (found, now, saved = new Map()) => {
    globalThis.localStorage = {
      getItem: (key) => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, value),
    };
    const patches = [];
    layout.copyWaveColor(found, now, (patch) => patches.push(patch));
    return { patches, saved };
  };
  const { patches, saved } = start("rgb", "3band");
  assert.deepEqual(patches, [{ waveColor: "rgb" }]);
  // The DJ went back to 3 Band: that stays.
  assert.deepEqual(start("rgb", "3band", saved).patches, []);
  for (const now of ["deck", "3band-classic"])
    assert.deepEqual(start("rgb", now).patches, []);
  // 3 Band there counts too. Without Rekordbox the copy waits for it.
  assert.deepEqual(
    start("rgb", "3band", start("3band", "3band").saved).patches,
    [],
  );
  assert.equal(
    start("rgb", "3band", start(null, "3band").saved).patches.length,
    1,
  );
});

// A pattern stands in as its row of colours, one [r, g, b] per column.
globalThis.ImageData = class {
  constructor(width, height) {
    this.data = new Uint8ClampedArray(width * height * 4);
  }
};
globalThis.OffscreenCanvas = class {
  getContext() {
    return { putImageData: (image) => (this.image = image) };
  }
};
function context() {
  const fills = [];
  const ctx = new Proxy(
    {
      fill: () => fills.push(ctx.fillStyle),
      fillRect: () => fills.push(ctx.fillStyle),
      createPattern: ({ image: { data } }) =>
        Array.from({ length: data.length / 4 }, (_, x) => [
          ...data.subarray(x * 4, x * 4 + 3),
        ]),
      createLinearGradient: (...line) => ({
        line,
        stops: [],
        addColorStop(at, color) {
          this.stops.push([at, color]);
        },
      }),
    },
    { get: (o, k) => (k in o ? o[k] : () => {}) },
  );
  return { ctx, fills };
}
const bins = (bass, mid, treble) =>
  new Uint8Array(
    Array.from({ length: 8 }, () => [200, bass, mid, treble]).flat(),
  );
function paint(data, mode, ghost = false, overview = false, half = false) {
  const frames = 38400;
  const { ctx, fills } = context();
  wave.drawWave(
    ctx,
    data,
    0,
    frames,
    frames,
    8,
    40,
    "#39dce2",
    mode,
    overview,
    true,
    data,
    ghost,
    half,
  );
  return fills;
}

test("RGB shows bass red, mids green, treble blue and a full mix pale", () => {
  for (const overview of [false, true])
    for (const [data, fits] of [
      [bins(200, 0, 0), ([r, g, b]) => r > 230 && g < 40 && b < 40],
      [bins(0, 200, 0), ([r, g, b]) => g > 170 && !r && g > 1.5 * b],
      [bins(0, 0, 200), ([r, g, b]) => b > 230 && !r && !g],
      [bins(200, 0, 160), ([r, g, b]) => r > 1.5 * g && b > 1.5 * g],
      // Treble over mids is cyan or blue, and never pink.
      [bins(90, 170, 130), ([r, g, b]) => g > 1.5 * r && b > 1.5 * r],
      // A dense drop is pale, as in Rekordbox, instead of plain red.
      [bins(170, 150, 130), ([r, g, b]) => Math.min(r, g, b) > 120],
    ]) {
      const [columns] = paint(data, "rgb", false, overview);
      assert.equal(columns.length, 8);
      for (const rgb of columns)
        assert.ok(fits(rgb), overview + ": " + String(rgb));
    }
});

test("moving RGB mids stop short of full green", () => {
  // Rekordbox never draws them brighter than 178.
  const [[rgb]] = paint(bins(0, 200, 0), "rgb");
  assert.equal(rgb[1], 178);
});

test("RGB colour depends on the mix and not on its level", () => {
  const [[loud]] = paint(bins(200, 160, 120), "rgb");
  const [[soft]] = paint(bins(100, 80, 60), "rgb");
  loud.forEach((v, i) => assert.ok(Math.abs(v - soft[i]) <= 1));
});

test("3 Band draws lows, then mids, then highs, with a shade for each overlap", () => {
  assert.deepEqual(paint(bins(200, 160, 120), "3band"), [
    "#0055e1",
    "#ffa600",
    "#b4690a",
    "#ffffff",
    "#d6e4fa",
    "#f5ebd7",
  ]);
});

test("the 3 Band overview stacks highs over mids over lows", () => {
  assert.deepEqual(paint(bins(200, 160, 120), "3band", false, true), [
    "#ffffff",
    "#ffa600",
    "#0055e1",
  ]);
});

test("3 Band classic keeps the paint of 0.7.12 in both views", () => {
  for (const overview of [false, true])
    assert.deepEqual(
      paint(bins(200, 160, 120), "3band-classic", false, overview),
      ["#f8faff", "#ff9844", "#248aff"],
    );
});

test("the deck colour keeps its paint", () => {
  assert.deepEqual(paint(bins(200, 160, 120), "deck"), [
    "#39dce2",
    "#39dce2",
    "#07111e",
  ]);
});

test("each RGB column takes its own colour", () => {
  const data = bins(200, 0, 0);
  data.set(bins(0, 0, 200).subarray(0, 16), 16);
  const [columns] = paint(data, "rgb");
  assert.deepEqual(columns.at(0), [255, 0, 0]);
  assert.deepEqual(columns.at(-1), [0, 0, 255]);
});

test("RGB paints a whole tile with one fill and leaves the ghost plain", () => {
  // A fill per column stalled every lane when eight decks zoomed together.
  assert.equal(paint(bins(200, 160, 120), "rgb").length, 1);
  assert.deepEqual(paint(bins(200, 160, 120), "rgb", true), ["#a8c4df"]);
});

test("only the RGB overview darkens, from its base line out to the tips", () => {
  const data = bins(200, 160, 120);
  // The middle stop must land on the base line: the centre, or the bottom
  // edge when only the upper half shows.
  for (const [half, reach] of [
    [false, 40],
    [true, 80],
  ]) {
    const [, fade, ...rest] = paint(data, "rgb", false, true, half);
    assert.deepEqual(fade.line, [0, 0, 0, reach]);
    assert.deepEqual(fade.stops, [
      [0, "#0000005c"],
      [0.5, "#00000000"],
      [1, "#0000005c"],
    ]);
    assert.equal(rest.length, 0);
  }
});

test("RGB and deck colour trace the sound above and below the line", () => {
  const trace = (data, mode, { overview = false, half = false } = {}) => {
    const { ctx, fills } = context();
    const ys = [];
    const spy = new Proxy(ctx, {
      get: (o, k) => (k === "lineTo" ? (_, y) => ys.push(y) : o[k]),
    });
    const f = 38400;
    const paint = [data, 0, f, f, 8, 40, "#39dce2", mode, overview];
    wave.drawWave(spy, ...paint, true, data, false, half);
    const base = half ? 40 : 20;
    const up = base - Math.min(...ys),
      down = Math.max(...ys) - base;
    return { up, down, fills: fills.length };
  };
  const old = bins(90, 80, 70);
  const measured = (high, low) => {
    const data = bins(90, 80, 70);
    const pairs = Array.from({ length: 8 }, () => [high, low]).flat();
    wave.keepSwings(data, new Uint8Array(pairs));
    return data;
  };
  const both = measured(250, 60),
    above = measured(250, 200);
  for (const mode of ["rgb", "deck"]) {
    const plain = trace(old, mode);
    assert.ok(Math.abs(plain.up - plain.down) < 1e-4, "old data still draws");
    assert.ok(plain.up > 0 && plain.down > 0);
    const { up, down, fills } = trace(both, mode);
    assert.ok(up > 3 * down && down > 0, mode);
    assert.equal(fills, plain.fills);
    // Half view shows the larger side, and the overview keeps its own look.
    const half = trace(both, mode, { half: true });
    assert.ok(Math.abs(half.up - 2 * up) < 1e-4 && half.down === 0);
    const whole = { overview: true };
    assert.deepEqual(trace(old, mode, whole), trace(both, mode, whole));
  }
  assert.ok(trace(above, "rgb").down < -4, "RGB leaves the gap open");
  assert.equal(trace(above, "deck").down, 0);
  for (const mode of ["3band", "3band-classic"])
    assert.deepEqual(trace(old, mode), trace(both, mode));
});

test("changing the colour mode repaints a cached waveform", () => {
  const strip = context();
  const Row = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class extends Row {
    constructor(width, height) {
      super();
      this.height = height;
    }
    getContext() {
      return this.height === 1 ? super.getContext() : strip.ctx;
    }
  };
  const painter = new wave.Painter({ getContext: () => context().ctx });
  const lane = {
    side: 0,
    id: "a",
    rev: 1,
    length: 8,
    pos: 4,
    fixed: true,
    w: 8,
    h: 40,
    scale: 1,
    text: 1,
    beat: 4,
    span: 8,
    grid: 0,
    color: "#39dce2",
    cue: 0,
    markers: false,
    points: [],
    ruler: false,
    waveColor: "3band",
    fitQuiet: true,
    loop_in: 0,
    loop_out: 0,
    overview: true,
  };
  const data = bins(200, 160, 120);
  const draw = (waveColor) => {
    strip.fills.length = 0;
    painter.setup({ ...lane, waveColor }, data);
    return painter.draw(undefined, 0).painted;
  };
  assert.equal(draw("3band"), true);
  assert.equal(draw("3band"), false);
  for (const mode of ["3band-classic", "rgb", "deck", "3band"]) {
    assert.equal(draw(mode), true, mode);
    assert.ok(strip.fills.length, mode);
  }
});

// Draws one lane and returns, per fill, the top edge of each whole column of
// the track that the strip covers.
function strips(lane, data) {
  const Row = globalThis.OffscreenCanvas;
  const painted = [];
  let path = [];
  const { ctx } = context();
  const spy = new Proxy(ctx, {
    get: (o, k) =>
      k === "beginPath"
        ? () => (path = [])
        : k === "lineTo"
          ? (x, y) => path.push([x, y])
          : k === "fill"
            ? () => painted.push({ paint: o.fillStyle, path })
            : o[k],
    set: (o, k, v) => ((o[k] = v), true),
  });
  globalThis.OffscreenCanvas = class extends Row {
    constructor(width, height) {
      super();
      this.height = height;
    }
    getContext() {
      return this.height === 1 ? super.getContext() : spy;
    }
  };
  try {
    const painter = new wave.Painter({ getContext: () => context().ctx });
    painter.setup(lane, data);
    painter.draw(undefined, 0);
    return { painted, first: painter.first };
  } finally {
    globalThis.OffscreenCanvas = Row;
  }
}
const lane = {
  side: 0,
  id: "a",
  rev: 1,
  length: 120000,
  pos: 60000,
  fixed: true,
  w: 100,
  h: 40,
  scale: 1,
  text: 1,
  beat: 20000,
  span: 40000,
  grid: 0,
  color: "#39dce2",
  points: [],
  ruler: false,
  waveColor: "rgb",
  fitQuiet: true,
  loop_in: 0,
  loop_out: 0,
};
// 1,000 bins of uneven sound.
const uneven = () => {
  const data = new Uint8Array(4000).fill(150);
  wave.keepSwings(
    data,
    Uint8Array.from({ length: 2000 }, (_, i) =>
      i % 2 ? 128 - ((i * 37) % 90) : 129 + ((i * 53) % 120),
    ),
  );
  return data;
};

test("a redraw at 125% or 150% scaling shows the same columns again", () => {
  const data = uneven();
  for (const scale of [1, Math.fround(1.1), 1.25, 1.5, 1.75, 2])
    for (const waveColor of ["rgb", "deck", "3band"]) {
      const seen = new Map();
      let again = 0;
      for (const pos of [60000, 60137, 60911, 63333]) {
        const { painted, first } = strips(
          { ...lane, scale, waveColor, pos },
          data,
        );
        assert.equal(first % 1, 0, "Between two pixels the strip would blur");
        const column = Math.round(first / scale);
        assert.ok(Math.abs(first / scale - column) < 1e-4);
        const tops = new Map();
        // The upper edge comes first and runs from left to right.
        let last = -1;
        for (const [x, y] of painted[0].path) {
          if (x < last) break;
          last = x;
          if (!tops.has(x)) tops.set(x, y);
        }
        // Tile edges may be clipped. Interior measurements must match.
        for (const [x, y] of [...tops].slice(1, -1)) {
          const key = column + x;
          if (seen.has(key)) {
            assert.ok(Math.abs(seen.get(key) - y) < 0.01);
            again++;
          }
          seen.set(key, y);
        }
      }
      assert.ok(again > 100);
    }
  const classic = { ...lane, waveColor: "3band-classic", scale: 1.5 };
  assert.ok(
    [60137, 60911, 63333].some(
      (pos) => strips({ ...classic, pos }, data).first % 3,
    ),
    "Classic starts on any pixel, as in 0.7.12",
  );
});

test("zoomed RGB draws continuous edges instead of horizontal stair steps", () => {
  const { painted } = strips({ ...lane, span: 2000 }, uneven());
  const path = painted[0].path;
  const upper = path.slice(0, 70);
  assert.ok(upper.every(([x], i) => !i || x > upper[i - 1][0]));
  assert.ok(new Set(upper.map(([, y]) => y)).size > 45);
});

test("muting a stem keeps the open look on both layers", () => {
  const full = uneven(),
    data = new Uint8Array(8000);
  data.set(full);
  data.set(full, 4000);
  const swings = new Uint8Array(4000);
  swings.set(wave.swingsOf(full));
  swings.set(wave.swingsOf(full), 2000);
  const split = { ...lane, split: true };
  const old = strips({ ...split, waveColor: "deck" }, data.slice());
  wave.keepSwings(data, swings);
  for (const waveColor of ["rgb", "deck"]) {
    const [whole] = strips({ ...lane, waveColor }, full).painted;
    const [ghost, stem] = strips({ ...split, waveColor }, data).painted;
    assert.equal(ghost.paint, "#a8c4df");
    assert.deepEqual(ghost.path, whole.path, waveColor);
    assert.deepEqual(stem.path, whole.path, waveColor);
    assert.notDeepEqual(ghost.path, old.painted[0].path);
  }
  // Everything muted leaves the full track alone, with no line through it.
  swings.fill(128, 2000);
  data.fill(0, 4000);
  wave.keepSwings(data, swings);
  const [ghost, muted] = strips(split, data).painted;
  assert.ok(ghost.path.length > 100 && Array.isArray(muted.paint));
  assert.ok(muted.path.every(([, y]) => Math.abs(y - 20) <= 0.5));
});
