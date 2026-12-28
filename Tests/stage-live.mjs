import assert from "node:assert/strict";
import { test } from "node:test";
import { frameKey } from "../src/stage-frame.ts";
const { AbortController, DOMException } = globalThis;
import {
  LiveProgram,
  clipFrame,
  clockFor,
  prepareScene,
  ringMedia,
  mediaRect,
} from "../src/stage-live.ts";

const show = (revision, fadeMs = 0) => ({ revision, layout: revision, fadeMs });

test("all eight presented pictures survive a batched playback clock", () => {
  let present;
  const video = {
    currentTime: 1,
    getVideoPlaybackQuality: () => ({ totalVideoFrames: 30 }),
    requestVideoFrameCallback(callback) {
      present = callback;
    },
  };
  frameKey(video);
  const seen = new Set();
  for (let i = 1; i <= 8; i++) {
    present(0, { mediaTime: 1 + i / 30 });
    seen.add(frameKey(video));
  }
  assert.equal(seen.size, 8);
});

test("presentation callbacks pace copies even when decoder statistics arrive in batches", () => {
  let present;
  let subscriptions = 0;
  const video = {
    currentTime: 0,
    requestVideoFrameCallback(callback) {
      subscriptions++;
      present = callback;
    },
  };
  assert.equal(frameKey(video), 0);
  video.currentTime = 0.01;
  assert.equal(frameKey(video), 0);
  video.currentTime = 0.033;
  present();
  assert.equal(frameKey(video), 0.033);
  video.currentTime = 0.12;
  assert.equal(frameKey(video), 0.12);
  video.currentTime = 0;
  assert.equal(frameKey(video), 0);
  assert.equal(subscriptions, 2);
});

test("a looping clip holds its last picture through gaps and shares it across zones", async (t) => {
  const video = {
    readyState: 2,
    videoWidth: 640,
    videoHeight: 360,
    currentTime: 3,
    getVideoPlaybackQuality: () => ({ totalVideoFrames: 24 }),
    play: async () => {},
    pause() {},
    removeAttribute() {},
    load() {},
  };
  let copies = 0;
  const oldDocument = globalThis.document;
  const oldWindow = globalThis.window;
  t.after(() => {
    globalThis.document = oldDocument;
    globalThis.window = oldWindow;
  });
  globalThis.window = globalThis;
  globalThis.document = {
    createElement(tag) {
      if (tag === "video") return video;
      assert.equal(tag, "canvas");
      const canvas = {};
      const ctx = {
        canvas,
        drawImage(v) {
          if (v.fail) throw new DOMException("No frame", "InvalidStateError");
          copies++;
          canvas.picture = v.currentTime;
        },
      };
      canvas.getContext = () => ctx;
      return canvas;
    },
  };
  const controller = new AbortController();
  const clip = { rect: [0, 0, 640, 360], content: "clip", src: "ring.webm" };
  const scene = await prepareScene(
    { zones: ["ring-a", "ring-b"].map((id) => ({ ...clip, id })) },
    controller.signal,
  );
  const frame = clipFrame(scene.clip(clip.src), 10);
  assert.equal(frame.picture, 3);
  assert.equal(clipFrame(video, 10), frame);
  assert.equal(copies, 1);
  video.currentTime = 0;
  video.seeking = true;
  assert.equal(clipFrame(video, 11).picture, 3);
  video.seeking = false;
  video.readyState = 1;
  assert.equal(clipFrame(video, 12).picture, 3);
  video.readyState = 2;
  video.fail = true;
  assert.equal(clipFrame(video, 13).picture, 3);
  video.fail = false;
  assert.equal(clipFrame(video, 13).picture, 3);
  assert.equal(clipFrame(video, 14).picture, 0);
  assert.equal(copies, 2);
  controller.abort();
  assert.equal(frame.width, 0);
  video.readyState = 0;
  assert.equal(clipFrame(video, 15), undefined);
});

test("only the newest successful preload can change program", async () => {
  const jobs = new Map();
  const program = new LiveProgram((layout, signal) => {
    const job = Promise.withResolvers();
    jobs.set(layout, { ...job, signal });
    return job.promise;
  });
  const first = program.take(show(1));
  assert.equal(program.current, undefined);
  jobs.get(1).resolve("first");
  await first;
  const second = program.take(show(2));
  const third = program.take(show(3));
  assert.equal(jobs.get(2).signal.aborted, true);
  jobs.get(2).resolve("stale");
  await second;
  jobs.get(3).reject(Error("decode failure"));
  await assert.rejects(third, /decode failure/);
  assert.equal(program.current, "first");
  assert.equal(jobs.get(1).signal.aborted, false);
  const retry = program.take(show(3));
  jobs.get(3).resolve("third");
  await retry;
  assert.equal(program.current, "third");
  const snapshot = jobs.get(3);
  await program.take(show(3));
  assert.equal(jobs.get(3), snapshot);
  assert.equal(jobs.get(1).signal.aborted, true);
  program.clear();
  assert.equal(snapshot.signal.aborted, true);
  assert.equal(program.current, undefined);
});

