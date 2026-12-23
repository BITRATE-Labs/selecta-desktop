import test from "node:test";
import assert from "node:assert/strict";
import { labelSet, queueLabel, importLabels } from "../src/session-label.ts";
import { readSets, saveSet } from "../src/set-history.ts";

const hz = 48000;
const section = (id, start, end) => ({
  id,
  start: start * hz,
  end: end * hz,
  side: 0,
});
const take = {
  name: "take-1000-abcd",
  info: { frames: 200 * hz, replay: true, wav: true, actor: "solo" },
  passages: [
    section("test", 0, 4),
    section("a", 30, 105),
    section("b", 70, 145),
    section("c", 140, 160),
    section("outro", 190, 194),
  ],
};
function storage() {
  const db = new Map();
  return {
    getItem: (key) => db.get(key) ?? null,
    setItem: (key, value) => db.set(key, value),
  };
}
test("live label changes apply to one session, trim tests and learn only qualifying overlaps", async () => {
  const db = storage();
  queueLabel(db, take.name, "Practice");
  queueLabel(db, take.name, "Performance");
  await importLabels(db, take.name, async () =>
    assert.fail("never read the open take"),
  );
  await importLabels(db, undefined, async (key) => {
    assert.equal(key, take.name);
    return take;
  });
  await importLabels(db, undefined, async () => assert.fail("already saved"));
  const [saved] = readSets(db);
  assert.equal(saved.mode, "Performance");
  assert.equal(saved.start, 30 * hz);
  assert.equal(saved.end, 160 * hz);
  assert.deepEqual(saved.tracks, ["a", "b", "c"]);
  assert.deepEqual(saved.pairs, [["a", "b"]]);
});
test("reclassifying respects the DJ's trim, accepted markers and minimum overlap", () => {
  const db = storage();
  const draft = {
    frames: 200 * hz,
    start: 50 * hz,
    end: 150 * hz,
    mode: "Review",
    gap: 10,
    edge: 30,
    minimum: 38,
    accepted: ["keep"],
  };
  saveSet(take.name, draft, [], db, take.passages);
  labelSet(db, take, "Performance");
  const [saved] = readSets(db);
  assert.equal(saved.start, draft.start);
  assert.equal(saved.end, draft.end);
  assert.deepEqual(saved.accepted, draft.accepted);
  assert.deepEqual(saved.pairs, []);
});
test("a pending auto import cannot overwrite edits saved while reading, and retries unavailable files", async () => {
  const db = storage();
  queueLabel(db, take.name, "Performance");
  await importLabels(db, undefined, async () => null);
  await importLabels(db, undefined, async () => {
    labelSet(db, take, "Practice");
    return take;
  });
  assert.equal(readSets(db)[0].mode, "Practice");
});
test("audio-only session can be labeled without inventing play history", () => {
  const db = storage();
  labelSet(
    db,
    { ...take, passages: [], info: { ...take.info, replay: false } },
    "Performance",
  );
  assert.deepEqual(readSets(db)[0].tracks, []);
});
