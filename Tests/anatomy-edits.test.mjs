import test from "node:test";
import assert from "node:assert/strict";
import {
  reviseMarker,
  shiftMarkers,
  legacyPhrases,
  gridMarkerDraft,
} from "../src/anatomy-edits.ts";
const drop = { at: 1000, kind: "drop", origin: "detected", bass_at: 1650 };
test("moving twice remembers one original and preserves the 6.5 beat bass delay", () => {
  const first = shiftMarkers(
    { edits: [], primary: null, anchor: null },
    [drop],
    0,
    1200,
    4000,
    "one",
  );
  const second = shiftMarkers(
    first,
    [first.edits[0].replacement],
    0,
    1400,
    4000,
    "one",
  ).edits;
  assert.deepEqual(second, [
    {
      original: { at: 1000, kind: "drop" },
      replacement: { at: 1400, kind: "drop", origin: "manual", bass_at: 2050 },
    },
  ]);
  assert.deepEqual(reviseMarker(second, second[0].replacement, undefined), [
    { original: { at: 1000, kind: "drop" } },
  ]);
});
test("legacy removals and manual additions migrate independently without guessing pairs", () => {
  const edits = legacyPhrases(
    JSON.stringify([
      { at: 400, kind: "remove" },
      { at: 500, kind: "drop", bass: 1150 },
    ]),
    2000,
  );
  assert.deepEqual(edits, [
    { original: { at: 400 } },
    { replacement: { kind: "drop", at: 500, bass_at: 1150, origin: "manual" } },
  ]);
  assert.equal(legacyPhrases("broken", 2000), undefined);
  assert.equal(legacyPhrases('[{"at":-1,"kind":"drop"}]', 2000), undefined);
});
test("grid preview is reversible, carries bass with the drop and keeps the original anchor", () => {
  const edits = reviseMarker([], drop, drop);
  const draft = gridMarkerDraft(edits, 20, 100, 3000);
  assert.equal(draft.count, 1);
  assert.equal(draft.edits[0].replacement.at, 1020);
  assert.equal(draft.edits[0].replacement.bass_at, 1670);
  assert.equal(draft.edits[0].original.at, 1000);
  assert.equal(edits[0].replacement.at, 1000);
  assert.equal(gridMarkerDraft(edits, 100, 100, 3000).count, 0);
  assert.ok(gridMarkerDraft(edits, 20, 100, 1660).blocked);
});
test("a marker halfway between beats snaps earlier", () => {
  const draft = gridMarkerDraft(reviseMarker([], drop, drop), 50, 100, 3000);
  assert.equal(draft.edits[0].replacement.at, 950);
  assert.equal(draft.edits[0].replacement.bass_at, 1600);
});
test("never merge confirmed markers that snap to one beat", () => {
  const edits = [1010, 1030].map((at) => ({
    replacement: { at, kind: "phrase", origin: "manual" },
  }));
  assert.equal(gridMarkerDraft(edits, 0, 100, 4000).blocked, true);
});
