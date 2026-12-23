import test from "node:test";
import assert from "node:assert/strict";
import {
  transportDefault,
  transportValid,
  targetName,
  countPress,
  readCounts,
  density,
  gridCell,
  nearMiss,
} from "../src/control-stats.ts";

test("keyboard favors Play, traditional presets keep rings, invalid styles rejected", () => {
  assert.equal(transportDefault("keyboard"), "wide");
  for (const p of ["practice", "controller", "review"])
    assert.equal(transportDefault(p), "traditional");
  for (const p of ["minimal", "traditional", "wide", "snap"])
    assert.ok(transportValid(p));
  assert.ok(!transportValid("toString"));
});
test("counts controls across decks without storing titles, names or track IDs", () => {
  assert.equal(targetName("a.play", "play0"), "Play / Pause");
  assert.equal(targetName("d.play", "play3"), "Play / Pause");
  assert.equal(targetName("b.hold"), "Hold Cue");
  assert.equal(targetName("a.cue"), "Headphone cue");
  assert.equal(targetName(undefined, "unknown-track-name"), undefined);
  assert.equal(targetName(undefined, "room"), "Room");
});
test("area-normalized presses, near misses and repeats use the actual hit box", () => {
  const row = countPress(undefined, 1000, false, false);
  const next = countPress(row, 3000, true, true);
  assert.equal(next.count, 2);
  assert.equal(density(next), 1);
  assert.equal(next.misses, 1);
  assert.equal(next.repeats, 1);
  assert.equal(row.count, 1);
});
test("bad local data does not enter the report", () => {
  assert.deepEqual(readCounts("broken"), {});
  assert.deepEqual(readCounts('{"__proto__":{},"unknown":null}'), {});
  const ok = {
    "keyboard.stack.wide|Play / Pause": countPress(
      undefined,
      100,
      false,
      false,
    ),
  };
  assert.deepEqual(readCounts(JSON.stringify(ok)), ok);
});

test("heat cells scale with viewport and clamp the boundary", () => {
  assert.equal(gridCell(500, 300, 1000, 600), gridCell(1000, 600, 2000, 1200));
  assert.equal(gridCell(1000, 600, 1000, 600), 80 * 48 - 1);
});
test("near misses need a quick correction just outside the hit box", () => {
  const box = { left: 20, top: 20, right: 80, bottom: 60 };
  assert.ok(nearMiss({ x: 17, y: 45, at: 0 }, box, 300));
  assert.ok(!nearMiss({ x: 17, y: 45, at: 0 }, box, 1500));
  assert.ok(!nearMiss({ x: 55, y: 45, at: 0 }, box, 200));
  assert.ok(!nearMiss({ x: 10, y: 45, at: 0 }, box, 200));
});
