import test from "node:test";
import assert from "node:assert/strict";
import { labEnabled, labFeatures, labKey } from "../src/lab-options.ts";

test("Labs are device-local opt-ins and unsupported capabilities stay off", () => {
  const db = new Map();
  const storage = { getItem: (key) => db.get(key) ?? null };
  for (const feature of Object.keys(labFeatures)) {
    assert.equal(labEnabled(feature, true, storage), false);
    db.set(labKey(feature), "true");
    assert.equal(labEnabled(feature, true, storage), true);
  }
  assert.equal(labEnabled("dropPreview", false, storage), false);
  assert.equal(labEnabled("discover", false, storage), true);
  assert.equal(labFeatures.deckPresentation.tier, "Candidate");
  db.set(labKey("discover"), "broken");
  assert.equal(labEnabled("discover", true, storage), false);
  assert.equal(
    labEnabled("discover", true, {
      getItem() {
        throw Error();
      },
    }),
    false,
  );
});

test("desktop testing builds default experiments on and preserve overrides", () => {
  const storage = { getItem: () => null };
  for (const feature of Object.keys(labFeatures)) {
    assert.equal(
      labEnabled(feature, true, storage, true),
      labFeatures[feature].tier === "Experimental",
    );
    assert.equal(labEnabled(feature, false, storage, true), false);
    assert.equal(
      labEnabled(feature, true, { getItem: () => "false" }, true),
      false,
    );
  }
});
