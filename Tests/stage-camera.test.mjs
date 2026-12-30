// The webcam layer in a Stage page: the picture stream, which picture shows,
// when it goes away, and the crop.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout } from "node:timers";
import { FrameReader, Newest } from "../src/stage-camera-reader.ts";
import {
  CameraPicture,
  cropRect,
  drawCamera,
  frameBox,
} from "../src/stage-camera.ts";

const packet = (...bytes) => {
  const out = new Uint8Array(4 + bytes.length);
  new DataView(out.buffer).setUint32(0, bytes.length);
  out.set(bytes, 4);
  return out;
};
const join = (...parts) => Uint8Array.from(parts.flatMap((p) => [...p]));

test("pictures survive any split, and a joined chunk gives the newest", () => {
  const all = join(packet(1, 2, 3), packet(4, 5), packet(6));
  assert.deepEqual([...new FrameReader().push(all)], [6]);
  for (let cut = 1; cut < all.length; cut++) {
    const reader = new FrameReader();
    const first = reader.push(all.slice(0, cut));
    const last = reader.push(all.slice(cut));
    assert.deepEqual([...(last ?? first)], [6], "cut at " + cut);
  }
  const slow = new FrameReader();
  const seen = [...all].map((b) => slow.push(Uint8Array.of(b)));
  assert.deepEqual(
    seen.filter((p) => p !== undefined).map((p) => [...p]),
    [[1, 2, 3], [4, 5], [6]],
  );
});
test("an empty packet means no picture, and a huge one is an error", () => {
  const reader = new FrameReader();
  assert.equal(reader.push(packet()), null);
  assert.equal(reader.push(new Uint8Array()), undefined);
  assert.equal(new FrameReader().push(join(packet(9), packet())), null);
  assert.deepEqual([...reader.push(join(packet(), packet(9)))], [9]);
  assert.throws(
    () => new FrameReader().push(Uint8Array.of(255, 255, 255, 255)),
    /size/,
  );
});

test("Spout preserves a still frame or a clear before a coalesced heartbeat", () => {
  const length = 4 + 1920 * 1080 * 4;
  const reader = new FrameReader(length, 1);
  const data = new Uint8Array(4 + length);
  const dims = new DataView(data.buffer);
  dims.setUint32(0, length);
  dims.setUint16(4, 1920);
  dims.setUint16(6, 1080);
  data[length + 3] = 127;
  for (let off = 0; off < data.length - 1; off += 4096) {
    assert.equal(
      reader.push(data.subarray(off, Math.min(off + 4096, data.length - 1))),
      undefined,
    );
  }
  const held = reader.push(join(data.subarray(-1), packet(0)));
  assert.equal(held.length, length);
  assert.equal(held.at(-1), 127);
  assert.equal(reader.push(packet(0)), undefined);
  assert.equal(reader.push(join(packet(), packet(0))), null);
  assert.deepEqual([...reader.push(packet(4, 3, 2, 1))], [4, 3, 2, 1]);
  assert.deepEqual([...held.subarray(0, 4)], [7, 128, 4, 56]);
  dims.setUint32(0, length + 1);
  assert.throws(() => reader.push(data.subarray(0, 4)), /size/);
});

test("a busy page gets the newest picture next, and never a queue", () => {
  const got = [];
  const out = new Newest((item) => got.push(item));
  for (const item of ["a", "b", "c"]) out.offer(item);
  assert.deepEqual(got, ["a"]);
  out.taken();
  assert.deepEqual(got, ["a", "c"]);
  out.taken();
  assert.deepEqual(got, ["a", "c"], "nothing twice");
  out.offer("d");
  out.offer("e");
  out.offer(null);
  out.taken();
  assert.deepEqual(got, ["a", "c", "d", null], "off overtakes pictures");
});

