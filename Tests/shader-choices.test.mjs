import assert from "node:assert/strict";
import test from "node:test";
import { director } from "../src/shader/director.ts";
import { transitions, glitches, TWIN } from "../src/shader/scene-mix.ts";

function desk(settings, every = 0) {
  const next = director(3);
  const ids = ["ink", "lens", "tunnel"];
  return (beat, scene = "ink", overrides = {}) =>
    next(
      {
        beat,
        time: beat * 0.5,
        bar: (beat % 4) / 4,
        phrase: (beat % 64) / 64,
        on: 1,
        moments: 0,
        deck: 0,
        momentDeck: 0,
        build: 0,
        due: 99,
        dueSec: 99,
        grow: 0,
        calm: 0,
        kicks: 0,
        snares: 0,
        drops: 0,
        dropAge: 999,
        ...overrides,
      },
      ids,
      { every, scene, asked: ids.indexOf(scene) },
      ids,
      settings,
    );
}

test("manual scene changes honor every ordinary effect and its chosen beat count", () => {
  for (const [number] of transitions) {
    const frame = desk({ transitions: [number], beats: 4 });
    frame(0);
    const change = frame(4, "lens");
    assert.equal(change.scene, "lens");
    if (number === TWIN) {
      assert.equal(change.kind, 0);
      continue;
    }
    assert.equal(change.kind, number);
    assert.equal(change.from, "ink");
    assert.equal(frame(6, "lens").mix, 0.5);
    assert.equal(frame(8, "lens").from, undefined);
  }
});

test("empty lists cut directly and suppress both automatic and event glitches", () => {
  const frame = desk({ transitions: [], glitches: [] }, 8);
  frame(0);
  for (const moment of ["double", "cut", "swap"]) {
    const changed = frame(33, "lens", {
      moments: 1,
      moment,
      twin: true,
      twinDue: 1,
    });
    assert.equal(changed.kind, 0);
    assert.equal(changed.from, undefined);
    assert.equal(changed.close, 0);
    assert.equal(changed.force, 0);
  }
  for (const beat of [55, 56, 57, 58, 59]) {
    assert.equal(frame(beat, "lens", { snares: beat }).force, 0);
  }
});

test("double drops respect the choice of Twin or another enabled transition", () => {
  for (const kind of [TWIN, 8]) {
    const frame = desk({ transitions: [kind] }, 8);
    frame(0);
    const change = frame(34, "ink", {
      twin: true,
      twinDue: 3,
      grow: 0.45,
      dueSec: 3,
      due: 5,
    });
    assert.equal(change.kind, kind);
  }
});

test("each enabled glitch can run on its own and only briefly", () => {
  for (const [number] of glitches) {
    const frame = desk({ glitches: [number] });
    frame(0);
    const hit = frame(3, "ink", { moment: "double", moments: 1 });
    assert.equal(hit.glitch, number);
    assert.equal(hit.force, 1);
    assert.equal(frame(4).force, 0);
    const snare = frame(58, "ink", { snares: 1 });
    assert.equal(snare.glitch, number);
    assert.equal(snare.force, 1);
  }
});
