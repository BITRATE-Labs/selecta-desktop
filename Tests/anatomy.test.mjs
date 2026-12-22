import test from "node:test";
import assert from "node:assert/strict";
import { anatomy, phraseStart } from "../src/anatomy.ts";
import { saveEdits } from "../src/anatomy-edits.ts";

const hz = 48000;
const beat = 24000;
const deck = {
  id: "rush",
  length: 384 * beat,
  marks: { bpm: 120, grid: 0, cue: 13 * beat, drop: 0 },
};
const point = (kind, n) => ({ kind, at: n * beat });
const read = (...suggestions) => anatomy({ suggestions }, deck, hz);
const positions = (rows) => rows.map((p) => p.at / beat);

test("ordinary phrases run across the track without inventing a drop", () => {
  const rows = read();
  assert.deepEqual(positions(rows), [0, 64, 128, 192, 256, 320]);
  assert.ok(rows.every((p) => p.inferred && p.kind === "phrase"));
  assert.deepEqual(anatomy(undefined, { ...deck, has_grid: false }, hz), []);
  assert.deepEqual(anatomy(undefined, deck, 0), []);
});

test("a 32-beat hype section belongs to the preceding full phrase", () => {
  for (const rows of [
    read(point("change", 64), point("change", 128), point("drop", 160)),
    read(point("drop", 160)),
  ]) {
    assert.deepEqual(positions(rows), [0, 64, 128, 160, 224, 288, 352]);
    assert.equal(rows[2].kind, "hype");
    assert.equal(phraseStart(rows, 160 * beat, 1, beat), 64 * beat);
    assert.equal(phraseStart(rows, 160 * beat, 2, beat), 0);
    assert.equal(phraseStart(rows, 160 * beat, 3, beat), undefined);
  }
});

test("the phrase start stays put when the bass comes in 6.5 beats late", () => {
  const rows = read({ ...point("drop", 64), bass_at: 70.5 * beat });
  assert.equal(rows[1].bass, 70.5 * beat);
  assert.equal(phraseStart(rows, 64 * beat, 1, beat), 0);
  assert.deepEqual(positions(rows).slice(0, 3), [0, 64, 128]);
});

test("observed changes replace nearby predictions and reset following phrases", () => {
  const rows = read(point("drop", 128), point("change", 188));
  assert.deepEqual(positions(rows), [0, 64, 128, 188, 252, 316, 380]);
  assert.equal(rows[3].inferred, false);
});

test("frame rounding on a fractional beat grid preserves beat zero and the one-bar tolerance", () => {
  for (const bpm of [174, 175, 176]) {
    const frames = (hz * 60) / bpm;
    const at = (n) => Math.round(frames * n);
    const marks = { bpm, grid: at(64), drop: at(128) };
    const rows = anatomy(
      { suggestions: [{ kind: "change", at: at(196) }] },
      { ...deck, marks, length: at(300) },
      hz,
    );
    assert.deepEqual(
      rows.map((p) => Math.round(p.at / frames)),
      [0, 64, 128, 196, 260],
    );
  }
});

test("deck drop and intentional cue names survive while ordinary cues do not change phrasing", () => {
  const rows = anatomy(
    {
      mine: {
        hidden: ["gone"],
        cues: [
          { at: beat * 10, name: "Don't drop here" },
          { at: beat * 64, name: "Drop" },
          { at: beat * 72, name: "Bass" },
        ],
      },
      source: { cues: [{ at: beat * 20, key: "gone", name: "Drop" }] },
    },
    { ...deck, marks: { ...deck.marks, drop: beat * 256 } },
    hz,
  );
  assert.deepEqual(positions(rows.filter((p) => p.kind === "drop")), [64, 256]);
  assert.equal(rows[1].bass, beat * 72);
});

test("bar and phrase offsets apply before the first observed boundary", () => {
  const marks = { ...deck.marks, bar_offset: 2, phrase_offset: 1 };
  const rows = anatomy(undefined, { ...deck, marks }, hz);
  assert.deepEqual(positions(rows).slice(0, 2), [24, 88]);
});

test("a named drop just off the analysed beat refines one boundary and keeps its bass", () => {
  const rows = anatomy(
    {
      mine: { cues: [{ at: beat * 64.25, name: "Drop 1" }] },
      suggestions: [{ ...point("drop", 64), bass_at: beat * 72 }],
    },
    { ...deck, marks: { ...deck.marks, drop: beat * 64 } },
    hz,
  );
  assert.deepEqual(positions(rows.filter((p) => p.kind === "drop")), [64.25]);
  assert.equal(rows[1].bass, beat * 72);
});

test("manual edits win over suggestions and removed phrases stay removed", () => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  });
  const id = "corrections";
  assert.ok(
    saveEdits(id, [
      point("remove", 64),
      point("build", 128),
      point("drop", 192),
    ]),
  );
  const rows = anatomy(
    { id, suggestions: [point("drop", 128), point("drop", 64)] },
    { ...deck, id },
    hz,
  );
  assert.ok(!positions(rows).includes(64));
  assert.equal(rows.find((p) => p.at === beat * 128).kind, "build");
  assert.deepEqual(positions(rows.filter((p) => p.kind === "drop")), [192]);
});
