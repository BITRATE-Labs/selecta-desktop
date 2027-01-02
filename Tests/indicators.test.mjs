import assert from "node:assert/strict";
import test from "node:test";
import {
  paintStacks,
  roles,
  stackEdges,
  stackMarks,
  whole,
} from "../src/indicators.ts";

const at = 48000;
const mark = (role, more) => ({ at, role, ...more });
const scales = [1, 1.25, 1.5, 1.75, 2, 3];
const arrow = (role) => roles[role].shape === "arrow";

test("marks on one pixel share a stack, and what matters more comes last", () => {
  const stacks = stackMarks(
    [
      mark("next"),
      mark("thin", { ink: "#ff586a" }),
      mark("bold", { ink: "#49e5a8" }),
      mark("thin", { ink: "#4bceff" }),
      mark("drop", { turn: 1 }),
      mark("cue", { at: at + 480 }),
      mark("phrase", { at: at + 2400 }),
      mark("bold", { at: at - 4800 }),
    ],
    1 / 480,
  );
  assert.deepEqual(
    stacks.map(({ column, marks }) => [column, marks.map((m) => m.role)]),
    [
      [105, ["phrase"]],
      [90, ["bold"]],
      [100, ["drop", "bold", "cue", "next"]],
    ],
  );
  assert.equal(
    stacks[2].marks[1].ink,
    "#49e5a8",
    "the saved point that matters more stands for the others",
  );
});

test("every lower line shows the same edge on both sides at every scale", () => {
  const names = Object.keys(roles).filter((role) => !arrow(role));
  for (const scale of scales)
    for (const overview of [false, true])
      for (const low of names)
        for (const high of names) {
          const marks = [mark(low), mark(high)];
          const spans = stackEdges({ column: 100, marks }, scale, overview);
          const [under, over] = marks.map((m) => spans.get(m));
          const left = over[0] - under[0],
            right = under[1] - over[1];
          const name = `${low} under ${high} at ${scale}`;
          assert.ok(left >= 1 && left === right, name);
          assert.ok([...under, ...over].every(Number.isInteger), name);
          const { width, small = width } = roles[high];
          assert.equal(
            over[1] - over[0],
            whole(overview ? small : width, scale),
            name,
          );
        }
});

test("an arrow leaves the line of its stop as it is", () => {
  for (const role of ["phrase", "thin", "bold", "drop"]) {
    const line = mark(role);
    const place = { column: 100, marks: [line] };
    const alone = stackEdges(place, 1).get(line);
    const marks = [line, mark("next")];
    const spans = stackEdges({ column: 100, marks }, 1);
    assert.deepEqual([...spans], [[line, alone]]);
  }
  const only = mark("next");
  assert.equal(stackEdges({ column: 100, marks: [only] }, 1).size, 1);
});

test("a mark under the needle shows beside the needle and its dark edge", () => {
  for (const scale of scales) {
    const line = mark("thin");
    const [a, b] = stackEdges(
      { column: 100, marks: [line] },
      scale,
      false,
      true,
    ).get(line);
    const core = whole(roles.needle.width, scale),
      edge = whole(1, scale),
      needle = 100 - (core >> 1);
    assert.equal(needle - edge - a, edge);
    assert.equal(b - (needle + core + edge), edge);
  }
});

test("saved points own the top edge, and what was found is broken and ends below it", () => {
  for (const scale of scales)
    for (const [h, overview] of [
      [110, false],
      [42, false],
      [24, true],
    ]) {
      const painted = [];
      const ctx = new Proxy(
        { fillRect: (...box) => painted.push([ctx.fillStyle, ...box]) },
        { get: (target, key) => target[key] ?? (() => {}) },
      );
      const column = (marks) => {
        painted.length = 0;
        const place = { w: 100, h, scale, overview };
        paintStacks(ctx, stackMarks(marks, scale / 960), 0, place);
        return marks.map(({ role, ink = roles[role].ink }) =>
          painted.filter(([style]) => style === ink),
        );
      };
      for (const role of ["phrase", "inside", "end", "drop"]) {
        const found = mark(role, { turn: role === "end" ? -1 : 1 });
        const red = mark("thin", { ink: "#ff586a", head: "memory" });
        const [dashes, lines] = column([found, red]);
        // The cue keeps its whole line with the phrase showing beside it.
        assert.deepEqual(
          lines.map(([, , y, , height]) => [y, height]),
          [[0, h]],
        );
        assert.ok(dashes.every(([, , y]) => y >= Math.min(12, h / 4) - 0.01));
        assert.ok(dashes.length > 2, role + " is not one solid line");
      }
    }
});
