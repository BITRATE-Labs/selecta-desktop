import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { DEFAULT_DMX } from "../src/dmx.ts";
import {
  hasLighting,
  LightingSession,
  readLooks,
  saveLooks,
} from "../src/lighting-session.ts";

function desk(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const sent = [];
  const session = new LightingSession(async (state) => sent.push(state));
  const tick = async (ms) => {
    await Promise.resolve();
    t.mock.timers.tick(ms);
    await Promise.resolve();
  };
  return { session, sent, tick };
}

test("looks stay editable offline and can never arm output", async (t) => {
  const { session, sent, tick } = desk(t);
  const restored = { ...DEFAULT_DMX, enabled: true, theme: 3 };
  session.adjust(restored);
  await tick(5000);
  assert.equal(session.active(), false);
  assert.deepEqual(sent, []);
  assert.throws(() => session.adjust({ motion: 5 }));
  session.start();
  session.start();
  assert.deepEqual(sent, [restored]);
  await tick(1000);
  assert.deepEqual(sent, [restored, restored]);
  session.adjust({ ...DEFAULT_DMX, theme: 1 });
  assert.equal(session.active(), true);
  session.adjust({ theme: 2 });
  await tick(32);
  assert.equal(sent.length, 2);
  await tick(1);
  assert.deepEqual(sent[2], { ...restored, theme: 2 });
  session.adjust({ room: 1 });
  session.stop();
  session.stop();
  await tick(5000);
  assert.deepEqual(sent.slice(3), [null]);
});

test("a stopped desk drops pending slider writes behind a slow response", async (t) => {
  const { tick } = desk(t);
  const sent = [];
  const wait = Promise.withResolvers();
  const session = new LightingSession((state) => {
    sent.push(state);
    return wait.promise;
  });
  session.start();
  session.adjust({ motion: 3 });
  await tick(1000);
  session.adjust({ motion: 4 });
  await tick(40);
  session.stop();
  assert.equal(sent.length, 1);
  wait.resolve();
  await tick(4000);
  assert.deepEqual(sent, [{ ...DEFAULT_DMX, enabled: true }, null]);
  assert.equal(session.read().values.motion, 4);
});

test("connection loss disarms, tries to clear once and never restarts itself", async (t) => {
  const { tick } = desk(t);
  const sent = [];
  const session = new LightingSession(async (state) => {
    sent.push(state);
    throw Error("offline");
  });
  session.start();
  await tick(5000);
  assert.equal(session.active(), false);
  assert.match(session.read().error, /connection/);
  assert.deepEqual(sent, [{ ...DEFAULT_DMX, enabled: true }, null]);
});

test("a late heartbeat after sleep cannot restart a lapsed feed", async (t) => {
  const { session, sent, tick } = desk(t);
  session.start();
  await tick(3500);
  assert.equal(session.active(), false);
  assert.match(session.read().error, /timed out/);
  await tick(5000);
  assert.deepEqual(sent, [{ ...DEFAULT_DMX, enabled: true }, null]);
});

test("profile looks keep the selected values and discard sending permission", () => {
  const storage = new Map();
  const look = {
    name: "Warm",
    values: { ...DEFAULT_DMX, theme: 2, enabled: true },
  };
  const safe = [
    { name: look.name, values: { ...look.values, enabled: false } },
  ];
  saveLooks({ setItem: storage.set.bind(storage) }, [look]);
  assert.deepEqual(JSON.parse([...storage.values()][0]), safe);
  assert.deepEqual(readLooks({ getItem: storage.get.bind(storage) }), safe);
  assert.deepEqual(readLooks({ getItem: () => JSON.stringify([look]) }), safe);
  assert.throws(() =>
    readLooks({ getItem: () => '[{"name":"Broken","values":{}}]' }),
  );
});

test("the actual packed Program decides whether lighting is available", () => {
  const scene = JSON.parse(
    readFileSync(new URL("../src/stage-orbit.json", import.meta.url)),
  );
  assert.equal(hasLighting(scene), true);
  assert.equal(hasLighting(), false);
  assert.equal(hasLighting({ ...scene, zones: [] }), false);
  scene.zones.pop();
  assert.equal(hasLighting(scene), false);
});
