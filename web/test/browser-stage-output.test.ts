import assert from "node:assert/strict";
import { test } from "node:test";
import { ProgramOutput } from "../src/browser-stage-output.ts";
import type { Program, VisualScene } from "../../src/visual-show.ts";

const scene = (name: string): VisualScene => ({
  name,
  size: [1280, 720],
  zones: [],
});
const show = (revision: number, name: string): Program => ({
  revision,
  layout: scene(name),
  fadeMs: 0,
});
function fixture() {
  const reads: string[] = [],
    disposed: string[] = [];
  const canvas = { width: 1280, height: 720 } as HTMLCanvasElement;
  const program = new ProgramOutput(
    "simple",
    canvas,
    async (raw, signal) => {
      const { name } = raw as VisualScene;
      signal.addEventListener("abort", () => disposed.push(name));
      reads.push(name);
      if (name === "missing") throw Error("Missing local media");
      return name;
    },
    () => {},
  );
  return { program, reads, disposed, canvas };
}

test("draft edits and other venues cannot change Program or its shared encoder canvas", async () => {
  const { program, reads, disposed, canvas } = fixture();
  const state = {
    shows: { simple: show(1, "taken"), orbit: show(3, "other venue") },
    library: { simple: { draft: scene("private") } },
  };
  await program.update(state);
  const one = program.acquire({}),
    two = program.acquire({ fps: 30 });
  await assert.rejects(
    program.acquire({ width: 1920, height: 1080 }),
    /already streaming/,
  );
  program.painted();
  const first = await one,
    second = await two;
  assert.equal(first.canvas, second.canvas);
  assert.equal(first.canvas, canvas);
  second.setFpsLimit?.(15);
  assert.equal(program.rate, 30);
  state.library.simple.draft = scene("private edit");
  state.shows.orbit = show(4, "other edit");
  await program.update(state);
  assert.deepEqual(reads, ["taken"]);
  first.release();
  first.release();
  assert.equal(program.target?.fps, 30);
  assert.equal(program.rate, 15);
  first.setFpsLimit?.(30);
  assert.equal(program.rate, 15);
  second.setFpsLimit?.(60);
  assert.equal(program.rate, 30);
  state.shows.simple = show(2, "new Take");
  await program.update(state);
  program.painted();
  assert.equal(program.live.current, "new Take");
  assert.equal(second.canvas, canvas);
  assert.deepEqual(disposed, ["taken"]);
  second.release();
  assert.equal(program.target, undefined);
  const active = new AbortController();
  const failures: Error[] = [];
  const watching = program.acquire({
    signal: active.signal,
    onError: (e) => failures.push(e),
  });
  program.painted();
  const viewer = await watching;
  active.abort();
  viewer.release();
  assert.equal(program.target, undefined);
  assert.deepEqual(failures, []);
  program.close();
  assert.deepEqual(disposed, ["taken", "new Take"]);
});

test("stream waits for a decoded, correctly sized frame and is cancellable before it paints", async () => {
  const { program, canvas } = fixture();
  let started = false;
  const pending = program
    .acquire({ width: 1920, height: 1080, fps: 60 })
    .then((lease) => {
      started = true;
      return lease;
    });
  program.painted();
  await program.update({ shows: { simple: show(1, "first") } });
  program.painted();
  await Promise.resolve();
  assert.equal(started, false);
  canvas.width = 1920;
  canvas.height = 1080;
  program.painted();
  (await pending).release();
  const controller = new AbortController();
  const cancelled = program.acquire({ signal: controller.signal });
  controller.abort();
  await assert.rejects(cancelled, /cancelled/);
  assert.equal(program.target, undefined);
  program.close();
});

test("a broken Take retains the decoded scene, a fatal draw error stops consumers once", async () => {
  const { program, disposed } = fixture();
  const failures: string[] = [];
  const lease = program.acquire({ onError: (e) => failures.push(e.message) });
  await program.update({ shows: { simple: show(1, "ok") } });
  program.painted();
  const active = await lease;
  await program.update({ shows: { simple: show(2, "missing") } });
  assert.equal(program.live.current, "ok");
  assert.deepEqual(disposed, ["missing"]);
  assert.deepEqual(failures, []);
  await assert.rejects(program.acquire({}), /Missing local media/);
  await program.update({ shows: { simple: show(3, "replacement") } });
  program.painted();
  assert.equal(program.error, undefined);
  program.fail(Error("drawing surface lost"));
  active.release();
  program.close();
  assert.deepEqual(failures, ["drawing surface lost"]);
});

test("missing or invalid initial Program cannot silently start a black stream", async () => {
  const { program } = fixture();
  const pending = program.acquire({});
  await program.update({ shows: {} });
  await assert.rejects(pending, /Take a scene/);
  await program.update({ shows: { simple: show(1, "missing") } });
  await assert.rejects(program.acquire({}), /Missing local media/);
  program.close();
});
