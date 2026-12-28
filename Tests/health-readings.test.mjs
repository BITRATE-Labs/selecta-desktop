import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { watchReadings } from "../src/health-readings.ts";

const report = (numbers) => ({ health: { numbers } });

test("Load requests memory on open, takes a second processor sample at 500 ms, then settles to 1 Hz", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const calls = [];
  const seen = [];
  const close = watchReadings(
    async () => {
      calls.push(Date.now());
      const first = calls.length === 1;
      return report({
        selecta_mb: 759,
        selecta_cpu: first ? null : 3,
        selecta_sampling: first,
      });
    },
    (n) => seen.push([Date.now(), n.selecta_mb, n.selecta_cpu]),
  );
  await flush();
  assert.deepEqual(seen, [[0, 759, null]]);
  t.mock.timers.tick(499);
  assert.deepEqual(calls, [0]);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(seen.at(-1), [500, 759, 3]);
  t.mock.timers.tick(1000);
  await flush();
  close();
  t.mock.timers.tick(60_000);
  assert.deepEqual(calls, [0, 500, 1500]);
});

test("a slow scan cannot overlap another or deliver a result after close", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = Promise.withResolvers();
  let requests = 0;
  const shown = [];
  const close = watchReadings(
    () => {
      requests++;
      return pending.promise;
    },
    (n) => shown.push(n),
  );
  t.mock.timers.tick(10_000);
  close();
  pending.resolve(report({ selecta_sampling: true }));
  await flush();
  t.mock.timers.tick(10_000);
  assert.equal(requests, 1);
  assert.deepEqual(shown, []);
});

test("older reports without native counters keep the normal chart cadence", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const shown = [];
  const close = watchReadings(
    async () => report({ sound_load: 15 }),
    (n) => shown.push(n),
  );
  await flush();
  t.mock.timers.tick(500);
  await flush();
  assert.equal(shown.length, 1);
  t.mock.timers.tick(500);
  await flush();
  close();
  assert.deepEqual(shown, [{ sound_load: 15 }, { sound_load: 15 }]);
});

test("an unavailable report ends the loading state without retrying an unsupported action", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const request of [
    async () => null,
    async () => {
      throw Error("unsupported");
    },
  ]) {
    const shown = [];
    const close = watchReadings(request, (n) => shown.push(n));
    await flush();
    t.mock.timers.tick(10_000);
    await flush();
    close();
    assert.deepEqual(shown, [null]);
  }
});