test("fade starts after preload, releases outgoing scene at end", async () => {
  let time = 0;
  const program = new LiveProgram(
    async (value) => value,
    () => time,
  );
  await program.take(show(1));
  const staging = program.take(show(2, 500));
  time = 800;
  await staging;
  assert.equal(program.outgoing, 1);
  assert.equal(program.mix(), 0);
  time += 250;
  assert.equal(program.mix(), 0.5);
  time += 250;
  assert.equal(program.mix(), 1);
  assert.equal(program.outgoing, undefined);
});

test("bad media paths fail before any network request", async () => {
  const zone = {
    id: "main",
    rect: [0, 0, 1280, 720],
    content: "clip",
    src: "../file.webm",
  };
  await assert.rejects(
    prepareScene({ zones: [zone] }, new AbortController().signal),
    /src/,
  );
});

test("clock follows lineup and holds with stale or stationary transport", () => {
  const deck = {
    beats: 140.5,
    p64: 12.5,
    on: true,
    advance: 0.08,
    v: { playing: true, bpm: 174, id: "t1", rev: 3, grid: 0, beat: 16552 },
  };
  const music = {
    lead: 0,
    decks: [deck],
    playing: true,
    energy: 0.5,
    tension: 0.4,
    release: 0,
  };
  assert.deepEqual(clockFor(music, true), {
    deckId: "0:t1:3",
    gridValid: true,
    advancing: true,
    beat: 140.5,
    p64: 12.5,
    bpm: 174,
    energy: 0.5,
    build: 0.4,
    drop: 0,
    playing: true,
  });
  assert.equal(clockFor(music, false).playing, false);
  assert.equal(clockFor(music, false).advancing, false);
  deck.v.grid = NaN;
  assert.equal(clockFor(music, true).gridValid, false);
  assert.equal(clockFor(music, true).playing, false);
  deck.v.grid = 0;
  deck.advance = 0;
  assert.equal(clockFor(music, true).playing, false);
});

test("only matching Orbit media shares a single crop, preserving tile flips", () => {
  const a = {
    id: "ring-a",
    lw: 100,
    lh: 20,
    inset: 0,
    content: "clip",
    src: "wall.webm",
  };
  const b = { ...a, id: "ring-b", flip: "h" };
  const other = { ...b, id: "front" };
  const zones = [b, other, a];
  assert.deepEqual(ringMedia(a, zones), [a, b]);
  assert.deepEqual(mediaRect(a, zones, 200, 80), [0, -30, 200, 80]);
  assert.deepEqual(mediaRect(b, zones, 200, 80), [-100, -30, 200, 80]);
  assert.equal(b.flip, "h");
  assert.deepEqual(mediaRect(other, zones, 200, 80), [0, -10, 100, 40]);
  b.src = "secondary.webm";
  assert.deepEqual(ringMedia(a, zones), []);
  assert.deepEqual(mediaRect(a, zones, 200, 80), [0, -10, 100, 40]);
  for (const z of [a, b]) {
    z.content = "image";
    z.src = "wall.png";
  }
  assert.deepEqual(mediaRect(b, zones, 200, 80), [-100, -30, 200, 80]);
  assert.deepEqual(mediaRect(a, [a], 200, 80), [25, 0, 50, 20]);
});
test("hidden clips keep their mask and mix without starting either decoder", async () => {
  const reveal = {
    id: "reveal",
    rect: [0, 0, 1280, 720],
    content: "clip",
    src: "lines.webm",
    mask: "rings.webm",
    bypassed: true,
    opacity: 0.75,
    opacityBand: "bass",
    maskBias: 0.2,
  };
  const ready = await prepareScene(
    { zones: [reveal] },
    new AbortController().signal,
    false,
    async () => assert.fail("Hidden media must not be requested"),
  );
  const zone = ready.layout.zones[0];
  assert.equal(zone.bypassed, true);
  assert.equal(zone.opacity, 0);
  assert.equal(zone.mask, reveal.mask);
  assert.equal(zone.maskBias, reveal.maskBias);
  assert.equal(reveal.opacity, 0.75);
});
test("calibration renders geometry even with unavailable media", async () => {
  const zone = {
    id: "wall",
    rect: [0, 0, 1280, 720],
    content: "clip",
    src: "missing.webm",
  };
  const ready = await prepareScene(
    { zones: [zone] },
    new AbortController().signal,
    true,
  );
  assert.equal(ready.layout.zones[0].id, "wall");
});
