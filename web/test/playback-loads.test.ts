import assert from "node:assert/strict";
import test from "node:test";
import { arrive, type Clip } from "../src/clip-arrival.ts";
import { gridFiller, TrackLoads } from "../src/track-loads.ts";

test("resuming while a paused reply is in flight runs just one grid worker", async () => {
  const waiting = ["a", "b"];
  const measured: string[] = [];
  let paused = true;
  let requests = 0;
  const run = gridFiller(
    async () => {
      requests++;
      return paused ? null : (waiting.shift() ?? null);
    },
    async (id) => {
      measured.push(id);
      paused = true;
    },
  );
  const first = run();
  paused = false;
  await Promise.all([first, run(), run()]);
  assert.deepEqual(measured, ["a"]);
  assert.deepEqual(waiting, ["b"]);
  assert.equal(requests, 3);
  paused = false;
  await run();
  assert.deepEqual(measured, ["a", "b"]);
  assert.equal(requests, 5);
});

function clip(id: number): Clip {
  return {
    type: "clip",
    id: Uint8Array.of(id),
    data: new Float32Array(1 << 19),
    wave: new Uint8Array(),
    analysis: new Uint8Array(),
    done: -1,
  };
}

for (const step of ["allocation", "samples", "commit"] as const) {
  test("a failed " + step + " leaves the next worklet clip queued", () => {
    const error = Uint8Array.of(1);
    const queue = [clip(1), clip(2)];
    const sizes: number[] = [];
    let first = true;
    const desk = {
      clipBegin: () => !first || step !== "allocation",
      clipFill: (part: Float32Array) => {
        if (!first) sizes.push(part.byteLength);
        return !first || step !== "samples";
      },
      clipEnd: () => ({ ok: !first || step !== "commit", data: error }),
      error: () => error,
    };
    const advance = () => {
      for (let call = 0; call < 5; call++) {
        const reply = arrive(desk, queue, true);
        if (reply) return reply;
      }
      assert.fail("The clip never finished");
    };
    assert.deepEqual(advance(), {
      type: "clip",
      id: Uint8Array.of(1),
      ok: false,
      error,
    });
    assert.equal(queue.length, 1);
    first = false;
    const next = advance();
    assert.equal(next.id[0], 2);
    assert(next.ok);
    assert.deepEqual(sizes, [1 << 20, 1 << 20]);
    assert.equal(queue.length, 0);
    assert.equal(arrive(desk, queue, true), undefined);
  });
}

test("a deck, sample editor and missing grid share the selected file's decode", async () => {
  const requests: string[] = [];
  const loads = new TrackLoads(async (id) => {
    requests.push(id);
    return { bpm: 124 };
  });
  loads.request("a");
  const a = loads.prepare("a");
  loads.request("a");
  assert.equal(loads.prepare("a"), a);
  assert.equal(
    loads.measure("a", async () => assert.fail("duplicate decoder")),
    a,
  );
  assert.deepEqual(await a, { bpm: 124 });
  assert.deepEqual(requests, ["a"]);
  assert.equal(await loads.measure("b", async () => 128), 128);
});

test("a failed decode releases the slot for a second visit", async () => {
  let attempts = 0;
  const loads = new TrackLoads(async () => {
    if (!attempts++) throw Error("Disconnected");
    return { bpm: 120 };
  });
  await assert.rejects(loads.prepare("a"), /Disconnected/);
  assert.deepEqual(await loads.prepare("a"), { bpm: 120 });
});
