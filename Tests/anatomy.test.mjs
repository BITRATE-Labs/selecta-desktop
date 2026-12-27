import test from "node:test";
import assert from "node:assert/strict";
import { anatomy, phraseStart, sectionAt, sections } from "../src/anatomy.ts";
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

const where = (rows, at, length = 576) => {
  const s = sectionAt(sections(rows, length * beat, beat), at * beat);
  return (
    s && [s.name, s.start / beat, s.end / beat, s.phrase + "/" + s.of].join(" ")
  );
};
test("every position knows its section and phrase, also without build and outro markers", () => {
  const rows = [
    point("phrase", 0),
    point("phrase", 64),
    point("hype", 128),
    point("drop", 160),
    point("phrase", 224),
    point("hype", 288),
    point("drop", 320),
    point("phrase", 384),
    point("break", 416),
    point("phrase", 480),
  ];
  assert.equal(where(rows, 10), "Intro 0 64 1/1");
  assert.equal(where(rows, 130), "Build 64 160 2/2");
  assert.equal(where(rows, 160), "Drop 160 416 1/5");
  assert.equal(where(rows, 300), "Drop 160 416 3/5");
  assert.equal(where(rows, 500), "Outro 416 576 2/3");
  assert.equal(where(rows, 576), undefined);
  assert.equal(where([], 10), undefined);
});
test("a break before another drop stays a break, and one the DJ named keeps its name", () => {
  const rows = [
    point("drop", 0),
    point("break", 128),
    point("phrase", 192),
    point("drop", 256),
    { ...point("break", 384), origin: "manual" },
  ];
  assert.equal(where(rows, 130), "Break 128 192 1/1");
  assert.equal(where(rows, 200), "Build 192 256 1/1");
  assert.equal(where(rows, 400), "Break 384 576 1/3");
});
const lines = (rows, length) =>
  sections(rows, length * beat, beat)
    .find((s) => s.name === "Drop")
    .lines.map((l) => (l.half ? "½" : "") + l.at / beat);
test("missing lines are filled from the last marker and never across the end of a section", () => {
  const drop = point("drop", 0);
  assert.deepEqual(
    lines([drop, point("break", 160)], 400),
    ["0", "64", "128"].map(String),
  );
  assert.deepEqual(lines([drop, point("phrase", 32)], 200), [
    "0",
    "32",
    "96",
    "160",
  ]);
  assert.deepEqual(
    lines([drop, point("phrase", 32), point("phrase", 64)], 192),
    ["0", "½32", "64", "½96", "128", "½160"],
  );
  assert.deepEqual(
    lines(
      [drop, point("hype", 32), point("drop", 64), point("phrase", 128)],
      192,
    ),
    ["0", "½32", "64", "128"],
  );
});
test("a guessed line gives way to a real one shortly after it", () => {
  const drop = point("drop", 0);
  const guess = { ...point("phrase", 64), origin: "estimated" };
  assert.deepEqual(lines([drop, guess, point("break", 80)], 400), ["0"]);
  assert.deepEqual(lines([drop, guess, point("drop", 80)], 120), ["0", "80"]);
  assert.deepEqual(lines([drop, point("phrase", 80)], 120), ["0", "80"]);
  // The file's own end is not a new section.
  assert.deepEqual(lines([drop, guess], 80), ["0", "64"]);
});