function camera() {
  const jobs = [];
  const clock = { t: 0 };
  const shown = [];
  const picture = new CameraPicture(
    (blob) => {
      const job = Promise.withResolvers();
      jobs.push({ blob, ...job });
      return job.promise;
    },
    (image) => shown.push(image),
    () => clock.t,
  );
  const settle = () => new Promise((r) => setTimeout(r));
  return { picture, jobs, clock, shown, settle };
}
test("a slow page skips to the newest picture", async () => {
  const { picture, jobs, shown, settle } = camera();
  picture.read();
  picture.receive("a");
  picture.receive("b");
  picture.receive("c");
  assert.deepEqual(
    jobs.map((j) => j.blob),
    ["a"],
  );
  jobs[0].resolve("A");
  await settle();
  assert.deepEqual(
    jobs.map((j) => j.blob),
    ["a", "c"],
  );
  jobs[1].resolve("C");
  await settle();
  assert.deepEqual(shown, ["A", "C"]);
  assert.equal(picture.read(), 1);
});
test("a page that is not drawn decodes nothing until it is", async () => {
  const { picture, jobs, clock, shown, settle } = camera();
  clock.t = 5000;
  picture.receive("a");
  picture.receive("b");
  assert.equal(jobs.length, 0);
  picture.read();
  assert.deepEqual(
    jobs.map((j) => j.blob),
    ["b"],
  );
  jobs[0].resolve("B");
  await settle();
  assert.deepEqual(shown, ["B"]);
});
test("a page that paints less than once a second still shows the camera", async () => {
  const { picture, jobs, clock, settle } = camera();
  let shows;
  for (; clock.t < 6000; clock.t += 100) {
    if (clock.t % 1500 === 0) shows = picture.read();
    picture.receive("p" + clock.t);
    jobs.at(-1)?.resolve("P");
    await settle();
  }
  assert.equal(shows, 1);
  const { length } = jobs;
  for (; clock.t < 20000; clock.t += 100) {
    picture.receive("hidden");
    jobs.at(-1).resolve("P");
    await settle();
  }
  assert.ok(jobs.length - length < 60, "a hidden page stops decoding");
});
test("slow decoding shows a late picture, never none and never an old one", async () => {
  const { picture, jobs, clock, settle } = camera();
  const seen = [];
  // Every decode takes 2.5 s, while pictures come 10 times a second.
  let started = 0;
  for (; clock.t < 12000; clock.t += 100) {
    picture.receive("p");
    if (clock.t - started >= 2500) {
      jobs.at(-1).resolve("P");
      await settle();
      started = clock.t;
    }
    seen.push(picture.read());
  }
  assert.equal(seen[20], 0, "nothing decoded yet");
  assert.ok(
    seen.slice(26).every((v) => v === 1),
    "and no flicker after that",
  );
  // Pictures still come, but no decode ever ends: a face must not stay.
  for (; clock.t < 20000; clock.t += 100) picture.receive("p");
  assert.equal(picture.read(), 0);
});
test("the picture leaves after a second without a new one, and never freezes", async () => {
  const { picture, jobs, clock, settle } = camera();
  assert.equal(picture.read(), 0, "nothing yet");
  picture.receive("a");
  jobs[0].resolve("A");
  await settle();
  for (const [t, alpha] of [
    [900, 1],
    [1000, 1],
    [1150, 0.5],
    [1300, 0],
    [9000, 0],
  ]) {
    clock.t = t;
    assert.ok(Math.abs(picture.read() - alpha) < 1e-9, t + " ms");
  }
});
test("turning the camera off fades at once and drops a late decode", async () => {
  const { picture, jobs, clock, shown, settle } = camera();
  picture.read();
  picture.receive("a");
  jobs[0].resolve("A");
  await settle();
  picture.receive("b");
  picture.receive(null);
  jobs[1].resolve("B");
  await settle();
  assert.deepEqual(shown, ["A"]);
  clock.t = 150;
  assert.equal(picture.read(), 0.5);
  picture.receive(null);
  clock.t = 300;
  assert.equal(picture.read(), 0, "a repeated off does not restart the fade");
  picture.receive("c");
  jobs[2].reject(Error("damaged"));
  await settle();
  assert.equal(picture.read(), 0, "a damaged picture shows nothing");
  picture.receive("d");
  jobs[3].resolve("D");
  await settle();
  assert.equal(picture.read(), 1, "and the next one shows");
});

