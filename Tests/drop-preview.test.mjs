import test from "node:test";
import assert from "node:assert/strict";
import {
  previewMatch,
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
  previewMatch(choice, ref, target, 120, hz);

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
test("do not align against a stale reference, gridless track, active loop or out-of-range pitch", () => {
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
  assert.equal(match(d(32), { ...candidate, range: 2 }), undefined);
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
  assert.equal(initialPoint(rows, 0, 24000), 64 * 24000);
  assert.equal(initialPoint(rows, 66 * 24000, 24000), 128 * 24000);
  assert.equal(shiftPoint(63 * 24000, 1, rows), 64 * 24000);
  assert.equal(shiftPoint(64 * 24000, -1, rows), 0);
  assert.equal(shiftPoint(256 * 24000, 1, rows), undefined);
});
