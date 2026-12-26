import test from "node:test";
import assert from "node:assert/strict";
import {
  cueSnapshot,
  gridHint,
  withRoomCues,
  roomCuesMatch,
} from "../src/room-cues.ts";

test("room decks use the supplier's effective pins and delayed drops without importing notes", () => {
  const song = {
    mine: {
      cues: [{ key: "private", name: "private name", at: 200, slot: 0 }],
      hidden: ["skip"],
    },
    source: {
      cues: [
        { key: "skip", at: 400 },
        { key: "old", at: 210, slot: 0 },
        { key: "keep", at: 600, end: 900 },
      ],
    },
    phrases: [{ kind: "drop", at: 1000, bass_at: 1200, origin: "manual" }],
  };
  const points = cueSnapshot(song);
  assert.deepEqual(points.saved, [
    [200, 0, null],
    [600, null, 900],
  ]);
  assert.equal(JSON.stringify(points).includes("private"), false);
  const local = {
    mine: { cues: [{ at: 40 }] },
    phrases: [{ kind: "intro", at: 0, origin: "manual" }],
  };
  const view = withRoomCues(local, JSON.parse(JSON.stringify(points)));
  assert.deepEqual(cueSnapshot(view), points);
  assert.equal(local.mine.cues[0].at, 40);
  assert.equal(local.phrases[0].kind, "intro");
  assert.deepEqual(
    withRoomCues(local, { saved: [], auto: [] }).source.cues,
    [],
  );
});
test("room timing identifies the supplier's grid even over an existing local copy", () => {
  const local = { meta: { SelectaGridSource: "selecta" } };
  const source = { meta: { SelectaGridSource: "provider" } };
  assert.match(gridHint(local, true), /Selecta/);
  assert.match(
    gridHint(withRoomCues(local, cueSnapshot(source)), true),
    /No timing shift/,
  );
  assert.match(gridHint(withRoomCues(local, cueSnapshot({})), true), /unknown/);
  assert.match(gridHint(source, false), /Tempo only/);
  assert.equal(
    cueSnapshot({ meta: { SelectaGridSource: "private filename" } })
      .grid_origin,
    undefined,
  );
});

test("room markers override local edits, including an empty or pending snapshot", () => {
  const local = {
    phrases: [{ at: 7, kind: "drop", origin: "manual" }],
    mine: { private: "note" },
  };
  const phrases = [
    { at: 0, kind: "drop", origin: "manual", bass_at: 120 },
    { at: 1, kind: "build", origin: "manual" },
    { at: 3, kind: "hype", origin: "imported" },
    { at: 5, kind: "outro", origin: "detected" },
    { at: 9, kind: "phrase", origin: "estimated" },
  ];
  const points = cueSnapshot({ phrases });
  assert.deepEqual(points.phrases, phrases);
  assert.deepEqual(points.auto, []);
  assert.deepEqual(withRoomCues(local, points).phrases, phrases);
  assert.deepEqual(
    withRoomCues(local, cueSnapshot({ phrases: [] })).phrases,
    [],
  );
  assert.equal(withRoomCues(local, undefined).phrases, undefined);
  assert.equal(withRoomCues(local, points).mine, undefined);
  assert.equal(local.phrases[0].at, 7);
});

test("a legacy clock gets four kinds and keeps late drops and manual markers before estimates", () => {
  const phrases = Array.from({ length: 140 }, (_, at) => ({
    at,
    kind: "phrase",
    origin: "estimated",
  }));
  phrases.push(
    { at: 141, kind: "build", origin: "manual" },
    { at: 142, kind: "drop", origin: "detected", bass_at: 143 },
  );
  const points = cueSnapshot({ phrases }, 13);
  assert.equal(points.phrases, undefined);
  assert.equal(points.auto.length, 128);
  assert.deepEqual(points.auto.slice(-2), [
    [141, "change", null],
    [142, "drop", 143],
  ]);
  assert.deepEqual(withRoomCues({}, points).phrases.slice(-2), [
    { at: 141, kind: "phrase", origin: "detected" },
    { at: 142, kind: "drop", origin: "detected", bass_at: 143 },
  ]);
});

test("supplier primary drop and read-only state survive recipient conflicts and key reordering", () => {
  const phrases = [0, 88].map((at) => ({ at, kind: "drop", origin: "manual" }));
  const local = {
    primary_drop: 0,
    analysis: { phrases },
    phrase_review: [{ at: 44 }],
  };
  const points = cueSnapshot({ phrases, primary_drop: 88 });
  const remote = withRoomCues(local, points);
  assert.equal(remote.primary_drop, 88);
  assert.equal(remote.phraseReadOnly, true);
  assert.equal(remote.phrase_review, undefined);
  assert.equal(remote.analysis, undefined);
  assert.equal(withRoomCues(local, undefined).primary_drop, undefined);
  assert.equal(
    withRoomCues(local, cueSnapshot({ phrases: [] })).primary_drop,
    null,
  );
  assert.equal(
    roomCuesMatch(JSON.stringify(points), {
      primary_drop: 88,
      phrases: phrases.map(({ at, kind, origin }) => ({ origin, kind, at })),
      saved: [],
      auto: [],
    }),
    true,
  );
  assert.equal(
    roomCuesMatch(JSON.stringify(points), { ...points, primary_drop: 0 }),
    false,
  );
});
