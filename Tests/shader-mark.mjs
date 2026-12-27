// The DJ's own logo as a solid: its outline, print, holes, thin strokes, colours
// and pictures without transparency. Pure numbers, no browser.
import assert from "node:assert/strict";
import console from "node:console";
import { URL } from "node:url";
import {
  backdropOf,
  boundsOf,
  coverage,
  isPhoto,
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
  const mark = traceMark(
    ...[...pad(picture, alpha, 8), 8, behind === "card" || isPhoto(picture)],
  );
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
  // Colour runs on past the edge.
  assert.deepEqual(paint(30, 30).slice(0, 3), red.slice(0, 3));
  // Wide logos grow sideways, not without end.
  assert.ok(mark.half[0] > 2 && mark.half[0] < 2.4 && mark.half[1] < 0.7);
  assert.equal(mark.ink.length, 4);
  assert.ok(mark.ink[0][2] > mark.ink[0][0], "blue covers the most");
}
// A worn print: pinholes are filled, or each would be drawn as a well.
{
  const lines = (worn) =>
    trace(300, 200, (x, y) =>
      x > 20 &&
      x < 280 &&
      y > 20 &&
      y < 180 &&
      !(worn && (x * 7 + y * 13) % 10 < 1)
        ? red
        : undefined,
    ).mark.lines.length;
  assert.ok(lines(true) < lines(false) * 1.3, lines(true) + " numbers");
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
  assert.ok(card.mark.card);
  assert.ok(card.inside(60, 40) && card.inside(1, 40) && !card.inside(0, 0));
}
// Black on nothing turns white, and lights with white. White stays white.
for (const colour of [black, white]) {
  const mono = trace(60, 60, (x) => (x > 10 && x < 40 ? colour : undefined));
  assert.ok(Math.min(...mono.paint(20, 30).slice(0, 3)) > 200);
  assert.ok(Math.min(...mono.mark.ink[0]) > 0.6);
}
function outlineCuts(lines, at) {
  const cuts = [];
  for (let i = 0; i < lines.length; i += 8) {
    const [ax, ay, bx, by, nx, ny, mx, my] = lines.subarray(i, i + 8);
    assert.ok(Math.abs(Math.hypot(nx, ny) - 1) < 1e-3, "no way out");
    assert.ok(Math.abs(Math.hypot(mx, my) - 1) < 1e-3, "no way out");
    if (ay > at !== by > at)
      cuts.push(ax + ((at - ay) / (by - ay)) * (bx - ax));
  }
  cuts.sort((a, b) => a - b);
  assert.equal(cuts.length % 2, 0, "the outline is open");
  return cuts;
}

/** Seen from the front the sides stand exactly on the picture's own edge: fills
 * the outline back in and counts the pixels that differ. */
function front(mark, solid) {
  const { w, h, lines, box } = mark,
    unit = (2 * box[0]) / w,
    seen = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const cuts = outlineCuts(lines, (y + 0.5 - h / 2) * unit + 1e-7);
    for (let k = 0; k < cuts.length; k += 2)
      for (let x = 0; x < w; x++) {
        const u = (x + 0.5 - w / 2) * unit;
        if (u > cuts[k] && u < cuts[k + 1]) seen[y * w + x] = 1;
      }
  }
  let both = 0,
    any = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const a = seen[y * w + x],
        b = +solid(x - 8, h - 1 - y - 8);
      both += a & b;
      any += a | b;
    }
  return both / any;
}
{
  const shapes = {
    "a ring and a bar": (x, y) =>
      Math.abs(Math.hypot(x - 60, y - 60) - 40) < 12 || (x > 120 && x < 190),
    "thin script": (x, y) =>
      x > 6 &&
      x < 194 &&
      Math.abs(y - 60 - 40 * Math.sin(x / 9)) < 7 + 2 * Math.cos(x),
    "corners that touch": (x, y) => ((x >> 4) + (y >> 4)) % 2 === 0,
  };
  for (const [name, shape] of Object.entries(shapes)) {
    const inside = (x, y) =>
      x >= 0 && y >= 0 && x < 200 && y < 120 && shape(x, y);
    const { mark } = trace(200, 120, (x, y) =>
      inside(x, y) ? red : undefined,
    );
    const same = front(mark, inside);
    assert.ok(same > 0.97, `${name}: ${same}`);
  }
}
// Print: dark letters, light ones on a plate as light, and no more than that.
{
  const letter = (x, y) => x > 40 && x < 60 && y > 20 && y < 60;
  const plate = (on, off) =>
    trace(100, 80, (x, y) => (letter(x, y) ? on : x > 5 && off));
  for (const [on, off, say] of [
    [black, white, "black on white"],
    [white, red, "white on red"],
    [red, white, "red on white"],
  ]) {
    const { paint } = plate(on, off);
    assert.ok(paint(50, 40)[3] > 200 && paint(20, 40)[3] < 60, say);
  }
  const night = plate(white, black);
  assert.ok(night.paint(50, 40)[3] < 60 && night.paint(20, 40)[3] > 200);
  const fade = trace(
    100,
    80,
    (x) => x > 5 && [60 + x * 1.9, 200 - x, 250, 255],
  );
  for (const x of [10, 50, 90])
    assert.ok(fade.paint(x, 40)[3] < 80, "a slow run of colour at " + x);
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
console.log(
  "Own logo: outline, holes, hairlines, print, cards and black ones passed",
);
