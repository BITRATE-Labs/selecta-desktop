import test from "node:test";
import assert from "node:assert/strict";
import { labAvailable, labFeatures } from "../src/lab-options.ts";
import { rules } from "../src/settings-registry.ts";
import { defaultValue, firstReading } from "../src/settings-values.ts";

test("Labs are device-local opt-ins and unsupported capabilities stay off", () => {
  const db = new Map();
  const storage = { getItem: (key) => db.get(key) ?? null };
  for (const feature of Object.keys(labFeatures)) {
    const key = "labs." + feature;
    assert.equal(defaultValue(key), false);
    db.set("selecta." + key, "true");
    assert.equal(firstReading(storage).first[key], true);
  }
  assert.equal(labAvailable("dropPreview", false), false);
  assert.equal(labAvailable("discover", false), true);
  assert.equal(labFeatures.deckPresentation.tier, "Candidate");
  db.set("selecta.labs.discover", "broken");
  assert.equal(
    Object.hasOwn(firstReading(storage).first, "labs.discover"),
    false,
  );
});

test("testing builds preserve overrides and keep the controller's Back gesture by default", () => {
  assert.equal(defaultValue("labs.controllerBack", true, true), false);
  assert.equal(labAvailable("controllerBack", false), false);
  for (const feature of Object.keys(labFeatures)) {
    const key = "labs." + feature;
    const storage = {
      getItem: (k) => (k === "selecta." + key ? "false" : null),
    };
    assert.equal(defaultValue(key, true, true), rules[key].testing === true);
    if (feature === "discover")
      assert.equal(defaultValue(key, true, true), true);
    assert.equal(defaultValue(key, false, true), false);
    assert.equal(firstReading(storage, true, true).first[key], false);
  }
});
