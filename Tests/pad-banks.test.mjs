import test from "node:test";
import assert from "node:assert/strict";
import {
  extraBanks,
  moreBanks,
  moveBank,
  padNames,
  visibleBanks,
} from "../src/pad-banks.ts";
import { accepts, defaultValue } from "../src/settings-values.ts";

const key = "decks.padTabs";
const tabs = defaultValue(key);
test("extra pad grids are opt-in and follow pinned shortcuts other than the active bank", () => {
  for (const page of [
    "keyboard.stack",
    "keyboard.mix",
    "practice.mix",
    "controller.stack",
  ]) {
    assert.equal(defaultValue("view.widePads@" + page), false);
  }
  // Memory takes no place from the pads that were there before it.
  assert.deepEqual(extraBanks(tabs, "jump"), ["hot", "loop", "memory"]);
  assert.deepEqual(extraBanks(["memory", "hot", "jump"], "jump"), [
    "memory",
    "hot",
  ]);
  const custom = ["key", "fx", "loop", "sampler", "hot", "keyboard", "fx2"];
  assert.deepEqual(extraBanks(custom, "loop"), ["key", "hot"]);
  assert.deepEqual(extraBanks(custom, "jump"), ["key", "loop", "hot"]);
  assert.deepEqual(extraBanks(["hot", "sampler"], "hot"), []);
  assert.deepEqual(extraBanks([], "loop"), []);
});
test("a temporary pad mode keeps the pinned row and its menu intact", () => {
  assert.deepEqual(tabs, ["jump", "hot", "memory", "loop", "sampler"]);
  for (const k of Object.keys(padNames)) {
    const shown = visibleBanks(tabs, k);
    assert.deepEqual(shown.slice(0, 5), tabs);
    assert.equal(shown.filter((x) => x === k).length, 1);
    assert.equal(shown.length, tabs.includes(k) ? 5 : 6);
  }
  assert.deepEqual(moreBanks(tabs), ["fx", "fx2", "keyboard", "key"]);
  // Tabs chosen before Memory existed stay, and it waits in the menu.
  const before = ["jump", "hot", "loop", "sampler"];
  assert.equal(accepts(key, before), true);
  assert.equal(moreBanks(before)[0], "memory");
  assert.deepEqual(visibleBanks([], "hot"), ["hot"]);
  assert.deepEqual(moreBanks(Object.keys(padNames)), []);
});
test("the saved order can include any unique subset of modes", () => {
  assert.deepEqual(moveBank(tabs, 2, 1), [
    "jump",
    "memory",
    "hot",
    "loop",
    "sampler",
  ]);
  assert.deepEqual(moveBank(tabs, 0, -1), tabs);
  assert.deepEqual(moveBank(tabs, 5, 1), tabs);
  for (const v of [tabs, [], ["fx2"], Object.keys(padNames)])
    assert.equal(accepts(key, v), true);
  for (const v of [
    null,
    {},
    false,
    ["hot", "hot"],
    ["unknown"],
    ["__proto__"],
    [{}],
    [null],
    "jump",
  ])
    assert.equal(accepts(key, v), false);
});
