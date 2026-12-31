import { test } from "node:test";
import assert from "node:assert/strict";
import { leavingTimes } from "../src/ink-leaving.ts";
import { PenStroke, distance, smoothPath } from "../src/pen-stroke.ts";

// The path as the browser draws it, in short steps.
function drawn(path) {
  const [first, ...curves] = path
    .slice(1)
    .split("C")
    .map((part) => part.split(",").map(Number));
  let from = first;
  const line = [from];
  for (const [a, b, c, d, x, y] of curves) {
    const [p, q] = from;
    for (let i = 1; i <= 16; i++) {
      const t = i / 16;
      const u = 1 - t;
      const at = (...v) =>
        u ** 3 * v[0] +
        3 * u * u * t * v[1] +
        3 * u * t * t * v[2] +
        t ** 3 * v[3];
      line.push([at(p, a, c, x), at(q, b, d, y)]);
    }
    from = [x, y];
  }
  return line;
}
const away = ([x, y], line) =>
  Math.min(
    ...line.slice(1).map(([cx, cy], i) => {
      const [bx, by] = line[i];
      const [dx, dy] = [cx - bx, cy - by];
      const t = ((x - bx) * dx + (y - by) * dy) / (dx * dx + dy * dy || 1);
      const u = Math.max(0, Math.min(1, t));
      return Math.hypot(bx + u * dx - x, by + u * dy - y);
    }),
  );
const pen = (at, count) => {
  const stroke = new PenStroke();
  // A mouse reports whole pixels.
  for (let i = 0; i <= count; i++) stroke.add(...at(i / count).map(Math.round));
  assert.ok(stroke.points.length <= 384, stroke.points.length + " points");
  return stroke;
};
const circle = (size, turns) => (t) => {
  const a = 2 * Math.PI * turns * t;
  return [500 + size * Math.sin(a), 500 - size * Math.cos(a)];
};

test("a circle stays round at any speed", () => {
  for (const [size, turns, count, allowed] of [
    [100, 1, 24, 1.3],
    [100, 1, 600, 1],
    [300, 1, 40, 1.3],
    [300, 1, 2000, 1],
    [120, 4, 160, 1.3],
    [120, 4, 3000, 1.3],
  ]) {
    const { points } = pen(circle(size, turns), count);
    const off = (line) =>
      Math.max(
        ...line.map(([x, y]) => Math.abs(Math.hypot(x - 500, y - 500) - size)),
      );
    const what = size + " px, " + turns + " turns, " + count + " reports: ";
    const curve = off(drawn(smoothPath(points)));
    assert.ok(curve <= allowed, what + curve);
  }
});

test("a sharp corner stays where it was drawn", () => {
  const corners = [
    [100, 100],
    [500, 100],
    [500, 400],
    [200, 100],
  ];
  const at = (t) => {
    const i = Math.min(2, Math.floor(t * 3));
    const part = t * 3 - i;
    return [0, 1].map(
      (n) => corners[i][n] + part * (corners[i + 1][n] - corners[i][n]),
    );
  };
  for (const count of [12, 60, 300, 1500]) {
    const line = drawn(smoothPath(pen(at, count).points));
    for (const corner of corners)
      assert.ok(away(corner, line) <= 1.3, count + " reports: " + corner);
    for (const point of line)
      assert.ok(away(point, corners) <= 1.3, count + " reports: " + point);
  }
});

test("lifting the pen where it is changes nothing", () => {
  const stroke = pen(circle(150, 1.3), 400);
  const { points } = stroke;
  const [x, y] = points.at(-1);
  stroke.add(x, y);
  assert.deepEqual(stroke.points, points);
});

test("what is drawn stays put through sixty turns", () => {
  const at = (t) => [
    200 + 1000 * t + 60 * Math.sin(60 * Math.PI * t),
    400 + 60 * Math.cos(60 * Math.PI * t),
  ];
  const stroke = new PenStroke();
  let early;
  for (let i = 0; i <= 3000; i++) {
    stroke.add(...at(i / 3000).map(Math.round));
    if (i === 750) early = drawn(smoothPath(stroke.points.slice(0, -4)));
  }
  assert.ok(stroke.points.length <= 384);
  const { points } = stroke;
  const moved = Math.max(...early.map((p) => distance(points, p)));
  assert.ok(moved < 1, "Moved " + moved);
});

test("a click beside a curve measures to the curve, not between its points", () => {
  const { points } = pen(circle(200, 0.9), 14);
  for (const out of [0, 10]) {
    const a = 2 * Math.PI * 0.9 * (6.5 / 14);
    const spot = [
      500 + (200 + out) * Math.sin(a),
      500 - (200 + out) * Math.cos(a),
    ];
    assert.ok(Math.abs(distance(points, spot) - out) < 2);
  }
});

test("a stroke leaves at the pen's pace, with short pauses and bounds", () => {
  const drawn = (reports) => {
    const stroke = new PenStroke();
    for (const [x, now] of reports)
      stroke.add(x, 100 + 40 * Math.sin(x / 30), now);
    const { times, points } = stroke;
    assert.equal(times.length, points.length);
    assert.equal(times[0], 0);
    return { points, times, total: times.reduce((a, b) => a + b, 0) };
  };
  const line = (n, ms, from = 0) =>
    Array.from({ length: n }, (_, i) => [
      10 + 5 * i,
      from + (i * ms) / (n - 1),
    ]);
  assert.ok(Math.abs(drawn(line(100, 1500)).total - 1500) < 40);
  const flick = drawn(line(30, 80)).total;
  assert.ok(flick > 550 && flick <= 600, flick + " ms for a flick");
  const slow = drawn(line(400, 30000)).total;
  assert.ok(slow > 3500 && slow <= 4000, slow + " ms for a long one");
  // Ten seconds of rest in the middle count as a short one.
  const rest = [
    ...line(50, 700),
    ...line(50, 700, 10700).map(([x, now]) => [x + 250, now]),
  ];
  assert.ok(Math.abs(drawn(rest).total - 1520) < 60);
  // The first half was drawn three times as fast.
  const { points, times } = drawn([
    ...line(50, 500),
    ...line(50, 1500, 510).map(([x, now]) => [x + 250, now]),
  ]);
  const half = points.findIndex(([x]) => x > 260);
  const first = times.slice(0, half + 1).reduce((a, b) => a + b, 0);
  assert.ok(first > 420 && first < 700, first + " ms for the fast half");
});

test("one drawing leaves in reverse order, each DJ on their own", () => {
  const starts = leavingTimes([
    { id: 1, role: "dj-1", seen: 0, ms: 1000 },
    { id: 2, role: "dj-1", seen: 1000, ms: 600 },
    { id: 3, role: "dj-2", seen: 1500, ms: 700 },
    { id: 4, role: "dj-1", seen: 2000, ms: 800 },
    { id: 5, role: "dj-1", seen: 5000, ms: 500 },
  ]);
  assert.deepEqual(Object.fromEntries(starts), {
    4: 4500,
    2: 5300,
    1: 5900,
    3: 4000,
    5: 7500,
  });
});
