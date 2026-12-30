import test from "node:test";
import assert from "node:assert/strict";
import { labAvailable, labFeatures } from "../src/lab-options.ts";
import { rules, settings } from "../src/settings-registry.ts";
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
  assert.deepEqual(Object.keys(labFeatures), ["deckPresentation"]);
  assert.equal(labAvailable("deckPresentation", false), true);
  assert.equal(labFeatures.deckPresentation.tier, "Candidate");
  db.set("selecta.labs.discover", "broken");
  assert.equal(
    Object.hasOwn(firstReading(storage).first, "labs.discover"),
    false,
  );
});

test("controller browsing and enrichment keep saved choices on web and desktop", () => {
  for (const [key, page] of [
    ["labs.controllerBack", "controller"],
    ["labs.enrichment", "library"],
  ]) {
    const row = settings.filter((x) => x.key === key);
    assert.equal(row.length, 1);
    assert.equal(row[0].section, page);
    assert.ok(!row[0].desktop && !row[0].advanced);
    for (const desktop of [true, false]) {
      assert.equal(defaultValue(key, desktop), key === "labs.enrichment");
      const optedOut = {
        getItem: (k) => (k === "selecta." + key ? "false" : null),
      };
      assert.equal(firstReading(optedOut, desktop).first[key], false);
      const storage = {
        getItem: (k) => (k === "selecta." + key ? "true" : null),
      };
      assert.equal(firstReading(storage, desktop).first[key], true);
    }
  }
  for (const key of ["labs.discover", "labs.dropPreview", "view.readAhead"])
    assert.ok(!(key in rules));
});
test("testing builds preserve overrides and keep the controller's Back gesture by default", () => {
  assert.equal(defaultValue("labs.controllerBack", true, true), false);
  for (const feature of Object.keys(labFeatures)) {
    const key = "labs." + feature;
    const storage = {
      getItem: (k) => (k === "selecta." + key ? "false" : null),
    };
    assert.equal(defaultValue(key, true, true), rules[key].testing === true);
    assert.equal(defaultValue(key, false, true), false);
    assert.equal(firstReading(storage, true, true).first[key], false);
  }
});
