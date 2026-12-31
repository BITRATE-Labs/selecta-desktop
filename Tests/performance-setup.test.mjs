import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

const rows = new Map();
globalThis.localStorage = {
  getItem: (key) => rows.get(key) ?? null,
  setItem: (key, value) => rows.set(key, value),
};
const { nextStep, setupSteps } = await import("../src/performance-steps.ts");
const {
  answerPerformanceStream,
  askToGoLive,
  closePerformanceSetup,
  installPerformanceSource,
  performancePrompt,
  performanceSetup,
  showPerformanceSetup,
  startPerformanceStream,
} = await import("../src/performance-stream.ts");

const click = { type: "click", isTrusted: true };
const look = (facts) =>
  setupSteps(facts).map(({ value, done }) => (done ? "+" : "-") + value);

test("nothing set up: visuals first, then the stream, then OBS and Spout", () => {
  const steps = setupSteps({});
  assert.deepEqual(
    steps.map((s) => s.id),
    ["visuals", "stream", "outputs"],
  );
  assert.deepEqual(look({}), ["-Not set up", "-Not set up", "-Not set up"]);
  assert.equal(nextStep(steps), "visuals");
});

test("what is there already shows as done and is not next", () => {
  assert.deepEqual(look({ obs: "Connected" }).at(-1), "-Connected");
  assert.deepEqual(look({ obs: "Connected", inObs: true }).at(-1), "+In OBS");
  assert.deepEqual(
    look({ inObs: true, spout: true }).at(-1),
    "+In OBS · Spout on",
  );
  const saved = { scene: "Opening", stream: "VRCDN" };
  assert.deepEqual(look(saved), ["+Opening", "+VRCDN", "-Not set up"]);
  assert.equal(nextStep(setupSteps(saved)), "outputs");
  assert.equal(look({ ...saved, live: true })[1], "+VRCDN · Live");
  assert.equal(nextStep(setupSteps({ ...saved, spout: true })), undefined);
});

test("a browser has no OBS or Spout step", () => {
  assert.deepEqual(look({ browser: true }), ["-Not set up", "-Not set up"]);
});

let starts, choice, air, remove;
const profile = (always) => ({
  name: "VRCDN",
  venue: "simple",
  always,
  start: async (remember) => void starts.push(remember),
});
beforeEach(() => {
  remove?.();
  closePerformanceSetup();
  rows.clear();
  starts = [];
  air = false;
  choice = undefined;
  remove = installPerformanceSource(
    async () => choice,
    () => air,
  );
});
const shown = () => [performanceSetup(), !!performancePrompt()];
const perform = (event = click) => startPerformanceStream(event, false, true);

test("the first switch shows the setup, once", async () => {
  await perform();
  assert.deepEqual(shown(), [true, false]);
  closePerformanceSetup();
  await perform();
  assert.deepEqual(shown(), [false, false]);
});

test("the setup comes instead of the go-live question, never with it", async () => {
  choice = profile(false);
  await perform();
  assert.deepEqual(shown(), [true, false]);
  await askToGoLive();
  assert.deepEqual(shown(), [false, true]);
  assert.deepEqual(starts, []);
  showPerformanceSetup();
  assert.deepEqual(shown(), [true, false]);
  closePerformanceSetup();
  assert.deepEqual(shown(), [false, false]);
  await perform();
  assert.deepEqual(shown(), [false, true]);
});

test("only the question's own button starts a stream", async () => {
  choice = profile(true);
  showPerformanceSetup();
  await askToGoLive();
  assert.deepEqual(shown(), [false, true]);
  assert.deepEqual(starts, []);
  await answerPerformanceStream({ ...click, isTrusted: false }, true, false);
  assert.deepEqual(starts, []);
  await answerPerformanceStream(click, true, false);
  // An automatic profile stays automatic.
  assert.deepEqual(starts, [true]);
});

test("nothing covers a set that is live or goes live by itself", async () => {
  choice = profile(true);
  await perform();
  assert.deepEqual([shown(), starts], [[false, false], [true]]);
  air = true;
  await perform();
  assert.deepEqual(shown(), [false, false]);
});

test("a switch nobody clicked, or without Visuals, shows nothing", async () => {
  await perform({ ...click, isTrusted: false });
  await perform(null);
  await startPerformanceStream(click, true, true);
  assert.deepEqual(shown(), [false, false]);
  remove();
  await perform();
  assert.deepEqual(shown(), [false, false]);
});
