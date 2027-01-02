import test from "node:test";
import assert from "node:assert/strict";
import {
  defaults,
  mismatch,
  pickupHint,
  lockedTarget,
  liveLoadMode,
  canAutomate,
} from "../src/pickup-rules.ts";
test("pickup hints follow the movement of each kind of control", () => {
  for (const [key, more, less] of [
    ["h.pitch", "down", "up"],
    ["c.fader", "Raise", "Lower"],
    ["mix.cross", "right", "left"],
    ["mix.master", "Turn clockwise", "Turn counterclockwise"],
  ]) {
    assert.ok(pickupHint(key, "catch", 0.3, 0.5).includes(more));
    assert.ok(pickupHint(key, "catch", 0.8, 0.5).includes(less));
  }
  assert.match(pickupHint("a.fader", "zero", 0.4, 0), /zero first/);
  assert.match(pickupHint("a.pitch", "instant", 0.4, 0), /Instant/);
});
test("ignore jitter, held tempo and absent hardware", () => {
  assert.equal(mismatch(undefined, 0.9), undefined);
  assert.equal(mismatch({ value: 0.5 }, 0.503), undefined);
  assert.equal(mismatch({ value: 0.52 }, 0.5), 0.52);
  assert.equal(mismatch({ value: 0 }, 1, true), undefined);
  assert.equal(mismatch({ value: 1 }, 0), 1);
  assert.equal(mismatch({ value: 1, moving: true }, 0), undefined);
  assert.equal(mismatch({ value: 1, waiting: true, moving: false }, 0), 1);
});
test("manual keeps mouse edits, hardware locks mapped targets, unplug restores software", () => {
  for (const mode of ["assist", "manual", "hardware"]) {
    assert.ok(canAutomate({ ...defaults, policy: mode }, [], "a.fader"));
    assert.equal(
      canAutomate({ ...defaults, policy: mode }, ["a.fader"], "a.fader"),
      mode === "assist",
    );
    assert.equal(
      lockedTarget(mode, ["a.fader"], "a.fader"),
      mode === "hardware",
    );
    assert.equal(lockedTarget(mode, ["a.fader"], "b.fader"), false);
  }
});
test("live load respects individual policy, muted starts and disconnects", () => {
  const live = { ...defaults, live: true };
  const p = {
    ...live,
    mute: true,
    policy: "manual",
    custom: { "a.pitch": "assist" },
  };
  const mapped = ["a.fader", "a.pitch", "b.pitch"];
  assert.equal(liveLoadMode(p, mapped, 0), "paused");
  assert.equal(liveLoadMode({ ...p, mute: false }, mapped, 0), "current");
  assert.equal(liveLoadMode({ ...p, mute: false }, mapped, 1), "paused");
  assert.equal(liveLoadMode(p, [], 0), "muted");
  assert.equal(liveLoadMode({ ...p, live: false }, [], 0), "paused");
  assert.equal(liveLoadMode(live, mapped, 0), "current");
  assert.equal(liveLoadMode(defaults, [], 0), "paused");
});
