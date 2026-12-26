// The DJ's own logo as a distance field: pieces, holes, thin strokes, colours
// and pictures without transparency. Pure numbers, no browser.
import assert from "node:assert/strict";
import {
  backdropOf,
  boundsOf,
  coverage,
  pad,
  selectaInk,
  traceMark,
} from "../src/shader/mark.ts";

/** Paints `colour(x, y)` and gives the traced logo with a way to read it. */
function trace(w, h, colour) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      data.set(colour(x, y) ?? [0, 0, 0, 0], (y * w + x) * 4);
  const picture = { data, w, h },
    behind = backdropOf(picture),
    alpha = coverage(picture, behind);
  const mark = traceMark(...pad(picture, alpha, 8), 8);
  /** At a pixel of the picture, counted from its top left. */
  const at = (x, y) => (mark.h - 1 - (y + 8)) * mark.w + x + 8;
  return {
    ...{ behind, mark },
    bounds: boundsOf(alpha, w, h),
    inside: (x, y) => mark.far[at(x, y)] < 0,
    far: (x, y) => mark.far[at(x, y)],
    paint: (x, y) => [...mark.paint.subarray(at(x, y) * 4, at(x, y) * 4 + 4)],
  };
}
const red = [230, 20, 30, 255],
  blue = [20, 40, 220, 255],
  white = [255, 255, 255, 255],
  black = [0, 0, 0, 255];

// A wide word: a ring with a hole, a hairline, a blue block and some dust.
{
  const ring = (x, y) => Math.hypot(x - 30, y - 30);
  const word = trace(240, 60, (x, y) =>
    ring(x, y) < 28 && ring(x, y) > 14
      ? red
      : (x === 90 && y > 4 && y < 56) || (x > 120 && y > 10 && y < 50)
        ? blue
        : x === 105 && y === 5
          ? red
          : undefined,
  );
  const { mark, inside, far, paint } = word;
  assert.equal(word.behind, "clear");
  assert.ok(inside(9, 30) && !inside(30, 30), "the hole stays open");
  assert.ok(inside(90, 30), "a hairline survives");
  assert.ok(!inside(105, 5), "dust does not");
  // Distance is right in both directions: 14 texels to the ring, in units.
  const unit = (2 * mark.half[0]) / 240;
  assert.ok(Math.abs(far(30, 30) / unit - 14) < 1.2, far(30, 30) / unit);
  assert.ok(Math.abs(far(180, 30) / unit + 20) < 1.2, far(180, 30) / unit);
  // Three pieces, left to right, and colour runs on past the edge.
  assert.deepEqual(
    [paint(9, 30)[3], paint(90, 30)[3], paint(180, 30)[3]],
    [0, 1, 2],
  );
  assert.deepEqual(paint(30, 30).slice(0, 3), red.slice(0, 3));
  // Wide logos grow sideways, not without end. It aims into the big block.
  assert.ok(mark.half[0] > 2 && mark.half[0] < 2.4 && mark.half[1] < 0.7);
  assert.ok(mark.aim[0] > 0.3 && Math.abs(mark.aim[1]) < 0.4, mark.aim);
  assert.equal(mark.ink.length, 4);
  assert.ok(mark.ink[0][2] > mark.ink[0][0], "blue covers the most");
}
// No transparency: a flat background goes, holes in letters too.
{
  const on = trace(100, 100, (x, y) =>
    Math.max(Math.abs(x - 50), Math.abs(y - 50)) < 30 &&
    Math.max(Math.abs(x - 50), Math.abs(y - 50)) > 12
      ? red
      : white,
  );
  assert.ok(Array.isArray(on.behind));
  assert.deepEqual(on.bounds, { x: 21, y: 21, w: 59, h: 59 });
  assert.ok(on.inside(30, 50) && !on.inside(50, 50) && !on.inside(5, 5));
}
// A photo has no background to take away: it becomes a card.
{
  const card = trace(120, 80, (x, y) => [x * 2, y * 3, (x * y) % 255, 255]);
  assert.equal(card.behind, "card");
  assert.ok(card.inside(60, 40) && card.inside(1, 40) && !card.inside(0, 0));
}
// Black on nothing turns white, and lights with white. White stays white.
for (const colour of [black, white]) {
  const mono = trace(60, 60, (x) => (x > 10 && x < 40 ? colour : undefined));
  assert.ok(Math.min(...mono.paint(20, 30).slice(0, 3)) > 200);
  assert.ok(Math.min(...mono.mark.ink[0]) > 0.6);
}
// Nothing there.
assert.equal(boundsOf(new Float32Array(400), 20, 20), undefined);
// The Selecta colours are the ones in its file.
{
  const { readFileSync } = await import("node:fs");
  const svg = readFileSync(
    new URL("../src/selecta.svg", import.meta.url),
    "utf8",
  );
  const { inkOf } = await import("../src/shader/mark.ts");
  const file = [...svg.matchAll(/fill="#(\w{6})"/g)];
  assert.deepEqual(
    file.map((m) => inkOf(parseInt(m[1], 16))),
    selectaInk,
  );
}
console.log("Own logo: holes, hairlines, pieces, cards and black ones passed");
