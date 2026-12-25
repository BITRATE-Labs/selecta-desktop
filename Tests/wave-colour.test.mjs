import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { runnerImport } from "vite";

globalThis.window = new EventTarget();
const { module: layout } = await runnerImport("./src/layout.tsx");
const { module: wave } = await runnerImport("./src/wave-painter.ts");

function savedLayout(page) {
  const saved = { mode: "stack", pages: { stack: page } };
  globalThis.localStorage = {
    getItem: (key) =>
      key === "selecta-desktop.desk.2" ? JSON.stringify(saved) : null,
    setItem() {},
  };
  let result;
  renderToString(
    createElement(() => {
      result = layout.useLayout().layout;
      return null;
    }),
  );
  return result;
}

test("the old 3 bands choice becomes a waveform colour", () => {
  const color = (page) => savedLayout(page).waveColor;
  assert.equal(color({ frequency: false }), "deck");
  assert.equal(color({ frequency: true }), "3band");
  assert.equal(color({}), "3band");
  assert.equal(color({ frequency: "no" }), "3band");
  assert.equal(color({ waveColor: "rgb", frequency: false }), "rgb");
  for (const waveColor of ["3band", "3band-classic", "rgb", "deck"])
    assert.equal(color({ waveColor }), waveColor);
  for (const waveColor of ["blue", "toString", 4])
    assert.equal(color({ waveColor }), "3band");
  assert.equal("frequency" in savedLayout({ frequency: false }), false);
});

test("3 bands off in any saved view means Deck colour in all of them", () => {
  const layouts = (books, preset = null) => {
    globalThis.localStorage = {
      getItem: (key) =>
        key === "selecta-desktop.desk.2.preset"
          ? preset
          : books[key.slice("selecta-desktop.desk.2".length)] === undefined
            ? null
            : JSON.stringify(books[key.slice("selecta-desktop.desk.2".length)]),
      setItem() {},
    };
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
    layouts({ "": { mode: "stack", pages: { stack: on, mix: off } } }),
    deck,
  );
  for (const preset of [".controller", ".practice", ".review"])
    assert.deepEqual(
      layouts({
        "": { mode: "stack", pages: { stack: on } },
        [preset]: { mode: "mix", pages: { stack: on, browse: off } },
      }),
      deck,
      preset,
    );
  assert.deepEqual(
    layouts(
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
    layouts({ "": 4, ".review": { mode: "mix", pages: { mix: off } } }),
    deck,
  );
  // On everywhere, or a colour chosen since: that stays.
  assert.deepEqual(
    layouts({ "": { mode: "stack", pages: { stack: on, mix: on } } }),
    ["3band", "3band"],
  );
  assert.deepEqual(
    layouts({
      "": {
        mode: "stack",
        pages: { stack: { waveColor: "rgb" }, mix: { frequency: false } },
      },
    }),
    ["rgb", "rgb"],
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
    longBars: false,
    barOffset: 0,
    phraseOffset: 0,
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
