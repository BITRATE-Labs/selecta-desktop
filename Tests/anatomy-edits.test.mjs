import test from "node:test";
import assert from "node:assert/strict";
import {
  editsFor,
  saveEdits,
  subscribeEdits,
  revise,
  phraseLabels,
} from "../src/anatomy-edits.ts";

test("edits stay isolated, notify the mounted waveform and survive reload", async () => {
  const store = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (k, v) => store.set(k, v),
      removeItem: (k) => store.delete(k),
    },
  });
  const a = [{ kind: "drop", at: 301, bass: 712 }];
  let count = 0;
  const stop = subscribeEdits(() => count++);
  assert.equal(saveEdits("song-a", a), true);
  assert.deepEqual(editsFor("song-a"), a);
  assert.deepEqual(editsFor("song-b"), []);
  const reload = await import("../src/anatomy-edits.ts?reload");
  assert.deepEqual(reload.editsFor("song-a"), a);
  assert.equal(saveEdits("song-a", []), true);
  assert.deepEqual(editsFor("song-a"), []);
  assert.equal(count, 2);
  assert.equal(store.size, 0);
  stop();
  delete globalThis.localStorage;
});
test("storage unavailable leaves old data intact", () => {
  assert.deepEqual(editsFor("missing"), []);
  assert.equal(saveEdits("missing", [{ kind: "phrase", at: 3 }]), false);
  assert.deepEqual(editsFor("missing"), []);
});
test("relabel and remove replace earlier edits within one beat", () => {
  const a = [
    { kind: "phrase", at: 0 },
    { kind: "drop", at: 100 },
  ];
  const b = revise(a, { kind: "remove", at: 104 }, 8);
  assert.deepEqual(b, [a[0], { kind: "remove", at: 104 }]);
  assert.deepEqual(revise(b, { kind: "break", at: 100 }, 8), [
    a[0],
    { kind: "break", at: 100 },
  ]);
  assert.equal(a[1].kind, "drop");
});
test("all phrases count, with their own drop numbers", () => {
  const rows = [
    "intro",
    "build",
    "hype",
    "drop",
    "phrase",
    "break",
    "drop",
  ].map((kind, at) => ({ kind, at }));
  assert.deepEqual(
    phraseLabels(rows).map((p) => p.label),
    ["P1", "P2", "P3", "P4 · D1", "P5", "P6", "P7 · D2"],
  );
});
