import assert from "node:assert/strict";
import test from "node:test";
import { mergeSettings, withPickup } from "../src/saved.ts";

const encode = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value));
const decode = (bytes: Uint8Array) =>
  JSON.parse(new TextDecoder().decode(bytes));
const base = {
  shown: "0.8.0",
  from: "0.8.0",
  done: ["first"],
  by: {},
  seen: {},
  touched: [],
  told: [{ id: "first", old: {} }],
};

test("another tab's settings, choices and visits survive a drag and a reset", () => {
  const before = encode({
    a: true,
    b: false,
    about: { ...base, by: { a: "app", b: "app" } },
  });
  const latest = encode({
    a: true,
    b: false,
    key: "F8",
    about: {
      ...base,
      seen: { voice: "0.8.1" },
      touched: ["updates"],
      shown: "0.8.1",
      by: { a: "app", b: "app", key: "app" },
      told: [{ id: "first", old: {}, changed: true }],
    },
  });
  const next = encode({
    b: false,
    zoom: 16,
    about: { ...base, seen: { layout: "0.8.1" }, touched: ["agent"] },
  });
  const merged = decode(mergeSettings(latest, before, next));
  assert.deepEqual(merged, {
    b: false,
    key: "F8",
    zoom: 16,
    about: {
      ...base,
      shown: "0.8.1",
      by: { key: "app" },
      touched: ["updates", "agent"],
      seen: { voice: "0.8.1", layout: "0.8.1" },
      told: [{ id: "first", old: {}, changed: true }],
    },
  });
});

test("a stale tab can change one key without restoring a reset in another", () => {
  const first = encode({ a: true, b: false, about: base });
  const latest = encode({ a: true, about: base });
  const next = encode({ a: false, b: false, about: base });
  assert.deepEqual(decode(mergeSettings(latest, first, next)), {
    a: false,
    about: base,
  });
  assert.equal(mergeSettings(undefined, undefined, next), next);
});

test("pickup imports on the first reading and a stale standalone key can never reappear", () => {
  const pickup = { mode: "catch", overrides: { "a.pitch": "instant" } };
  assert.deepEqual(decode(withPickup(undefined, pickup)), {
    "pickup.mode": "catch",
    "pickup.overrides": { "a.pitch": "instant" },
  });
  assert.deepEqual(
    decode(withPickup(encode({}), pickup)),
    decode(withPickup(undefined, pickup)),
  );
  const current = encode({ about: base });
  assert.equal(withPickup(current, pickup), current);
  const broken = new Uint8Array([0, 1, 2]);
  assert.equal(withPickup(broken, pickup), broken);
});

test("older partial history can still merge an independent choice", () => {
  const first = encode({ about: base });
  const latest = encode({ different: true, about: { shown: "0.8.1" } });
  const next = encode({ zoom: 40, about: base });
  const saved = decode(mergeSettings(latest, first, next));
  assert.equal(saved.different, true);
  assert.equal(saved.zoom, 40);
  assert.equal(saved.about.shown, "0.8.1");
  assert.deepEqual(saved.about.done, ["first"]);
});

test("reading notes in a second tab cannot undo a master choice", () => {
  const before = encode({ about: base });
  const output = { multiband: true, upward: true, lift_max: 1 };
  const done = [...base.done, "master-dynamics-v1"];
  const latest = encode({ output, about: { ...base, done } });
  // An older profile had no output entry. Both tabs restored the old
  // default when they opened. Only the first tab adopted the new sound.
  const next = encode({
    output: { multiband: false, upward: false, lift_max: 2 },
    about: { ...base, shown: "0.8.2" },
  });
  const saved = decode(mergeSettings(latest, before, next));
  assert.deepEqual(saved.output, output);
  assert.deepEqual(saved.about.done, done);
  assert.equal(saved.about.shown, "0.8.2");
});

test("the first master choice wins across tabs and later edits still save", () => {
  const output = { multiband: false, upward: false, headroom: 6 };
  const before = encode({ output, about: base });
  const about = { ...base, done: [...base.done, "master-dynamics-v1"] };
  const kept = encode({ output, about });
  const edited = { ...output, multiband: true, upward: true };
  const next = encode({ output: edited, about });
  assert.deepEqual(decode(mergeSettings(kept, before, next)).output, output);
  assert.deepEqual(decode(mergeSettings(kept, kept, next)).output, edited);
});
