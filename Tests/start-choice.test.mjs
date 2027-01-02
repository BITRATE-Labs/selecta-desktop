import test from "node:test";
import assert from "node:assert/strict";
import { changeChoices, getChoices } from "../src/control-choices.ts";
import { openSettings, settingsSaved } from "../src/settings-store.ts";
import { fakeSettings } from "./fake-settings.mjs";
import { startChoice, chooseMode } from "../src/start-choice.ts";

test("new profiles load paused at the cue, with Live load one phrase early", () => {
  assert.deepEqual(startChoice(), { mode: "classic", start: "cue" });
  assert.equal(getChoices().firstAtZero, false);
  assert.equal(getChoices().leadIn, false);
  chooseMode("auto");
  assert.deepEqual(startChoice(), { mode: "auto", start: "one" });
});

test("Live load toggles preserve both the paused workflow and the start point", () => {
  chooseMode("assisted");
  changeChoices({ start: "two" });
  assert.deepEqual(startChoice(), { mode: "assisted", start: "two" });
  changeChoices({ live: true });
  assert.deepEqual(startChoice(), { mode: "auto", start: "two" });
  changeChoices({ live: false });
  assert.deepEqual(startChoice(), { mode: "assisted", start: "two" });
  chooseMode("classic");
  assert.deepEqual(startChoice(), { mode: "classic", start: "cue" });
  chooseMode("auto");
  assert.equal(getChoices().live, true);
  assert.deepEqual(startChoice(), { mode: "auto", start: "two" });
  changeChoices({ live: false });
  assert.deepEqual(startChoice(), { mode: "classic", start: "cue" });
});

test("legacy off stays paused even if the controller profile is corrupt", async () => {
  const store = new Map([["selecta-live-load", "0"]]);
  const key = "selecta-control-choices-v1";
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
    },
  });
  try {
    const reload = async (n) => {
      await settingsSaved();
      if (n < 4) store.delete("test.settings");
      await openSettings(async (op) => fakeSettings(op));
      return { getChoices, changeChoices };
    };
    const old = await reload(1);
    assert.equal(old.getChoices().live, false);
    assert.equal(old.getChoices().assisted, false);
    store.set(key, "{");
    const broken = await reload(2);
    assert.equal(broken.getChoices().live, false);
    store.set(key, JSON.stringify({ assisted: "false", start: "bad" }));
    const malformed = await reload(3);
    assert.equal(malformed.getChoices().assisted, false);
    assert.equal(malformed.getChoices().start, "one");
    malformed.changeChoices({ assisted: true, start: "memory", leadIn: true });
    const restored = await reload(4);
    assert.equal(restored.getChoices().live, false);
    assert.equal(restored.getChoices().assisted, true);
    assert.equal(restored.getChoices().start, "memory");
    assert.equal(restored.getChoices().leadIn, true);
    assert.equal(
      store.get(key),
      JSON.stringify({ assisted: "false", start: "bad" }),
    );
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  }
});
