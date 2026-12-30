import test from "node:test";
import assert from "node:assert/strict";
import { linkedCues, projectCues } from "../src/linked-cues.ts";

test("a manual downbeat offers a fresh alignment after an earlier grid choice", () => {
  const timing = {
    first: 6000,
    bpm: 120,
    pins: {
      one: [{ original: 6000, beat: 0 }, null],
      two: [
        { original: 30000, beat: 1 },
        { original: 126000, beat: 5 },
      ],
    },
  };
  const prior = linkedCues(song, marks, "suggested");
  const edited = { ...prior.marks, grid: 108000 };
  const aligned = linkedCues(
    prior.song,
    edited,
    projectCues(timing, edited, 140000),
  );
  assert.equal(aligned.count, 2);
  assert.equal(aligned.halfBeat, 2);
  assert.equal(aligned.marks.cue, 12000);
  assert.equal(aligned.song.source.cues[1].at, 36000);
  assert.equal(aligned.song.source.cues[1].end, 132000);
  assert.equal(aligned.song.source.cues[2].at, 17000);
  assert.equal(projectCues(timing, { ...marks, bpm: 60 }, 140000), undefined);
  assert.equal(projectCues(timing, { ...marks, bpm: 240 }, 140000), undefined);
  assert.deepEqual(projectCues(timing, edited, 131999).two, [30000, 126000]);
  // With a negative tie the first projected cue would be before the file.
  assert.deepEqual(projectCues(timing, { ...marks, grid: 18000 }, 140000).one, [
    6000,
    null,
  ]);
});

const song = {
  source: {
    cues: [
      { key: "one", at: 6000, slot: 0 },
      { key: "two", at: 30000, end: 126000, slot: 1 },
      { key: "free", at: 17000, slot: 2 },
    ],
  },
  linked_cues: {
    original: { one: [6000, null], two: [30000, 126000] },
    current: { one: [0, null], two: [24000, 120000] },
    suggested: { one: [0, null], two: [24000, 120000] },
  },
};
const marks = { bpm: 120, grid: 0, cue: 6000, drop: 0 };
test("a linked grid preview moves its start cue and loop without losing original positions", () => {
  const preview = linkedCues(song, marks, "suggested");
  assert.equal(preview.count, 2);
  assert.equal(preview.marks.cue, 0);
  assert.equal(preview.song.source.cues[1].end, 120000);
  assert.equal(preview.song.source.cues[2].at, 17000);
  assert.equal(song.source.cues[1].end, 126000);
  assert.equal(linkedCues(preview.song, preview.marks, "current"), undefined);
  const back = linkedCues(preview.song, preview.marks, "original");
  assert.equal(back.marks.cue, marks.cue);
  assert.equal(back.song.source.cues[1].end, 126000);
});
test("a local override, hidden cue, or remote deck is never an alignment candidate", () => {
  const mine = {
    manual: true,
    pinned: ["cue"],
    cues: [{ key: "mine", slot: 0, at: 3000 }],
    hidden: ["two"],
  };
  assert.equal(linkedCues({ ...song, mine }, marks, "current"), undefined);
  assert.equal(
    linkedCues({ ...song, roomGrid: "rekordbox" }, marks, "suggested"),
    undefined,
  );
  const preview = linkedCues(
    { ...song, mine: { ...mine, cues: [] } },
    marks,
    "current",
  );
  assert.equal(preview.count, 1);
  assert.equal(preview.marks.cue, 6000);
});
