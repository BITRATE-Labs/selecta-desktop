import assert from "node:assert/strict";
import test from "node:test";
import { runnerImport } from "vite";
import { parseLayout } from "../src/stage-layout.ts";
import { waveNotes } from "../src/wave-markers.ts";

// Trace the private and public painters through the same 2D canvas API.
const drawn = [];
class Canvas {
  constructor(width = 500, height = 72) {
    this.width = width;
    this.height = height;
    this.ctx = new Proxy(
      { canvas: this },
      {
        get(target, key) {
          if (key in target) return target[key];
          return (...args) => {
            drawn.push([key, ...args]);
            if (key === "measureText") return { width: args[0].length * 7 };
            if (key === "getTransform") return { a: 1, b: 0 };
            if (String(key).endsWith("Gradient")) return { addColorStop() {} };
          };
        },
      },
    );
  }
  getContext() {
    return this.ctx;
  }
}
globalThis.OffscreenCanvas = Canvas;
globalThis.Path2D = class {};
globalThis.document = { createElement: () => new Canvas() };
globalThis.window = new globalThis.EventTarget();
const {
  module: { Painter },
} = await runnerImport("./src/wave-painter.ts");
const {
  module: { drawScene },
} = await runnerImport("./src/stage-draw.ts");
const flags = waveNotes(
  {
    notes: {
      places: [{ at: 100, name: "Private", key: "private" }],
      on: { private: { text: "Turn down" } },
    },
  },
  500,
  72,
  500,
);
const lane = {
  id: "a",
  rev: 1,
  side: 0,
  index: 0,
  length: 1000,
  pos: 250,
  fixed: true,
  w: 500,
  h: 72,
  scale: 1,
  text: 1,
  beat: 32,
  span: 500,
  grid: 0,
  color: "#ff9966",
  cue: 900,
  points: [],
  markers: true,
  notes: flags,
  waveColor: "3band",
  fitQuiet: true,
  loop_in: 0,
  loop_out: 0,
  ruler: false,
  overview: false,
};
const calls = (op) =>
  drawn.filter(([name]) => name === op).map((row) => row.slice(1));
const words = () => calls("fillText").map((row) => row[0]);

test("short lanes keep phrase text clear of the playhead and left edge", () => {
  for (const at of [12, 250, 275, 499]) {
    const painter = new Painter(new Canvas());
    drawn.length = 0;
    painter.setup({
      ...lane,
      h: 36,
      notes: [],
      sections: [
        { at, kind: "drop", phase: "start", label: "Drop 1/10", diamond: true },
      ],
    });
    painter.draw(undefined, 0);
    const text = calls("fillText").find(([value]) => value === "Drop 1/10");
    assert.ok(text);
    const x = text[1],
      right = x + 9 * 7;
    assert.ok(x >= 0 && right <= 500, "keep the label whole at " + at);
    assert.ok(x > 255 || right < 245, "reserve the playhead at " + at);
  }
});

test("the private margin is fixed across text changes, but absent on short and overview lanes", () => {
  for (const [h, overview, notes, markers, top] of [
    [72, false, flags, true, 12],
    [72, false, [], true, 12],
    [72, false, [], false, 12],
    [50, false, [], true, 12],
    [49, false, [], true, 0],
    [72, true, [], true, 0],
    [72, true, flags, true, 0],
    [72, false, undefined, false, 0],
  ]) {
    const painter = new Painter(new Canvas());
    drawn.length = 0;
    painter.setup({ ...lane, h, overview, notes, markers });
    painter.draw(undefined, 0);
    assert.equal(calls("translate").find(([x]) => x === 0)?.[1] ?? 0, top);
    assert.deepEqual(
      words(),
      !overview && notes === flags ? ["Private", "Turn down"] : [],
    );
  }
});

test("an overview keeps its peaks through cue arrival and a warm reload", () => {
  const audio = new Canvas(),
    marks = new Canvas();
  const painter = new Painter(audio, marks);
  const current = { ...lane, overview: true, span: lane.length };
  const cleared = [];
  audio.ctx.clearRect = () => cleared.push("audio");
  marks.ctx.clearRect = () => cleared.push("marks");
  const draw = (change, bins) => {
    cleared.length = 0;
    Object.assign(current, change);
    painter.setup({ ...current }, bins);
    painter.draw(undefined, 0);
    return [...cleared];
  };
  assert.deepEqual(draw({}, new Uint8Array(40)), ["audio", "marks"]);
  assert.deepEqual(draw({ cue: 150, beat: 33, grid: 35 }), ["marks"]);
  assert.deepEqual(draw({ rev: 2 }), []);
  assert.deepEqual(draw({}, new Uint8Array(80)), ["audio"]);
  assert.deepEqual(draw({ text: 1.5 }), ["marks"]);
  assert.deepEqual(draw({ scale: 1.5 }), ["audio", "marks"]);
  assert.equal(marks.width, audio.width);
  assert.deepEqual(draw({ h: 28 }), ["audio", "marks"]);
});

