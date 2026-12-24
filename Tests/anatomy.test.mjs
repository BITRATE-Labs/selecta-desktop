import test from "node:test";
import assert from "node:assert/strict";
import { anatomy, phraseStart } from "../src/anatomy.ts";
const hz = 48000,
  beat = 24000;
const deck = {
  length: 384 * beat,
  marks: { bpm: 120, grid: 0, drop: 128 * beat },
};
const point = (kind, n) => ({ kind, at: n * beat, origin: "detected" });
// Detection and gap filling are covered by engine/src/phrases.rs. These
// consumers must never invent new markers on top of a resolved snapshot.
test("an empty shared map never picks up the local grid or saved drop", () => {
  assert.deepEqual(
    anatomy(
      { phrases: [], mine: { cues: [{ name: "Drop", at: beat }] } },
      deck,
      hz,
    ),
    [],
  );
  assert.deepEqual(anatomy(undefined, deck, hz), []);
});
test("a 32-beat hype section belongs to the preceding full phrase", () => {
  const rows = [
    point("intro", 0),
    point("phrase", 64),
    point("hype", 128),
    point("drop", 160),
  ];
  assert.equal(phraseStart(rows, 160 * beat, 1, beat), 64 * beat);
  assert.equal(phraseStart(rows, 160 * beat, 2, beat), 0);
  assert.equal(phraseStart(rows, 160 * beat, 3, beat), undefined);
});
test("the phrase start stays put when the bass comes in 6.5 beats late", () => {
  const phrases = [
    point("intro", 0),
    { ...point("drop", 64), bass_at: 70.5 * beat },
  ];
  const rows = anatomy({ phrases }, deck, hz);
  assert.equal(rows, phrases);
  assert.equal(rows[1].bass_at, 70.5 * beat);
  assert.equal(phraseStart(rows, 64 * beat, 1, beat), 0);
});
