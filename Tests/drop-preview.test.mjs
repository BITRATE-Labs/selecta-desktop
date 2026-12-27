import test from "node:test";
import assert from "node:assert/strict";
import {
  previewMatch,
  savedPreviews,
  previewTrack,
  previewIntent,
  initialPoint,
  shiftPoint,
} from "../src/drop-preview-plan.ts";
const hz = 48000;
const d = (pos, bpm = 120) => ({
  id: "ref",
  rev: 7,
  length: (512 * hz * 60) / bpm,
  pos: (pos * hz * 60) / bpm,
  playing: true,
  marks: { bpm, grid: 0, cue: 0, drop: (64 * hz * 60) / bpm },
  range: 6,
  loop_in: 0,
  loop_out: 0,
});
const choice = {
  side: 1,
  candidateId: "song",
  id: "ref",
  rev: 7,
  at: 64 * 24000,
  targetAt: 96 * 23040,
};
const candidate = { ...d(0, 125), id: "song", playing: false };
const match = (ref, target = candidate) =>
  previewMatch(choice, ref, target, 120, hz, {
    id: ref.id,
    phrases: [{ at: 128 * 24000, kind: "phrase", origin: "estimated" }],
  });

test("a pinned audition keeps the chosen pair across tempo differences", () => {
  const pair = match(d(32));
  assert.equal(pair.at, choice.at);
  assert.equal(pair.side, 1);
  assert.equal(pair.targetAt, choice.targetAt);
  assert.equal(pair.destination, 64 * 23040);
});
test("an expired preview uses the next available phrase without moving the selected candidate point", () => {
  const pair = match(d(65));
  assert.equal(pair.at, 128 * 24000);
  assert.equal(pair.targetAt, choice.targetAt);
  assert.equal(pair.advanced, true);
});
test("do not align against a stale reference, gridless track or active loop", () => {
  for (const changed of [
    { rev: 8 },
    { id: "other" },
    { playing: false },
    { has_grid: false },
    { loop_out: 1000 },
    { jog: { touch: true } },
  ])
    assert.equal(match({ ...d(32), ...changed }), undefined);
  assert.equal(match(d(32), { ...candidate, id: "other" }), undefined);
  assert.ok(match(d(32), { ...candidate, range: 2 }));
  assert.equal(match(d(32), { ...candidate, playing: true }), undefined);
  assert.equal(match(d(32), { ...candidate, has_grid: false }), undefined);
  assert.equal(match(d(500)), undefined);
});
test("selection is isolated to a single explicit load, never the original library row", () => {
  const song = { id: "song" };
  const copy = previewTrack(song, choice);
  assert.equal(previewIntent(song), undefined);
  assert.equal(previewIntent(copy), choice);
  assert.equal(previewIntent(copy), undefined);
});
test("prefer an upcoming drop or the next full phrase, with bounded manual jumps", () => {
  const rows = [
    { at: 0, kind: "intro" },
    { at: 64 * 24000, kind: "drop" },
    { at: 128 * 24000, kind: "phrase" },
    { at: 256 * 24000, kind: "drop" },
  ];
  assert.equal(initialPoint(rows, 0, 24000, 512 * 24000), 64 * 24000);
  assert.equal(initialPoint(rows, 66 * 24000, 24000, 512 * 24000), 128 * 24000);
  assert.equal(shiftPoint(63 * 24000, 1, rows), 64 * 24000);
  assert.equal(shiftPoint(64 * 24000, -1, rows), 0);
  assert.equal(shiftPoint(256 * 24000, 1, rows), undefined);
});
test("a second phrase marked hype is still the next phrase of the drop", () => {
  const phrases = [
    { at: 0, kind: "drop", origin: "detected" },
    { at: 128 * 24000, kind: "hype", origin: "detected" },
    { at: 192 * 24000, kind: "phrase", origin: "detected" },
  ];
  assert.equal(
    initialPoint(phrases, 70 * 24000, 24000, 512 * 24000),
    128 * 24000,
  );
  assert.equal(
    previewMatch(choice, d(70), candidate, 120, hz, { phrases }).at,
    128 * 24000,
  );
});
test("preview keeps a confirmed drop at zero and uses corrected reference positions", () => {
  const rows = [
    { at: 0, origin: "manual", kind: "drop" },
    { at: 106 * 24000, origin: "manual", kind: "drop" },
  ];
  assert.equal(initialPoint(rows, 0, 24000, 512 * 24000), 0);
  const advance = (phrases) =>
    previewMatch(choice, d(65), candidate, 120, hz, { phrases });
  assert.equal(advance(rows).at, 106 * 24000);
  assert.equal(advance([]), undefined);
});

test("saved previews pair tags by mark and skip ambiguous or out-of-range points", () => {
  const tags = new Map([
    [
      "ref",
      [
        { group: 1, at: 100, color: "purple" },
        { group: 2, at: 100, color: "pink" },
        { group: 3, at: 123 },
        { group: 3, at: 456 },
        { group: 4, at: 500 },
        { group: 5, at: 222 },
      ],
    ],
    [
      "song",
      [
        { group: 2, at: 400 },
        { group: 1, at: 350 },
        { group: 3, at: 321 },
        { group: 4, at: 200 },
        { group: 5, at: 600 },
      ],
    ],
  ]);
  assert.deepEqual(savedPreviews(tags, "ref", "song", 500, 600), [
    { at: 100, targetAt: 350, color: "purple" },
    { at: 100, targetAt: 400, color: "pink" },
  ]);
  assert.deepEqual(savedPreviews(tags, "ref", "ref", 500, 600), []);
});