test("a stopped deck repaints for a changed note or look without measuring at every frame", () => {
  const painter = new Painter(new Canvas());
  const current = {
    ...lane,
    points: [{ at: 300, hot: true, art: { icon: "mark", ink: "red" } }],
    sections: [
      {
        at: 130,
        kind: "drop",
        phase: "start",
        label: "Drop 1/2",
        diamond: true,
      },
    ],
  };
  const draw = () => {
    painter.setup(globalThis.structuredClone(current));
    return painter.draw(undefined, 0).painted;
  };
  drawn.length = 0;
  assert.equal(draw(), true);
  assert.deepEqual(words(), ["Private", "Turn down"]); // The phrase gives way.
  assert.equal(draw(), false);
  current.mixTags = [{ at: 300, color: "#aabbcc" }];
  assert.equal(draw(), true);
  assert.equal(draw(), false, "cloning a mix mark preserves its appearance");
  current.mixTags[0].offMaster = true;
  assert.equal(draw(), true);
  current.mixTags[0].favorite = true;
  assert.equal(draw(), true, "a star takes the place of the diamond");
  current.mixTags[0].at++;
  assert.equal(draw(), true);
  current.notes = [{ ...flags[0], note: "Turn left" }];
  assert.equal(draw(), true);
  assert.equal(words().at(-1), "Turn left");
  current.notes[0].art = { ink: "pink", icon: "note" };
  assert.equal(draw(), true);
  current.points[0].art.ink = "mint";
  assert.equal(draw(), true);
  current.notes = [];
  assert.equal(draw(), true);
  assert.equal(words().at(-1), "Drop 1/2");
  current.pos++;
  assert.equal(draw(), true);
  assert.equal(calls("measureText").length, 1);
});

test("the stage waveform discards private flags and keeps all of the height", () => {
  const layout = parseLayout({
    zones: [
      {
        id: "wave",
        rect: [0, 0, 500, 72],
        content: "waveform",
        scroll: "left",
        deck: 1,
      },
    ],
  });
  drawn.length = 0;
  drawScene(new Canvas(layout.w, layout.h).ctx, layout, {
    t: 0,
    count: 1,
    deck: () => lane,
  });
  const [, , top, , height] = calls("drawImage").at(-1);
  assert.deepEqual([top, height], [0, 72 - 2 * layout.zones[0].inset]);
  assert.deepEqual(words(), []);
});

test("a flag goes left when it would hide the drop, unless the DJ chose a side", () => {
  const song = (look, more = []) => ({
    mine: {
      cues: [{ at: 200, key: "a", name: "Stay focused", art: look }, ...more],
    },
  });
  const width = (text) => 8 * text.length;
  const flag = (track, drops) =>
    waveNotes(track, 500, 72, 500, false, width, drops).find(
      (n) => n.key === "a",
    );
  const red = { ink: "red", icon: "mark" };
  assert.equal(flag(song(red), []).left, false);
  assert.equal(flag(song(red), [240]).left, true);
  assert.equal(flag(song({ ...red, side: "right" }), [240]).left, false);
  assert.equal(flag(song({ ...red, side: "left" }), []).left, true);
  // The start of a drop on both sides leaves the usual one.
  assert.equal(flag(song(red), [160, 240]).left, false);
  // A cue on the drop would cost the name on the right.
  const cue = { at: 240, key: "b" };
  const named = flag(song(red, [cue]), []);
  assert.deepEqual([named.left, named.name], [true, "Stay focused"]);
  // Nothing is hidden from a marker that matters more than a drop.
  assert.equal(flag(song({ ...red, weight: "top" }), [240]).left, false);
});

test("a text makes a marker bold, and the DJ's own choice wins", () => {
  const weight = (cue) =>
    waveNotes(
      { mine: { cues: [{ at: 200, key: "a", ...cue }] } },
      500,
      72,
      500,
    )[0].role;
  assert.equal(weight({}), "thin");
  assert.equal(weight({ name: "Out" }), "bold");
  const art = { ink: "red", icon: "mark" };
  assert.equal(
    weight({ name: "Out", art: { ...art, weight: "thin" } }),
    "thin",
  );
  assert.equal(weight({ art: { ...art, weight: "top" } }), "top");
});
