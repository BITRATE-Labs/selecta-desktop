import assert from "node:assert/strict";
import { test } from "node:test";
const { AbortController } = globalThis;
import { compiler, warmScenes } from "../src/shader/warmup.ts";
import { LiveProgram, withProgress } from "../src/stage-live.ts";

function driver(parallel = true) {
  const calls = [];
  const gl = {
    getExtension(name) {
      assert.equal(name, "KHR_parallel_shader_compile");
      return parallel ? { COMPLETION_STATUS_KHR: 99 } : null;
    },
    isContextLost: () => false,
    flush: () => calls.push("flush"),
    getProgramParameter(program, key) {
      assert.equal(key, 99);
      calls.push("poll " + program.name);
      return ++program.count >= 2;
    },
  };
  const make = (name, fail) => ({
    program: { count: 0, name },
    start: () => calls.push("start " + name),
    check() {
      calls.push("check " + name);
      if (fail) throw Error("unsupported");
    },
  });
  return { calls, gl, make, submit: compiler(gl) };
}

test("a layout shares passes and links one at a time without an early status query", async () => {
  const { calls, make, submit } = driver();
  const a = make("common");
  const first = submit(a);
  assert.equal(submit(a), first);
  const second = submit(make("show"));
  assert.deepEqual(calls, []);
  await Promise.all([first, second]);
  await submit(a);
  assert.deepEqual(
    calls,
    ["common", "show"].flatMap((name) => [
      "start " + name,
      "poll " + name,
      "poll " + name,
      "check " + name,
    ]),
  );
});

test("a failing pass does not strand the next one on a synchronous driver", async () => {
  const { calls, make, submit } = driver(false);
  const failed = assert.rejects(submit(make("bad", true)), /unsupported/);
  await submit(make("good"));
  await failed;
  assert.deepEqual(calls, [
    "start bad",
    "flush",
    "check bad",
    "start good",
    "flush",
    "check good",
  ]);
});

test("losing a context stops the pending driver work", async () => {
  const { calls, gl, make, submit } = driver();
  const pending = submit(make("show"));
  gl.isContextLost = () => true;
  await pending;
  assert.deepEqual(calls, []);
});

test("switching layouts lets a shared pass finish but does not start the remaining surfaces", async () => {
  const controller = new AbortController();
  const asked = [],
    progress = [];
  await assert.rejects(
    warmScenes(
      ["a", "b", "c"],
      controller.signal,
      async (id) => {
        asked.push(id);
        if (id === "b") controller.abort();
      },
      (done, total) => progress.push([done, total]),
    ),
    { name: "AbortError" },
  );
  assert.deepEqual(asked, ["a", "b"]);
  assert.deepEqual(progress, [
    [0, 3],
    [1, 3],
  ]);
});

test("returning to the live Take clears progress before the old GPU job finishes", async () => {
  const late = Promise.withResolvers();
  let status;
  const live = new LiveProgram((id, signal) =>
    withProgress(
      signal,
      async (report) => {
        if (id === 2) {
          report(0, 5);
          await late.promise;
          report(1, 5);
        }
        return id;
      },
      (value) => {
        status = value;
      },
    ),
  );
  const take = (revision) =>
    live.take({ revision, layout: revision, fadeMs: 0 });
  await take(1);
  const pending = take(2);
  assert.deepEqual(status, { done: 0, total: 5 });
  assert.equal(live.current, 1);
  await take(1);
  assert.equal(status, undefined);
  late.resolve();
  await pending;
  assert.equal(status, undefined);
  assert.equal(live.current, 1);
});
