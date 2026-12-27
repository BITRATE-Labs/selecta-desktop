import test from "node:test";
import assert from "node:assert/strict";
import { search, sections, settings } from "../src/settings-registry.ts";

const keys = (rows) => rows.map((x) => x.key);

test("Every setting has one stable key and a known section", () => {
  assert.equal(new Set(keys(settings)).size, settings.length);
  const names = sections.map(([key]) => key);
  assert.equal(names.length, 9);
  for (const x of settings) {
    // Agent keys keep the agent API's spelling; new keys are domain.name.
    assert.match(x.key, /^[a-z_]+(\.[A-Za-z]+)?$/, x.key);
    assert.ok(names.includes(x.section) && x.section !== "advanced", x.key);
    assert.ok(x.label.trim(), x.key);
  }
});

test("Search matches the start of words in label, words or section", () => {
  assert.ok(keys(search("font", settings)).includes("display.textSize"));
  assert.ok(keys(search("tempo range", settings)).includes("analysis_bpm"));
  assert.ok(keys(search("wav", settings)).includes("record.format"));
  assert.deepEqual(keys(search("obs", settings)), ["obs.output"]);
  assert.ok(keys(search("eject", settings)).includes("live_eject"));
  assert.ok(keys(search("Decks smart", settings)).includes("smart_load"));
  assert.deepEqual(search("", settings), []);
  assert.deepEqual(search("   ", settings), []);
  assert.deepEqual(search("zzz", settings), []);
});
