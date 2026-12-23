import test from "node:test";
import assert from "node:assert/strict";
import { cueSnapshot, gridHint, withRoomCues } from "../src/room-cues.ts";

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
    suggestions: [{ kind: "drop", at: 1000, bass_at: 1200 }],
  };
  const points = cueSnapshot(song);
  assert.deepEqual(points.saved, [
    [200, 0, null],
    [600, null, 900],
  ]);
  assert.equal(JSON.stringify(points).includes("private"), false);
  const local = {
    mine: { cues: [{ at: 40 }] },
    suggestions: [{ kind: "intro", at: 0 }],
  };
  const view = withRoomCues(local, JSON.parse(JSON.stringify(points)));
  assert.deepEqual(cueSnapshot(view), points);
  assert.equal(local.mine.cues[0].at, 40);
  assert.equal(local.suggestions[0].kind, "intro");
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
