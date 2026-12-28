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
    notes: {
      track: "private track note",
      on: { keep: { text: "private marker note" } },
      places: [{ key: "private place", at: 111 }],
    },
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
    notes: song.notes,
    mine: { cues: [{ at: 40 }] },
    phrases: [{ kind: "intro", at: 0, origin: "manual" }],
  };
  const view = withRoomCues(local, JSON.parse(JSON.stringify(points)));
  assert.deepEqual(cueSnapshot(view), points);
  assert.equal(view.notes, undefined);
  assert.equal(local.notes.track, "private track note");
  assert.equal(local.mine.cues[0].at, 40);
  assert.equal(local.phrases[0].kind, "intro");
  assert.deepEqual(withRoomCues(local, { saved: [] }).source.cues, []);
});
test("a room deck uses its live grid over a different local analysis of the same audio", () => {
  const local = {
    marks: { bpm: 112, grid: 42 },
    tagged: true,
    onGrid: true,
    has_grid: true,
    analysis: { bpm: 112 },
    meta: { SelectaGridSource: "selecta" },
  };
  const deck = {
    marks: { bpm: 172, grid: 75, cue: 355, drop: 912 },
    has_grid: true,
  };
  const view = withRoomCues(
    local,
    { saved: [], grid_origin: "rekordbox" },
    deck,
  );
  assert.deepEqual(view.marks, deck.marks);
  assert.equal(view.analysis, undefined);
  assert.match(gridHint(view, view.onGrid), /Rekordbox/);
  const pending = withRoomCues(local, undefined, {
    ...deck,
    has_grid: false,
    no_tempo: true,
  });
  assert.equal(pending.onGrid, false);
  assert.equal(pending.has_grid, false);
  assert.equal(pending.tagged, false);
  assert.equal(local.marks.bpm, 112);
  assert.equal(local.analysis.bpm, 112);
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
  assert.deepEqual(withRoomCues(local, points).phrases, phrases);
  assert.deepEqual(
    withRoomCues(local, cueSnapshot({ phrases: [] })).phrases,
    [],
  );
  assert.equal(withRoomCues(local, undefined).phrases, undefined);
  assert.equal(withRoomCues(local, points).mine, undefined);
  assert.equal(local.phrases[0].at, 7);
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
    }),
    true,
  );
  assert.equal(
    roomCuesMatch(JSON.stringify(points), { ...points, primary_drop: 0 }),
    false,
  );
});