function checkCoverage(iw, ih, w, h) {
  for (const zoom of [1, 2.5, 4])
    for (const panX of [-1, 0, 0.3, 1])
      for (const panY of [-1, 0, 1]) {
        const [x, y, cw, ch] = cropRect(iw, ih, w, h, {
          zoom,
          panX,
          panY,
        });
        assert.ok(x <= 1e-9 && y <= 1e-9);
        assert.ok(x + cw >= w - 1e-9 && y + ch >= h - 1e-9);
        assert.ok(Math.abs(cw / ch - iw / ih) < 1e-9, "never stretched");
      }
}

test("the crop always covers the shape, for wide and tall cameras", () => {
  for (const [iw, ih] of [
    [1280, 720],
    [640, 480],
    [720, 1280],
  ])
    for (const [w, h] of [
      [320, 180],
      [200, 200],
      [90, 400],
    ])
      checkCoverage(iw, ih, w, h);
  assert.deepEqual(
    cropRect(200, 100, 100, 100, { zoom: 1, panX: 0, panY: 0 }),
    [-50, 0, 200, 100],
  );
  assert.equal(
    cropRect(200, 100, 100, 100, { zoom: 1, panX: 1, panY: 0 })[0],
    -100,
    "right shows the right side",
  );
});
test("line and glow stay inside the layer, and a circle stays round", () => {
  const box = (z, w, h, logo) =>
    frameBox({ shape: "full", border: 0, glow: 0, ...z }, w, h, logo);
  assert.deepEqual(box({}, 320, 180).box, [0, 0, 320, 180]);
  const round = box({ shape: "round", border: 0.05, glow: 1 }, 320, 180);
  assert.equal(round.box[2], round.box[3]);
  assert.ok(round.box[1] >= round.line + round.margin - 1e-9);
  assert.ok(round.margin > 0);
  assert.equal(round.box[0] + round.box[2] / 2, 160);
  const logo = box({ shape: "logo" }, 320, 180, [100, 50]);
  assert.deepEqual(logo.box, [0, 10, 320, 160]);
});

test("a local frame pans toward the same edge with and without mirroring", () => {
  const canvas = { width: 200, height: 100 };
  const moves = [],
    draws = [];
  const ctx = {
    getTransform: () => ({ a: 1, b: 0 }),
    save() {},
    restore() {},
    beginPath() {},
    roundRect() {},
    clip() {},
    translate: (x, y) => moves.push(["translate", x, y]),
    scale: (x, y) => moves.push(["scale", x, y]),
    drawImage: (...args) => draws.push(args),
  };
  const zone = {
    shape: "full",
    border: 0,
    glow: 0,
    zoom: 1,
    panX: 0.5,
    panY: 0,
  };
  function draw(mirror) {
    moves.length = 0;
    drawCamera(
      ctx,
      { ...zone, mirror },
      100,
      100,
      1,
      "#fff",
      undefined,
      { playing: false },
      0,
      { canvas, number: 3 },
    );
    assert.equal(ctx.globalAlpha, 1);
  }
  draw(false);
  assert.deepEqual(moves, [["translate", 0, 0]]);
  assert.deepEqual(draws.pop(), [canvas, -75, 0, 200, 100]);
  draw(true);
  assert.deepEqual(moves, [
    ["translate", 0, 0],
    ["translate", 100, 0],
    ["scale", -1, 1],
  ]);
  assert.deepEqual(draws.pop(), [canvas, -25, 0, 200, 100]);
});
