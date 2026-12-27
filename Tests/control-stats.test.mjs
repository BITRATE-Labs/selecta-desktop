import test from "node:test";
import assert from "node:assert/strict";
import {
  transportDefault,
  transportValid,
  nearMiss,
} from "../src/control-stats.ts";

test("Smart Snap starts above Play and saved transport styles remain valid", () => {
  assert.equal(transportDefault(), "snap");
  for (const p of ["minimal", "traditional", "wide", "snap"])
    assert.ok(transportValid(p));
  assert.ok(!transportValid("toString"));
});
test("near misses need a quick correction just outside the hit box", () => {
  const box = { left: 20, top: 20, right: 80, bottom: 60 };
  assert.ok(nearMiss({ x: 17, y: 45, at: 0 }, box, 300));
  assert.ok(!nearMiss({ x: 17, y: 45, at: 0 }, box, 1500));
  assert.ok(!nearMiss({ x: 55, y: 45, at: 0 }, box, 200));
  assert.ok(!nearMiss({ x: 10, y: 45, at: 0 }, box, 200));
});
