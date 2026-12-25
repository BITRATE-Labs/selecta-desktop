import assert from "node:assert/strict";
import { test } from "node:test";
import { streamLine, streamProblem } from "../src/stream-text.ts";
const s = (state, more = {}) => ({
  state,
  seconds: 2530,
  kbps: 3441,
  dropped: 0,
  ...more,
});
test("the live line gives time, bitrate and drops", () => {
  assert.equal(
    streamLine(s("live")),
    "Live 0:42:10 · 3.4 Mbit/s · 0 frames dropped",
  );
  assert.equal(
    streamLine(s("dropping", { seconds: 36005, kbps: null, dropped: 1 })),
    "Live 10:00:05 · 1 frame dropped",
  );
  assert.equal(
    streamLine(s("live", { kbps: 640 })),
    "Live 0:42:10 · 0.6 Mbit/s · 0 frames dropped",
  );
  assert.equal(streamLine(s("idle")), "Not streaming");
  assert.equal(
    streamLine(s("stopped", { kbps: null, dropped: 12 })),
    "Ended after 0:42:10 · 12 frames dropped",
  );
  assert.equal(streamLine(s("lost")), "");
});
test("only trouble gets a warning", () => {
  for (const state of ["idle", "live"])
    assert.equal(streamProblem(s(state)), undefined);
  assert.equal(streamProblem(null), undefined);
  for (const state of [
    "dropping",
    "stalled",
    "reconnecting",
    "stopped",
    "lost",
  ])
    assert.ok(streamProblem(s(state)).short);
  // Without a saved password nothing reconnects, so the warning must say so.
  assert.match(
    streamProblem(s("lost", { retrying: true })).help,
    /keeps trying/,
  );
  assert.match(streamProblem(s("lost")).short, /warnings off/);
});
