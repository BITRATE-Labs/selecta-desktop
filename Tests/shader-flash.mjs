// Limit flashing without a graphics card, on strobes a viewer would see. The
// picture is made at 192 x 108, cut to the 64 x 36 the page reads, and what
// comes out is counted again at 192 x 108.
import assert from "node:assert/strict";
import { FlashAreas, H, W } from "../src/shader/flash-areas.ts";

const light = (v) => (v / 255) ** 2.2;
const patterns = {
  "white 15 Hz": (i) => () => (i % 4 < 2 ? 255 : 0),
  "white 30 Hz": (i) => () => (i % 2 ? 255 : 0),
  "white 4 Hz": (i) => () => (i % 15 < 7 ? 255 : 0),
  "stripes 10 Hz": (i) => (x) => (((x >> 2) + (i % 6 < 3)) % 2 ? 255 : 0),
  "checks 10 Hz": (i) => (x, y) =>
    ((x >> 3) + (y >> 3) + (i % 6 < 3)) % 2 ? 255 : 0,
  "174 BPM hits": (i) => () => ((i * 174) % 3600 < 700 ? 255 : 20),
};
for (const [name, at] of Object.entries(patterns)) {
  const areas = new FlashAreas();
  // One pixel in each corner of the picture and one in the middle.
  const spots = [8, 96, 180].flatMap((x) => [6, 54, 100].map((y) => [x, y]));
  const seen = spots.map(() => []);
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < 240; i++) {
    const colour = at(i);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        let sum = 0;
        for (let k = 0; k < 9; k++)
          sum += colour(x * 3 + (k % 3), y * 3 + Math.floor(k / 3));
        data.fill(sum / 9, (y * W + x) * 4, (y * W + x) * 4 + 4);
      }
    areas.step(data, i ? 1 / 60 : 0);
    spots.forEach(([x, y], k) =>
      seen[k].push(
        light(colour(x, y)) *
          areas.gain[Math.floor(y / 3) * W + Math.floor(x / 3)],
      ),
    );
  }
  let worst = 0;
  for (const v of seen) {
    const rises = [];
    let extreme = v[0],
      up = false;
    v.forEach((x, i) => {
      if (up ? x > extreme : x < extreme) extreme = x;
      else if (Math.abs(x - extreme) >= 0.1) {
        up = x > extreme;
        extreme = x;
        if (up) rises.push(i);
      }
    });
    for (const from of rises)
      worst = Math.max(
        worst,
        rises.filter((i) => i >= from && i < from + 60).length,
      );
  }
  assert.ok(worst <= 3, `${name}: ${worst} flashes a second`);
  assert.ok(Math.max(...seen.flat()) > 0.95, name + " keeps its first hits");
  if (name.startsWith("174"))
    assert.ok(
      areas.gain.every((g) => g > 0.99),
      "a kick and snare pass whole",
    );
}

// Red loses its saturation, and a picture that holds still is left alone.
{
  const areas = new FlashAreas(),
    red = new Uint8ClampedArray(W * H * 4).map((_, i) => (i % 4 ? 0 : 255));
  for (let i = 0; i < 90; i++) areas.step(red, 1 / 60);
  assert.ok(1 / (1 + 2 * areas.lift[0]) < 0.8);
  assert.ok(areas.gain.every((g) => g > 0.99));
}
// Small things may blink: a tenth of a patch is no flash.
{
  const areas = new FlashAreas(),
    data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < 120; i++) {
    for (let y = 16; y < 20; y++)
      for (let x = 30; x < 34; x++)
        data.fill(i % 6 < 3 ? 255 : 0, (y * W + x) * 4, (y * W + x) * 4 + 4);
    areas.step(data, 1 / 60);
  }
  assert.ok(areas.gain.every((g) => g > 0.99));
}
const began = performance.now(),
  areas = new FlashAreas(),
  noise = Uint8ClampedArray.from(
    { length: W * H * 4 },
    () => Math.random() * 255,
  );
for (let i = 0; i < 100; i++) areas.step(noise, 1 / 60);
console.log(
  `Limit flashing without a graphics card passed, ${((performance.now() - began) / 100).toFixed(2)} ms a picture`,
);
